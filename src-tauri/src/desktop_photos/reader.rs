//! Temporary read-ahead on the host's exclusively borrowed, verified ZIP handle.
//! No directory, image or extra handle survives the one scan or member read.
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
};
use zip::ZipArchive;

pub(crate) fn scan<'a>(
    file: &'a mut File,
    stopped: impl Fn() -> bool + 'a,
) -> Result<ZipArchive<impl Read + Seek + 'a>, String> {
    let reader = PhotoReader::new(file).map_err(|_| "Cannot locate the original ZIP position.")?;
    ZipArchive::new(ScanReader { reader, stopped })
        .map_err(|_| "The ZIP scan was stopped or the archive is unreadable.".into())
}

// The ZIP parser reads the central directory before visiting any member.
// Check during parsing too. Interrupted errors would invite automatic retries.
struct ScanReader<R, F> {
    reader: R,
    stopped: F,
}

impl<R: Read, F: Fn() -> bool> Read for ScanReader<R, F> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if (self.stopped)() {
            return Err(io::Error::other("Photo scan cancelled"));
        }
        self.reader.read(bytes)
    }
}

impl<R: Seek, F: Fn() -> bool> Seek for ScanReader<R, F> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        if (self.stopped)() {
            return Err(io::Error::other("Photo scan cancelled"));
        }
        self.reader.seek(to)
    }
}

#[cfg(feature = "native-ai-host")]
pub(crate) fn open(file: &mut File) -> Result<ZipArchive<impl Read + Seek + '_>, String> {
    let reader = PhotoReader::new(file).map_err(|_| "Cannot locate the original ZIP position.")?;
    ZipArchive::new(reader).map_err(|_| "The original ZIP is damaged or unsupported.".into())
}

// Parsing a central directory asks for the position and seeks back to that
// same position for every entry. A plain BufReader discards read-ahead on
// each absolute seek. Track the logical position while the source is locked.
struct PhotoReader<R> {
    input: BufReader<R>,
    position: u64,
}

impl<R: Read + Seek> PhotoReader<R> {
    fn new(mut reader: R) -> io::Result<Self> {
        let position = reader.stream_position()?;
        Ok(Self {
            input: BufReader::new(reader),
            position,
        })
    }
}

impl<R: Read> Read for PhotoReader<R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let count = self.input.read(bytes)?;
        self.position += count as u64;
        Ok(count)
    }
}

impl<R: Read + Seek> Seek for PhotoReader<R> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let forward = match to {
            SeekFrom::Start(offset) => offset.checked_sub(self.position),
            SeekFrom::Current(delta) => u64::try_from(delta).ok(),
            SeekFrom::End(_) => None,
        };
        if let Some(n) = forward.filter(|&n| n <= self.input.buffer().len() as u64) {
            self.input.consume(n as usize);
            self.position += n;
        } else {
            self.position = self.input.seek(to)?;
        }
        Ok(self.position)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn stops_during_central_directory_parsing() {
        use std::cell::Cell;
        use zip::write::SimpleFileOptions;
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for n in 0..200 {
            zip.start_file(format!("{n}.jpg"), SimpleFileOptions::default())
                .unwrap();
        }
        let cursor = zip.finish().unwrap();
        let calls = Cell::new(0);
        let reader = ScanReader {
            reader: PhotoReader::new(cursor).unwrap(),
            stopped: || {
                calls.set(calls.get() + 1);
                calls.get() >= 100
            },
        };
        assert!(ZipArchive::new(reader).is_err());
        assert!((100..120).contains(&calls.get()));
    }

    #[test]
    fn redundant_directory_seeks_preserve_read_ahead() {
        let mut reader = PhotoReader::new(Cursor::new([7; 256])).unwrap();
        reader.read_exact(&mut [0; 4]).unwrap();
        let buffered = reader.input.buffer().len();
        assert!(buffered >= 10);
        assert_eq!(reader.stream_position().unwrap(), 4);
        reader.seek(SeekFrom::Start(4)).unwrap();
        assert_eq!(reader.input.buffer().len(), buffered);
        reader.seek(SeekFrom::Start(14)).unwrap();
        assert_eq!(reader.input.buffer().len(), buffered - 10);
    }

    #[test]
    fn buffered_zip_seeks_match_an_unbuffered_cursor() {
        let bytes: Vec<_> = (0u8..=250).cycle().take(32_768).collect();
        let mut plain = Cursor::new(bytes.as_slice());
        plain.set_position(35);
        let mut reader = PhotoReader::new(plain.clone()).unwrap();
        for seek in [
            SeekFrom::Current(0),
            SeekFrom::Start(52),
            SeekFrom::Start(64),
            SeekFrom::Current(100),
            SeekFrom::Current(-44),
            SeekFrom::Start(29_999),
            SeekFrom::End(-4),
            SeekFrom::End(1),
            SeekFrom::Start(0),
        ] {
            assert_eq!(reader.seek(seek).unwrap(), plain.seek(seek).unwrap());
            let (mut a, mut b) = ([0; 17], [0; 17]);
            assert_eq!(reader.read(&mut a).unwrap(), plain.read(&mut b).unwrap());
            assert_eq!(a, b);
            assert_eq!(reader.stream_position().unwrap(), plain.position());
        }
        reader.rewind().unwrap();
        assert!(reader.seek(SeekFrom::Current(-1)).is_err());
    }
}
