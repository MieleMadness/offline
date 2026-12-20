//! Bounded metadata readers for Apple Live Photos. Identifiers stay native.
use std::{
    collections::HashMap,
    io::{Read, Seek, SeekFrom},
};
use uuid::Uuid;
use zip::ZipArchive;

fn num(b: &[u8], little: bool) -> Option<usize> {
    let mut n = 0u64;
    if b.len() > 8 {
        return None;
    }
    for i in 0..b.len() {
        n = n << 8 | u64::from(b[if little { b.len() - 1 - i } else { i }]);
    }
    n.try_into().ok()
}
fn take<'a>(s: &mut &'a [u8], n: usize) -> Option<&'a [u8]> {
    let (a, b) = s.split_at_checked(n)?;
    *s = b;
    Some(a)
}
fn read(s: &mut &[u8], n: usize) -> Option<usize> {
    num(take(s, n)?, false)
}

pub(super) fn atom<'a>(mut s: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    for _ in 0..4096 {
        let size = read(&mut s, 4)?;
        let tag = take(&mut s, 4)?;
        let n = match size {
            0 => s.len(),
            1 => read(&mut s, 8)?.checked_sub(16)?,
            _ => size.checked_sub(8)?,
        };
        let data = take(&mut s, n)?;
        if tag == name {
            return Some(data);
        }
    }
    None
}

// Resolve a single in-file Exif item. No external references, arbitrary scans
// of compressed pixels, or concatenation of untrusted extents.
fn heif_tiff(file: &[u8]) -> Option<&[u8]> {
    let meta = atom(file, b"meta")?.get(4..)?;
    let info = atom(meta, b"iinf")?;
    let mut entries = info.get(if info.first()? == &0 { 6 } else { 8 }..)?;
    let mut exif = None;
    for _ in 0..2048 {
        if entries.is_empty() {
            break;
        }
        let len = read(&mut entries, 4)?.checked_sub(4)?;
        let mut item = take(&mut entries, len)?;
        if take(&mut item, 4)? != b"infe" {
            continue;
        }
        let version = take(&mut item, 4)?[0];
        if !matches!(version, 2 | 3) {
            continue;
        }
        let id = read(&mut item, if version == 2 { 2 } else { 4 })?;
        if read(&mut item, 2)? == 0 && take(&mut item, 4)? == b"Exif" && exif.replace(id).is_some()
        {
            return None;
        }
    }
    let id = exif?;
    let mut locations = atom(meta, b"iloc")?;
    let version = take(&mut locations, 4)?[0];
    if version > 2 {
        return None;
    }
    let sizes = take(&mut locations, 2)?;
    let (off, len, base, idx) = (sizes[0] >> 4, sizes[0] & 15, sizes[1] >> 4, sizes[1] & 15);
    if [off, len, base, idx]
        .iter()
        .any(|n| !matches!(n, 0 | 4 | 8))
        || (version == 0 && idx != 0)
    {
        return None;
    }
    let width = if version == 2 { 4 } else { 2 };
    let count = read(&mut locations, width)?;
    for _ in 0..count.min(2048) {
        let key = read(&mut locations, width)?;
        let method = if version == 0 {
            0
        } else {
            read(&mut locations, 2)?
        };
        let reference = read(&mut locations, 2)?;
        let start = read(&mut locations, base as usize)?;
        let parts = read(&mut locations, 2)?;
        if key != id {
            take(&mut locations, parts * usize::from(idx + off + len))?;
            continue;
        }
        if parts != 1 || method != 0 || reference != 0 {
            return None;
        }
        take(&mut locations, idx as usize)?;
        let start = start.checked_add(read(&mut locations, off as usize)?)?;
        let size = read(&mut locations, len as usize)?;
        let mut exif = file.get(start..)?.get(..size)?;
        let skip = read(&mut exif, 4)?;
        return exif.get(skip..);
    }
    None
}

