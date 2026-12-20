//! Private range reader for large videos. No filenames, source tokens, ports,
//! extracted copies or filesystem URLs are exposed to the media element.
use super::{
    safe_zip_member, supported_brand, valid_container, video_kind, MediaSources, MAX_ZIP_ENTRIES,
    VIDEO_LIMIT,
};
use crate::faces::VerifiedSource;
use flate2::{read::DeflateDecoder, Crc};
use std::{
    io::{self, Read, Seek},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
};
use tauri::http::{Request, Response};
use zip::{CompressionMethod, ZipArchive};

pub(in crate::media) const MAX_VIDEO_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const CHUNK: u64 = 1024 * 1024;
const BLOCK: usize = 64 * 1024;
const INVALID: &str = "The video is damaged or has an unsupported container.";
const CLOSED: &str = "The video connection has closed.";

#[derive(Clone, Copy)]
pub(in crate::media) struct Member {
    base: u64,
    length: u64,
    compressed: u64,
    deflated: bool,
    crc: u32,
    kind: &'static str,
}

// Source-local descriptors only. No video payloads are cached. The gallery
// falls back to the ordinary ZIP reader for unsupported or additional MOVs.
#[derive(Default)]
pub(in crate::media) struct Movies {
    entries: std::collections::HashMap<String, (usize, Member)>,
    incomplete: bool,
}

impl Movies {
    pub(in crate::media) fn capture<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Self {
        let mut movies = Self::default();
        let mut total = 0;
        let mut remaining = crate::media::live_photo::MAX_MOVIES;
        for i in 0..zip.len() {
            let Some(name) = zip.name_for_index(i) else {
                continue;
            };
            if !name
                .rsplit_once('.')
                .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("mov"))
            {
                continue;
            }
            if !safe_zip_member(name) {
                continue;
            }
            // Match exactly the same bounded prefix as the ZIP probe.
            if remaining == 0 {
                break;
            }
            if total + name.len() > crate::media::live_photo::MAX_MOVIE_NAMES {
                movies.incomplete = true;
                break;
            }
            remaining -= 1;
            let name = name.to_owned();
            if let Ok(info) = describe(zip, &name, Some(i)) {
                total += name.len();
                movies.entries.insert(name, (i, info));
            } else {
                movies.incomplete = true;
            }
        }
        movies
    }

    // A partial index could miss a competing identifier. Defer to the ZIP
    // reader unless every in-scope MOV was captured, and preserve its probe order.
    pub(in crate::media) fn ordered(&self) -> Option<Vec<(&str, Member)>> {
        if self.incomplete {
            return None;
        }
        let mut rows: Vec<_> = self.entries.iter().collect();
        rows.sort_unstable_by_key(|(_, (i, _))| *i);
        Some(
            rows.into_iter()
                .map(|(name, (_, member))| (name.as_str(), *member))
                .collect(),
        )
    }

    pub(in crate::media) fn get(&self, path: &str, index: Option<usize>) -> Option<Member> {
        let (i, info) = self.entries.get(path)?;
        index.is_none_or(|index| index == *i).then_some(*info)
    }
}

impl Member {
    pub(in crate::media) fn probe_id(
        self,
        file: &mut (impl Read + Seek),
        budget: &mut usize,
        inflation: &mut u64,
    ) -> Option<uuid::Uuid> {
        use crate::media::live_photo::{probe, probe_compressed};
        file.seek(io::SeekFrom::Start(self.base)).ok()?;
        let input = file.take(self.compressed);
        if self.deflated {
            probe_compressed(DeflateDecoder::new(input), self.length, budget, inflation)
        } else {
            probe(input, self.length, budget, |reader, n| {
                let left = reader.limit().checked_sub(n)?;
                reader
                    .get_mut()
                    .seek(io::SeekFrom::Current(n as i64))
                    .ok()?;
                reader.set_limit(left);
                Some(())
            })
        }
    }

