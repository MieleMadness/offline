use super::*;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::PathBuf};
use zip::{write::SimpleFileOptions, ZipWriter};

pub(super) struct Fixture {
    path: PathBuf,
    hash: String,
}
impl Fixture {
    pub(super) fn create() -> Self {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (index, (w, h)) in [(64, 64), (240, 80), (48, 192)].into_iter().enumerate() {
            let image = RgbImage::from_fn(w, h, |x, y| {
                image::Rgb(match index {
                    0 => [255, 0, 0],
                    1 => [(x * 255 / (w - 1)) as u8, (y * 255 / (h - 1)) as u8, 64],
                    _ if (x / 8 + y / 8) % 2 == 0 => [255; 3],
                    _ => [0; 3],
                })
            });
            let mut png = Cursor::new(Vec::new());
            image.write_to(&mut png, ImageFormat::Png).unwrap();
            zip.start_file(format!("photos/{index}.png"), SimpleFileOptions::default())
                .unwrap();
            zip.write_all(png.get_ref()).unwrap();
        }
        zip.start_file("photos/large.png", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&vec![0; 4 * 1024 * 1024 + 1]).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        Self::from_bytes(bytes)
    }
    pub(super) fn from_bytes(bytes: Vec<u8>) -> Self {
        // Parallel tests can read the same clock value.
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "offline-native-{}-{}-{}.zip",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::File::create_new(&path)
            .unwrap()
            .write_all(&bytes)
            .unwrap();
        Self {
            path,
            hash: format!("{:x}", Sha256::digest(&bytes)),
        }
    }
    fn path(&self) -> &str {
        self.path.to_str().unwrap()
    }
    pub(super) fn connect(&self, sources: &MediaSources) -> String {
        sources.connect_native(self.path(), &self.hash).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        // Preserve the original test failure if a worker is still holding
        // this temporary ZIP during unwinding. Never remove a changed file.
        let cleanup = fs::read(&self.path).and_then(|bytes| {
            if format!("{:x}", Sha256::digest(bytes)) != self.hash {
                return Err(std::io::Error::other("Synthetic ZIP changed"));
            }
            fs::remove_file(&self.path)
        });
        if let Err(error) = cleanup {
            if !std::thread::panicking() {
                panic!("Synthetic archive cleanup failed: {error}");
            }
            eprintln!("Synthetic archive cleanup failed during unwinding: {error}");
        }
    }
}
#[test]
fn admission_rejects_wrong_archive_owner_member_and_closed_token() {
    let f = Fixture::create();
    let sources = MediaSources::default();
    assert!(sources.connect_native(f.path(), &"0".repeat(64)).is_err());
    let token = f.connect(&sources);
    let photo = |host: &MediaSources, path: &str, index| host.native_photo(&token, path, index);
    assert!(photo(&MediaSources::default(), "photos/0.png", 0).is_err());
    assert!(photo(&sources, "photos/0.png", 1).is_err());
    assert!(photo(&sources, "photos/large.png", 3)
        .unwrap_err()
        .contains("4 MiB"));
    let bytes = photo(&sources, "photos/0.png", 0).unwrap();
    assert_eq!(decode(&bytes).unwrap().dimensions(), (64, 64));
    sources.close_native(&token);
    assert!(photo(&sources, "photos/0.png", 0).is_err());
}
#[test]
fn incompatible_vectors_and_oversized_inputs_are_rejected() {
    assert!(NativeVector::new(vec![0.; 768]).is_err());
    assert!(NativeVector::new(vec![f32::NAN; 512]).is_err());
    assert!(decode(b"GIF89a").is_err());
    assert!(validate_native_query(&"é".repeat(501)).is_err());
    assert!(miele_photo_ai_core::validate_query(&"x".repeat(501)).is_err());
}

#[test]
fn native_space_is_labelled_apart_from_every_saved_index() {
    let vector = NativeVector::new(vec![0.5; 512]).unwrap();
    assert_eq!(vector.values().len(), 512);
    // Saved indexes carry a "mediapipe:" label or a bare Ollama digest. A new
    // engine or preprocessing needs a deliberate new label here.
    assert_eq!(
        vector.space(),
        "offline:archive-photo-v1:embeddinggemma2-daa72c51243991dfcaf9f9137d2c573d8f7790c0-q8-affine64-v1-512:oriented-v2"
    );
    // Never cut a longer vector down or pad a shorter one.
    for size in [0, 1, 511, 513, 768, 1024] {
        assert!(NativeVector::new(vec![0.5; size]).is_err(), "{size}");
    }
}

