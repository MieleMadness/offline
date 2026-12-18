//! Local HEIF still-image previews. Only a newly encoded JPEG crosses IPC.
use super::MAX_IMAGE_BYTES;
pub(super) const MAX_SOURCE: u64 = 16 * 1024 * 1024;

pub(super) fn is_heic(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        ext.eq_ignore_ascii_case("heic") || ext.eq_ignore_ascii_case("heif")
    })
}

// Require an HEVC still-image brand in a complete leading file-type box.
// Generic mif1 alone is not enough (it can also describe AVIF).
fn still_image(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let size = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
    if !(16..=4096).contains(&size) || size % 4 != 0 || size >= bytes.len() {
        return false;
    }
    let still = |brand: &[u8]| matches!(brand, b"heic" | b"heix");
    let major = &bytes[8..12];
    still(major) || (major == b"mif1" && bytes[16..size].chunks_exact(4).any(still))
}

fn preview_dimensions(w: u32, h: u32, thumbnail: bool) -> Result<(u32, u32), String> {
    if w == 0 || h == 0 || w.max(h) > 16384 || u64::from(w) * u64::from(h) > 50_000_000 {
        return Err("This image exceeds the dimension or 50-megapixel safety limit.".into());
    }
    let edge = w.max(h);
    let target = edge.min(if thumbnail { 512 } else { 4096 });
    let scale = |n: u32| ((n * target + edge / 2) / edge).max(1);
    Ok((scale(w), scale(h)))
}

pub(super) fn usable_thumbnail(w: u32, h: u32, width: u32, height: u32) -> bool {
    (160..=512).contains(&w.max(h))
        && w.min(h) > 0
        && width.max(height) > 512
        && w <= width
        && h <= height
        && (w as u64 * height as u64).abs_diff(h as u64 * width as u64)
            <= u64::from(width.max(height)) * 2
}

#[derive(Default, Debug)]
pub(super) struct DisplayInfo {
    // None delegates to the HEIF container. Never apply EXIF a second time.
    orientation: Option<u8>,
    container_transform: bool,
    pub(super) hdr: bool,
}

// Interpret only properties associated with the primary item. Auxiliary images
// can use completely different rotations and transfer characteristics.
pub(super) fn display_info(file: &[u8]) -> Option<DisplayInfo> {
    use super::live_photo::{atom, orientation};
    let meta = atom(file, b"meta")?.get(4..)?;
    let primary = atom(meta, b"pitm")?;
    let id = match *primary.first()? {
        0 => u16::from_be_bytes(primary.get(4..6)?.try_into().ok()?) as u32,
        1 => u32::from_be_bytes(primary.get(4..8)?.try_into().ok()?),
        _ => return None,
    };
    let props = atom(meta, b"iprp")?;
    let mut items = atom(props, b"ipco")?;
    let mut entries = atom(props, b"ipma")?;
    let width = match *entries.first()? {
        0 => 2,
        1 => 4,
        _ => return None,
    };
    let wide = entries.get(3)? & 1 != 0;
    let count = u32::from_be_bytes(entries.get(4..8)?.try_into().ok()?);
    entries = entries.get(8..)?;
    let mut primary_props = None;
    for _ in 0..count.min(4096) {
        let key = entries
            .get(..width)?
            .iter()
            .fold(0u32, |n, b| (n << 8) | u32::from(*b));
        let size = usize::from(*entries.get(width)?) * if wide { 2 } else { 1 };
        entries = entries.get(width + 1..)?;
        if key == id {
            primary_props = Some(entries.get(..size)?);
            break;
        }
        entries = entries.get(size..)?;
    }
    let indices = primary_props?
        .chunks_exact(if wide { 2 } else { 1 })
        .map(|s| {
            if wide {
                usize::from(u16::from_be_bytes([s[0], s[1]]) & 0x7fff)
            } else {
                usize::from(s[0] & 0x7f)
            }
        })
        .collect::<std::collections::HashSet<_>>();
    let mut info = DisplayInfo::default();

    let mut index = 0;
    while !items.is_empty() {
        index += 1;
        if index > 4096 {
            return None;
        }
        let size = u32::from_be_bytes(items.get(..4)?.try_into().ok()?) as usize;
        let item = items.get(..size)?;
        let tag = item.get(4..8)?;
        let value = &item[8..];
        items = items.get(size..)?;
        if indices.contains(&index) {
            match tag {
                b"irot" | b"imir" => info.container_transform = true,
                b"colr" if value.starts_with(b"nclx") && value.len() >= 11 => {
                    info.hdr |= matches!(u16::from_be_bytes([value[6], value[7]]), 16 | 18);
                }
                _ => {}
            }
        }
        if tag == b"auxC"
            && value
                .get(4..)
                .is_some_and(|v| v.starts_with(b"urn:com:apple:photo:2020:aux:hdrgainmap\0"))
        {
            info.hdr = true;
        }
    }
    if indices.iter().any(|i| *i > index) {
        return None;
    }
    if let Some(brands) = atom(file, b"ftyp").and_then(|v| v.get(8..)) {
        info.hdr |= brands.chunks_exact(4).any(|b| b == b"tmap");
    }
    if !info.container_transform {
        info.orientation = orientation(file).filter(|v| *v != 1);
    }
    Some(info)
}

