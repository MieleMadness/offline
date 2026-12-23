//! Source-bound names for directories that exceed the gallery reader budget.
//! Only the verified ZIP parser supplies offsets. No filenames are extracted.
use super::{indexed_page, PhotoMatches, PhotoPage, PhotoRange, MAX_INDEX_PATH_BYTES};
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;
use zip::ZipArchive;

const INVALID: &str = "The verified photo directory is unavailable.";
const MAX_REOPEN_BYTES: usize = 8 * 1024 * 1024;
const FIXED_CENTRAL_HEADER: u64 = 46;

// A sequential search should read the directory in blocks, without a system
// call per filename. Distant pages skip straight to their first name.
struct Window<'a, R> {
    file: &'a mut R,
    data: Vec<u8>,
    start: u64,
    used: usize,
}

impl<'a, R: Read + Seek> Window<'a, R> {
    fn new(file: &'a mut R) -> Self {
        Self {
            file,
            data: vec![0; 128 * 1024],
            start: 0,
            used: 0,
        }
    }

    fn bytes(&mut self, at: u64, len: usize) -> Result<&[u8], String> {
        if at < self.start
            || at.checked_add(len as u64).ok_or(INVALID)? > self.start + self.used as u64
        {
            self.file.seek(SeekFrom::Start(at)).map_err(|_| INVALID)?;
            self.start = at;
            self.used = self.file.read(&mut self.data).map_err(|_| INVALID)?;
            if self.used < len {
                self.file
                    .read_exact(&mut self.data[self.used..len])
                    .map_err(|_| INVALID)?;
                self.used = len;
            }
        }
        let from = (at - self.start) as usize;
        Ok(&self.data[from..from + len])
    }
}

// Zip slots fit in 18 bits and validated names have 1..=4096 bytes.
// Keep the full payload range OR the size needed for the ZIP fallback.
// Ordinary rows then fit the same 8 MiB budget even at 250,000 photos.
#[derive(Clone, Copy)]
enum Image {
    Range(PhotoRange),
    Lookup(u32),
}

struct Row {
    key: u32,
    offset: u32,
    image: Image,
}

const SLOT_BITS: u32 = 18;
const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
const LENGTH_MASK: u32 = 4095;
const TRANSLATED: u32 = 1 << 30;
const WIDE: u32 = 1 << 31;
// The previously unused fourth combination stores a relative raw byte
// position and a single-byte name length. Wide positions use the ordinary
// translated-string fallback if the parser changed the name.
const REMAPPED: u32 = WIDE | TRANSLATED;

// Learn only substitutions proven against the parser's validated Unicode
// name. Entries never change. Conflicting spellings (e.g. Unicode extras)
// keep the parser's complete string instead of guessing a code page.
struct ByteNames([Option<char>; 128]);

impl ByteNames {
    fn record(&mut self, raw: &[u8], expected: &str) -> bool {
        let mut chars = expected.chars();
        for (i, &byte) in raw.iter().enumerate() {
            // A common legacy prefix often precedes a long ASCII suffix.
            if byte.is_ascii() && i % 64 == 0 && raw[i..].is_ascii() {
                return raw[i..] == *chars.as_str().as_bytes();
            }
            let Some(ch) = chars.next() else { return false };
            if byte.is_ascii() {
                if char::from(byte) != ch {
                    return false;
                }
            } else if *self.0[(byte - 128) as usize].get_or_insert(ch) != ch {
                return false;
            }
        }
        chars.next().is_none()
    }

    fn decode(&self, raw: &[u8], out: &mut String) -> Result<(), String> {
        // Bulk-copy ASCII runs. High bytes always use the verified mapping,
        // even when two adjacent bytes happen to form a valid UTF-8 pair.
        for block in raw.chunks(64) {
            if block.is_ascii() {
                out.push_str(std::str::from_utf8(block).map_err(|_| INVALID)?);
                continue;
            }
            for &byte in block {
                out.push(if byte.is_ascii() {
                    char::from(byte)
                } else {
                    self.0[(byte - 128) as usize].ok_or(INVALID)?
                });
            }
        }
        Ok(())
    }
}

impl Row {
    fn new(slot: u32, len: usize, image: Image) -> Result<Self, String> {
        if slot > SLOT_MASK || !(1..=4096).contains(&len) {
            return Err(INVALID.into());
        }
        Ok(Self {
            key: slot | ((len as u32 - 1) << SLOT_BITS),
            offset: 0,
            image,
        })
    }

    fn slot(&self) -> usize {
        (self.key & SLOT_MASK) as usize
    }

    fn len(&self) -> usize {
        ((self.key >> SLOT_BITS) & LENGTH_MASK) as usize + 1
    }

    fn size(&self) -> u32 {
        match self.image {
            Image::Range(range) => range.size(),
            Image::Lookup(bytes) => bytes,
        }
    }

