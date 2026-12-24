//! Compare every vector from a full desktop ticket, including warm searches.
use super::*;

#[path = "cancellation_tests.rs"]
mod cancellation_tests;
use crate::tests::{compare, reference_archive};
use offline_lib::desktop_photos::LIMIT;

#[cfg(windows)]
fn memory(phase: &str) {
    use windows_sys::Win32::System::{
        ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
        Threading::GetCurrentProcess,
    };
    let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
    let size = std::mem::size_of_val(&counters) as u32;
    counters.cb = size;
    // SAFETY: current process only, with a writable extended counter buffer.
    let ok = unsafe {
        GetProcessMemoryInfo(
            GetCurrentProcess(),
            std::ptr::from_mut(&mut counters).cast(),
            size,
        )
    };
    assert_ne!(ok, 0);
    if phase == "model ready" {
        println!("startup peak commit {} bytes", counters.PeakPagefileUsage);
    }
    println!(
        "{phase} working set {} private {} peak working set {} bytes",
        counters.WorkingSetSize, counters.PrivateUsage, counters.PeakWorkingSetSize
    );
}

#[cfg(not(windows))]
fn memory(_: &str) {}

// Isolate admission and construction from decoding, query and image inference.
// Run each trial in a new process with the same foreground options as the worker.
#[cfg(windows)]
#[test]
#[ignore = "verified CPU bundle, isolated model startup with a generated archive"]
fn desktop_model_startup() {
    let fixture = crate::tests::Fixture::create();
    let sources = MediaSources::default();
    let token = fixture.connect(&sources);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let options = worker_options(automatic_threads())
        .unwrap()
        .with_parallel_cpu_load();
    let clock = phase_clock();
    let model = PhotoSearch::load_with_options(&sources, &token, &bundle, options, |point| {
        measure(&clock, point);
        Ok(())
    })
    .unwrap();
    assert!(model.session.has_vision());
    drop(model);
    memory("after startup release");
}

#[test]
#[ignore = "requires Open Photo's full synthetic batch and a verified CPU model"]
fn full_batch_archive_parity() {
    run_batch(false);
}

// Keep the process and runtime alive across complete worker lifetimes.
// Each pass checks one fresh model load, eight encodes, all reference
// vectors, warm reuse and the shortened idle eviction before returning.
#[test]
#[ignore = "four load/search/release cycles with the verified synthetic archive"]
fn repeated_model_release() {
    for cycle in 1..=4 {
        println!("model cycle {cycle}");
        run_batch(false);
        memory("after worker drop");
    }
}

#[test]
#[ignore = "128 warm searches and a real five-minute idle period with the verified CPU model"]
fn sustained_archive_search() {
    run_batch(true);
}