fn jpeg_tiff(file: &[u8]) -> Option<&[u8]> {
    let mut body = file.strip_prefix(b"\xff\xd8")?;
    for _ in 0..128 {
        let tag = take(&mut body, 2)?;
        if tag[0] != 255 || matches!(tag[1], 0xda | 0xd9) {
            return None;
        }
        let size = read(&mut body, 2)?.checked_sub(2)?;
        let segment = take(&mut body, size)?;
        if tag[1] == 0xe1 && segment.starts_with(b"Exif\0\0") {
            return segment.get(6..);
        }
    }
    None
}

fn identifier(value: &[u8]) -> Option<Uuid> {
    let raw = value.strip_suffix(&[0]).unwrap_or(value);
    if raw.len() != 36 {
        return None;
    }
    Uuid::try_parse_ascii(raw).ok().filter(|id| !id.is_nil())
}
struct Tiff<'a>(&'a [u8], bool);
impl<'a> Tiff<'a> {
    fn field(&self, offset: usize, key: usize, kind: usize) -> Option<&'a [u8]> {
        let mut dir = self.0.get(offset..)?;
        let count = num(take(&mut dir, 2)?, self.1)?;
        for _ in 0..count.min(512) {
            let row = take(&mut dir, 12)?;
            if num(&row[..2], self.1)? != key {
                continue;
            }
            if num(&row[2..4], self.1)? != kind {
                return None;
            }
            let len = num(&row[4..8], self.1)?;
            if kind == 3 {
                return (len == 1).then_some(&row[8..10]);
            }
            if kind == 4 {
                return (len == 1).then_some(&row[8..]);
            }
            if len <= 4 {
                return None;
            }
            return self.0.get(num(&row[8..], self.1)?..)?.get(..len);
        }
        None
    }
}

fn directories(bytes: &[u8]) -> Option<(Tiff<'_>, usize)> {
    let data = if bytes.starts_with(b"\xff\xd8") {
        jpeg_tiff(bytes)?
    } else {
        heif_tiff(bytes)?
    };
    let little = match data.get(..4)? {
        b"II*\0" => true,
        b"MM\0*" => false,
        _ => return None,
    };
    let tiff = Tiff(data, little);
    let dir = num(data.get(4..8)?, little)?;
    Some((tiff, dir))
}

pub(super) fn orientation(bytes: &[u8]) -> Option<u8> {
    let (tiff, dir) = directories(bytes)?;
    let value = num(tiff.field(dir, 0x112, 3)?, tiff.1)?;
    (1..=8).contains(&value).then_some(value as u8)
}

// IFD1 JPEG previews only. Offsets are relative to the TIFF header and
// cannot escape the APP1 or HEIF Exif payload.
pub(super) fn embedded_jpeg(bytes: &[u8]) -> Option<&[u8]> {
    let (tiff, dir) = directories(bytes)?;
    let mut table = tiff.0.get(dir..)?;
    let count = num(take(&mut table, 2)?, tiff.1)?;
    take(&mut table, count * 12)?;
    let preview = num(take(&mut table, 4)?, tiff.1)?;
    if preview == 0 {
        return None;
    }
    let offset = num(tiff.field(preview, 0x201, 4)?, tiff.1)?;
    let length = num(tiff.field(preview, 0x202, 4)?, tiff.1)?;
    if length > 512 * 1024 {
        return None;
    }
    let jpeg = tiff.0.get(offset..)?.get(..length)?;
    (jpeg.starts_with(b"\xff\xd8\xff") && jpeg.ends_with(b"\xff\xd9")).then_some(jpeg)
}

pub(super) fn photo_id(bytes: &[u8]) -> Option<Uuid> {
    let (tiff, dir) = directories(bytes)?;
    let little = tiff.1;
    let exif = num(tiff.field(dir, 0x8769, 4)?, little)?;
    let note = tiff.field(exif, 0x927c, 7)?;
    if !note.starts_with(b"Apple iOS\0") {
        return None;
    }
    let le = match note.get(12..14)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    identifier(Tiff(note, le).field(14, 17, 2)?)
}