    // Offset from the central directory, never from the start of a large
    // payload. Preserve exact 64-bit positions for unusually wide directories.
    fn set_position(&mut self, at: u64, base: u64, wide: &mut Vec<u64>) {
        if let Some(relative) = at.checked_sub(base).and_then(|n| u32::try_from(n).ok()) {
            self.offset = relative;
        } else {
            self.key |= WIDE;
            self.offset = wide.len() as u32;
            wide.push(at);
        }
    }

    fn encoding(&self) -> u32 {
        self.key & (WIDE | TRANSLATED)
    }

    fn position(&self, index: &Index) -> Option<u64> {
        if self.encoding() == WIDE {
            index.wide.get(self.offset as usize).copied()
        } else {
            index.base.checked_add(u64::from(self.offset))
        }
    }

    fn translation<'a>(&self, index: &'a Index) -> Option<&'a str> {
        let start = self.offset as usize;
        index.translated.get(start..start + self.len())
    }
}

// Only immutable metadata can cross gallery visits. Never carry a query,
// result list or current page into a new session.
pub(super) struct Index {
    rows: Vec<Row>,
    base: u64,
    wide: Vec<u64>,
    translated: String,
    byte_names: ByteNames,
}

pub(super) struct Names {
    index: Arc<Index>,
    matches: Option<PhotoMatches>,
    visible: Vec<(usize, String)>,
}

impl Names {
    // The file and ZIP reader share a cursor. Finish the metadata scan before
    // reading raw names, and only consult in-memory ZIP metadata from here.
    pub(super) fn build<R: Read + Seek>(
        zip: &ZipArchive<R>,
        file: &mut (impl Read + Seek),
        photos: &[super::IndexedPhoto],
        headers: Vec<u64>,
        matches: Option<PhotoMatches>,
    ) -> Result<Option<Self>, String> {
        let base = zip.central_directory_start();
        let mut wide = Vec::new();
        let mut rows = Vec::with_capacity(photos.len());
        let mut window = Window::new(file);
        let mut translated = String::new();
        let mut byte_names = ByteNames([None; 128]);
        for (photo, at) in photos.iter().zip(headers) {
            let expected = zip.name_for_index(photo.index as usize).ok_or(INVALID)?;
            let image = photo
                .location
                .map_or(Image::Lookup(photo.bytes), Image::Range);
            let mut row = Row::new(photo.index, expected.len(), image)?;
            let header = window.bytes(at, FIXED_CENTRAL_HEADER as usize)?;
            if !header.starts_with(b"PK\x01\x02") {
                return Ok(None);
            }
            let raw_len = u16::from_le_bytes([header[28], header[29]]);
            let at = at.checked_add(FIXED_CENTRAL_HEADER).ok_or(INVALID)?;
            let relative = at.checked_sub(base).and_then(|n| u32::try_from(n).ok());
            let raw = if (1..=4096).contains(&raw_len) {
                window.bytes(at, raw_len as usize)?
            } else {
                &[]
            };
            if raw == expected.as_bytes() {
                row.set_position(at, base, &mut wide);
            } else if let Some(offset) = relative.filter(|_| byte_names.record(raw, expected)) {
                row = Row::new(photo.index, raw.len(), image)?;
                row.key |= REMAPPED;
                row.offset = offset;
            } else {
                if translated.len() + expected.len() > MAX_INDEX_PATH_BYTES {
                    return Ok(None);
                }
                row.key |= TRANSLATED;
                row.offset = translated.len() as u32;
                translated.push_str(expected);
            }
            rows.push(row);
        }
        Ok(Some(Self {
            index: Arc::new(Index {
                rows,
                base,
                wide,
                translated,
                byte_names,
            }),
            matches,
            visible: Vec::new(),
        }))
    }

    pub(super) fn reusable(&self) -> Option<Arc<Index>> {
        let bytes = self.index.rows.capacity() * std::mem::size_of::<Row>()
            + self.index.wide.capacity() * std::mem::size_of::<u64>()
            + self.index.translated.capacity()
            + std::mem::size_of::<ByteNames>();
        (bytes <= MAX_REOPEN_BYTES).then(|| Arc::clone(&self.index))
    }

    pub(super) fn reopen(index: &Arc<Index>) -> Self {
        Self {
            index: Arc::clone(index),
            matches: None,
            visible: Vec::new(),
        }
    }

    // Only native, fully validated pages reach this method. A visible
    // thumbnail can then go directly to its payload instead of alternating
    // between the central directory and image data on every read.
    pub(super) fn remember(&mut self, page: &PhotoPage) {
        self.visible = page
            .entries
            .iter()
            .map(|item| (item.zip_index, item.path.clone()))
            .collect();
    }