    pub(super) fn small(self, file: &mut (impl Read + Seek)) -> Result<Vec<u8>, String> {
        if self.length > VIDEO_LIMIT || self.compressed > VIDEO_LIMIT + CHUNK {
            return Err("Video exceeds the 64 MiB playback limit.".into());
        }
        file.seek(io::SeekFrom::Start(self.base))
            .map_err(|_| INVALID)?;
        let mut input = file.take(self.compressed);
        let mut bytes = Vec::with_capacity(self.length as usize + 1);
        if self.deflated {
            let mut decoder = DeflateDecoder::new(&mut input);
            decoder
                .by_ref()
                .take(self.length + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| INVALID)?;
            if decoder.total_in() != self.compressed {
                return Err(INVALID.into());
            }
        } else {
            input.read_to_end(&mut bytes).map_err(|_| INVALID)?;
        }
        let mut crc = Crc::new();
        crc.update(&bytes);
        if bytes.len() as u64 != self.length
            || crc.sum() != self.crc
            || !valid_container(self.kind, &bytes)
        {
            return Err(INVALID.into());
        }
        Ok(bytes)
    }
}

fn describe<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    path: &str,
    index: Option<usize>,
) -> Result<Member, String> {
    if zip.len() > MAX_ZIP_ENTRIES || !safe_zip_member(path) {
        return Err("Invalid video reference.".into());
    }
    let kind = video_kind(path).ok_or("This video format cannot be previewed.")?;
    let at = zip
        .index_for_name(path)
        .ok_or("This video is missing from the connected ZIP.")?;
    if index.is_some_and(|i| i != at) {
        return Err("Video no longer matches this ZIP.".into());
    }
    let end = zip.central_directory_start();
    let file = zip
        .by_index(at)
        .map_err(|_| "Cannot open this video in the ZIP.")?;
    if file.name() != path || !file.is_file() || file.enclosed_name().is_none() || file.encrypted()
    {
        return Err("Invalid video member.".into());
    }
    let length = file.size();
    let compressed = file.compressed_size();
    if length > MAX_VIDEO_BYTES {
        return Err("This video is larger than the 4 GiB streaming limit.".into());
    }
    let deflated = match file.compression() {
        CompressionMethod::Stored => false,
        CompressionMethod::Deflated => true,
        _ => return Err("This ZIP compression method is unsupported.".into()),
    };
    let base = file.data_start();
    if length < 16
        || compressed == 0
        || compressed > length + 8 * CHUNK
        || (!deflated && length != compressed)
        || base.checked_add(compressed).is_none_or(|n| n > end)
    {
        return Err(INVALID.into());
    }
    Ok(Member {
        base,
        length,
        compressed,
        deflated,
        crc: file.crc32(),
        kind,
    })
}

// No independent file handle survives a profile change. Each compressed read
// rechecks the same source and never crosses this member's compressed extent.
#[derive(Clone)]
struct Slice {
    source: Weak<VerifiedSource>,
    active: Arc<AtomicBool>,
    member: Member,
    pos: u64,
}

impl Slice {
    fn check(&self) -> io::Result<()> {
        if !self.active.load(Ordering::Acquire) {
            return Err(io::Error::other(CLOSED));
        }
        self.source
            .upgrade()
            .ok_or_else(|| io::Error::other(CLOSED))?
            .check()
            .map_err(io::Error::other)
    }
}

impl Read for Slice {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.check()?;
        let n = buf
            .len()
            .min(BLOCK)
            .min((self.member.compressed - self.pos) as usize);
        if n == 0 {
            return Ok(0);
        }
        let source = self
            .source
            .upgrade()
            .ok_or_else(|| io::Error::other(CLOSED))?;
        let got = source.read_video_at(self.member.base + self.pos, &mut buf[..n])?;
        if got == 0 {
            return Err(io::Error::other(INVALID));
        }
        self.pos += got as u64;
        Ok(got)
    }
}

// Stored members seek directly. For DEFLATE, keep one forward decoder and
// replay only when Windows seeks behind it. Keep one recent range for retries.
struct Reader {
    slice: Slice,
    decoder: Option<DeflateDecoder<Slice>>,
    position: u64,
    crc: Crc,
    validated: bool,
    last: Option<(u64, Vec<u8>)>,
}

impl Reader {
    fn new(slice: Slice) -> Self {
        let decoder = slice
            .member
            .deflated
            .then(|| DeflateDecoder::new(slice.clone()));
        Self {
            slice,
            decoder,
            position: 0,
            crc: Crc::new(),
            validated: false,
            last: None,
        }
    }