const NAMES: [&str; LIMIT] = [
    "portrait.jpg",
    "wide.jpg",
    "alpha.png",
    "half-turn.jpg",
    "flipped.jpg",
    "transpose.jpg",
    "transverse.jpg",
    "limit.jpg",
];
fn run_batch(sustained: bool) {
    let names = NAMES;
    let (archive, cases) = reference_archive("desktop-batch-v1", &names);
    let sources = Arc::new(MediaSources::default());
    let token = archive.connect(&sources);
    let members: Arc<[(String, usize)]> = names
        .iter()
        .enumerate()
        .map(|(index, name)| (format!("photos/{name}"), index))
        .collect();
    for ((member, index), case) in members.iter().zip(&cases) {
        crate::tests::check_pixels(&sources, &token, member, *index, case);
    }
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let keep_warm = if sustained {
        KEEP_WARM
    } else {
        Duration::from_secs(2)
    };
    // Compare CPU policies against the same pinned bundle in separate processes.
    let threads = std::env::var("OFFLINE_TEST_INTRA_THREADS").ok();
    let padded = std::env::var("OFFLINE_TEST_PADDED").as_deref() == Ok("1");
    let arena = std::env::var("OFFLINE_TEST_USE_ARENA").as_deref() == Ok("1");
    let uniform = std::env::var("OFFLINE_TEST_UNIFORM").as_deref() == Ok("1");
    let worker = if threads.is_some() || padded || arena || uniform {
        let count = threads.map_or_else(automatic_threads, |s| s.parse().unwrap());
        let mut options = crate::SessionOptions::new(true, count)
            .unwrap()
            .with_streamed_text_weights()
            .with_streamed_vision_weights();
        if !arena {
            options = options.without_cpu_arena();
        }
        if !padded {
            options = options.with_unpadded_vision();
        }
        if !uniform {
            options = options.with_balanced_cpu_scheduling();
        }
        println!("test settings threads {count} padded {padded} arena {arena} uniform {uniform}");
        PhotoWorker::start_with_options(
            sources.clone(),
            token.clone(),
            bundle,
            keep_warm,
            Some(options),
        )
    } else {
        PhotoWorker::start_with_idle_timeout(sources.clone(), token.clone(), bundle, keep_warm)
    }
    .unwrap();
    let loads = LOADS.load(Ordering::Relaxed);
    let encodes = ENCODED.load(Ordering::Relaxed);
    #[cfg(windows)]
    let reclaims = crate::RECLAIMS.load(Ordering::Relaxed);
    memory("before model");
    #[cfg(windows)]
    let cpu_start = process_cpu();
    let mut deadline = Instant::now() + Duration::from_secs(300);
    let mut timings = Vec::new();
    let passes = if sustained { 129 } else { LIMIT };
    let mut max_delta = 0_f64;
    for (pass, case) in cases.iter().cycle().take(passes).enumerate() {
        // The original eight searches retain their shared 300 s deadline.
        if pass % LIMIT == 0 && pass > 0 {
            deadline = Instant::now() + Duration::from_secs(300);
        }
        let begin = Instant::now();
        let ticket = worker
            .desktop_search(case["text"].as_str().unwrap(), members.clone())
            .unwrap();
        let receive = || loop {
            if let Some(value) = ticket.try_result().unwrap() {
                break value;
            }
            assert!(Instant::now() < deadline, "batch timed out at pass {pass}");
            thread::sleep(Duration::from_millis(20));
        };
        max_delta = max_delta.max(compare(&case["query"], &receive()));
        for (name, reference) in names.iter().zip(&cases) {
            max_delta = max_delta.max(compare(&reference["image"], &receive()));
            if pass == 0 {
                println!("received {name} at {:?}", begin.elapsed());
                memory(name);
            }
        }
        assert_eq!(ENCODED.load(Ordering::Relaxed) - encodes, LIMIT);
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
        let elapsed = begin.elapsed();
        assert!(Instant::now() < deadline);
        #[cfg(windows)]
        if pass == 0 {
            let cpu = process_cpu() - cpu_start;
            println!("first pass CPU {cpu:?}");
            println!(
                "mean busy cores {:.3}",
                cpu.as_secs_f64() / elapsed.as_secs_f64()
            );
        }
        if !sustained || pass == 0 {
            println!("pass {pass} {elapsed:?} max delta {max_delta:e}");
        } else {
            timings.push(elapsed);
            if pass % 32 == 0 {
                timings.sort_unstable();
                println!(
                    "warm through {pass} median {:?} p95 {:?} max {:?} max delta {max_delta:e}",
                    (timings[15] + timings[16]) / 2,
                    timings[30],
                    timings[31]
                );
                memory("warm block");
                timings.clear();
            }
        }
    }
    #[cfg(windows)]
    println!("total CPU {:?}", process_cpu() - cpu_start);
    #[cfg(windows)]
    assert_eq!(crate::RECLAIMS.load(Ordering::Relaxed), reclaims);
    memory("after warm searches");
    let idle = Instant::now();
    assert!(crate::ACTIVE.load(Ordering::Acquire));
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(
            idle.elapsed() < keep_warm + Duration::from_secs(15),
            "idle release timed out"
        );
        if !sustained {
            assert!(Instant::now() < deadline);
        }
        thread::sleep(Duration::from_millis(50));
    }
    let elapsed = idle.elapsed();
    println!("released after {elapsed:?}");
    // Polling can observe the final result slightly after the worker starts its timer.
    assert!(elapsed + REVOKE_POLL >= keep_warm, "premature eviction");
    #[cfg(windows)]
    assert_eq!(crate::RECLAIMS.load(Ordering::Relaxed), reclaims + 1);
    memory("after idle release");
    // The GPU runtime may return memory asynchronously after session teardown.
    // Keep the source connected and record both immediate and later readings.
    // Only this test thread waits. The worker remains free to accept a search.
    #[cfg(windows)]
    {
        let released = Instant::now();
        for second in [1, 3, 5] {
            thread::sleep(Duration::from_secs(second).saturating_sub(released.elapsed()));
            assert!(!crate::ACTIVE.load(Ordering::Acquire));
            memory(&format!("idle +{second}s"));
        }
    }
    sources.check_native(&token).unwrap();
    sources.close_native(&token);
    assert!(worker.query("red").is_err());
}

