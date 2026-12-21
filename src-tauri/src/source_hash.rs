//! SHA-256 over the entire original. Use the Windows provider when available,
//! with the existing portable implementation on other hosts or provider init failure.
use sha2::{Digest, Sha256};

pub(super) enum SourceHash {
    #[cfg(windows)]
    Native(native::Hash),
    Portable(Sha256),
}

impl SourceHash {
    pub(super) fn new() -> Self {
        #[cfg(windows)]
        if let Some(hash) = native::Hash::new() {
            return Self::Native(hash);
        }
        Self::Portable(Sha256::new())
    }

    pub(super) fn update(&mut self, data: &[u8]) -> Result<(), String> {
        match self {
            #[cfg(windows)]
            Self::Native(hash) => hash.update(data),
            Self::Portable(hash) => {
                hash.update(data);
                Ok(())
            }
        }
    }

    pub(super) fn finish(self) -> Result<String, String> {
        let digest: [u8; 32] = match self {
            #[cfg(windows)]
            Self::Native(hash) => hash.finish()?,
            Self::Portable(hash) => hash.finalize().into(),
        };
        Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
    }
}

#[cfg(windows)]
mod native {
    use windows::Win32::Security::Cryptography::{
        BCryptCreateHash, BCryptDestroyHash, BCryptFinishHash, BCryptHashData, BCRYPT_HASH_HANDLE,
        BCRYPT_SHA256_ALG_HANDLE,
    };

    pub(in crate::faces) struct Hash(BCRYPT_HASH_HANDLE);
    impl Hash {
        pub(super) fn new() -> Option<Self> {
            let mut handle = BCRYPT_HASH_HANDLE::default();
            // SAFETY: the system owns the algorithm provider and allocates
            // the hash object. Publish only a successfully created handle.
            unsafe { BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &mut handle, None, None, 0) }
                .ok()
                .ok()?;
            Some(Self(handle))
        }
        pub(super) fn update(&mut self, data: &[u8]) -> Result<(), String> {
            // SAFETY: synchronous call with the live handle and a <=1 MiB chunk.
            unsafe { BCryptHashData(self.0, data, 0) }
                .ok()
                .map_err(|_| "Could not verify local source.".into())
        }
        pub(super) fn finish(self) -> Result<[u8; 32], String> {
            let mut out = [0; 32];
            // SAFETY: SHA-256 has a fixed 32-byte output. Consume the handle.
            unsafe { BCryptFinishHash(self.0, &mut out, 0) }
                .ok()
                .map_err(|_| "Could not verify local source.")?;
            Ok(out)
        }
    }
    impl Drop for Hash {
        fn drop(&mut self) {
            // SAFETY: unique owner, including cancellation and error exits.
            let _ = unsafe { BCryptDestroyHash(self.0) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_fingerprints_match_portable_sha256_across_chunk_boundaries() {
        let data: Vec<_> = (0..2_097_171).map(|i| (i % 251) as u8).collect();
        for len in [0, 1, 63, 64, 65, 1_048_575, 1_048_576, data.len()] {
            let mut hash = SourceHash::new();
            #[cfg(windows)]
            assert!(matches!(&hash, SourceHash::Native(_)));
            for chunk in data[..len].chunks(1_048_576) {
                hash.update(chunk).unwrap();
            }
            assert_eq!(
                hash.finish().unwrap(),
                format!("{:x}", Sha256::digest(&data[..len]))
            );
        }
    }
}