#[test]
fn png_side_limit_is_inclusive_on_both_axes() {
    // Stay well below the pixel limit so each case isolates one side.
    for (w, h) in [(20_000, 1), (1, 20_000), (20_001, 1), (1, 20_001)] {
        let mut png = Cursor::new(Vec::new());
        let pixels = RgbImage::from_pixel(w, h, image::Rgb([19, 73, 128]));
        pixels.write_to(&mut png, ImageFormat::Png).unwrap();
        let result = decode(png.get_ref());
        if w.max(h) == 20_000 {
            assert_eq!(result.unwrap(), pixels);
        } else {
            assert_eq!(result.unwrap_err(), "Image outside native photo limits");
        }
    }
}

#[test]
fn animated_png_is_rejected_even_with_a_valid_default_image() {
    use image::AnimationDecoder;

    // Synthetic 1x1 APNG. The default frame is red, the second is blue.
    // One chunk per line with uncompressed DEFLATE payloads.
    let png = b"\x89PNG\r\n\x1a\n\
        \0\0\0\x0dIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0\x90\x77\x53\xde\
        \0\0\0\x08acTL\0\0\0\x02\0\0\0\0\xf3\x8d\x93\x70\
        \0\0\0\x1afcTL\0\0\0\0\0\0\0\x01\0\0\0\x01\0\0\0\0\0\0\0\0\0\x01\0\x0a\0\0\x5a\x7f\x30\xd0\
        \0\0\0\x0fIDAT\x78\x01\x01\x04\0\xfb\xff\0\xff\0\0\x03\x01\x01\0\x8d\x1d\xe5\x82\
        \0\0\0\x1afcTL\0\0\0\x01\0\0\0\x01\0\0\0\x01\0\0\0\0\0\0\0\0\0\x01\0\x0a\0\0\xc1\x0c\xda\x04\
        \0\0\0\x13fdAT\0\0\0\x02\x78\x01\x01\x04\0\xfb\xff\0\0\0\xff\x01\x03\x01\0\xb3\x51\x2b\x87\
        \0\0\0\0IEND\xae\x42\x60\x82";
    let frames = image::codecs::png::PngDecoder::new(Cursor::new(png))
        .unwrap()
        .apng()
        .unwrap()
        .into_frames()
        .collect_frames()
        .unwrap();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0].buffer().get_pixel(0, 0).0, [255, 0, 0, 255]);
    assert_eq!(frames[1].buffer().get_pixel(0, 0).0, [0, 0, 255, 255]);
    assert_eq!(
        decode(png).unwrap_err(),
        "Animated PNG is not supported for native photo search"
    );
}

#[test]
fn cancellation_precedes_bundle_access_and_releases_admission() {
    let f = Fixture::create();
    let sources = MediaSources::default();
    let token = f.connect(&sources);
    #[cfg(windows)]
    let before = RECLAIMS.load(Ordering::Relaxed);
    for _ in 0..2 {
        let error = PhotoSearch::load(&sources, &token, Path::new("unused"), |_| {
            Err("cancelled".into())
        })
        .err()
        .unwrap();
        assert_eq!(error, "cancelled");
    }

    // An empty directory reaches the first ArtifactRead without model files.
    // Check the caller's cancellation and a close inside that same callback.
    let empty = f.path.with_extension("empty");
    fs::create_dir(&empty).unwrap();
    let cancel = PhotoSearch::load(&sources, &token, &empty, |point| {
        if point == Checkpoint::ArtifactRead {
            return Err("stop before opening artifact".into());
        }
        Ok(())
    });
    assert_eq!(cancel.err().unwrap(), "stop before opening artifact");
    let closed = PhotoSearch::load(&sources, &token, &empty, |point| {
        if point == Checkpoint::ArtifactRead {
            sources.close_native(&token);
        }
        Ok(())
    });
    fs::remove_dir(empty).unwrap();
    assert!(closed.err().unwrap().contains("closed"));
    #[cfg(windows)]
    assert_eq!(RECLAIMS.load(Ordering::Relaxed), before);
}

pub(super) fn compare(reference: &serde_json::Value, actual: &NativeVector) -> f64 {
    let values = reference.as_array().unwrap();
    assert_eq!(values.len(), 512);
    let mut delta = 0_f64;
    for (expected, actual) in values.iter().zip(actual.values()) {
        let expected = expected.as_f64().unwrap();
        assert!(expected.is_finite());
        delta = delta.max((expected - f64::from(*actual)).abs());
    }
    assert!(delta <= 1e-5, "component difference {delta}");
    delta
}