    fn at(&mut self, start: u64, out: &mut [u8]) -> io::Result<()> {
        self.slice.check()?;
        let member = self.slice.member;
        let end = start
            .checked_add(out.len() as u64)
            .filter(|n| *n <= member.length)
            .ok_or_else(|| io::Error::other(INVALID))?;
        let Some(decoder) = &mut self.decoder else {
            self.slice.pos = start;
            self.slice.read_exact(out)?;
            // Direct seeks skip bytes, so check CRC only when we have read
            // the full contiguous payload. Never scan a movie just to seek.
            if start == 0 {
                self.position = 0;
                self.crc.reset();
            }
            if self.position == start {
                self.crc.update(out);
                self.position = end;
                if end == member.length && self.crc.sum() != member.crc {
                    return Err(io::Error::other(INVALID));
                }
            }
            return Ok(());
        };
        if start < self.position {
            decoder.reset(self.slice.clone());
            self.position = 0;
            self.crc.reset();
        }
        let mut scratch = [0; BLOCK];
        while self.position < end {
            self.slice.check()?;
            let buf = if self.position < start {
                &mut scratch[..((start - self.position) as usize).min(BLOCK)]
            } else {
                let offset = (self.position - start) as usize;
                &mut out[offset..(offset + BLOCK).min((end - start) as usize)]
            };
            decoder.read_exact(buf)?;
            self.crc.update(buf);
            self.position += buf.len() as u64;
        }
        if end == member.length && (decoder.read(&mut [0])? != 0 || self.crc.sum() != member.crc) {
            return Err(io::Error::other(INVALID));
        }
        Ok(())
    }

    // Locate the first movie and media boxes without loading their payloads.
    // Fragmented files can contain many more boxes beyond these.
    fn validate(&mut self) -> io::Result<()> {
        let m = self.slice.member;
        if m.kind == "webm" {
            let mut bytes = vec![0; m.length.min(4096) as usize];
            self.at(0, &mut bytes)?;
            return valid_container("webm", &bytes)
                .then_some(())
                .ok_or_else(|| io::Error::other(INVALID));
        }
        let (mut start, mut movie, mut data) = (0, false, false);
        for _ in 0..65_536 {
            let mut header = [0u8; 16];
            self.at(start, &mut header[..8])?;
            let tag: [u8; 4] = header[4..8].try_into().unwrap();
            let count = u32::from_be_bytes(header[..4].try_into().unwrap());
            let (size, minimum) = match count {
                0 => (m.length - start, 8),
                1 => {
                    self.at(start + 8, &mut header[8..])?;
                    (u64::from_be_bytes(header[8..].try_into().unwrap()), 16)
                }
                n => (u64::from(n), 8),
            };
            if size < minimum || size > m.length - start {
                break;
            }
            if start == 0 {
                if &tag != b"ftyp" || size < minimum + 8 {
                    break;
                }
                let mut brand = [0; 4];
                self.at(minimum, &mut brand)?;
                if !supported_brand(&brand) {
                    break;
                }
            }
            movie |= &tag == b"moov" && size > minimum;
            data |= &tag == b"mdat" && size > minimum;
            if movie && data {
                return Ok(());
            }
            start += size;
            if start == m.length {
                break;
            }
        }
        Err(io::Error::other(INVALID))
    }

    fn chunk(&mut self, start: u64, len: usize) -> io::Result<Vec<u8>> {
        self.slice.check()?;
        if !self.validated {
            self.validate()?;
            self.validated = true;
        }
        // A seek may straddle the cached range and the next block. Copy its
        // prefix so the forward decoder does not replay the entire movie.
        let mut bytes = vec![0; len];
        let mut copied = 0;
        if let Some((offset, data)) = &self.last {
            if let Some(tail) = start
                .checked_sub(*offset)
                .and_then(|pos| data.get(pos as usize..))
            {
                copied = tail.len().min(len);
                bytes[..copied].copy_from_slice(&tail[..copied]);
                if copied == len {
                    return Ok(bytes);
                }
            }
        }
        self.at(start + copied as u64, &mut bytes[copied..])?;
        self.slice.check()?;
        if self.decoder.is_some() {
            self.last = Some((start, bytes.clone()));
        }
        Ok(bytes)
    }
}

pub(crate) struct VideoStream {
    pub(crate) id: String,
    active: Arc<AtomicBool>,
    member: Member,
    reader: Mutex<Reader>,
}

