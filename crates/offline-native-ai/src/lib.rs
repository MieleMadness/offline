//! Opt-in native photo retrieval. Only ranked matches reach the desktop.
mod desktop;
#[cfg(windows)]
mod vision_pool;
pub use desktop::DesktopPhotos;
use image::{DynamicImage, ImageDecoder, ImageFormat, Limits, RgbImage};
use miele_photo_ai_core::{MODEL_KEY, OUTPUT_DIMENSIONS};
use miele_photo_ai_native::{Checkpoint, InferenceRun, Session, SessionOptions};
use offline_lib::native_host::{validate_native_query, MediaSources};
use std::{
    io::Cursor,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
};

/// Distinct from Offline's saved 768-value spaces. No conversion from stored vectors.
pub struct NativeVector([f32; OUTPUT_DIMENSIONS]);
impl NativeVector {
    pub fn space(&self) -> String {
        format!("offline:archive-photo-v1:{MODEL_KEY}:oriented-v2")
    }
    pub fn values(&self) -> &[f32; OUTPUT_DIMENSIONS] {
        &self.0
    }
    fn new(values: Vec<f32>) -> Result<Self, String> {
        if values.len() != OUTPUT_DIMENSIONS || !values.iter().all(|v| v.is_finite()) {
            return Err("Invalid native search result".into());
        }
        Ok(Self(
            values.try_into().map_err(|_| "Invalid native dimensions")?,
        ))
    }
}

fn environment() -> Result<ort::environment::Environment, String> {
    static ENV: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();
    ENV.get_or_init(|| {
        ort::init()
            .with_name("Offline")
            .with_telemetry(false)
            .build()
            .map_err(|e| e.to_string())
    })
    .clone()
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
struct Lease;
impl Lease {
    fn acquire() -> Result<Self, String> {
        ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "Native photo search is busy")?;
        Ok(Self)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        ACTIVE.store(false, Ordering::Release);
    }
}

