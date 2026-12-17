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

pub(super) fn preview(bytes: &[u8], thumbnail: bool) -> Result<Vec<u8>, String> {
    if bytes.len() as u64 > MAX_SOURCE || !still_image(bytes) {
        return Err("Unsupported HEIC still image.".into());
    }
    #[cfg(windows)]
    {
        // Decode one frame at a time even across independent gallery sessions.
        static SLOT: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _slot = SLOT.lock().map_err(|_| "HEIC preview unavailable.")?;
        native::convert(bytes, thumbnail)
    }
    #[cfg(not(windows))]
    {
        let _ = thumbnail;
        Err("HEIC preview requires Windows.".into())
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use windows::{
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat, BitmapTransform,
            ColorManagementMode, ExifOrientationMode,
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

    fn jpeg(decoder: &BitmapDecoder, w: u32, h: u32) -> windows::core::Result<Vec<u8>> {
        let transform = BitmapTransform::new()?;
        transform.SetScaledWidth(w)?;
        transform.SetScaledHeight(h)?;
        let frame = decoder
            .GetSoftwareBitmapTransformedAsync(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Ignore,
                &transform,
                ExifOrientationMode::RespectExifOrientation,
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
        if stream.Size()? > 512 * 1024 {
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
        let bytes = jpeg(small, small.PixelWidth()?, small.PixelHeight()?)?;
        Ok((!bytes.is_empty()).then_some(bytes))
    }

    pub(super) fn convert(bytes: &[u8], thumbnail: bool) -> Result<Vec<u8>, String> {
        let _apartment = Apartment::enter().map_err(|_| CODEC)?;
        let decoder = BitmapDecoder::HeifDecoderId()
            .and_then(|id| open(bytes, id))
            .map_err(|_| CODEC)?;
        let w = decoder.PixelWidth().map_err(|_| CODEC)?;
        let h = decoder.PixelHeight().map_err(|_| CODEC)?;
        let (w, h) = preview_dimensions(w, h, thumbnail)?;
        if thumbnail {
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
        let bytes = jpeg(&decoder, w, h).map_err(|_| CODEC)?;
        if bytes.is_empty() {
            return Err("HEIC preview exceeds 4 MiB.".into());
        }
        Ok(bytes)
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