pub(super) fn preview(
    bytes: &[u8],
    thumbnail: bool,
    info: &DisplayInfo,
) -> Result<Vec<u8>, String> {
    if bytes.len() as u64 > MAX_SOURCE || !still_image(bytes) {
        return Err("Unsupported HEIC still image.".into());
    }
    #[cfg(windows)]
    {
        // Decode one frame at a time even across independent gallery sessions.
        static SLOT: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _slot = SLOT.lock().map_err(|_| "HEIC preview unavailable.")?;
        native::convert(bytes, thumbnail, info)
    }
    #[cfg(not(windows))]
    {
        let _ = (thumbnail, info);
        Err("HEIC preview requires Windows.".into())
    }
}

#[cfg(windows)]
pub(super) fn jpeg_thumbnail(bytes: &[u8], width: usize, height: usize) -> Option<Vec<u8>> {
    native::scaled_jpeg(bytes, width, height)
}

#[cfg(windows)]
mod native {
    use super::*;
    use windows::{
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapFlip, BitmapPixelFormat,
            BitmapRotation, BitmapTransform, ColorManagementMode, ExifOrientationMode,
        },
        Storage::Streams::{
            Buffer, DataReader, DataWriter, InMemoryRandomAccessStream, InputStreamOptions,
        },
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };

    const CODEC: &str =
        "HEIC preview requires Windows HEIF and HEVC support or a readable still image.";

    struct Apartment;
    impl Apartment {
        fn enter() -> windows::core::Result<Self> {
            // SAFETY: runs on a blocking worker. A successful initialization is
            // balanced on this same thread after all imaging objects are dropped.
            unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
            Ok(Self)
        }
    }
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }

    fn contents(stream: &InMemoryRandomAccessStream) -> windows::core::Result<Vec<u8>> {
        let size = stream.Size()?;
        if size == 0 || size > MAX_IMAGE_BYTES {
            return Ok(Vec::new());
        }
        let size = size as u32;
        stream.Seek(0)?;
        let buffer = Buffer::Create(size)?;
        let loaded = stream
            .ReadAsync(&buffer, size, InputStreamOptions::None)?
            .join()?;
        let reader = DataReader::FromBuffer(&loaded)?;
        let mut bytes = vec![0; size as usize];
        reader.ReadBytes(&mut bytes)?;
        Ok(bytes)
    }

    fn open(bytes: &[u8], id: windows::core::GUID) -> windows::core::Result<BitmapDecoder> {
        let input = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::new()?;
        writer.WriteBytes(bytes)?;
        let buffer = writer.DetachBuffer()?;
        if input.WriteAsync(&buffer)?.join()? as usize != bytes.len() {
            return Err(windows::core::Error::empty());
        }
        input.Seek(0)?;
        BitmapDecoder::CreateWithIdAsync(id, &input)?.join()
    }

    fn jpeg(
        decoder: &BitmapDecoder,
        w: u32,
        h: u32,
        orientation: Option<u8>,
    ) -> windows::core::Result<Vec<u8>> {
        let transform = BitmapTransform::new()?;
        transform.SetScaledWidth(w)?;
        transform.SetScaledHeight(h)?;
        // Windows scales, flips, then rotates. The two diagonal reflections
        // therefore use opposite flips before a clockwise quarter turn.
        let mode = if let Some(value) = orientation {
            let flip = match value {
                2 | 7 => BitmapFlip::Horizontal,
                4 | 5 => BitmapFlip::Vertical,
                _ => BitmapFlip::None,
            };
            let rotation = match value {
                3 => BitmapRotation::Clockwise180Degrees,
                5..=7 => BitmapRotation::Clockwise90Degrees,
                8 => BitmapRotation::Clockwise270Degrees,
                _ => BitmapRotation::None,
            };
            transform.SetFlip(flip)?;
            transform.SetRotation(rotation)?;
            ExifOrientationMode::IgnoreExifOrientation
        } else {
            ExifOrientationMode::RespectExifOrientation
        };
        let frame = decoder
            .GetSoftwareBitmapTransformedAsync(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Ignore,
                &transform,
                mode,
                ColorManagementMode::ColorManageToSRgb,
            )?
            .join()?;
        let output = InMemoryRandomAccessStream::new()?;
        let encoder =
            BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId()?, &output)?.join()?;
        encoder.SetSoftwareBitmap(&frame)?;
        encoder.FlushAsync()?.join()?;
        contents(&output)
    }

    // Use an embedded Windows thumbnail only when it matches the primary
    // frame's orientation and aspect. Re-encode it before crossing IPC.
    fn embedded(decoder: &BitmapDecoder) -> windows::core::Result<Option<Vec<u8>>> {
        let stream = decoder.GetThumbnailAsync()?.join()?;
        if stream.Size()? > 512 * 1024 || stream.ContentType()? != "image/jpeg" {
            return Ok(None);
        }
        let small =
            BitmapDecoder::CreateWithIdAsync(BitmapDecoder::JpegDecoderId()?, &stream)?.join()?;
        small_preview(decoder, &small)
    }

    fn small_preview(
        decoder: &BitmapDecoder,
        small: &BitmapDecoder,
    ) -> windows::core::Result<Option<Vec<u8>>> {
        let w = small.OrientedPixelWidth()?;
        let h = small.OrientedPixelHeight()?;
        let width = decoder.OrientedPixelWidth()?;
        let height = decoder.OrientedPixelHeight()?;
        if !super::usable_thumbnail(w, h, width, height) {
            return Ok(None);
        }
        let bytes = jpeg(small, small.PixelWidth()?, small.PixelHeight()?, None)?;
        Ok((!bytes.is_empty()).then_some(bytes))
    }

    pub(super) fn scaled_jpeg(bytes: &[u8], width: usize, height: usize) -> Option<Vec<u8>> {
        let _apartment = Apartment::enter().ok()?;
        let decoder = open(bytes, BitmapDecoder::JpegDecoderId().ok()?).ok()?;
        let (w, h) = (decoder.PixelWidth().ok()?, decoder.PixelHeight().ok()?);
        if (w as usize, h as usize) != (width, height) {
            return None;
        }
        let (w, h) = preview_dimensions(w, h, true).ok()?;
        let data = jpeg(&decoder, w, h, None).ok()?;
        (!data.is_empty() && data.len() <= 512 * 1024).then_some(data)
    }

    pub(super) fn convert(
        bytes: &[u8],
        thumbnail: bool,
        info: &DisplayInfo,
    ) -> Result<Vec<u8>, String> {
        let _apartment = Apartment::enter().map_err(|_| CODEC)?;
        let decoder = BitmapDecoder::HeifDecoderId()
            .and_then(|id| open(bytes, id))
            .map_err(|_| CODEC)?;
        let w = decoder.PixelWidth().map_err(|_| CODEC)?;
        let h = decoder.PixelHeight().map_err(|_| CODEC)?;
        let (w, h) = preview_dimensions(w, h, thumbnail)?;
        if thumbnail && info.orientation.is_none() && !info.container_transform && !info.hdr {
            if let Some(jpg) = crate::media::live_photo::embedded_jpeg(bytes) {
                if let Ok(Some(data)) = BitmapDecoder::JpegDecoderId()
                    .and_then(|id| open(jpg, id))
                    .and_then(|small| small_preview(&decoder, &small))
                {
                    return Ok(data);
                }
            }
            if let Ok(Some(data)) = embedded(&decoder) {
                return Ok(data);
            }
        }
        let bytes = jpeg(&decoder, w, h, info.orientation).map_err(|_| CODEC)?;
        if bytes.is_empty() {
            return Err("HEIC preview exceeds 4 MiB.".into());
        }
        Ok(bytes)
    }

    #[test]
    fn jpeg_cards_are_scaled_and_rotated_without_changing_full_images() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let mut original = {
            let _apartment = Apartment::enter().unwrap();
            let stream = InMemoryRandomAccessStream::new().unwrap();
            let encoder = BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId().unwrap(), &stream)
                .unwrap().join().unwrap();
            encoder.SetPixelData(
                BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore, 1600, 1200,
                96., 96., &vec![180; 1600 * 1200 * 4],
            ).unwrap();
            encoder.FlushAsync().unwrap().join().unwrap();
            contents(&stream).unwrap()
        };
        assert!(scaled_jpeg(&original, 1, 1).is_none());
        // APP1 with little-endian EXIF orientation 6 (90 degrees clockwise).
        original.splice(2..2, [
            255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0,
            1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
        ]);
        let mut archive = crate::media::tests::fixture(&[("photo.jpg", &original)]);
        for thumbnail in [true, false] {
            let response = crate::media::read_preview(
                &mut archive, "photo.jpg", Some(0), thumbnail, None,
            ).unwrap();
            let bytes = STANDARD.decode(response.data).unwrap();
            if thumbnail {
                let size = imagesize::blob_size(&bytes).unwrap();
                assert_eq!((size.width, size.height), (384, 512));
            } else {
                assert_eq!(bytes, original);
            }
        }
    }

    #[test]
    #[ignore = "requires Windows HEIF and HEVC extensions with encoding support"]
    fn synthetic_roundtrip() {
        let source = {
            let _apartment = Apartment::enter().unwrap();
            let stream = InMemoryRandomAccessStream::new().unwrap();
            let encoder =
                BitmapEncoder::CreateAsync(BitmapEncoder::HeifEncoderId().unwrap(), &stream)
                    .unwrap()
                    .join()
                    .unwrap();
            let mut pixels = Vec::new();
            for y in 0..8064 {
                for x in 0..6048 {
                    pixels.extend_from_slice(&[160, (y / 32) as u8, (x / 24) as u8, 255]);
                }
            }
            encoder
                .SetPixelData(
                    BitmapPixelFormat::Bgra8,
                    BitmapAlphaMode::Ignore,
                    6048,
                    8064,
                    96.,
                    96.,
                    &pixels,
                )
                .unwrap();
            encoder.FlushAsync().unwrap().join().unwrap();
            contents(&stream).unwrap()
        };
        // A legal trailing free box exercises the larger member size without
        // requiring noisy or personal source pixels.
        let mut source = source;
        source.extend_from_slice(&[0, 64, 0, 0, b'f', b'r', b'e', b'e']);
        source.resize(source.len() + 4 * 1024 * 1024 - 8, 0);
        let mut archive = crate::media::tests::fixture(&[("photos/IMG_0123.HEIC", &source)]);
        for (thumbnail, expected) in [(true, (384, 512)), (false, (3072, 4096))] {
            use base64::{engine::general_purpose::STANDARD, Engine as _};
            let response = crate::media::read_preview(
                &mut archive,
                "photos/IMG_0123.HEIC",
                Some(0),
                thumbnail,
                None,
            )
            .unwrap();
            assert_eq!(response.mime, "image/jpeg");
            let result = STANDARD.decode(response.data).unwrap();
            let size = imagesize::blob_size(&result).unwrap();
            assert_eq!((size.width, size.height), expected);
            assert!(result.starts_with(&[255, 216, 255]));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn boxed(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
        [&((data.len() + 8) as u32).to_be_bytes()[..], tag, data].concat()
    }

    fn properties(transfer: u8, index: u8) -> Vec<u8> {
        let colr = boxed(
            b"colr",
            &[b'n', b'c', b'l', b'x', 0, 9, 0, transfer, 0, 9, 128],
        );
        let rotate = boxed(b"irot", &[3]);
        let items = boxed(b"ipco", &[colr, rotate].concat());
        let assignments = boxed(b"ipma", &[0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, index]);
        let props = boxed(b"iprp", &[items, assignments].concat());
        let primary = boxed(b"pitm", &[0, 0, 0, 0, 0, 1]);
        boxed(b"meta", &[vec![0; 4], primary, props].concat())
    }

    #[test]
    fn only_primary_properties_select_rotation_and_hdr_transfer() {
        for transfer in [16, 18] {
            let bytes = properties(transfer, 129);
            let info = display_info(&bytes).unwrap();
            assert!(info.hdr);
            assert!(!info.container_transform);
            for n in 0..bytes.len() {
                assert!(display_info(&bytes[..n]).is_none());
            }
        }
        let rotated = display_info(&properties(16, 2)).unwrap();
        assert!(!rotated.hdr);
        assert!(rotated.container_transform);
        assert!(!display_info(&properties(13, 1)).unwrap().hdr);
        assert!(display_info(&properties(13, 3)).is_none());
        let gain = [boxed(b"ftyp", b"heic....mif1tmap"), properties(13, 1)].concat();
        assert!(display_info(&gain).unwrap().hdr);
    }

    #[test]
    fn checks_still_brand_and_box_bounds() {
        let bytes = b"\0\0\0\x14ftypmif1....heicpayload";
        assert!(still_image(bytes));
        for n in 0..=20 {
            assert!(!still_image(&bytes[..n]));
        }
        for bad in [
            b"\0\0\0\x14ftypavif....heicpayload",
            b"\0\0\0\x14ftypmif1heicavifpayload",
            b"\0\0\0\x10ftypisom....heicpayload",
            b"\xff\xff\xff\xffftypheic....heicpayload",
        ] {
            assert!(!still_image(bad));
        }
    }
    #[test]
    fn bounds_pixels_before_requesting_a_frame() {
        assert_eq!(preview_dimensions(3024, 4032, true).unwrap(), (384, 512));
        assert_eq!(preview_dimensions(5000, 5000, false).unwrap(), (4096, 4096));
        assert_eq!(preview_dimensions(6048, 8064, true).unwrap(), (384, 512));
        assert_eq!(preview_dimensions(6048, 8064, false).unwrap(), (3072, 4096));
        for (w, h) in [(0, 1), (1, 65536), (10000, 5001), (u32::MAX, u32::MAX)] {
            assert!(preview_dimensions(w, h, false).is_err());
        }
    }
}