impl VideoStream {
    fn new(source: &Arc<VerifiedSource>, member: Member) -> Self {
        let active = Arc::new(AtomicBool::new(true));
        let slice = Slice {
            source: Arc::downgrade(source),
            active: active.clone(),
            member,
            pos: 0,
        };
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            active,
            member,
            reader: Mutex::new(Reader::new(slice)),
        }
    }
    fn revoke(&self) {
        self.active.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn open_video_stream(
    sources: tauri::State<'_, MediaSources>,
    token: String,
    member: String,
    index: Option<usize>,
    gallery: tauri::State<'_, crate::media::PhotoGalleryState>,
) -> Result<Option<String>, String> {
    let source = sources.source(&token)?;
    let info = match gallery.movie(&token, &member, index) {
        Some(info) => {
            source.check()?;
            info
        }
        None => {
            source
                .read_directory(move |zip| describe(zip, &member, index))
                .await?
        }
    };
    // Inline attachments do not carry sizes. Preserve the original small clip
    // path, with its exact byte count, full structure and ZIP integrity checks.
    if info.length <= VIDEO_LIMIT {
        return Ok(None);
    }
    install(&source, info).map(Some)
}

fn install(source: &Arc<VerifiedSource>, info: Member) -> Result<String, String> {
    let stream = Arc::new(VideoStream::new(source, info));
    let mut slot = source.video.lock().map_err(|_| CLOSED)?;
    source.check()?;
    if let Some(old) = slot.replace(stream.clone()) {
        old.revoke();
    }
    Ok(stream.id.clone())
}

#[tauri::command]
pub fn close_video_stream(sources: tauri::State<'_, MediaSources>, token: String, id: String) {
    release(&sources, &token, &id);
}

fn release(sources: &MediaSources, token: &str, id: &str) {
    if let Ok(source) = sources.source(token) {
        if let Ok(mut slot) = source.video.lock() {
            if slot.as_ref().is_some_and(|s| s.id == id) {
                if let Some(stream) = slot.take() {
                    stream.revoke();
                }
            }
        }
    }
}

// This endpoint serves exactly one range per request. Clamp open-ended
// requests too, so a browser cannot ask Tauri to materialize the whole file.
fn range(value: Option<&str>, length: u64) -> Option<(u64, usize)> {
    if length == 0 {
        return None;
    }
    let (a, b) = value
        .unwrap_or("bytes=0-")
        .strip_prefix("bytes=")?
        .split_once('-')?;
    let number = |s: &str| {
        if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) {
            s.parse::<u64>().ok()
        } else {
            None
        }
    };
    let (start, end) = if a.is_empty() {
        (length.saturating_sub(number(b)?), length - 1)
    } else {
        (
            number(a)?,
            if b.is_empty() {
                length - 1
            } else {
                number(b)?.min(length - 1)
            },
        )
    };
    if start > end {
        return None;
    }
    Some((start, (end - start + 1).min(CHUNK) as usize))
}