#[test]
#[ignore = "requires local verified Gemma and Open Photo generated phase report"]
fn synthetic_open_photo_parity() {
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let reference: serde_json::Value = serde_json::from_slice(
        &fs::read(std::env::var_os("OFFLINE_TEST_PARITY").unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(reference["kind"], "native-gemma-phase-profile");
    assert_eq!(reference["schema"], 2);
    assert_eq!(reference["syntheticOnly"], true);
    assert_eq!(reference["bundleReverified"], true);
    assert_eq!(reference["device"], "cpu");
    assert_eq!(reference["intraThreads"], 1);
    assert_eq!(reference["key"], format!("{MODEL_KEY}:oriented-v2"));
    assert_eq!(reference["cases"].as_array().unwrap().len(), 3);
    let f = Fixture::create();
    let sources = MediaSources::default();
    let token = f.connect(&sources);
    let mut engine = PhotoSearch::load(&sources, &token, &bundle, |_| Ok(())).unwrap();
    assert!(PhotoSearch::load(&sources, &token, &bundle, |_| panic!(
        "second session admitted"
    ))
    .err()
    .unwrap()
    .contains("busy"));
    let mut max_delta = 0_f64;
    for (index, text) in [
        "a completely red square",
        "a colorful gradient landscape",
        "a black and white checkerboard",
    ]
    .iter()
    .enumerate()
    {
        let case = &reference["cases"][index];
        let member = format!("photos/{index}.png");
        let pixels = decode(&sources.native_photo(&token, &member, index).unwrap()).unwrap();
        assert_eq!(case["index"], index);
        assert_eq!(case["width"], pixels.width());
        assert_eq!(case["height"], pixels.height());
        assert_eq!(
            case["rgbSha256"],
            format!("{:x}", Sha256::digest(pixels.as_raw()))
        );
        let photo = engine.photo(&member, index, |_| Ok(())).unwrap();
        let query = engine.query(text, |_| Ok(())).unwrap();
        assert_eq!(photo.space(), query.space());
        assert_ne!(photo.space(), reference["key"].as_str().unwrap());
        max_delta = max_delta
            .max(compare(&case["image"], &photo))
            .max(compare(&case["query"], &query));
        println!("pair {index} maximum cumulative component delta {max_delta}");
    }
    let cancelled = engine.photo("photos/0.png", 0, |point| match point {
        Checkpoint::VisionFinished => Err("cancelled".into()),
        Checkpoint::ImageText => panic!("image text ran after cancellation"),
        _ => Ok(()),
    });
    assert_eq!(cancelled.err().unwrap(), "cancelled");
    compare(
        &reference["cases"][0]["query"],
        &engine.query("a completely red square", |_| Ok(())).unwrap(),
    );
    let stale = engine.query("revoke source", |point| {
        if point == Checkpoint::QueryFinished {
            sources.close_native(&token);
        }
        Ok(())
    });
    assert!(stale.err().unwrap().contains("closed"));
    miele_photo_ai_native::verify_bundle(&bundle).unwrap();
}

#[test]
fn jpeg_orientation_is_applied_before_rgb_conversion() {
    // Non-square and asymmetric so a flip cannot pass as a rotation.
    let image = RgbImage::from_fn(6, 3, |x, y| {
        image::Rgb([(x * 48) as u8, (y * 120) as u8, 100])
    });
    let mut jpeg = Cursor::new(Vec::new());
    image.write_to(&mut jpeg, ImageFormat::Jpeg).unwrap();
    let bytes = jpeg.into_inner();
    // Compare to the decoded JPEG so compression is identical in every case.
    let original = decode(&bytes).unwrap();
    let (w, h) = original.dimensions();
    assert_eq!((w, h), (6, 3));
    let mut exif=*b"\xff\xe1\x00\x22Exif\x00\x00II\x2a\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00";
    for orientation in 1..=8 {
        exif[28] = orientation;
        let mut tagged = bytes.clone();
        tagged.splice(2..2, exif);
        let actual = decode(&tagged).unwrap();
        assert_eq!(
            actual.dimensions(),
            if orientation >= 5 { (h, w) } else { (w, h) }
        );
        for (x, y, pixel) in original.enumerate_pixels() {
            let rx = w - 1 - x;
            let ry = h - 1 - y;
            let (column, row) = match orientation {
                1 => (x, y),
                2 => (rx, y),
                3 => (rx, ry),
                4 => (x, ry),
                5 => (y, x),
                6 => (ry, x),
                7 => (ry, rx),
                8 => (y, rx),
                _ => unreachable!(),
            };
            assert_eq!(
                actual.get_pixel(column, row),
                pixel,
                "orientation {orientation} at {x},{y}"
            );
        }
    }
}

#[test]
#[ignore = "requires local verified Gemma and synthetic Open Photo report"]
fn worker_parity_and_idle_revocation() {
    use std::{
        sync::Arc,
        time::{Duration, Instant},
    };
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let reference: serde_json::Value = serde_json::from_slice(
        &fs::read(std::env::var_os("OFFLINE_TEST_PARITY").unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(reference["syntheticOnly"], true);
    let f = Fixture::create();
    let sources = Arc::new(MediaSources::default());
    let token = f.connect(&sources);
    let worker = PhotoWorker::start(sources.clone(), token.clone(), bundle).unwrap();
    let deadline = Instant::now() + Duration::from_secs(180);
    let wait = || {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    let receive = |ticket: PhotoTicket| loop {
        if let Some(value) = ticket.try_result().unwrap() {
            break value;
        }
        wait();
    };
    let query = receive(worker.query("a completely red square").unwrap());
    let photo = receive(worker.photo("photos/0.png", 0).unwrap());
    compare(&reference["cases"][0]["query"], &query);
    compare(&reference["cases"][0]["image"], &photo);
    assert!(Lease::acquire().is_err());
    sources.close_native(&token);
    while Lease::acquire().is_err() {
        wait();
    }
    assert!(worker.query("red").is_err());
}

#[test]
#[ignore = "requires verified local model and synthetic Open Photo large reference"]
fn large_worker_switches() {
    use std::{
        sync::Arc,
        time::{Duration, Instant},
    };
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let report: serde_json::Value = serde_json::from_slice(
        &fs::read(std::env::var_os("OPENPHOTO_LARGE_REPORT").unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(report["kind"], "generated-gradient-6000x4000-cpu-v1");
    assert_eq!(report["key"], format!("{MODEL_KEY}:oriented-v2"));
    assert_eq!(report["syntheticOnly"], true);
    let large = {
        let rgb = RgbImage::from_fn(6000, 4000, |x, y| {
            image::Rgb([(x * 255 / 5999) as u8, (y * 255 / 3999) as u8, 64])
        });
        let mut png = Cursor::new(Vec::new());
        rgb.write_to(&mut png, ImageFormat::Png).unwrap();
        drop(rgb);
        assert!(png.get_ref().len() <= 4 * 1024 * 1024);
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("photos/gradient.png", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(png.get_ref()).unwrap();
        Fixture::from_bytes(zip.finish().unwrap().into_inner())
    };
    let small = Fixture::create();
    let sources = Arc::new(MediaSources::default());
    let a = small.connect(&sources);
    let b = large.connect(&sources);
    let member = "photos/gradient.png";
    let pixels = decode(&sources.native_photo(&b, member, 0).unwrap()).unwrap();
    assert_eq!(pixels.dimensions(), (6000, 4000));
    assert_eq!(
        report["rgbSha256"],
        format!("{:x}", Sha256::digest(pixels.as_raw()))
    );
    drop(pixels);
    let deadline = Instant::now() + Duration::from_secs(300);
    let wait = || {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    let receive = |ticket: PhotoTicket| loop {
        if let Some(value) = ticket.try_result().unwrap() {
            break value;
        }
        wait();
    };
    let prior_loads = worker::LOADS.load(Ordering::Relaxed);
    let mut worker = PhotoWorker::start(sources.clone(), a.clone(), bundle).unwrap();
    let text = "a colorful gradient landscape";
    let old = worker.query(text).unwrap();
    while !ACTIVE.load(Ordering::Acquire) {
        wait();
    }
    let queued = worker.photo("photos/0.png", 0).unwrap();
    worker.switch_source(b.clone()).unwrap();
    for ticket in [old, queued] {
        assert!(ticket.try_result().err().unwrap().contains("cancelled"));
    }
    let start = Instant::now();
    let photo = receive(worker.photo(member, 0).unwrap());
    let elapsed = start.elapsed();
    let query = receive(worker.query(text).unwrap());
    let delta = compare(&report["image"], &photo).max(compare(&report["query"], &query));
    println!("switch + load + 24 MP photo {elapsed:?}, max component delta {delta}");
    // Reuse a warm session. Queue an explicit query behind each background
    // photo, validating both results independently on every iteration.
    for pass in 1..=3 {
        let start = Instant::now();
        let background = worker.background_photo(member, 0).unwrap();
        while worker.has_pending() {
            wait();
        }
        let foreground = worker.query(text).unwrap();
        let submit = start.elapsed();
        let result = receive(foreground);
        let query_elapsed = start.elapsed();
        let delta =
            compare(&report["query"], &result).max(compare(&report["image"], &receive(background)));
        println!(
            "warm pair {pass} submit {submit:?} query {query_elapsed:?} complete {:?} max delta {delta}",
            start.elapsed()
        );
    }
    let running = worker.photo(member, 0).unwrap();
    while worker.has_pending() {
        wait();
    }
    let start = Instant::now();
    worker.switch_source(a.clone()).unwrap();
    assert!(running.try_result().err().unwrap().contains("cancelled"));
    compare(&report["query"], &receive(worker.query(text).unwrap()));
    println!("return to first source and query {:?}", start.elapsed());
    assert_eq!(worker::LOADS.load(Ordering::Relaxed) - prior_loads, 1);
    // The previous archive's member must no longer be accessible.
    let missing = sources.native_photo(&a, member, 0).unwrap_err();
    let stale = worker.photo(member, 0).unwrap();
    loop {
        match stale.try_result() {
            Ok(None) => wait(),
            Ok(Some(_)) => panic!("previous archive still accessible"),
            Err(error) => {
                assert_eq!(error, missing);
                break;
            }
        }
    }
    sources.close_native(&a);
    sources.close_native(&b);
    while ACTIVE.load(Ordering::Acquire) {
        wait();
    }
}

pub(super) fn check_pixels(
    sources: &MediaSources,
    token: &str,
    member: &str,
    index: usize,
    case: &serde_json::Value,
) {
    let pixels = decode(&sources.native_photo(token, member, index).unwrap()).unwrap();
    assert_eq!(case["width"], pixels.width());
    assert_eq!(case["height"], pixels.height());
    assert_eq!(
        case["rgbSha256"],
        format!("{:x}", Sha256::digest(pixels.as_raw()))
    );
}

pub(super) fn reference_archive(kind: &str, names: &[&str]) -> (Fixture, Vec<serde_json::Value>) {
    let dir = PathBuf::from(std::env::var_os("OP_VARIETY_DIR").unwrap());
    let reference: serde_json::Value =
        serde_json::from_slice(&fs::read(dir.join("reference.json")).unwrap()).unwrap();
    assert_eq!(reference["kind"], kind);
    assert_eq!(reference["syntheticOnly"], true);
    assert_eq!(reference["key"], format!("{MODEL_KEY}:oriented-v2"));
    let cases = reference["cases"].as_array().unwrap();
    assert_eq!(cases.len(), names.len());
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, case) in names.iter().zip(cases) {
        assert_eq!(case["name"], *name);
        let path = dir.join(name);
        assert!(fs::metadata(&path).unwrap().len() <= 4 * 1024 * 1024);
        let bytes = fs::read(path).unwrap();
        assert_eq!(case["sha256"], format!("{:x}", Sha256::digest(&bytes)));
        zip.start_file(format!("photos/{name}"), SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&bytes).unwrap();
    }
    (
        Fixture::from_bytes(zip.finish().unwrap().into_inner()),
        cases.clone(),
    )
}

#[test]
#[ignore = "requires the generated Open Photo oriented archive comparison and verified CPU bundle"]
fn varied_archive_worker_parity() {
    use std::{
        sync::Arc,
        time::{Duration, Instant},
    };
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let names = ["portrait.jpg", "wide.jpg", "alpha.png"];
    let (archive, cases) = reference_archive("oriented-archive-v1", &names);
    let sources = Arc::new(MediaSources::default());
    let token = archive.connect(&sources);
    let worker = PhotoWorker::start(sources.clone(), token.clone(), bundle).unwrap();
    let deadline = Instant::now() + Duration::from_secs(300);
    let wait = || {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    let receive = |ticket: PhotoTicket| loop {
        if let Some(value) = ticket.try_result().unwrap() {
            break value;
        }
        wait();
    };
    for (index, (name, case)) in names.iter().zip(cases).enumerate() {
        let member = format!("photos/{name}");
        check_pixels(&sources, &token, &member, index, &case);
        let start = Instant::now();
        let image = receive(worker.background_photo(&member, index).unwrap());
        let query = receive(worker.query(case["text"].as_str().unwrap()).unwrap());
        assert_eq!(image.space(), query.space());
        let delta = compare(&case["image"], &image).max(compare(&case["query"], &query));
        println!("{name} {:?} maximum delta {delta}", start.elapsed());
    }
    sources.close_native(&token);
    drop(worker);
    while ACTIVE.load(Ordering::Acquire) {
        wait();
    }
}

#[path = "desktop_tests.rs"]
mod desktop_tests;
