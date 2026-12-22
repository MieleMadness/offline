//! Compact, session-only ZIP byte ranges for oversized photo directories.
//! Offsets come exclusively from the verified ZIP, never from the renderer.
use super::{image_limit, safe_zip_member};
use flate2::{Crc, Decompress, FlushDecompress, Status};
use std::io::{Read, Seek, SeekFrom};
use zip::{read::ZipFile, CompressionMethod, ZipArchive};

const INVALID: &str = "The archived image is incomplete or damaged.";

#[derive(Clone, Copy)]
pub(crate) struct PhotoRange {
    start: u64,
    compressed: u32,
    size: u32,
    crc: u32,
    deflated: bool,
    pub(super) has_movies: bool,
    pub(super) sibling: Option<u8>,
}

impl PhotoRange {
    pub(super) fn size(self) -> u32 { self.size }

    pub(super) fn from_entry<R: Read>(
        entry: &ZipFile<'_, R>,
        directory: u64,
        has_movies: bool,
    ) -> Option<Self> {
        let size = entry.size();
        let compressed = entry.compressed_size();
        let start = entry.data_start();
        let deflated = match entry.compression() {
            CompressionMethod::Stored if compressed == size => false,
            CompressionMethod::Deflated => true,
            _ => return None,
        };
        if !entry.is_file()
            || entry.encrypted()
            || size == 0
            || size > image_limit(entry.name())
            || compressed == 0
            || compressed > size + 64 * 1024
            || start.checked_add(compressed)? > directory
        {
            return None;
        }
        Some(Self {
            start,
            compressed: compressed as u32,
            size: size as u32,
            crc: entry.crc32(),
            deflated,
            has_movies,
            sibling: None,
        })
    }

    pub(crate) fn read(self, file: &mut (impl Read + Seek), path: &str) -> Result<Vec<u8>, String> {
        let size = u64::from(self.size);
        if !safe_zip_member(path) || size > image_limit(path) {
            return Err("Invalid archived photo reference.".into());
        }
        file.seek(SeekFrom::Start(self.start))
            .map_err(|_| INVALID)?;
        let mut input = file.take(u64::from(self.compressed));
        let mut raw = vec![0u8; self.compressed as usize];
        input.read_exact(&mut raw).map_err(|_| INVALID)?;
        let bytes = if self.deflated {
            // One extra output byte distinguishes an overrun from exact EOF.
            let mut bytes = vec![0u8; self.size as usize + 1];
            let mut decoder = Decompress::new(false);
            let status = decoder
                .decompress(&raw, &mut bytes, FlushDecompress::Finish)
                .map_err(|_| INVALID)?;
            if status != Status::StreamEnd
                || decoder.total_in() != u64::from(self.compressed)
                || decoder.total_out() != size
            {
                return Err(INVALID.into());
            }
            bytes.truncate(self.size as usize);
            bytes
        } else {
            raw
        };
        let mut crc = Crc::new();
        crc.update(&bytes);
        if bytes.len() != self.size as usize || crc.sum() != self.crc {
            return Err(INVALID.into());
        }
        Ok(bytes)
    }
}

// A temporary 128 KiB filter avoids constructing eight possible MOV names
// for every still during the metadata scan. A collision only costs an exact
// ZIP lookup. The filter never establishes a match or rules out an asset ID.
pub(super) struct MovieStems {
    slots: Vec<u64>,
    hash: std::collections::hash_map::RandomState,
}

impl MovieStems {
    fn slot(&self, stem: &str) -> (usize, u64) {
        use std::hash::BuildHasher;
        let bit = self.hash.hash_one(stem) as usize;
        ((bit >> 6) % self.slots.len(), 1u64 << (bit & 63))
    }