#[test]
#[ignore = "verified CPU bundle and generated eight-photo reference through the desktop dispatcher"]
fn distinct_desktop_rankings() {
    use crate::DesktopPhotos;
    use offline_lib::desktop_photos::{dispatch, PhotoProvider, Reply, Request};

    let (archive, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let token = archive.connect(&sources);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let photos = DesktopPhotos::new(sources.clone(), bundle);
    let send = |request| {
        tauri::async_runtime::block_on(dispatch(&sources, Some(&photos), request)).unwrap()
    };
    let loads = LOADS.load(Ordering::Relaxed);
    let encodes = ENCODED.load(Ordering::Relaxed);
    let deadline = Instant::now() + Duration::from_secs(300);
    let vector = |v: &serde_json::Value| {
        NativeVector::new(serde_json::from_value(v.clone()).unwrap()).unwrap()
    };
    for (pass, case) in cases.iter().enumerate() {
        let query = vector(&case["query"]);
        let mut expected: Vec<_> = NAMES
            .iter()
            .zip(&cases)
            .map(|(name, reference)| {
                (
                    crate::desktop::similarity(&query, &vector(&reference["image"])),
                    format!("photos/{name}"),
                )
            })
            .collect();
        expected.sort_by(|a, b| b.0.total_cmp(&a.0));

        let begin = Instant::now();
        let Reply::Reserved { id } = send(Request::Reserve {
            token: token.clone(),
        }) else {
            panic!("missing reservation")
        };
        let Reply::Pending {
            id,
            done: 0,
            total: LIMIT,
        } = send(Request::Start {
            token: token.clone(),
            id,
            query: case["text"].as_str().unwrap().into(),
        })
        else {
            panic!("missing full batch")
        };
        let mut progress = 0;
        let matches = loop {
            assert!(Instant::now() < deadline);
            match send(Request::Poll {
                token: token.clone(),
                id: id.clone(),
            }) {
                Reply::Pending {
                    done, total: LIMIT, ..
                } => {
                    assert!((progress..=LIMIT).contains(&done));
                    if done > progress {
                        println!("pass {pass} processed {done} at {:?}", begin.elapsed());
                        progress = done;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                Reply::Complete {
                    matches,
                    skipped: 0,
                } => break matches,
                _ => panic!("unexpected progress or skipped photos"),
            }
        };
        println!("ranked pass {pass} {:?}", begin.elapsed());
        assert_eq!(matches.len(), LIMIT);
        for (found, (score, id)) in matches.iter().zip(expected) {
            assert_eq!(found.id, id);
            assert_eq!(
                found.reason,
                format!("Visual similarity {score:.3} · EmbeddingGemma 2")
            );
        }
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
        assert_eq!(ENCODED.load(Ordering::Relaxed) - encodes, LIMIT);
    }
    sources.close_native(&token);
    photos.clear(Some(&token));
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
#[ignore = "verified CPU bundle and synthetic photos with distinct JPEG metadata"]
fn metadata_copy_first_search() {
    use crate::tests::Fixture;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};

    let (original, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let input = original.connect(&sources);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let mut members = Vec::new();
    let layout = [0, 1, 3, 7, 7, 3, 1, 0];
    for (i, index) in layout.into_iter().enumerate() {
        let bytes = sources
            .native_photo(&input, &format!("photos/{}", NAMES[index]), index)
            .unwrap();
        let path = format!("photos/{i}.jpg");
        zip.start_file(&path, SimpleFileOptions::default()).unwrap();
        assert_eq!(&bytes[..2], &[0xff, 0xd8]);
        zip.write_all(&bytes[..2]).unwrap();
        if i >= 4 {
            // JPEG COM changes the encoded hash, while preserving EXIF and pixels.
            zip.write_all(&[0xff, 0xfe, 0, 3, b'x']).unwrap();
        }
        zip.write_all(&bytes[2..]).unwrap();
        members.push((path, i));
    }
    sources.close_native(&input);
    let archive = Fixture::from_bytes(zip.finish().unwrap().into_inner());
    let token = archive.connect(&sources);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let worker = PhotoWorker::start(sources.clone(), token.clone(), bundle).unwrap();
    let members: Arc<[(String, usize)]> = members.into();
    let encodes = ENCODED.load(Ordering::Relaxed);
    let loads = LOADS.load(Ordering::Relaxed);
    for (pass, query) in cases.iter().take(2).enumerate() {
        #[cfg(windows)]
        let cpu = process_cpu();
        let start = Instant::now();
        let ticket = worker
            .desktop_search(query["text"].as_str().unwrap(), members.clone())
            .unwrap();
        let receive = || loop {
            assert!(start.elapsed() < Duration::from_secs(300));
            if let Some(v) = ticket.try_result().unwrap() {
                break v;
            }
            thread::sleep(Duration::from_millis(10));
        };
        let mut delta = compare(&query["query"], &receive());
        for index in layout {
            delta = delta.max(compare(&cases[index]["image"], &receive()));
        }
        let count = ENCODED.load(Ordering::Relaxed) - encodes;
        println!(
            "pass {pass} elapsed {:?} encodes {count} maximum delta {delta:e}",
            start.elapsed()
        );
        #[cfg(windows)]
        println!("pass {pass} CPU {:?}", process_cpu() - cpu);
        memory("after metadata search");
        assert_eq!(count, 4);
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
    }
    sources.close_native(&token);
    let closed = Instant::now();
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(closed.elapsed() < Duration::from_secs(15));
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
#[ignore = "generated large directory, eight distinct PNG files and no inference"]
fn large_directory_photo_reads() {
    use crate::tests::Fixture;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let mut items = vec![];
    for i in 0..25_000 {
        if i % 3125 == 0 {
            let name = format!("photos/{i}.png");
            let mut png = Cursor::new(Vec::new());
            image::RgbImage::from_pixel(16, 16, image::Rgb([items.len() as u8; 3]))
                .write_to(&mut png, image::ImageFormat::Png)
                .unwrap();
            zip.start_file(&name, options).unwrap();
            zip.write_all(png.get_ref()).unwrap();
            items.push((name, i, png.into_inner()));
        } else {
            zip.start_file(format!("text/{i}.txt"), options).unwrap();
        }
    }
    let archive = Fixture::from_bytes(zip.finish().unwrap().into_inner());
    let sources = MediaSources::default();
    let token = archive.connect(&sources);
    for trial in 0..3 {
        #[cfg(windows)]
        let cpu = process_cpu();
        let start = Instant::now();
        for (name, i, expected) in &items {
            assert_eq!(&sources.native_photo(&token, name, *i).unwrap(), expected);
        }
        println!("trial {trial} eight registered reads {:?}", start.elapsed());
        #[cfg(windows)]
        println!("process CPU {:?}", process_cpu() - cpu);
    }
    assert!(sources
        .native_photo(&token, &items[0].0, items[1].1)
        .is_err());
    sources.close_native(&token);
    assert!(sources.native_photo(&token, &items[0].0, 0).is_err());
}

// Both ZIPs use the same paths and indices. Four JPEGs differ and the PNG is
// byte-identical, so the encode counter also checks generation-scoped reuse.
#[test]
#[ignore = "four uncached archive passes over the verified Open Photo CPU batch"]
fn uncached_archive_switches() {
    use crate::tests::Fixture;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};

    let (original, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let input = original.connect(&sources);
    let layouts = [[0, 1, 3, 4, 2], [7, 6, 5, 0, 2]];
    let members: Arc<[(String, usize)]> = ["0.jpg", "1.jpg", "2.jpg", "3.jpg", "4.png"]
        .iter()
        .enumerate()
        .map(|(i, name)| (format!("photos/{name}"), i))
        .collect();
    let archives = layouts.map(|layout| {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for ((path, _), index) in members.iter().zip(layout) {
            let bytes = sources
                .native_photo(&input, &format!("photos/{}", NAMES[index]), index)
                .unwrap();
            zip.start_file(path.as_str(), SimpleFileOptions::default())
                .unwrap();
            zip.write_all(&bytes).unwrap();
        }
        Fixture::from_bytes(zip.finish().unwrap().into_inner())
    });
    sources.close_native(&input);
    let tokens = archives.each_ref().map(|archive| archive.connect(&sources));
    assert_ne!(tokens[0], tokens[1]);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    // This override is confined to this ignored test. No application setting.
    let threads = std::env::var("OFFLINE_TEST_INTRA_THREADS")
        .map(|value| value.parse::<usize>().expect("integer thread count"))
        .unwrap_or(1);
    let options = worker_options(threads).unwrap();
    println!("intra-op threads {threads}");
    let mut worker = PhotoWorker::start_with_options(
        sources.clone(),
        tokens[0].clone(),
        bundle,
        KEEP_WARM,
        Some(options),
    )
    .unwrap();
    let loads = LOADS.load(Ordering::Relaxed);
    let encodes = ENCODED.load(Ordering::Relaxed);
    memory("before switches");
    #[cfg(windows)]
    let cpu_start = process_cpu();
    let started = Instant::now();
    let mut delta = 0_f64;
    let mut previous: Option<PhotoTicket> = None;
    for (pass, query) in cases.iter().take(4).enumerate() {
        let active = pass % 2;
        let start = Instant::now();
        if let Some(old) = previous.take() {
            worker.switch_source(tokens[active].clone()).unwrap();
            assert!(old
                .try_result()
                .is_err_and(|error| error.contains("cancelled")));
        }
        let ticket = worker
            .desktop_search(query["text"].as_str().unwrap(), members.clone())
            .unwrap();
        let receive = || loop {
            assert!(
                start.elapsed() < Duration::from_secs(300),
                "timeout at pass {pass}"
            );
            if let Some(result) = ticket.try_result().unwrap() {
                break result;
            }
            thread::sleep(Duration::from_millis(20));
        };
        delta = delta.max(compare(&query["query"], &receive()));
        for index in layouts[active] {
            delta = delta.max(compare(&cases[index]["image"], &receive()));
            println!("pass {pass} {} at {:?}", NAMES[index], start.elapsed());
        }
        previous = Some(ticket);
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
        assert_eq!(
            ENCODED.load(Ordering::Relaxed) - encodes,
            members.len() * (pass + 1)
        );
        println!(
            "pass {pass} elapsed {:?} max delta {delta:e}",
            start.elapsed()
        );
        memory("after pass");
    }
    println!("four searches {:?}", started.elapsed());
    #[cfg(windows)]
    println!("process CPU {:?}", process_cpu() - cpu_start);
    for token in tokens {
        sources.close_native(&token);
    }
    let closed = Instant::now();
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(closed.elapsed() < Duration::from_secs(15));
        thread::sleep(Duration::from_millis(20));
    }
    println!("released after {:?}", closed.elapsed());
    memory("after close");
    assert!(worker.query("blue").is_err());
}

#[test]
#[ignore = "generated photos and verified local bundle, single requests and desktop reuse"]
fn mixed_photo_reuse() {
    let (archive, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let token = archive.connect(&sources);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let worker = PhotoWorker::start(sources.clone(), token.clone(), bundle).unwrap();
    let loads = LOADS.load(Ordering::Relaxed);
    let encoded = ENCODED.load(Ordering::Relaxed);
    let start = Instant::now();
    let receive = |ticket: &PhotoTicket| loop {
        assert!(start.elapsed() < Duration::from_secs(300));
        if let Some(vector) = ticket.try_result().unwrap() {
            break vector;
        }
        thread::sleep(Duration::from_millis(10));
    };
    let member = |i: usize| (format!("photos/{}", NAMES[i]), i);
    let search = |i: usize, indices: &[usize]| {
        let members: Vec<_> = indices.iter().copied().map(member).collect();
        let ticket = worker
            .desktop_search(cases[i]["text"].as_str().unwrap(), members.into())
            .unwrap();
        let mut delta = compare(&cases[i]["query"], &receive(&ticket));
        for index in indices {
            delta = delta.max(compare(&cases[*index]["image"], &receive(&ticket)));
        }
        delta
    };
    #[cfg(windows)]
    let cpu = process_cpu();
    // Load with desktop settings. Then request two other photos independently.
    let mut delta = search(0, &[0]);
    let background = worker.background_photo(&member(1).0, 1).unwrap();
    delta = delta.max(compare(&cases[1]["image"], &receive(&background)));
    let single = worker.photo(&member(2).0, 2).unwrap();
    delta = delta.max(compare(&cases[2]["image"], &receive(&single)));
    assert_eq!(ENCODED.load(Ordering::Relaxed) - encoded, 3);
    let batch = Instant::now();
    #[cfg(windows)]
    let batch_cpu = process_cpu();
    delta = delta.max(search(1, &[2, 0, 1]));
    println!("overlapping search {:?}", batch.elapsed());
    #[cfg(windows)]
    println!("overlapping CPU {:?}", process_cpu() - batch_cpu);
    let repeat = worker.photo(&member(0).0, 0).unwrap();
    delta = delta.max(compare(&cases[0]["image"], &receive(&repeat)));
    println!(
        "mixed elapsed {:?} maximum delta {delta:e}",
        start.elapsed()
    );
    #[cfg(windows)]
    println!("mixed CPU {:?}", process_cpu() - cpu);
    memory("after mixed requests");
    // A hit must still pass archive member/index validation.
    let wrong = worker.photo(&member(1).0, 2).unwrap();
    loop {
        assert!(start.elapsed() < Duration::from_secs(300));
        match wrong.try_result() {
            Err(_) => break,
            Ok(Some(_)) => panic!("invalid member served from cache"),
            Ok(None) => thread::sleep(Duration::from_millis(10)),
        }
    }
    assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
    assert_eq!(ENCODED.load(Ordering::Relaxed) - encoded, 3);
    sources.close_native(&token);
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(start.elapsed() < Duration::from_secs(300));
        thread::sleep(Duration::from_millis(10));
    }
    assert!(single.try_result().is_err());
}

// Sum user and kernel time across the worker and the runtime's internal threads.
#[cfg(windows)]
fn process_cpu() -> Duration {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::Threading::{GetCurrentProcess, GetProcessTimes},
    };
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
    // SAFETY: all output buffers live for the call and the handle refers to this process.
    let ok = unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    };
    assert_ne!(ok, 0);
    let ticks = |t: FILETIME| (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    Duration::from_nanos((ticks(kernel) + ticks(user)) * 100)
}

pub(super) fn observe_interruption(error: &str) {
    if error.to_ascii_lowercase().contains("terminat") {
        cancellation_tests::record(cancellation_tests::Event::Interrupted);
    }
}

// Only synthetic test jobs reach this clock. Capture CPU time across all
// runtime threads. Compare in isolated processes, with any load outside them.
pub(super) struct PhaseClock {
    wall: std::cell::Cell<Instant>,
    #[cfg(windows)]
    cpu: std::cell::Cell<Duration>,
}

pub(super) fn phase_clock() -> PhaseClock {
    PhaseClock {
        wall: std::cell::Cell::new(Instant::now()),
        #[cfg(windows)]
        cpu: std::cell::Cell::new(Duration::ZERO),
    }
}

pub(super) fn measure(clock: &PhaseClock, point: miele_photo_ai_native::Checkpoint) {
    use miele_photo_ai_native::Checkpoint::*;
    match point {
        Vision => cancellation_tests::record(cancellation_tests::Event::Vision),
        VisionFinished => cancellation_tests::record(cancellation_tests::Event::VisionFinished),
        _ => {}
    }
    // Admission can overlap construction. Log cumulative checkpoints and
    // leave the end-to-end load clock running until Ready.
    if matches!(
        point,
        LoadEnvironment | LoadText | LoadVision | LoadTokenizer
    ) {
        println!(
            "load reached {point:?} {} us",
            clock.wall.get().elapsed().as_micros()
        );
    }
    // Start graph counters at their own checkpoints. Exclude model loading,
    // disk access, image preparation and time waiting for the next search.
    #[cfg(windows)]
    if matches!(point, VerifyBundle | Query | Vision | ImageText) {
        clock.cpu.set(process_cpu());
    }
    let phase = match point {
        Query | ImageText => {
            clock.wall.set(Instant::now());
            return;
        }
        Ready => "load",
        QueryFinished => "query",
        PrepareImage => "archive and decode",
        Vision => "preprocess",
        VisionFinished => "vision",
        ImageFinished => "image text",
        _ => return,
    };
    let now = Instant::now();
    let elapsed = now - clock.wall.replace(now);
    #[cfg(windows)]
    if point == Ready {
        let cpu = process_cpu() - clock.cpu.get();
        println!("startup CPU {} us", cpu.as_micros());
        memory("model ready");
    }
    #[cfg(windows)]
    if matches!(point, QueryFinished | VisionFinished | ImageFinished) {
        let cpu = process_cpu() - clock.cpu.get();
        println!(
            "graph {phase} wall {} cpu {} us",
            elapsed.as_micros(),
            cpu.as_micros()
        );
    }
    println!("phase {phase} {} us", elapsed.as_micros());
}