fn oriented(mut decoder: impl ImageDecoder) -> Result<RgbImage, String> {
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 || w > 20_000 || h > 20_000 || u64::from(w) * u64::from(h) > 25_000_000 {
        return Err("Image outside native photo limits".into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(256 * 1024 * 1024);
    decoder.set_limits(limits).map_err(|e| e.to_string())?;
    let orientation = decoder.orientation().map_err(|e| e.to_string())?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    image.apply_orientation(orientation);
    Ok(image.into_rgb8())
}

fn decode(bytes: &[u8]) -> Result<RgbImage, String> {
    let input = Cursor::new(bytes);
    match image::guess_format(bytes) {
        Ok(ImageFormat::Png) => {
            let png = image::codecs::png::PngDecoder::new(input).map_err(|e| e.to_string())?;
            if png.is_apng().map_err(|e| e.to_string())? {
                return Err("Animated PNG is not supported for native photo search".into());
            }
            oriented(png)
        }
        Ok(ImageFormat::Jpeg) => {
            oriented(image::codecs::jpeg::JpegDecoder::new(input).map_err(|e| e.to_string())?)
        }
        _ => Err("Expected a JPEG or PNG image".into()),
    }
}

#[cfg(all(test, windows))]
static RECLAIMS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

// Drop order matters. Return unused default-heap pages only after a successfully
// loaded session has released its graphs and tokenizer, before yielding its lease.
// A cancelled load, a warm query or an empty idle poll never triggers cleanup.
#[cfg(windows)]
struct ReclaimAfterSession;

#[cfg(windows)]
impl Drop for ReclaimAfterSession {
    fn drop(&mut self) {
        use windows_sys::Win32::System::{
            Memory::{GetProcessHeap, HeapOptimizeResources, HeapSetInformation},
            SystemServices::{
                HEAP_OPTIMIZE_RESOURCES_CURRENT_VERSION, HEAP_OPTIMIZE_RESOURCES_INFORMATION,
            },
        };

        let info = HEAP_OPTIMIZE_RESOURCES_INFORMATION {
            Version: HEAP_OPTIMIZE_RESOURCES_CURRENT_VERSION,
            Flags: 0,
        };
        // SAFETY: the process owns this heap throughout the call. A null handle
        // would select every heap, so skip it. Windows may decline this hint.
        unsafe {
            let heap = GetProcessHeap();
            if !heap.is_null() {
                HeapSetInformation(
                    heap,
                    HeapOptimizeResources,
                    std::ptr::from_ref(&info).cast(),
                    std::mem::size_of_val(&info),
                );
            }
        }
        #[cfg(test)]
        RECLAIMS.fetch_add(1, Ordering::Relaxed);
    }
}

/// One CPU session for one connected source. Drop graphs before releasing the lease.
/// The owner checks its workspace generation and cancellation at every checkpoint.
pub struct PhotoSearch<'a> {
    session: Session,
    #[cfg(windows)]
    vision_pool: vision_pool::VisionPool,
    sources: &'a MediaSources,
    token: String,
    #[cfg(windows)]
    _reclaim: ReclaimAfterSession,
    _lease: Lease,
}
impl<'a> PhotoSearch<'a> {
    pub fn load(
        sources: &'a MediaSources,
        token: &str,
        bundle: &Path,
        check: impl FnMut(Checkpoint) -> Result<(), String>,
    ) -> Result<Self, String> {
        Self::load_with_options(sources, token, bundle, SessionOptions::new(true, 1)?, check)
    }

    fn load_with_options(
        sources: &'a MediaSources,
        token: &str,
        bundle: &Path,
        options: SessionOptions,
        mut check: impl FnMut(Checkpoint) -> Result<(), String>,
    ) -> Result<Self, String> {
        let check_source = sources.native_load_guard(token)?;
        let lease = Lease::acquire()?;
        // Synthetic test processes only. Never report CPU fallback as a GPU trial.
        #[cfg(all(windows, test))]
        let probe = std::env::var("OFFLINE_TEST_DIRECTML").as_deref() == Ok("1");
        #[cfg(all(windows, test))]
        let options = if probe {
            options.with_directml_vision_probe(0)
        } else {
            options
        };
        let admission = |point| {
            check(point)?;
            if point == Checkpoint::ArtifactRead {
                check_source()
            } else {
                sources.check_native(token)
            }
        };
        #[cfg(windows)]
        let vision_pool = vision_pool::VisionPool::default();
        #[cfg(windows)]
        let session = Session::load_with_vision_threads(
            bundle,
            options,
            environment,
            admission,
            vision_pool.clone(),
        )?;
        #[cfg(not(windows))]
        let session = Session::load_checked(bundle, options, environment, admission)?;
        #[cfg(all(windows, test))]
        {
            assert_eq!(session.has_directml_vision(), probe);
            println!(
                "startup profile {}",
                serde_json::to_string(session.load_profile()).unwrap()
            );
        }
        Ok(Self {
            session,
            #[cfg(windows)]
            vision_pool,
            sources,
            token: token.into(),
            #[cfg(windows)]
            _reclaim: ReclaimAfterSession,
            _lease: lease,
        })
    }
    pub fn query(
        &mut self,
        text: &str,
        check: impl FnMut(Checkpoint) -> Result<(), String>,
    ) -> Result<NativeVector, String> {
        self.query_with_run(text, None, check)
    }
    fn query_with_run(
        &mut self,
        text: &str,
        run: Option<&InferenceRun>,
        mut check: impl FnMut(Checkpoint) -> Result<(), String>,
    ) -> Result<NativeVector, String> {
        validate_native_query(text)?;
        let vector = self.session.query_with_run(text, run, |point| {
            check(point)?;
            self.sources.check_native(&self.token)
        })?;
        NativeVector::new(vector)
    }
    pub fn photo(
        &mut self,
        member: &str,
        index: usize,
        mut check: impl FnMut(Checkpoint) -> Result<(), String>,
    ) -> Result<NativeVector, String> {
        check(Checkpoint::PrepareImage)?;
        let bytes = self
            .sources
            .native_photo_checked(&self.token, member, index, || false)?;
        check(Checkpoint::PrepareImage)?;
        self.sources.check_native(&self.token)?;
        let rgb = decode(&bytes)?;
        drop(bytes);
        self.encode_photo(rgb, PhotoRun::Direct, check)
    }

    fn encode_photo(
        &mut self,
        rgb: RgbImage,
        task: PhotoRun<'_>,
        mut check: impl FnMut(Checkpoint) -> Result<(), String>,
    ) -> Result<NativeVector, String> {
        #[cfg(windows)]
        let mut priority = None;
        let vector = self.session.image_rgb_with_run(
            rgb.width(),
            rgb.height(),
            rgb.into_raw(),
            match task {
                PhotoRun::Direct => None,
                PhotoRun::Single(run) | PhotoRun::Desktop(run) => Some(run),
            },
            |point| {
                // On interruption ORT can return without VisionFinished.
                // The guard also drops when encode_photo returns an error.
                #[cfg(windows)]
                if point == Checkpoint::VisionFinished {
                    priority = None;
                }
                check(point)?;
                self.sources.check_native(&self.token)?;
                #[cfg(windows)]
                if point == Checkpoint::Vision && matches!(task, PhotoRun::Desktop(_)) {
                    priority = self.vision_pool.foreground();
                }
                Ok(())
            },
        )?;
        NativeVector::new(vector)
    }
}
#[cfg(test)]
mod tests;

// A cancellable individual photo still runs at its normal worker priority.
enum PhotoRun<'a> {
    Direct,
    Single(&'a InferenceRun),
    Desktop(&'a InferenceRun),
}

mod worker;
pub use worker::{PhotoTicket, PhotoWorker};
