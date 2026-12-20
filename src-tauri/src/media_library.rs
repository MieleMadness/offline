//! On-demand metadata and video bytes for the current verified ZIP only.
use super::{
    preview_extension, safe_zip_member, MediaSources, PhotoMember, image_limit, MAX_ZIP_ENTRIES,
};
use crate::social::media_reference;
use scraper::{Html, Selector};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    io::{Read, Seek},
};
use zip::ZipArchive;

#[path = "video_stream.rs"]
pub(crate) mod stream;

const VIDEO_LIMIT: u64 = 64 * 1024 * 1024;
const DOCUMENT_LIMIT: u64 = 4 * 1024 * 1024;
const METADATA_LIMIT: u64 = 32 * 1024 * 1024;
const MAX_DOCUMENTS: usize = 512;
const MAX_ALBUMS: usize = 512;
const MAX_LINKS: usize = 20_000;
const MAX_PATH_BYTES: usize = 4 * 1024 * 1024;

fn video_kind(path: &str) -> Option<&'static str> {
    match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "mp4" => Some("mp4"),
        "m4v" => Some("m4v"),
        "3gp" => Some("3gp"),
        "3gpp" => Some("3gpp"),
        "mov" => Some("mov"),
        "webm" => Some("webm"),
        _ => None,
    }
}

fn supported_brand(brand: &[u8]) -> bool {
    matches!(brand, b"isom" | b"iso2" | b"iso3" | b"iso4" | b"iso5" | b"iso6" | b"mp41" |
        b"mp42" | b"avc1" | b"M4V " | b"qt  " | b"dash" | b"MSNV" |
        b"3gp4" | b"3gp5" | b"3gp6" | b"3gp7" | b"3gp8" | b"3gp9" |
        b"XAVC" | b"CAEP" | b"M4VH" | b"M4VP")
}

// A container check before passing bytes to the browser decoder. Never choose
// the decoder from an exported MIME string or load a URL from a media record.
fn valid_container(kind: &str, bytes: &[u8]) -> bool {
    if kind == "webm" {
        let header = &bytes[..bytes.len().min(4096)];
        return header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
            && header.windows(7).any(|w| w == b"\x42\x82\x84webm")
            && header.windows(4).any(|w| w == [0x18, 0x53, 0x80, 0x67]);
    }
    let (mut rest, mut movie, mut data) = (bytes, false, false);
    for index in 0..65_536 {
        if rest.is_empty() {
            return movie && data;
        }
        if rest.len() < 8 {
            return false;
        }
        let tag = &rest[4..8];
        let (size, header) = match u32::from_be_bytes(rest[..4].try_into().unwrap()) {
            0 => (rest.len() as u64, 8),
            1 if rest.len() >= 16 => (u64::from_be_bytes(rest[8..16].try_into().unwrap()), 16),
            n => (u64::from(n), 8),
        };
        if size < header || size > rest.len() as u64 || (tag == b"ftyp" && size < header + 8) {
            return false;
        }
        // Extended-size file type boxes place the brand after the 64-bit length.
        if index == 0 && (tag != b"ftyp" || !supported_brand(&rest[header as usize..][..4])) {
            return false;
        }
        movie |= tag == b"moov" && size > header;
        data |= tag == b"mdat" && size > header;
        rest = &rest[size as usize..];
    }
    false
}

