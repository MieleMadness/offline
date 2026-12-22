//! Source-bound names for directories that exceed the packed path budget.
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

struct Row {
    at: u64,
    len: u16,
    translated: bool,
    index: u32,
    size: u32,
    location: Option<PhotoRange>,
}

// Only immutable metadata can cross gallery visits. Never carry a query,
// result list or current page into a new session.
pub(super) struct Index {
    rows: Vec<Row>,
    translated: String,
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
        photos: Vec<super::IndexedPhoto>,
        headers: Vec<u64>,
        matches: Option<PhotoMatches>,
    ) -> Result<Option<Self>, String> {
        let mut rows = Vec::with_capacity(photos.len());
        let mut window = Window::new(file);
        let mut translated = String::new();
        for (photo, at) in photos.into_iter().zip(headers) {
            let expected = zip.name_for_index(photo.index as usize).ok_or(INVALID)?;
            let mut row = Row {
                at,
                len: expected.len() as u16,
                translated: false,
                index: photo.index,
                size: photo.bytes,
                location: photo.location,
            };
            let header = window.bytes(row.at, FIXED_CENTRAL_HEADER as usize)?;
            if !header.starts_with(b"PK\x01\x02") {
                return Ok(None);
            }
            let raw_len = u16::from_le_bytes([header[28], header[29]]);
            row.at = row.at.checked_add(FIXED_CENTRAL_HEADER).ok_or(INVALID)?;
            // Legacy encodings and Unicode extra fields can replace the raw name.
            // Keep the parser's exact spelling whenever the bytes differ.
            if raw_len != row.len || window.bytes(row.at, row.len as usize)? != expected.as_bytes()
            {
                if translated.len() + expected.len() > MAX_INDEX_PATH_BYTES {
                    return Ok(None);
                }
                row.translated = true;
                row.at = translated.len() as u64;
                translated.push_str(expected);
            }
            rows.push(row);
        }
        Ok(Some(Self {
            index: Arc::new(Index { rows, translated }),
            matches,
            visible: Vec::new(),
        }))
    }

    pub(super) fn reusable(&self) -> Option<Arc<Index>> {
        let bytes = self.index.rows.capacity() * std::mem::size_of::<Row>()
            + self.index.translated.capacity();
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
        let Index { rows, translated } = self.index.as_ref();
        let mut window = Window::new(file);
        let page = indexed_page(
            rows.len(),
            &mut self.matches,
            offset,
            limit,
            query,
            folder,
            |i, path| {
                let row = &rows[i];
                let len = row.len as usize;
                let name = if row.translated {
                    &translated[row.at as usize..row.at as usize + len]
                } else {
                    std::str::from_utf8(window.bytes(row.at, len)?).map_err(|_| INVALID)?
                };
                path.push_str(name);
                Ok((u64::from(row.size), row.index as usize))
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
        let row = &self.index.rows[self
            .index
            .rows
            .binary_search_by_key(&index, |r| r.index as usize)
            .ok()?];
        let location = row.location?;
        if path.len() != row.len as usize {
            return None;
        }
        if row.translated {
            return (self
                .index
                .translated
                .get(row.at as usize..row.at as usize + path.len())?
                == path)
                .then_some(location);
        }
        if let Ok(i) = self.visible.binary_search_by_key(&index, |entry| entry.0) {
            return (self.visible[i].1 == path).then_some(location);
        }
        let mut raw = vec![0; path.len()];
        file.seek(SeekFrom::Start(row.at)).ok()?;
        file.read_exact(&mut raw).ok()?;
        (raw == path.as_bytes()).then_some(location)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_budget_counts_reserved_space_and_starts_without_filter_state() {
        let mut names = Names {
            index: Arc::new(Index {
                rows: Vec::with_capacity(1),
                translated: String::with_capacity(MAX_REOPEN_BYTES),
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