fn metadata_id(meta: &[u8]) -> Option<Uuid> {
    let fields = if meta.starts_with(&[0; 4]) {
        meta.get(4..)?
    } else {
        meta
    };
    let mut keys = atom(fields, b"keys")?.get(4..)?;
    let count = read(&mut keys, 4)?;
    let mut index = None;
    for i in 1..=count.min(512) {
        let length = read(&mut keys, 4)?.checked_sub(4)?;
        if take(&mut keys, length)? == b"mdtacom.apple.quicktime.content.identifier"
            && index.replace(i).is_some()
        {
            return None;
        }
    }
    let entry = atom(atom(fields, b"ilst")?, &(index? as u32).to_be_bytes())?;
    let value = atom(entry, b"data")?;
    if value.get(..4)? != [0, 0, 0, 1] {
        return None;
    }
    identifier(value.get(8..)?)
}

pub(super) const MAX_MOVIES: usize = 16_384;
pub(super) const MAX_MOVIE_NAMES: usize = 2 * 1024 * 1024;
const MAX_MOVIE_METADATA: usize = 512 * 1024;
// Keep the top-level scan bounded, then skip track tables inside moov.
// All child sizes are relative to the enclosing box, including extended sizes.
fn header<R: Read>(file: &mut R, left: &mut u64, budget: &mut usize) -> Option<([u8; 4], u64)> {
    if *left < 8 {
        return None;
    }
    let mut bytes = [0; 8];
    *budget = budget.checked_sub(8)?;
    file.read_exact(&mut bytes).ok()?;
    let tag = bytes[4..].try_into().ok()?;
    let size = u32::from_be_bytes(bytes[..4].try_into().ok()?) as u64;
    let (size, offset) = match size {
        0 => (*left, 8),
        1 => {
            if *left < 16 {
                return None;
            }
            *budget = budget.checked_sub(8)?;
            file.read_exact(&mut bytes).ok()?;
            (u64::from_be_bytes(bytes), 16)
        }
        _ => (size, 8),
    };
    *left = left.checked_sub(size)?;
    Some((tag, size.checked_sub(offset)?))
}

pub(super) fn probe<R: Read>(
    mut file: R,
    length: u64,
    budget: &mut usize,
    skip: impl Fn(&mut R, u64) -> Option<()>,
) -> Option<Uuid> {
    let mut left = length;
    for _ in 0..64 {
        let (tag, n) = header(&mut file, &mut left, budget)?;
        if &tag == b"moov" {
            if n > MAX_MOVIE_METADATA as u64 {
                return None;
            }
            let mut remaining = n;
            let mut nested = None;
            let mut seen_udta = false;
            for _ in 0..4096 {
                if remaining == 0 {
                    return nested;
                }
                let (child, len) = header(&mut file, &mut remaining, budget)?;
                if &child == b"meta" || (&child == b"udta" && !seen_udta) {
                    *budget = budget.checked_sub(len as usize)?;
                    let mut payload = vec![0; len as usize];
                    file.read_exact(&mut payload).ok()?;
                    if &child == b"meta" {
                        return metadata_id(&payload);
                    }
                    seen_udta = true;
                    nested = atom(&payload, b"meta").and_then(metadata_id);
                } else {
                    skip(&mut file, len)?;
                }
            }
            return nested;
        }
        if left == 0 {
            return None;
        }
        skip(&mut file, n)?;
    }
    None
}

pub(super) fn probe_compressed(
    file: impl Read,
    length: u64,
    budget: &mut usize,
    inflation: &mut u64,
) -> Option<Uuid> {
    if *inflation < 8 {
        return None;
    }
    let cap = length.min(*inflation).min(8 * 1024 * 1024);
    let mut reader = file.take(cap);
    let result = probe(&mut reader, length, budget, |f, n| {
        if n > f.limit() {
            return None;
        }
        (std::io::copy(&mut f.take(n), &mut std::io::sink()).ok()? == n).then_some(())
    });
    *inflation -= cap - reader.limit();
    result
}

#[derive(Default)]
pub(crate) struct MotionIndex(Option<HashMap<Uuid, Option<Target>>>);