fn video<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    member: &str,
    index: Option<usize>,
) -> Result<Vec<u8>, String> {
    if zip.len() > MAX_ZIP_ENTRIES || !safe_zip_member(member) {
        return Err("Invalid video reference.".into());
    }
    let kind = video_kind(member).ok_or("This video format cannot be previewed.")?;
    let at = zip
        .index_for_name(member)
        .ok_or("This video is missing from the connected ZIP.")?;
    if index.is_some_and(|expected| expected != at) {
        return Err("Video no longer matches this ZIP.".into());
    }
    let mut file = zip
        .by_index(at)
        .map_err(|_| "Cannot open this video in the ZIP.")?;
    if file.name() != member || !file.is_file() || file.enclosed_name().is_none() {
        return Err("Invalid video member.".into());
    }
    let size = file.size();
    if size > VIDEO_LIMIT || file.compressed_size() > VIDEO_LIMIT + 1024 * 1024 {
        return Err("Video exceeds the 64 MiB playback limit.".into());
    }
    let mut bytes = Vec::with_capacity(size as usize + 1);
    file.by_ref()
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the video safely.")?;
    if bytes.len() as u64 != size || !valid_container(kind, &bytes) {
        return Err(
            "The file is damaged or its contents do not match a supported video format.".into(),
        );
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn read_archive_video(
    sources: tauri::State<'_, MediaSources>,
    token: String,
    member: String,
    index: Option<usize>,
    gallery: tauri::State<'_, super::PhotoGalleryState>,
) -> Result<tauri::ipc::Response, String> {
    let source = sources.source(&token)?;
    let bytes = match gallery.movie(&token, &member, index) {
        Some(info) => source.read(move |file| info.small(file)).await?,
        None => source.read_directory(move |zip| video(zip, &member, index)).await?,
    };
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Serialize)]
struct Album {
    title: String,
    source: String,
    items: Vec<PhotoMember>,
    unavailable: usize,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    albums: Vec<Album>,
    videos: Vec<PhotoMember>,
    skipped_documents: usize,
    limited: bool,
}

fn album_document(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let Some((stem, ext)) = lower.rsplit_once('.') else {
        return false;
    };
    matches!(ext, "json" | "html" | "htm")
        && stem.split('/').any(|segment| {
            let p = segment.rsplit_once('_')
                .filter(|(_, n)| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
                .map_or(segment, |(prefix, _)| prefix);
            matches!(
                p,
                "album" | "albums" | "photo_album" | "photo_albums" | "video_albums" | "your_albums" | "your_photo_albums"
            )
        })
}

fn item<R: Read + Seek>(zip: &mut ZipArchive<R>, path: &str) -> Option<PhotoMember> {
    if !safe_zip_member(path) {
        return None;
    }
    let (section, kind) = if let Some(ext) = video_kind(path) {
        ("videos", ext)
    } else {
        ("photos", preview_extension(path)?)
    };
    let zip_index = zip.index_for_name(path)?;
    let member = zip.by_index_raw(zip_index).ok()?;
    if !member.is_file() || member.enclosed_name().is_none() || member.name() != path {
        return None;
    }
    Some(PhotoMember {
        path: path.into(),
        section,
        bytes: member.size(),
        kind: kind.into(),
        zip_index,
    })
}

struct Budget {
    remaining: usize,
    paths: usize,
}

impl Budget {
    fn allow(&mut self, path: &str) -> bool {
        if self.remaining == 0 || path.len() > self.paths {
            return false;
        }
        self.remaining -= 1;
        self.paths -= path.len();
        true
    }
}

fn add_album<'a, R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    library: &mut Library,
    budget: &mut Budget,
    source: &str,
    title: &str,
    refs: impl Iterator<Item = Option<&'a str>>,
    html: bool,
) {
    let title = title.trim();
    if title.is_empty() {
        return;
    }
    if library.albums.len() >= MAX_ALBUMS {
        library.limited = true;
        return;
    }
    let mut album = Album {
        title: title.chars().take(180).collect(),
        source: source.into(),
        items: Vec::new(),
        unavailable: 0,
    };
    let mut seen = HashSet::new();
    for reference in refs {
        let path = reference
            .and_then(|uri| media_reference(source, uri, html || uri.trim().starts_with('.')));
        if !budget.allow(path.as_deref().unwrap_or("")) {
            library.limited = true;
            break;
        }
        let Some(path) = path else {
            album.unavailable += 1;
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        match item(zip, &path) {
            Some(row)
                if row.section == "photos" && row.bytes <= image_limit(&row.path)
                    || row.section == "videos" && row.bytes <= stream::MAX_VIDEO_BYTES =>
            {
                album.items.push(row)
            }
            _ => album.unavailable += 1,
        }
    }
    if !album.items.is_empty() || album.unavailable > 0 {
        library.albums.push(album);
    }
}

fn visible_album_node(node: scraper::ElementRef<'_>) -> bool {
    !node.ancestors().filter_map(scraper::ElementRef::wrap).any(|parent| {
        matches!(parent.value().name(), "template" | "object" | "script" | "noscript" | "iframe" | "nav" | "svg")
    })
}

fn collection(value: &Value) -> Option<&[Value]> {
    value.as_array().or_else(|| value.get("data")?.as_array()).map(Vec::as_slice)
}

fn parse_document<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    library: &mut Library,
    budget: &mut Budget,
    path: &str,
    bytes: &[u8],
) {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return;
    };
    if path.to_ascii_lowercase().ends_with(".json") {
        let Ok(value) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else {
            return;
        };
        let rows = value.as_array().map(Vec::as_slice).or_else(|| {
            ["albums_v2", "albums_v1", "albums", "photo_albums", "your_photo_albums"]
                .iter()
                .find_map(|key| collection(value.get(key)?))
        });
        for entry in rows.unwrap_or(std::slice::from_ref(&value)) {
            let row = entry.get("album").filter(|v| v.is_object()).unwrap_or(entry);
            let Some(title) = ["name", "title", "album_name"]
                .iter()
                .filter_map(|key| row.get(key)?.as_str())
                .find(|name| !name.trim().is_empty())
            else {
                continue;
            };
            let refs = ["photos", "videos", "media", "items", "photos_v2", "videos_v2"]
                .into_iter()
                .filter_map(|key| collection(row.get(key)?))
                .flatten()
                .map(|v| {
                    v.as_str().or_else(|| v.get("uri")?.as_str()).or_else(|| {
                        ["media", "photo", "video"].iter()
                            .find_map(|key| v.get(key)?.get("uri")?.as_str())
                    })
                });
            add_album(zip, library, budget, path, title, refs, false);
            if budget.remaining == 0 || library.albums.len() >= MAX_ALBUMS {
                break;
            }
        }
    } else {
        let dom = Html::parse_document(text);
        let headings = ["h1", "h2", "title"].map(|s| Selector::parse(s).unwrap());
        let media = Selector::parse("img[src], video[src], video > source[src]").unwrap();
        let Some(title) = headings.iter().find_map(|selector| {
            dom.select(selector)
                .filter(|node| visible_album_node(*node))
                .map(|node| node.text().collect::<String>())
                .find(|text| !text.trim().is_empty())
        }) else {
            return;
        };
        let refs = dom.select(&media)
            .filter(|node| visible_album_node(*node))
            .map(|node| node.attr("src"));
        add_album(zip, library, budget, path, &title, refs, true);
    }
}