    pub(super) fn collect<R: Read + Seek>(zip: &ZipArchive<R>) -> Option<Self> {
        let mut stems = None;
        for name in zip.file_names() {
            let Some((stem, ext)) = name.rsplit_once('.') else {
                continue;
            };
            if !ext.eq_ignore_ascii_case("mov") {
                continue;
            }
            let filter = stems.get_or_insert_with(|| Self {
                slots: vec![0; 16 * 1024],
                hash: Default::default(),
            });
            let (slot, mask) = filter.slot(stem);
            filter.slots[slot] |= mask;
        }
        stems
    }

    fn possible(&self, stem: &str) -> bool {
        let (slot, mask) = self.slot(stem);
        self.slots[slot] & mask != 0
    }
}

fn has_movies<R: Read + Seek>(zip: &ZipArchive<R>) -> bool {
    zip.file_names().any(|name| {
        name.rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("mov"))
    })
}

// Store only the exact extension spelling. A possible sibling still needs
// a validated movie descriptor and never overrides an Apple identifier.
pub(super) fn eligible<R: Read + Seek>(
    zip: &ZipArchive<R>,
    path: &str,
    location: Option<PhotoRange>,
    stems: Option<&MovieStems>,
) -> Option<PhotoRange> {
    let mut location = location?;
    if location.has_movies {
        let (stem, ext) = path.rsplit_once('.')?;
        if stems.is_some_and(|filter| !filter.possible(stem)) {
            return Some(location);
        }
        if matches!(
            ext.to_ascii_lowercase().as_str(),
            "heic" | "heif" | "jpeg" | "jpg"
        ) && !stem.rsplit('/').next()?.is_empty()
        {
            let mut candidates = super::MOV_SUFFIXES
                .iter()
                .enumerate()
                .filter(|(_, suffix)| zip.index_for_name(&format!("{stem}.{suffix}")).is_some());
            if let Some((i, _)) = candidates.next() {
                if candidates.next().is_none() {
                    location.sibling = Some(i as u8);
                }
            }
        }
    }
    Some(location)
}

// If even the path index overflows, retain only the validated page (<=100).
pub(super) struct PageRanges(Vec<(usize, String, PhotoRange)>);

impl PageRanges {
    pub(super) fn capture<R: Read + Seek>(
        zip: &mut ZipArchive<R>,
        page: &super::PhotoPage,
    ) -> Self {
        let movies = has_movies(zip);
        let end = zip.central_directory_start();
        Self(
            page.entries
                .iter()
                .filter_map(|row| {
                    let entry = zip.by_index(row.zip_index).ok()?;
                    if entry.name() != row.path || entry.enclosed_name().is_none() {
                        return None;
                    }
                    let location = PhotoRange::from_entry(&entry, end, movies);
                    drop(entry);
                    Some((
                        row.zip_index,
                        row.path.clone(),
                        eligible(zip, &row.path, location, None)?,
                    ))
                })
                .collect(),
        )
    }