// Long paths must not multiply the cache size as the clip count grows.
enum Target {
    Path(String),
    Index(usize),
}
impl MotionIndex {
    pub(super) fn prepare_ranges(
        &mut self,
        movies: &super::library::stream::Movies,
        file: &mut (impl Read + Seek),
    ) {
        if self.0.is_some() {
            return;
        }
        let Some(entries) = movies.ordered() else {
            return;
        };
        let mut map = HashMap::new();
        let mut budget = 16 * 1024 * 1024;
        let mut inflation = 32 * 1024 * 1024;
        for (name, member) in entries {
            if budget < 8 {
                break;
            }
            if let Some(id) = member.probe_id(file, &mut budget, &mut inflation) {
                map.entry(id)
                    .and_modify(|path| *path = None)
                    .or_insert_with(|| Some(Target::Path(name.to_owned())));
            }
        }
        self.0 = Some(map);
    }

    // Outer None requires a ZIP lookup for an unprobed or index-only target.
    // An indexed miss (including an ambiguous ID) must never use the stem.
    pub(super) fn cached(&self, id: Uuid) -> Option<Option<String>> {
        match self.0.as_ref()?.get(&id) {
            Some(Some(Target::Path(name))) => Some(Some(name.clone())),
            Some(Some(Target::Index(_))) => None,
            _ => Some(None),
        }
    }