fn catalog<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<Library, String> {
    if zip.len() > MAX_ZIP_ENTRIES {
        return Err("This archive has too many files.".into());
    }
    let mut result = Library::default();
    let mut documents = Vec::new();
    let mut videos = Budget {
        remaining: MAX_LINKS,
        paths: MAX_PATH_BYTES,
    };
    for i in 0..zip.len() {
        let Some(path) = zip.name_for_index(i) else {
            continue;
        };
        if !safe_zip_member(path) {
            continue;
        }
        if album_document(path) {
            if documents.len() < MAX_DOCUMENTS {
                documents.push((i, path.to_owned()));
            } else {
                result.limited = true;
            }
        } else if video_kind(path).is_some() {
            if !videos.allow(path) {
                result.limited = true;
                continue;
            }
            let path = path.to_owned();
            if let Some(entry) = item(zip, &path) {
                result.videos.push(entry);
            }
        }
    }
    let mut remaining = METADATA_LIMIT;
    let mut budget = Budget {
        remaining: MAX_LINKS,
        paths: MAX_PATH_BYTES,
    };
    for (index, path) in documents {
        let before = result.albums.len();
        let bytes = {
            let Ok(mut file) = zip.by_index(index) else {
                result.skipped_documents += 1;
                continue;
            };
            let size = file.size();
            if size > DOCUMENT_LIMIT
                || size > remaining
                || file.compressed_size() > DOCUMENT_LIMIT + 65536
            {
                result.limited = true;
                continue;
            }
            remaining -= size;
            let mut bytes = Vec::with_capacity(size as usize + 1);
            if file
                .by_ref()
                .take(size + 1)
                .read_to_end(&mut bytes)
                .is_err()
                || bytes.len() as u64 != size
            {
                result.skipped_documents += 1;
                continue;
            }
            bytes
        };
        parse_document(zip, &mut result, &mut budget, &path, &bytes);
        if result.albums.len() == before {
            result.skipped_documents += 1;
        }
        if budget.remaining == 0 || result.albums.len() >= MAX_ALBUMS {
            result.limited = true;
            break;
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn discover_media_library(
    sources: tauri::State<'_, MediaSources>,
    token: String,
) -> Result<Library, String> {
    sources.source(&token)?.read_directory(catalog).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};

    const MP4: &[u8] = b"\0\0\0\x10ftypisom....\0\0\0\x09moovx\0\0\0\x09mdatx";
    const WEBM: &[u8] = b"\x1a\x45\xdf\xa3\x42\x82\x84webm\x18\x53\x80\x67";

    fn zip(entries: &[(&str, &[u8])]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut output = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in entries {
            output
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            output.write_all(body).unwrap();
        }
        ZipArchive::new(output.finish().unwrap()).unwrap()
    }

    #[test]
    fn validates_video_structure_member_and_index_before_returning_bytes() {
        let mut source = zip(&[
            ("v/one.MP4", MP4),
            ("a.webm", WEBM),
            ("b.mov", WEBM),
            ("c.mp4", b"<script>"),
            ("r.exe", MP4),
            ("t.m4v", &MP4[..30]),
            ("../evil.mp4", MP4),
        ]);
        assert_eq!(video(&mut source, "v/one.MP4", Some(0)).unwrap(), MP4);
        assert_eq!(video(&mut source, "a.webm", None).unwrap(), WEBM);
        assert!(video(&mut source, "a.webm", Some(0)).is_err());
        for member in [
            "b.mov",
            "c.mp4",
            "r.exe",
            "t.m4v",
            "missing.mp4",
            "../evil.mp4",
            "https://site/a.webm",
        ] {
            assert!(video(&mut source, member, None).is_err(), "{member}");
        }
        for len in 0..MP4.len() {
            assert!(!valid_container("mp4", &MP4[..len]));
        }
        assert!(!valid_container("mp4", b"\xff\xff\xff\xffftypisom...."));
        assert!(!valid_container("webm", b"\x1a\x45\xdf\xa3garbage"));
    }

    #[test]
    fn camera_brands_require_complete_boxes() {
        for brand in [b"3gp6", b"XAVC", b"CAEP", b"M4VH", b"M4VP"] {
            let mut bytes = MP4.to_vec();
            bytes[8..12].copy_from_slice(brand);
            assert!(valid_container("3gp", &bytes));
            assert!(!valid_container("3gp", &bytes[..25]));
        }
        let mut bytes = b"\0\0\0\x01ftyp\0\0\0\0\0\0\0\x18qt  ....".to_vec();
        bytes.extend_from_slice(&MP4[16..]);
        assert!(valid_container("mov", &bytes));
        bytes[16..20].copy_from_slice(b"heic");
        assert!(!valid_container("mov", &bytes));
    }

    #[test]
    fn album_variants_preserve_order_and_skip_navigation() {
        let mut source = zip(&[
            ("p.JPG", b"img"), ("v.3GP", MP4), ("b.3gpp", MP4),
            ("your_photo_albums_12.json", br#"{"albums_v1":{"data":[{"album":{"album_name":"Trip","items":{"data":[{"video":{"uri":"v.3GP"}},{"photo":{"uri":"p.JPG"}},"p.JPG","../p.JPG","https://example.com/v.3GP"]}}},{"name":" ","title":"More","videos_v2":["b.3gpp"]}]}}"#),
            ("photo_album_1.htm", br#"<title>Site</title><nav><h1>Menu</h1><img src="p.JPG"></nav><h2>Trip</h2><video src="v.3GP">"#),
            ("video_albums/index.html", br#"<title>Movies</title><video><source src="../b.3gpp"></video>"#),
            ("albums_extra.json", br#"{"title":"Other","photos":["p.JPG"]}"#),
        ]);
        let list = catalog(&mut source).unwrap();
        assert_eq!(list.videos.len(), 2);
        assert_eq!(list.albums.iter().map(|a| a.title.as_str()).collect::<Vec<_>>(), ["Trip", "More", "Trip", "Movies"]);
        let trip = &list.albums[0];
        assert_eq!(trip.items[0].path, "v.3GP");
        assert_eq!(trip.items[1].path, "p.JPG");
        assert_eq!((trip.items.len(), trip.unavailable), (2, 2));
        assert_eq!(list.albums[2].items.len(), 1);
        assert_eq!(video(&mut source, "v.3GP", None).unwrap(), MP4);
    }

    #[test]
    fn refuses_large_video_headers_before_decoding_or_allocating() {
        // Alter only the synthetic member's size fields. A short payload must
        // not bypass the preflight check on a claimed oversized member.
        let mut bytes = zip(&[("big.mp4", MP4)]).into_inner().into_inner();
        let central = bytes
            .windows(4)
            .position(|sig| sig == b"PK\x01\x02")
            .unwrap();
        let size = (VIDEO_LIMIT as u32 + 1).to_le_bytes();
        bytes[22..26].copy_from_slice(&size);
        bytes[central + 24..central + 28].copy_from_slice(&size);
        let mut source = ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert!(video(&mut source, "big.mp4", None)
            .unwrap_err()
            .contains("64 MiB"));
        assert_eq!(
            catalog(&mut source).unwrap().videos[0].bytes,
            VIDEO_LIMIT + 1
        );
    }

    #[test]
    fn handles_named_exports_without_merging_names_or_trusting_external_links() {
        let mut source=zip(&[
            ("photos/a.png",b"png"),("v/one.MP4",MP4),("clips/two.webm",WEBM),
            ("photos_and_videos/album/0.json",br#"{"name":"Ride","photos":[{"uri":"photos/a.png"},"photos/a.png","missing.jpg","https://bad/a.jpg","../../../a.jpg"],"videos":[{"media":{"uri":"v/one.MP4"}}]}"#),
            ("albums/1.html",br#"<h1>Ride</h1><nav><img src="../photos/a.png"></nav><video><source src="../clips/two.webm"></video><img src="//bad/a.jpg"><img src="../photos/a.png">"#),
            ("albums/2.json",b"["),("posts/0.json",br#"{"title":"Post","videos":["v/one.MP4"]}"#),
            ("albums.json",br#"{"albums_v2":[{"title":"Old","media":["lost.jpg"]},{"title":"New","media":["photos/a.png"]}]}"#),
        ]);
        let list = catalog(&mut source).unwrap();
        assert!(!list.limited);
        assert_eq!(
            (list.albums.len(), list.videos.len(), list.skipped_documents),
            (4, 2, 1)
        );
        let a = &list.albums[0];
        let b = &list.albums[1];
        assert_eq!(a.title, "Ride");
        assert_eq!(a.title, b.title);
        assert_ne!(a.source, b.source);
        assert_eq!(
            (a.items.len(), a.unavailable, b.items.len(), b.unavailable),
            (2, 3, 2, 1)
        );
        assert_eq!(a.items[1].path, "v/one.MP4");
        assert_eq!(b.items[0].zip_index, 2);
        assert_eq!(list.albums[2].unavailable, 1);
    }

    #[test]
    fn caps_scan_cost_and_recovers_after_a_large_document() {
        let large = vec![b' '; DOCUMENT_LIMIT as usize + 1];
        let mut source = zip(&[
            ("album/1.json", &large),
            (
                "album/2.json",
                br#"[{"name":"A","photos":["a.png"]},{"name":"B","videos":["v.mov"]}]"#,
            ),
        ]);
        let list = catalog(&mut source).unwrap();
        assert!(list.limited);
        assert_eq!(list.albums.len(), 2);
        let mut library = Library::default();
        let mut budget = Budget {
            remaining: 2,
            paths: 8,
        };
        add_album(
            &mut source,
            &mut library,
            &mut budget,
            "album/1.json",
            "A",
            [Some("a.jpg"), Some("b.jpg")].into_iter(),
            false,
        );
        assert!(library.limited);
        assert_eq!(library.albums[0].unavailable, 1);
        assert_eq!(budget.paths, 3);
    }
}