    pub(super) fn page(
        &mut self,
        file: &mut (impl Read + Seek),
        offset: usize,
        limit: usize,
        query: &str,
        folder: Option<&str>,
    ) -> Result<PhotoPage, String> {
        let index = self.index.as_ref();
        let mut window = Window::new(file);
        let page = indexed_page(
            index.rows.len(),
            &mut self.matches,
            offset,
            limit,
            query,
            folder,
            |i, path| {
                let row = &index.rows[i];
                if row.encoding() == TRANSLATED {
                    path.push_str(row.translation(index).ok_or(INVALID)?);
                } else {
                    let at = row.position(index).ok_or(INVALID)?;
                    let raw = window.bytes(at, row.len())?;
                    if row.encoding() == REMAPPED {
                        index.byte_names.decode(raw, path)?;
                    } else {
                        path.push_str(std::str::from_utf8(raw).map_err(|_| INVALID)?);
                    }
                }
                Ok((u64::from(row.size()), row.slot()))
            },
        )?;
        self.remember(&page);
        Ok(page)
    }

    pub(super) fn location(
        &self,
        file: &mut (impl Read + Seek),
        index: usize,
        path: &str,
    ) -> Option<PhotoRange> {
        let i = self
            .index
            .rows
            .binary_search_by_key(&index, Row::slot)
            .ok()?;
        let row = &self.index.rows[i];
        let Image::Range(location) = row.image else {
            return None;
        };
        if row.encoding() != REMAPPED && path.len() != row.len() {
            return None;
        }
        if row.encoding() == TRANSLATED {
            return (row.translation(&self.index)? == path).then_some(location);
        }
        if let Ok(i) = self.visible.binary_search_by_key(&index, |entry| entry.0) {
            return (self.visible[i].1 == path).then_some(location);
        }
        let mut raw = vec![0; row.len()];
        file.seek(SeekFrom::Start(row.position(&self.index)?))
            .ok()?;
        file.read_exact(&mut raw).ok()?;
        if row.encoding() == REMAPPED {
            let mut decoded = String::new();
            self.index.byte_names.decode(&raw, &mut decoded).ok()?;
            return (decoded == path).then_some(location);
        }
        (raw == path.as_bytes()).then_some(location)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_byte_names_never_overwrite_a_verified_spelling() {
        let mut names = ByteNames([None; 128]);
        let raw = b"caf\x82.jpg";
        assert!(names.record(raw, "café.jpg"));
        for other in ["cafè.jpg", "café.jpeg", "Café.jpg", "café.jp"] {
            assert!(!names.record(raw, other));
        }
        let mut decoded = String::new();
        names.decode(raw, &mut decoded).unwrap();
        assert_eq!(decoded, "café.jpg");
        assert!(names.decode(&[255], &mut decoded).is_err());
    }

    #[test]
    fn maximum_photo_count_fits_without_truncating_names_slots_or_large_offsets() {
        assert!(
            super::super::MAX_ZIP_ENTRIES * std::mem::size_of::<Row>() <= MAX_REOPEN_BYTES,
            "row size {}",
            std::mem::size_of::<Row>()
        );
        let mut index = Index {
            rows: Vec::new(),
            base: 6_u64 << 30,
            wide: Vec::new(),
            translated: String::new(),
            byte_names: ByteNames([None; 128]),
        };
        for (slot, len) in [(0, 1), (249_999, 4096)] {
            for delta in [0, u32::MAX as u64, 1_u64 << 32, 2_u64 << 32] {
                let mut row = Row::new(slot, len, Image::Lookup(0)).unwrap();
                let at = index.base + delta;
                row.set_position(at, index.base, &mut index.wide);
                assert_eq!((row.slot(), row.len(), row.size()), (slot as usize, len, 0));
                assert_eq!(row.position(&index), Some(at));
                assert_eq!(row.key & TRANSLATED, 0);
                assert_eq!(row.key & WIDE != 0, delta > u32::MAX as u64);
            }
        }
        for (slot, len) in [(0, 0), (1, 4097), (SLOT_MASK + 1, 1)] {
            assert!(Row::new(slot, len, Image::Lookup(1)).is_err());
        }
    }

    #[test]
    fn reopening_budget_counts_reserved_space_and_starts_without_filter_state() {
        let mut names = Names {
            index: Arc::new(Index {
                rows: Vec::with_capacity(1),
                base: 0,
                wide: Vec::new(),
                translated: String::with_capacity(MAX_REOPEN_BYTES),
                byte_names: ByteNames([None; 128]),
            }),
            matches: Some(PhotoMatches::new("family".into(), Some("private"))),
            visible: vec![(0, "private/photo.jpg".into())],
        };
        assert!(names.reusable().is_none());
        Arc::get_mut(&mut names.index).unwrap().translated = String::new();
        let next = Names::reopen(&names.reusable().unwrap());
        assert!(Arc::ptr_eq(&names.index, &next.index));
        assert!(next.matches.is_none());
        assert!(next.visible.is_empty());
    }
}