    pub(super) fn get(&self, index: usize, path: &str) -> Option<PhotoRange> {
        self.0
            .iter()
            .find(|(i, name, _)| *i == index && name == path)
            .map(|row| row.2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::{tests::fixture, PhotoDirectory};
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    #[test]
    fn ranges_check_integrity_compressed_extent_and_output_size() {
        for method in [CompressionMethod::Stored, CompressionMethod::Deflated] {
            let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
            writer
                .start_file(
                    "p.jpg",
                    SimpleFileOptions::default().compression_method(method),
                )
                .unwrap();
            let original = vec![42; 32768];
            writer.write_all(&original).unwrap();
            let mut zip = ZipArchive::new(writer.finish().unwrap()).unwrap();
            let end = zip.central_directory_start();
            let entry = zip.by_index(0).unwrap();
            assert!(PhotoRange::from_entry(&entry, end - 1, false).is_none());
            let location = PhotoRange::from_entry(&entry, end, false).unwrap();
            drop(entry);
            let mut file = zip.into_inner();
            assert_eq!(location.read(&mut file, "p.jpg").unwrap(), original);
            assert_eq!(file.position(), end);
            assert!(location.read(&mut file, "../p.jpg").is_err());
            for invalid in [
                PhotoRange {
                    crc: location.crc ^ 1,
                    ..location
                },
                PhotoRange {
                    size: 100,
                    ..location
                },
                PhotoRange {
                    compressed: location.compressed - 1,
                    ..location
                },
                PhotoRange {
                    start: end,
                    ..location
                },
            ] {
                assert!(invalid.read(&mut file, "p.jpg").is_err());
            }
            file.get_mut()[location.start as usize] ^= 0xff;
            assert!(location.read(&mut file, "p.jpg").is_err());
        }
    }

    #[test]
    fn prefix_sharing_preserves_exact_identity_and_unicode_search() {
        let mut zip = fixture(&[
            ("Été/a.png", b"a"),
            ("other/b.png", b"b"),
            ("Été/c.png", b"c"),
        ]);
        let budget = "Été/a.pngother/b.pngc.png".len();
        let (directory, page) =
            PhotoDirectory::build_page(&mut zip, budget, 0, 3, "été/C", Some("Été")).unwrap();
        let mut directory = directory.unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(
            directory.page(0, 3, "ÉTÉ/C", Some("Été")).unwrap().entries[0].zip_index,
            2
        );
        assert_eq!(directory.page(0, 3, "", Some("Été")).unwrap().total, 2);
        assert_eq!(
            directory.page(0, 3, "", None).unwrap().entries[2].path,
            "Été/c.png"
        );
        assert!(directory.location(2, "Été/a.png").is_none());
        assert!(directory.location(2, "été/c.png").is_none());
        assert!(directory.location(2, "Été/c.png").is_some());
        assert!(directory.location(0, "a.png").is_none());
    }

    #[test]
    fn stem_filter_preserves_exact_case_ambiguity_and_renamed_lookup() {
        let mut zip = fixture(&[
            ("été/a.jpg", b"a"),
            ("été/a.MoV", b"clip"),
            ("été/A.jpg", b"b"),
            ("two.jpg", b"c"),
            ("two.MOV", b"x"),
            ("two.mov", b"y"),
        ]);
        let mut filter = MovieStems::collect(&zip).unwrap();
        assert!(filter.possible("été/a"));
        let dir = PhotoDirectory::build(&mut zip, 1024).unwrap().unwrap();
        let matched = dir.location(0, "été/a.jpg").unwrap();
        assert_eq!(
            super::super::MOV_SUFFIXES[matched.sibling.unwrap() as usize],
            "MoV"
        );
        let unrelated = dir.location(2, "été/A.jpg").unwrap();
        assert!(unrelated.has_movies && unrelated.sibling.is_none());
        assert!(dir.location(3, "two.jpg").unwrap().sibling.is_none());
        filter.slots.fill(u64::MAX);
        assert!(eligible(&zip, "été/A.jpg", Some(unrelated), Some(&filter))
            .unwrap()
            .sibling
            .is_none());
    }

    #[test]
    fn overflow_remembers_only_the_returned_page_and_preserves_motion_lookup() {
        let mut zip = fixture(&[
            ("a.jpg", b"a"),
            ("a.MoV", b"clip"),
            ("b.png", b"b"),
            ("c.png", b"c"),
        ]);
        let (directory, page) = PhotoDirectory::build_page(&mut zip, 1, 0, 2, "", None).unwrap();
        assert!(directory.is_none());
        let ranges = PageRanges::capture(&mut zip, &page);
        assert!(ranges.get(0, "a.jpg").unwrap().sibling.is_some());
        assert!(ranges.get(2, "a.jpg").is_none());
        assert!(ranges.get(3, "c.png").is_none());
        let location = ranges.get(2, "b.png").unwrap();
        let data = location.read(&mut zip.into_inner(), "b.png").unwrap();
        assert_eq!(data, b"b");
        assert!(super::super::finish_preview("b.png", data, true, None, None).is_err());
    }
}
