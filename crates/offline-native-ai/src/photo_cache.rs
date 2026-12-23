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

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Purpose {
    Desktop,
    Single,
}

struct CachedPhoto {
    purpose: Purpose,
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
        purpose: Purpose,
        bytes: impl AsRef<[u8]>,
        check: impl Fn() -> Result<(), String>,
        encode: impl FnOnce(image::RgbImage) -> Output,
    ) -> Output {
        check()?;
        let mut hash = Sha256::new();
        for chunk in bytes.as_ref().chunks(4 * 1024 * 1024) {
            hash.update(chunk);
            check()?;
        }
        let file: [u8; 32] = hash.finalize().into();
        if let Some(i) = self.entries.iter().position(|entry| entry.file == file) {
            let vector = NativeVector(self.entries[i].vector.0);
            if purpose == Purpose::Desktop {
                // Protect this batch's hits. Otherwise replacing the last
                // member evicts the first and the next pass recomputes the other seven.
                let mut hit = self.entries.remove(i).expect("matched cache entry");
                hit.purpose = Purpose::Desktop;
                self.entries.push_back(hit);
            }
            return Ok(vector);
        }
        let rgb = crate::decode(bytes.as_ref()).map_err(|error| match purpose {
            Purpose::Desktop => UNREADABLE.to_owned(),
            Purpose::Single => error,
        })?;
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
            // Speculation must never evict a warm desktop result. Reclaim
            // single-request slots first, even when filling a new batch.
            if let Some(i) = self
                .entries
                .iter()
                .position(|entry| entry.purpose == Purpose::Single)
            {
                self.entries.remove(i);
            } else if purpose == Purpose::Desktop {
                self.entries.pop_front();
            } else {
                return Ok(result);
            }
        }
        self.entries.push_back(CachedPhoto {
            purpose,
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
            .resolve(Purpose::Desktop, &one, || Ok(()), |_| Err("failed".into()))
            .is_err());
        assert!(cache.entries.is_empty());
        assert_eq!(
            cache
                .resolve(Purpose::Desktop, &one, || Ok(()), encode)
                .unwrap()
                .values()[0],
            1.
        );
        cache.bind(&first);
        assert_eq!(
            cache
                .resolve(
                    Purpose::Desktop,
                    &one,
                    || Ok(()),
                    |_| panic!("unexpected inference")
                )
                .unwrap()
                .values()[0],
            1.
        );
        assert_eq!(
            cache
                .resolve(Purpose::Desktop, image(2), || Ok(()), encode)
                .unwrap()
                .values()[0],
            2.
        );
        assert!(cache
            .resolve(Purpose::Desktop, &one, || Err("closed".into()), encode)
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
        let first = cache
            .resolve(Purpose::Desktop, &original, || Ok(()), encode)
            .unwrap();
        let calls = std::cell::Cell::new(0);
        let cancel = || {
            calls.set(calls.get() + 1);
            if calls.get() == 4 {
                Err("stopped".into())
            } else {
                Ok(())
            }
        };
        assert!(cache
            .resolve(Purpose::Desktop, &commented, cancel, |_| panic!())
            .is_err());
        assert_eq!(cache.entries.len(), 1);
        let copy = cache
            .resolve(
                Purpose::Desktop,
                &commented,
                || Ok(()),
                |_| panic!("duplicate encoded"),
            )
            .unwrap();
        assert_eq!(copy.values(), first.values());
        assert_eq!(cache.entries.len(), 2);
        let other = cache
            .resolve(Purpose::Desktop, &flipped, || Ok(()), encode)
            .unwrap();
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
    fn replacing_one_member_does_not_flush_the_rest_of_the_batch() {
        let mut cache = PhotoCache::default();
        let mut encodes = 0;
        let mut counts = vec![];
        for last in [LIMIT - 1, LIMIT, LIMIT, LIMIT] {
            let before = encodes;
            for i in (0..LIMIT - 1).chain([last]) {
                let vector = cache
                    .resolve(
                        Purpose::Desktop,
                        image(i as u8),
                        || Ok(()),
                        |rgb| {
                            encodes += 1;
                            encode(rgb)
                        },
                    )
                    .unwrap();
                assert_eq!(vector.values()[0], i as f32);
            }
            assert_eq!(cache.entries.len(), LIMIT);
            counts.push(encodes - before);
        }
        assert_eq!(counts, [LIMIT, 1, 0, 0]);
    }

    #[test]
    fn single_requests_cannot_displace_desktop_results() {
        let mut cache = PhotoCache::default();
        for i in 0..LIMIT {
            cache
                .resolve(Purpose::Single, image(i as u8), || Ok(()), encode)
                .unwrap();
        }
        // Promote the oldest single result. Fill the last desktop slot with
        // a different image and ensure the unclaimed single loses its slot.
        for i in 0..LIMIT - 1 {
            cache
                .resolve(
                    Purpose::Desktop,
                    image(i as u8),
                    || Ok(()),
                    |_| panic!("miss"),
                )
                .unwrap();
        }
        cache
            .resolve(Purpose::Desktop, image(90), || Ok(()), encode)
            .unwrap();
        let extra = cache
            .resolve(Purpose::Single, image(91), || Ok(()), encode)
            .unwrap();
        assert_eq!(extra.values()[0], 91.);
        assert_eq!(cache.entries.len(), LIMIT);
        for i in (0..LIMIT - 1).chain([90]) {
            let saved = cache
                .resolve(
                    Purpose::Single,
                    image(i as u8),
                    || Ok(()),
                    |_| panic!("evicted"),
                )
                .unwrap();
            assert_eq!(saved.values()[0], i as f32);
        }
    }

    #[test]
    fn individual_errors_survive_and_cancelled_hashes_never_reach_inference() {
        let mut cache = PhotoCache::default();
        for (purpose, error) in [
            (Purpose::Desktop, UNREADABLE),
            (Purpose::Single, "Expected a JPEG or PNG image"),
        ] {
            let result = cache.resolve(purpose, b"invalid", || Ok(()), encode);
            assert_eq!(result.err().as_deref(), Some(error));
        }
        let checks = std::cell::Cell::new(0);
        let result = cache.resolve(
            Purpose::Single,
            vec![0u8; 4 * 1024 * 1024 + 1],
            || {
                checks.set(checks.get() + 1);
                if checks.get() == 3 {
                    Err("stopped".into())
                } else {
                    Ok(())
                }
            },
            |_| panic!("cancelled"),
        );
        assert_eq!(result.err().as_deref(), Some("stopped"));
        assert!(cache.entries.is_empty());
    }

    #[test]
    fn refuses_cancelled_results_and_bounds_cached_embeddings() {
        let mut cache = PhotoCache::default();
        let cancelled = std::cell::Cell::new(false);
        assert!(cache
            .resolve(
                Purpose::Desktop,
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
            cache
                .resolve(Purpose::Desktop, image(i as u8), || Ok(()), encode)
                .unwrap();
        }
        assert_eq!(cache.entries.len(), LIMIT);
        assert_eq!(cache.entries.front().unwrap().vector.values()[0], 1.);
    }
}