pub(crate) fn serve(
    sources: &MediaSources,
    main: bool,
    request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let base = Response::builder()
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    let id = request.uri().path().strip_prefix('/').unwrap_or_default();
    let stream = if main && id.len() == 36 && request.uri().query().is_none() {
        sources.video_stream(id)
    } else {
        None
    };
    let Some(stream) = stream.filter(|s| s.active.load(Ordering::Acquire)) else {
        return base.status(404).body(vec![]).unwrap();
    };
    let length = stream.member.length;
    let content = base.header("Accept-Ranges", "bytes").header(
        "Content-Type",
        if stream.member.kind == "webm" {
            "video/webm"
        } else {
            "video/mp4"
        },
    );
    if request.method() == "HEAD" {
        return content
            .status(200)
            .header("Content-Length", length)
            .body(vec![])
            .unwrap();
    }
    if request.method() != "GET" {
        return content.status(405).body(vec![]).unwrap();
    }
    let headers = request.headers();
    let requested = headers.get("Range").map(|v| v.to_str().unwrap_or(""));
    let Some((start, count)) =
        range(requested, length).filter(|_| headers.get_all("Range").iter().count() <= 1)
    else {
        return content
            .status(416)
            .header("Content-Range", format!("bytes */{length}"))
            .body(vec![])
            .unwrap();
    };
    let bytes = stream
        .reader
        .lock()
        .ok()
        .and_then(|mut reader| match reader.chunk(start, count) {
            Ok(bytes) => Some(bytes),
            Err(_) => {
                stream.revoke();
                None
            }
        });
    let Some(bytes) = bytes
        .filter(|_| stream.active.load(Ordering::Acquire) && sources.video_stream(id).is_some())
    else {
        return content.status(410).body(vec![]).unwrap();
    };
    content
        .status(206)
        .header(
            "Content-Range",
            format!("bytes {start}-{}/{length}", start + count as u64 - 1),
        )
        .header("Content-Length", count)
        .body(bytes)
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::{remove_file, File},
        io::{Cursor, Write},
    };
    use zip::{write::SimpleFileOptions, ZipWriter};

    fn fixture(
        method: CompressionMethod,
        bytes: &[u8],
        test: impl FnOnce(&MediaSources, &str, Member),
    ) {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "movies/a.mp4",
            SimpleFileOptions::default().compression_method(method),
        )
        .unwrap();
        zip.write_all(bytes).unwrap();
        zip.start_file("private.txt", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"unrelated data").unwrap();
        let payload = zip.finish().unwrap().into_inner();
        let mut directory = ZipArchive::new(Cursor::new(&payload)).unwrap();
        for (name, index) in [
            ("movies/a.mp4", 1),
            ("../movies/a.mp4", 0),
            ("private.txt", 1),
            ("https://example.com/a.mp4", 0),
        ] {
            assert!(describe(&mut directory, name, Some(index)).is_err());
        }
        let info = describe(&mut directory, "movies/a.mp4", Some(0)).unwrap();
        let path = std::env::temp_dir().join(format!("offline-video-{}.zip", uuid::Uuid::new_v4()));
        File::create_new(&path)
            .unwrap()
            .write_all(&payload)
            .unwrap();
        let sources = MediaSources::default();
        let id = sources
            .register(File::open(&path).unwrap(), sources.generation())
            .unwrap();
        test(&sources, &id, info);
        sources.reset();
        assert_eq!(std::fs::read(&path).unwrap(), payload);
        remove_file(path).unwrap();
    }

    fn movie() -> Vec<u8> {
        let mut bytes = b"\0\0\0\x10ftypisom....\0\0\0\x09moovx\0\0\0\0mdat".to_vec();
        bytes.resize(CHUNK as usize * 2 + 24, 0x43);
        bytes.extend_from_slice(b"THE END");
        bytes
    }

    fn request(id: &str, range: &str) -> Request<Vec<u8>> {
        Request::get(format!("http://offlinevideo.localhost/{id}"))
            .header("Range", range)
            .body(vec![])
            .unwrap()
    }

    #[test]
    fn gallery_mov_ranges_require_exact_identity_size_container_and_crc() {
        for method in [CompressionMethod::Stored, CompressionMethod::Deflated] {
            let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
            let options = SimpleFileOptions::default().compression_method(method);
            let clip = movie();
            writer.start_file("a.MoV", options).unwrap();
            writer.write_all(&clip).unwrap();
            writer.start_file("b.mov", options).unwrap();
            writer.write_all(&[0; 32]).unwrap();
            let mut zip = ZipArchive::new(writer.finish().unwrap()).unwrap();
            let movies = Movies::capture(&mut zip);
            let member = movies.get("a.MoV", Some(0)).unwrap();
            assert!(movies.get("a.MoV", Some(1)).is_none());
            assert!(movies.get("a.mov", None).is_none());
            let mut file = zip.into_inner();
            assert_eq!(member.small(&mut file).unwrap(), clip);
            assert!(movies.get("b.mov", None).unwrap().small(&mut file).is_err());
            assert!(Member {
                crc: member.crc ^ 1,
                ..member
            }
            .small(&mut file)
            .is_err());
            assert!(Member {
                length: VIDEO_LIMIT + 1,
                ..member
            }
            .small(&mut file)
            .is_err());
            file.get_mut().truncate(member.base as usize + 12);
            assert!(member.small(&mut file).is_err());
        }
    }

    #[test]
    fn range_requests_are_bounded_even_for_open_ended_or_overflow_values() {
        let size = MAX_VIDEO_BYTES;
        assert_eq!(range(None, size), Some((0, CHUNK as usize)));
        assert_eq!(range(Some("bytes=16-"), size), Some((16, CHUNK as usize)));
        assert_eq!(range(Some("bytes=16-16"), size), Some((16, 1)));
        assert_eq!(
            range(Some("bytes=4294967295-18446744073709551615"), size),
            Some((size - 1, 1))
        );
        assert_eq!(range(Some("bytes=-4096"), size), Some((size - 4096, 4096)));
        for invalid in [
            "bytes=0-3,5-6",
            "bytes=2-1",
            "bytes=-0",
            "bytes=4294967296-",
            "bytes=-",
            "bytes=+1-2",
            "bytes=0-18446744073709551616",
            "items=0-10",
        ] {
            assert_eq!(range(Some(invalid), size), None, "{invalid}");
        }
    }

    #[test]
    fn serves_only_the_selected_member_and_revokes_replaced_closed_or_reset_streams() {
        let bytes = movie();
        for method in [CompressionMethod::Stored, CompressionMethod::Deflated] {
            fixture(method, &bytes, |sources, token, meta| {
                let source = sources.source(token).unwrap();
                let id = install(&source, meta).unwrap();
                let get = |id: &str, r: &str| serve(sources, true, request(id, r));
                assert_eq!(
                    serve(sources, false, request(&id, "bytes=0-")).status(),
                    404
                );
                assert_eq!(get(token, "bytes=0-").status(), 404);
                assert_eq!(get(&(id.clone() + "?x"), "bytes=0-").status(), 404);
                let head = serve(
                    sources,
                    true,
                    Request::head(format!("/{id}")).body(vec![]).unwrap(),
                );
                assert_eq!(head.status(), 200);
                assert_eq!(head.headers()["content-length"], bytes.len().to_string());
                assert!(head.body().is_empty());
                let first = get(&id, "bytes=0-");
                assert_eq!(first.status(), 206);
                assert_eq!(first.headers()["content-type"], "video/mp4");
                assert_eq!(first.headers()["cache-control"], "no-store");
                assert_eq!(
                    first.headers()["content-range"],
                    format!("bytes 0-1048575/{}", bytes.len())
                );
                assert_eq!(first.body(), &bytes[..CHUNK as usize]);
                assert_eq!(
                    get(&id, "bytes=1048573-1048579").body(),
                    &bytes[1048573..1048580]
                );
                assert_eq!(get(&id, "bytes=-7").body(), b"THE END");
                assert_eq!(get(&id, "bytes=4-7").body(), b"ftyp");
                assert_eq!(get(&id, "bytes=5-6").body(), b"ty");
                assert_eq!(get(&id, "bytes=999999999-").status(), 416);
                let previous = sources.video_stream(&id).unwrap();
                let next = install(&source, meta).unwrap();
                assert!(previous.reader.lock().unwrap().chunk(0, 1).is_err());
                assert_eq!(get(&id, "bytes=0-").status(), 404);
                release(sources, token, &id);
                assert_eq!(get(&next, "bytes=0-2").status(), 206);
                release(sources, token, &next);
                assert_eq!(get(&next, "bytes=0-").status(), 404);
                let last = install(&source, meta).unwrap();
                let in_flight = sources.video_stream(&last).unwrap();
                sources.reset();
                assert!(in_flight.reader.lock().unwrap().chunk(0, 1).is_err());
                assert_eq!(get(&last, "bytes=0-").status(), 404);
            });
        }
    }

    #[test]
    fn rejects_bad_containers_and_zip_integrity_failures() {
        for method in [CompressionMethod::Stored, CompressionMethod::Deflated] {
            fixture(
                method,
                b"this is a broken video header",
                |sources, token, info| {
                    let id = install(&sources.source(token).unwrap(), info).unwrap();
                    let resp = serve(sources, true, request(&id, "bytes=0-"));
                    assert_eq!(resp.status(), 410);
                    assert!(resp.body().is_empty());
                },
            );
            let bytes = b"\0\0\0\x10ftyp3gp6....\0\0\0\x09mdatx\0\0\0\x09moovx";
            fixture(method, bytes, |sources, token, mut info| {
                let source = sources.source(token).unwrap();
                let id = install(&source, info).unwrap();
                assert_eq!(serve(sources, true, request(&id, "bytes=0-")).body(), bytes);
                info.crc ^= 1;
                let changed = install(&source, info).unwrap();
                assert_eq!(
                    serve(sources, true, request(&changed, "bytes=0-")).status(),
                    410
                );
            });
        }
    }
}