    pub(super) fn find<R: Read + Seek>(
        &mut self,
        zip: &mut ZipArchive<R>,
        id: Uuid,
    ) -> Option<String> {
        let map = self.0.get_or_insert_with(|| {
            let mut map = HashMap::new();
            let mut budget = 16 * 1024 * 1024;
            let mut inflation = 32 * 1024 * 1024u64;
            let mut clips = 0;
            let mut names = MAX_MOVIE_NAMES;
            for i in 0..zip.len() {
                let Some(path) = zip.name_for_index(i) else {
                    continue;
                };
                if !path
                    .rsplit_once('.')
                    .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("mov"))
                    || !super::safe_zip_member(path)
                {
                    continue;
                }
                clips += 1;
                if clips > MAX_MOVIES || budget < 8 {
                    break;
                }
                let Ok(entry) = zip.by_index_raw(i) else {
                    continue;
                };
                if !entry.is_file()
                    || entry.enclosed_name().is_none()
                    || !(1..=super::library::stream::MAX_VIDEO_BYTES).contains(&entry.size())
                {
                    continue;
                }
                let length = entry.size();
                let stored = entry.compression() == zip::CompressionMethod::Stored;
                drop(entry);
                let found = if stored {
                    zip.by_index_seek(i).ok().and_then(|file| {
                        probe(file, length, &mut budget, |f, n| {
                            f.seek(SeekFrom::Current(n as i64)).ok().map(|_| ())
                        })
                    })
                } else if inflation >= 8 {
                    // Stop at moov even for a large compressed movie. Charge only
                    // bytes actually inflated, including discarded media payloads.
                    zip.by_index(i).ok().and_then(|file| {
                        probe_compressed(file, length, &mut budget, &mut inflation)
                    })
                } else {
                    None
                };
                if let Some(id) = found {
                    map.entry(id)
                        .and_modify(|index| *index = None)
                        .or_insert_with(|| {
                            let path = zip.name_for_index(i)?;
                            Some(if path.len() <= names {
                                names -= path.len();
                                Target::Path(path.to_owned())
                            } else {
                                Target::Index(i)
                            })
                        });
                }
            }
            map
        });
        match map.get(&id)?.as_ref()? {
            Target::Path(name) => Some(name.clone()),
            Target::Index(i) => zip.name_for_index(*i).map(str::to_owned),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &[u8] = b"ab123456-7890-4123-8567-1234567890ab";
    fn boxed(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
        [&((data.len() + 8) as u32).to_be_bytes()[..], tag, data].concat()
    }
    fn movie() -> Vec<u8> {
        let key = boxed(b"mdta", b"com.apple.quicktime.content.identifier");
        let keys = boxed(b"keys", &[&[0, 0, 0, 0, 0, 0, 0, 1][..], &key].concat());
        let data = boxed(b"data", &[&[0, 0, 0, 1, 0, 0, 0, 0][..], ID].concat());
        let list = boxed(b"ilst", &boxed(&1u32.to_be_bytes(), &data));
        boxed(b"moov", &boxed(b"meta", &[keys, list].concat()))
    }
    fn tiff() -> Vec<u8> {
        let mut bytes = b"MM\0*\0\0\0\x08\0\x01\x87\x69\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0".to_vec();
        bytes.extend(b"\0\x01\x92\x7c\0\x07\0\0\0\x45\0\0\0\x2c\0\0\0\0");
        bytes.extend(b"Apple iOS\0\0\x01MM\0\x01\0\x11\0\x02\0\0\0\x25\0\0\0\x20\0\0\0\0");
        bytes.extend(ID);
        bytes.push(0);
        bytes
    }
    #[test]
    fn reads_only_valid_inline_orientation_values() {
        for value in 0..=9 {
            for little in [false, true] {
                let mut bytes = b"\xff\xd8\xff\xe1\0\x22Exif\0\0".to_vec();
                if little {
                    bytes.extend(b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0");
                    bytes.extend([value, 0]);
                } else {
                    bytes.extend(b"MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01");
                    bytes.extend([0, value]);
                }
                bytes.extend([0; 6]);
                assert_eq!(
                    orientation(&bytes),
                    (1..=8).contains(&value).then_some(value)
                );
                bytes.pop();
                assert_eq!(orientation(&bytes), None);
            }
        }
    }

    #[test]
    fn only_accepts_a_structured_apple_identifier() {
        let tiff = tiff();
        let mut jpg = b"\xff\xd8\xff\xe1".to_vec();
        jpg.extend(((tiff.len() + 8) as u16).to_be_bytes());
        jpg.extend(b"Exif\0\0");
        jpg.extend(&tiff);
        assert_eq!(photo_id(&jpg), identifier(ID));
        for n in 0..jpg.len() {
            assert_eq!(photo_id(&jpg[..n]), None);
        }
        jpg[56] = b'X';
        assert_eq!(photo_id(&jpg), None);
        let mut payload = vec![0; 4];
        payload.extend(&tiff);
        let entry = boxed(b"infe", b"\x02\0\0\0\0\x03\0\0Exif\0");
        let info = boxed(b"iinf", &[&[0, 0, 0, 0, 0, 1][..], &entry].concat());
        let mut loc = b"\0\0\0\0\x44\0\0\x01\0\x03\0\0\0\x01\0\0\0\x08".to_vec();
        loc.extend((payload.len() as u32).to_be_bytes());
        let meta = boxed(b"meta", &[vec![0; 4], info, boxed(b"iloc", &loc)].concat());
        let file = [boxed(b"mdat", &payload), meta].concat();
        assert_eq!(photo_id(&file), identifier(ID));
        for n in 0..file.len() {
            assert_eq!(photo_id(&file[..n]), None);
        }
    }
    #[test]
    fn range_lookup_matches_renamed_assets_only_with_complete_metadata() {
        use crate::media::library::stream::Movies;
        use std::io::{Cursor, Write};
        use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
        let clip = [boxed(b"ftyp", b"qt  ...."), boxed(b"mdat", ID), movie()].concat();
        let id = identifier(ID).unwrap();
        for method in [CompressionMethod::Stored, CompressionMethod::Deflated] {
            for duplicate in [false, true] {
                let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
                let options = SimpleFileOptions::default().compression_method(method);
                writer.start_file("renamed/2.MOV", options).unwrap();
                writer.write_all(&clip).unwrap();
                if duplicate {
                    writer.start_file("other.mov", options).unwrap();
                    writer.write_all(&clip).unwrap();
                }
                let mut zip = ZipArchive::new(writer.finish().unwrap()).unwrap();
                let movies = Movies::capture(&mut zip);
                let expected = MotionIndex::default().find(&mut zip, id);
                let mut file = zip.into_inner();
                let mut lookup = MotionIndex::default();
                lookup.prepare_ranges(&movies, &mut file);
                assert_eq!(lookup.cached(id), Some(expected));
                assert_eq!(lookup.cached(id).unwrap().is_none(), duplicate);
                assert_eq!(lookup.cached(Uuid::nil()), Some(None));
            }
        }
        let mut zip = crate::media::tests::fixture(&[("a.mov", &clip), ("broken.mov", b"x")]);
        let movies = Movies::capture(&mut zip);
        let mut lookup = MotionIndex::default();
        lookup.prepare_ranges(&movies, &mut zip.clone().into_inner());
        assert_eq!(lookup.cached(id), None);
        assert_eq!(lookup.find(&mut zip, id).as_deref(), Some("a.mov"));
    }

    #[test]
    fn late_matches_and_competing_ids_agree_across_both_readers() {
        use crate::media::library::stream::Movies;
        let clip = [boxed(b"ftyp", b"qt  ...."), movie()].concat();
        let other = [boxed(b"ftyp", b"qt  ...."), boxed(b"mdat", ID)].concat();
        let names: Vec<_> = (0..2049).map(|i| format!("archive/{i}.MoV")).collect();
        for duplicate in [false, true] {
            let files: Vec<_> = names
                .iter()
                .enumerate()
                .map(|(i, name)| {
                    let data = if i == 2048 || (i == 0 && duplicate) {
                        &clip
                    } else {
                        &other
                    };
                    (name.as_str(), data.as_slice())
                })
                .collect();
            let mut zip = crate::media::tests::fixture(&files);
            let expected = (!duplicate).then(|| names[2048].clone());
            let id = identifier(ID).unwrap();
            let movies = Movies::capture(&mut zip);
            assert_eq!(movies.ordered().unwrap().len(), 2049);
            assert_eq!(MotionIndex::default().find(&mut zip, id), expected);
            let mut ranged = MotionIndex::default();
            ranged.prepare_ranges(&movies, &mut zip.into_inner());
            assert_eq!(ranged.cached(id), Some(expected));
        }
    }

    #[test]
    fn long_target_names_resolve_by_index_after_the_string_budget() {
        use crate::media::library::stream::Movies;
        let mut clips = Vec::new();
        let mut names = Vec::new();
        let mut last = Uuid::nil();
        for i in 1..=540 {
            last = Uuid::from_u128(i);
            let mut bytes = movie();
            let start = bytes.len() - ID.len();
            bytes[start..].copy_from_slice(last.to_string().as_bytes());
            clips.push(bytes);
            names.push(format!("{}{i}.mov", "folder/".repeat(560)));
        }
        let files: Vec<_> = names
            .iter()
            .zip(&clips)
            .map(|(name, clip)| (name.as_str(), clip.as_slice()))
            .collect();
        let mut zip = crate::media::tests::fixture(&files);
        assert!(Movies::capture(&mut zip).ordered().is_none());
        let mut lookup = MotionIndex::default();
        assert_eq!(lookup.find(&mut zip, last).as_ref(), names.last());
        assert_eq!(lookup.cached(last), None);
        assert_eq!(
            lookup.cached(Uuid::from_u128(1)),
            Some(Some(names[0].clone()))
        );
        assert_eq!(lookup.find(&mut zip, last).as_ref(), names.last());
    }

    #[test]
    fn skip_track_payloads_within_parent_bounds_and_charge_inflation() {
        let meta = &movie()[8..];
        let track = boxed(b"trak", &[42; 32768]);
        for payload in [meta.to_vec(), boxed(b"udta", meta)] {
            let clip = boxed(b"moov", &[track.clone(), payload].concat());
            let mut budget = 512;
            let id = probe(&clip[..], clip.len() as u64, &mut budget, |f, n| {
                take(f, n as usize).map(|_| ())
            });
            assert_eq!(id, identifier(ID));
            assert!(budget > 256);
            let mut inflation = 1024;
            assert_eq!(
                probe_compressed(&clip[..], clip.len() as u64, &mut budget, &mut inflation),
                None
            );
            // The remaining skip cannot fit. Charge the headers only.
            assert_eq!(inflation, 1024 - 16);
            let mut inflation = clip.len() as u64;
            let mut budget = 512;
            assert_eq!(
                probe_compressed(&clip[..], clip.len() as u64, &mut budget, &mut inflation),
                identifier(ID)
            );
            // A successful compressed skip charges the whole discarded track.
            assert_eq!(inflation, 0);
        }
        let mut invalid = boxed(b"moov", &track);
        invalid.extend_from_slice(meta);
        invalid[8..12].copy_from_slice(&u32::MAX.to_be_bytes());
        let mut budget = 512;
        assert_eq!(
            probe(
                &invalid[..],
                invalid.len() as u64,
                &mut budget,
                |_, _| panic!("escaped parent")
            ),
            None
        );
    }

    #[test]
    fn resolves_renamed_movie_and_suppresses_duplicates() {
        let id = identifier(ID).unwrap();
        let clip = [boxed(b"ftyp", b"qt  ...."), boxed(b"mdat", ID), movie()].concat();
        let fake = boxed(b"mdat", ID);
        let mut zip = crate::media::tests::fixture(&[("x/1.mov", &fake), ("renamed/2.MOV", &clip)]);
        let mut index = MotionIndex::default();
        assert_eq!(index.find(&mut zip, id).as_deref(), Some("renamed/2.MOV"));
        assert_eq!(index.find(&mut zip, Uuid::nil()), None);
        let mut zip = crate::media::tests::fixture(&[("1.mov", &clip), ("2.mov", &clip)]);
        assert_eq!(MotionIndex::default().find(&mut zip, id), None);
        for n in 0..clip.len() {
            let mut budget = MAX_MOVIE_METADATA;
            assert!(probe(&clip[..n], n as u64, &mut budget, |f, n| take(
                f, n as usize
            )
            .map(|_| ()))
            .is_none());
        }
    }
    #[test]
    fn compressed_movie_uses_only_the_needed_prefix() {
        use std::io::{Cursor, Write};
        let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
        archive
            .start_file(
                "renamed.MOV",
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        archive.write_all(&movie()).unwrap();
        for _ in 0..129 {
            archive.write_all(&[0; 65536]).unwrap();
        }
        let mut zip = ZipArchive::new(archive.finish().unwrap()).unwrap();
        assert_eq!(
            MotionIndex::default()
                .find(&mut zip, identifier(ID).unwrap())
                .as_deref(),
            Some("renamed.MOV")
        );
    }

    #[test]
    fn preview_offsets_stay_inside_the_exif_segment() {
        let mut t = tiff();
        let start = t.len() as u32;
        t[22..26].copy_from_slice(&start.to_be_bytes());
        t.extend(b"\0\x02\x02\x01\0\x04\0\0\0\x01");
        t.extend((start + 30).to_be_bytes());
        t.extend(b"\x02\x02\0\x04\0\0\0\x01\0\0\0\x05\0\0\0\0");
        let tiny = b"\xff\xd8\xff\xff\xd9";
        t.extend(tiny);
        let mut image = b"\xff\xd8\xff\xe1".to_vec();
        image.extend(((t.len() + 8) as u16).to_be_bytes());
        image.extend(b"Exif\0\0");
        image.extend(t);
        assert_eq!(embedded_jpeg(&image), Some(tiny.as_slice()));
        image[5] -= 1;
        assert_eq!(embedded_jpeg(&image), None);
    }

    #[test]
    fn rejects_wrong_aspect_and_oversized_embedded_cards() {
        use crate::media::heic::usable_thumbnail;
        assert!(usable_thumbnail(384, 512, 6048, 8064));
        assert!(!usable_thumbnail(512, 384, 6048, 8064));
        assert!(!usable_thumbnail(768, 1024, 6048, 8064));
        assert!(!usable_thumbnail(0, 0, 6048, 8064));
    }
}
