use super::{NativeVector, Output, Owner, UNREADABLE};
use offline_lib::desktop_photos::LIMIT;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{Arc, Weak},
};

// Lives only on the dedicated worker. One model, one active source generation,
// at most LIMIT successful image embeddings. No pixels, paths or query vectors.
#[derive(Default)]
pub(super) struct PhotoCache {
    owner: Weak<Owner>,
    entries: VecDeque<CachedPhoto>,
}

struct CachedPhoto {
    file: [u8; 32],
    pixels: [u8; 32],
    vector: NativeVector,
}

// Hash the exact oriented input to the shared encoder. Width and height matter
// even for identical byte sequences. Check for Stop during large (75 MB) reads.
fn pixel_key(
    rgb: &image::RgbImage,
    check: &impl Fn() -> Result<(), String>,
) -> Result<[u8; 32], String> {
    let mut hash = Sha256::new();
    hash.update(rgb.width().to_le_bytes());
    hash.update(rgb.height().to_le_bytes());
    for chunk in rgb.as_raw().chunks(4 * 1024 * 1024) {
        hash.update(chunk);
        check()?;
    }
    Ok(hash.finalize().into())
}

#[cfg(test)]
pub(crate) static ENCODED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

impl PhotoCache {
    pub(super) fn bind(&mut self, owner: &Arc<Owner>) {
        let next = Arc::downgrade(owner);
        if !self.owner.ptr_eq(&next) {
            self.entries.clear();
            self.owner = next;
        }
    }

    pub(super) fn resolve(
        &mut self,
        bytes: impl AsRef<[u8]>,
        check: impl Fn() -> Result<(), String>,
        encode: impl FnOnce(image::RgbImage) -> Output,
    ) -> Output {
        check()?;
        let file: [u8; 32] = Sha256::digest(bytes.as_ref()).into();
        check()?;
        if let Some(cached) = self.entries.iter().find(|entry| entry.file == file) {
            return Ok(NativeVector(cached.vector.0));
        }
        let rgb = crate::decode(bytes.as_ref()).map_err(|_| UNREADABLE)?;
        drop(bytes);
        check()?;
        let pixels = pixel_key(&rgb, &check)?;
        let result = if let Some(cached) = self.entries.iter().find(|entry| entry.pixels == pixels)
        {
            // Remember the second file too, so future searches skip its decode.
            NativeVector(cached.vector.0)
        } else {
            let vector = encode(rgb)?;
            check()?;
            #[cfg(test)]
            ENCODED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            vector
        };
        if self.entries.len() == LIMIT {
            self.entries.pop_front();
        }
        self.entries.push_back(CachedPhoto {
            file,
            pixels,
            vector: NativeVector(result.0),
        });
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MediaSources;
    use std::{io::Cursor, sync::atomic::AtomicBool};

    fn image(value: u8) -> Vec<u8> {
        let mut png = Cursor::new(Vec::new());
        image::RgbImage::from_pixel(16, 16, image::Rgb([value; 3]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        png.into_inner()
    }

    fn encode(rgb: image::RgbImage) -> Output {
        Ok(NativeVector([f32::from(rgb.get_pixel(0, 0)[0]); 512]))
    }

    #[test]
    fn reuses_only_successful_identical_photos_within_a_generation() {
        let owner = || {
            Arc::new(Owner {
                sources: Arc::new(MediaSources::default()),
                token: "same".into(),
                stopped: AtomicBool::new(false),
                active: Default::default(),
            })
        };
        let mut cache = PhotoCache::default();
        let first = owner();
        cache.bind(&first);
        let one = image(1);
        assert!(cache
            .resolve(&one, || Ok(()), |_| Err("failed".into()))
            .is_err());
        assert!(cache.entries.is_empty());
        assert_eq!(
            cache.resolve(&one, || Ok(()), encode).unwrap().values()[0],
            1.
        );
        cache.bind(&first);
        assert_eq!(
            cache
                .resolve(&one, || Ok(()), |_| panic!("unexpected inference"))
                .unwrap()
                .values()[0],
            1.
        );
        assert_eq!(
            cache.resolve(image(2), || Ok(()), encode).unwrap().values()[0],
            2.
        );
        assert!(cache
            .resolve(&one, || Err("closed".into()), encode)
            .is_err());
        cache.bind(&owner());
        assert!(cache.entries.is_empty());
    }

    #[test]
    fn metadata_reuses_pixels_but_orientation_does_not() {
        let rgb = image::RgbImage::from_fn(6, 3, |x, y| {
            image::Rgb([(40 * x) as u8, (90 * y) as u8, 30])
        });
        let mut jpeg = Cursor::new(Vec::new());
        rgb.write_to(&mut jpeg, image::ImageFormat::Jpeg).unwrap();
        let original = jpeg.into_inner();
        let mut commented = original.clone();
        commented.splice(2..2, *b"\xff\xfe\x00\x03x");
        let mut flipped = original.clone();
        flipped.splice(2..2, *b"\xff\xe1\x00\x22Exif\x00\x00II\x2a\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x02\x00\x00\x00\x00\x00\x00\x00");

        let mut cache = PhotoCache::default();
        let first = cache.resolve(&original, || Ok(()), encode).unwrap();
        let calls = std::cell::Cell::new(0);
        let cancel = || {
            calls.set(calls.get() + 1);
            if calls.get() == 4 {
                Err("stopped".into())
            } else {
                Ok(())
            }
        };
        assert!(cache.resolve(&commented, cancel, |_| panic!()).is_err());
        assert_eq!(cache.entries.len(), 1);
        let copy = cache
            .resolve(&commented, || Ok(()), |_| panic!("duplicate encoded"))
            .unwrap();
        assert_eq!(copy.values(), first.values());
        assert_eq!(cache.entries.len(), 2);
        let other = cache.resolve(&flipped, || Ok(()), encode).unwrap();
        assert_ne!(other.values(), first.values());
    }

    #[test]
    fn pixel_identity_includes_dimensions_and_every_channel() {
        let key = |rgb: &image::RgbImage| pixel_key(rgb, &|| Ok(())).unwrap();
        let mut rgb = image::RgbImage::new(3, 2);
        let original = key(&rgb);
        assert_ne!(original, key(&image::RgbImage::new(2, 3)));
        rgb.get_pixel_mut(2, 1)[2] = 1;
        assert_ne!(original, key(&rgb));
    }

    #[test]
    fn refuses_cancelled_results_and_bounds_cached_embeddings() {
        let mut cache = PhotoCache::default();
        let cancelled = std::cell::Cell::new(false);
        assert!(cache
            .resolve(
                image(1),
                || if cancelled.get() {
                    Err("stopped".into())
                } else {
                    Ok(())
                },
                |rgb| {
                    cancelled.set(true);
                    encode(rgb)
                }
            )
            .is_err());
        assert!(cache.entries.is_empty());
        for i in 0..=LIMIT {
            cache.resolve(image(i as u8), || Ok(()), encode).unwrap();
        }
        assert_eq!(cache.entries.len(), LIMIT);
        assert_eq!(cache.entries.front().unwrap().vector.values()[0], 1.);
    }
}
