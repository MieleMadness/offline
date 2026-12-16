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
    entries: VecDeque<([u8; 32], NativeVector)>,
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
        let key: [u8; 32] = Sha256::digest(bytes.as_ref()).into();
        check()?;
        if let Some((_, cached)) = self.entries.iter().find(|(digest, _)| *digest == key) {
            return Ok(NativeVector(cached.0));
        }
        let rgb = crate::decode(bytes.as_ref()).map_err(|_| UNREADABLE)?;
        drop(bytes);
        check()?;
        let result = encode(rgb)?;
        check()?;
        #[cfg(test)]
        ENCODED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if self.entries.len() == LIMIT {
            self.entries.pop_front();
        }
        self.entries.push_back((key, NativeVector(result.0)));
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
        assert_eq!(cache.entries.front().unwrap().1.values()[0], 1.);
    }
}
