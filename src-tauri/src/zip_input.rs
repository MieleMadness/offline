//! Seekable read-ahead for the immutable, verified source. A ZIP reader and
//! media range requests may take turns on a shared OS cursor under one lock.
//! Never infer the underlying position from the last read.
use std::io::{self, Read, Seek, SeekFrom};

pub(crate) struct ZipInput<R> {
    source: R,
    length: u64,
    position: u64,
    start: u64,
    bytes: Vec<u8>,
    used: usize,
}

impl<R> ZipInput<R> {
    pub(crate) fn new(source: R, length: u64) -> Self {
        Self {
            source,
            length,
            position: 0,
            start: 0,
            bytes: vec![0; 64 * 1024],
            used: 0,
        }
    }
}

impl<R> Seek for ZipInput<R> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.position = match from {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::Current(n) => self.position.checked_add_signed(n),
            SeekFrom::End(n) => self.length.checked_add_signed(n),
        }
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid ZIP seek"))?;
        Ok(self.position)
    }
}

impl<R: Read + Seek> Read for ZipInput<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() || self.position >= self.length {
            return Ok(0);
        }
        let end = self.start + self.used as u64;
        if self.position < self.start || self.position >= end {
            // Small distant reads are usually local headers separated by large
            // photo payloads. Grow the window only for nearby or sequential reads.
            let capacity = if self.position.abs_diff(end) <= 4096 || out.len() >= self.bytes.len() {
                self.bytes.len()
            } else {
                4096
            };
            let count = (self.length - self.position).min(capacity as u64) as usize;
            self.source.seek(SeekFrom::Start(self.position))?;
            self.used = 0;
            self.start = self.position;
            self.used = self.source.read(&mut self.bytes[..count])?;
            if self.used == 0 {
                return Ok(0);
            }
        }
        let offset = (self.position - self.start) as usize;
        let count = out.len().min(self.used - offset);
        out[..count].copy_from_slice(&self.bytes[offset..offset + count]);
        self.position += count as u64;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn absolute_refills_ignore_other_readers_and_seeks_preserve_the_window() {
        let bytes: Vec<u8> = (0..180_000).map(|i| (i % 251) as u8).collect();
        let mut input = ZipInput::new(Cursor::new(&bytes), bytes.len() as u64);
        let mut block = [0; 100];
        input.read_exact(&mut block).unwrap();
        let physical = input.source.position();
        for i in [400, 5000, 1, 62000] {
            input.seek(SeekFrom::Start(i)).unwrap();
            input.read_exact(&mut block).unwrap();
            assert_eq!(block, bytes[i as usize..i as usize + 100]);
            assert_eq!(input.source.position(), physical);
        }
        input.source.set_position(17);
        input.seek(SeekFrom::Start(65515)).unwrap();
        input.read_exact(&mut block).unwrap();
        assert_eq!(block, bytes[65515..65615]);
        input.seek(SeekFrom::End(-10)).unwrap();
        assert_eq!(input.read(&mut block).unwrap(), 10);
        assert_eq!(&block[..10], &bytes[bytes.len() - 10..]);
        assert!(input.seek(SeekFrom::End(-180001)).is_err());
        assert_eq!(input.read(&mut block).unwrap(), 0);
        input.seek(SeekFrom::Start(u64::MAX)).unwrap();
        assert!(input.seek(SeekFrom::Current(1)).is_err());
    }
}
