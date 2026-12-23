//! Generated ZIP only. Run in a dedicated process to isolate the model lease.
use super::*;
use crate::{tests::Fixture, DesktopPhotos, NativeVector};
use offline_lib::desktop_photos::{dispatch, PhotoProvider, Reply, Request};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, ZipWriter};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Event {
    Vision,
    VisionFinished,
    Interrupted,
}

// A scheduled stop can land in the final image-text graph on faster GPUs.
// Accept the completed vision stage only immediately before an actual runtime
// interruption. Never accept completion alone or a replacement starting first.
fn expect_event(expected: Event, mut next: impl FnMut() -> (Event, Instant)) -> Instant {
    let mut observed = next();
    if expected == Event::Interrupted && observed.0 == Event::VisionFinished {
        println!("vision ended before interruption, checking image-text cancellation");
        observed = next();
    }
    assert_eq!(observed.0, expected);
    observed.1
}

#[test]
fn stop_requires_an_interrupted_graph_even_after_vision_finishes() {
    let early = Instant::now();
    let late = early + Duration::from_millis(1);
    for mut events in [
        vec![(Event::Interrupted, late)],
        vec![(Event::Interrupted, late), (Event::VisionFinished, early)],
    ] {
        assert_eq!(
            expect_event(Event::Interrupted, || events.pop().unwrap()),
            late
        );
        assert!(events.is_empty());
    }
}

#[test]
#[should_panic(expected = "Interrupted")]
fn replacement_does_not_count_as_an_interruption() {
    let mut events = [Event::VisionFinished, Event::Vision].into_iter();
    expect_event(Event::Interrupted, || {
        (events.next().unwrap(), Instant::now())
    });
}

static EVENTS: Mutex<Option<mpsc::Sender<(Event, Instant)>>> = Mutex::new(None);

fn observe_graphs() -> mpsc::Receiver<(Event, Instant)> {
    let (tx, rx) = mpsc::channel();
    *EVENTS.lock().unwrap() = Some(tx);
    rx
}

pub(super) fn record(event: Event) {
    if let Some(tx) = EVENTS.lock().unwrap().as_ref() {
        let _ = tx.send((event, Instant::now()));
    }
}

#[test]
#[ignore = "verified CPU bundle and generated eight-photo reference, real in-flight cancellation"]
fn cancellation_under_load() {
    let threads = std::env::var("OFFLINE_TEST_INTRA_THREADS")
        .ok()
        .map(|value| value.parse::<usize>().unwrap());
    let load: usize = std::env::var("OFFLINE_TEST_HASHERS")
        .unwrap_or_else(|_| "2".into())
        .parse()
        .unwrap();
    assert!(load <= 4);
    let (original, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let input = original.connect(&sources);
    let name = "photos/same.jpg";
    let archives = [7, 0].map(|i| {
        let bytes = sources
            .native_photo(&input, &format!("photos/{}", NAMES[i]), i)
            .unwrap();
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(&bytes).unwrap();
        Fixture::from_bytes(zip.finish().unwrap().into_inner())
    });
    sources.close_native(&input);
    let [a, b] = archives.each_ref().map(|archive| archive.connect(&sources));
    let rx = observe_graphs();
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let worker = PhotoWorker::start_with_options(
        sources.clone(),
        a.clone(),
        bundle.clone(),
        KEEP_WARM,
        threads.map(|n| worker_options(n).unwrap()),
    )
    .unwrap();
    let photos = DesktopPhotos::with_worker(sources.clone(), bundle, a.clone(), worker);
    let send = |request| tauri::async_runtime::block_on(dispatch(&sources, Some(&photos), request));
    let start = |token: &str, i: usize| {
        let at = Instant::now();
        let Reply::Reserved { id } = send(Request::Reserve {
            token: token.into(),
        })
        .unwrap() else {
            panic!("missing scan reservation")
        };
        let Reply::Pending {
            id,
            done: 0,
            total: 1,
        } = send(Request::Start {
            id,
            token: token.into(),
            query: cases[i]["text"].as_str().unwrap().into(),
        })
        .unwrap()
        else {
            panic!("missing ticket")
        };
        println!("start returned {:?}", at.elapsed());
        id
    };
    let poll = |token: &str, id: &str| {
        send(Request::Poll {
            token: token.into(),
            id: id.into(),
        })
    };
    let cancel = |id: &str| {
        let now = Instant::now();
        assert!(matches!(
            send(Request::Cancel {
                token: a.clone(),
                id: id.into()
            }),
            Ok(Reply::Cancelled)
        ));
        println!("cancel returned {:?}", now.elapsed());
        assert!(poll(&a, id).is_err());
    };
    let loads = LOADS.load(Ordering::Relaxed);
    let encoded = ENCODED.load(Ordering::Relaxed);
    let stop = AtomicBool::new(false);
    // The guard stops CPU work on assertion failure before scoped threads join.
    struct Stop<'a>(&'a AtomicBool);
    impl Drop for Stop<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::Release);
        }
    }
    thread::scope(|scope| {
        let _stop = Stop(&stop);
        let ready = std::sync::Barrier::new(load + 1);
        let ready = Arc::new(ready);
        for _ in 0..load {
            let barrier = ready.clone();
            let running = &stop;
            scope.spawn(move || {
                let bytes = vec![0x53; 1024 * 1024];
                let mut count = 0_u64;
                barrier.wait();
                while !running.load(Ordering::Acquire) {
                    std::hint::black_box(Sha256::digest(&bytes));
                    count += 1;
                }
                println!("hashed {count} MiB");
            });
        }
        ready.wait();
        println!("thread override {threads:?} hashers {load}");
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut polls = Vec::new();
        let mut observe = |token: &str, id: &str, expected: Event| {
            expect_event(expected, || loop {
                assert!(Instant::now() < deadline);
                let at = Instant::now();
                assert!(matches!(
                    poll(token, id),
                    Ok(Reply::Pending { done: 0, .. })
                ));
                polls.push(at.elapsed());
                if let Ok((point, time)) = rx.recv_timeout(Duration::from_millis(20)) {
                    break (point, time);
                }
            })
        };
        let first = start(&a, 7);
        observe(&a, &first, Event::Vision);
        thread::sleep(Duration::from_millis(250));
        let stop_at = Instant::now();
        cancel(&first);
        let queued = start(&a, 1);
        cancel(&queued);
        let retry = start(&a, 2);
        cancel(&first);
        let end = observe(&a, &retry, Event::Interrupted);
        let retry_vision = observe(&a, &retry, Event::Vision);
        println!(
            "stop to graph end {:?}, retry vision {:?}",
            end.duration_since(stop_at),
            retry_vision.duration_since(stop_at)
        );
        assert!(end > stop_at);
        thread::sleep(Duration::from_millis(250));
        let switched = Instant::now();
        let current = start(&b, 0);
        assert!(poll(&a, &retry).is_err());
        assert!(observe(&b, &current, Event::Interrupted) > switched);
        let resumed = observe(&b, &current, Event::Vision);
        println!(
            "switch to new vision {:?}",
            resumed.duration_since(switched)
        );
        observe(&b, &current, Event::VisionFinished);
        loop {
            assert!(Instant::now() < deadline);
            match poll(&b, &current).unwrap() {
                Reply::Pending { .. } => thread::sleep(Duration::from_millis(20)),
                Reply::Complete {
                    matches,
                    skipped: 0,
                } => {
                    assert_eq!(matches.len(), 1);
                    assert_eq!(matches[0].id, name);
                    let vector = |key: &str| {
                        NativeVector::new(serde_json::from_value(cases[0][key].clone()).unwrap())
                            .unwrap()
                    };
                    let score = crate::desktop::similarity(&vector("image"), &vector("query"));
                    assert_eq!(
                        matches[0].reason,
                        format!("Visual similarity {score:.3} · EmbeddingGemma 2")
                    );
                    println!("switch to ranked result {:?}", switched.elapsed());
                    break;
                }
                _ => panic!("bad replacement result"),
            }
        }
        let closing = start(&a, 7);
        observe(&a, &closing, Event::Vision);
        thread::sleep(Duration::from_millis(250));
        let closed = Instant::now();
        sources.close_native(&a);
        photos.clear(Some(&a));
        assert!(poll(&a, &closing).is_err());
        println!("close returned {:?}", closed.elapsed());
        let time = expect_event(Event::Interrupted, || {
            rx.recv_timeout(Duration::from_secs(90)).unwrap()
        });
        assert!(time > closed);
        while crate::ACTIVE.load(Ordering::Acquire) {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(10));
        }
        polls.sort_unstable();
        println!(
            "close to release {:?}, {} polls p95 {:?} max {:?}",
            closed.elapsed(),
            polls.len(),
            polls[(polls.len() * 95).div_ceil(100) - 1],
            polls.last().unwrap()
        );
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
        assert_eq!(ENCODED.load(Ordering::Relaxed) - encoded, 1);
        sources.close_native(&b);
        memory("after revocation");
    });
}

#[test]
#[ignore = "verified CPU bundle and generated photos, standalone image cancellation"]
fn stop_single_and_background_images() {
    let (archive, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let token = archive.connect(&sources);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let worker = PhotoWorker::start(sources.clone(), token.clone(), bundle).unwrap();
    let events = observe_graphs();
    let event = |expected| {
        expect_event(expected, || {
            events.recv_timeout(Duration::from_secs(90)).unwrap()
        })
    };
    let encoded = ENCODED.load(Ordering::Relaxed);
    let name = format!("photos/{}", NAMES[0]);
    for background in [true, false] {
        let ticket = if background {
            worker.background_photo(&name, 0)
        } else {
            worker.photo(&name, 0)
        }
        .unwrap();
        event(Event::Vision);
        thread::sleep(Duration::from_millis(100));
        let stop = Instant::now();
        drop(ticket);
        let interrupted = event(Event::Interrupted);
        assert!(interrupted >= stop);
        println!(
            "single background {background} interruption {:?}",
            interrupted - stop
        );
        assert_eq!(ENCODED.load(Ordering::Relaxed), encoded);
    }
    let replacement = worker
        .desktop_search(cases[0]["text"].as_str().unwrap(), vec![(name, 0)].into())
        .unwrap();
    event(Event::Vision);
    event(Event::VisionFinished);
    let deadline = Instant::now() + Duration::from_secs(90);
    for key in ["query", "image"] {
        loop {
            assert!(Instant::now() < deadline);
            if let Some(value) = replacement.try_result().unwrap() {
                compare(&cases[0][key], &value);
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    assert_eq!(ENCODED.load(Ordering::Relaxed), encoded + 1);
    sources.close_native(&token);
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
#[ignore = "verified CPU bundle and generated eight-photo reference, repeated same-source retries"]
fn repeated_same_archive_restarts() {
    let (archive, cases) = reference_archive("desktop-batch-v1", &NAMES);
    let sources = Arc::new(MediaSources::default());
    let token = archive.connect(&sources);
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let worker = PhotoWorker::start(sources.clone(), token.clone(), bundle).unwrap();
    let events = observe_graphs();
    let loads = LOADS.load(Ordering::Relaxed);
    let encoded = ENCODED.load(Ordering::Relaxed);
    let deadline = Instant::now() + Duration::from_secs(300);
    let event = |expected| {
        expect_event(expected, || {
            events
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap()
        })
    };
    let receive = |ticket: &PhotoTicket| loop {
        assert!(Instant::now() < deadline);
        if let Some(value) = ticket.try_result().unwrap() {
            break value;
        }
        thread::sleep(Duration::from_millis(10));
    };
    let start = |index: usize| {
        worker
            .desktop_search(
                cases[index]["text"].as_str().unwrap(),
                vec![(format!("photos/{}", NAMES[7]), 7)].into(),
            )
            .unwrap()
    };

    // The first job fixes session policy. Warm the desktop path on a different
    // photo, keeping its finished ticket alive until the replacement runs.
    let old = worker
        .desktop_search(
            cases[0]["text"].as_str().unwrap(),
            vec![(format!("photos/{}", NAMES[0]), 0)].into(),
        )
        .unwrap();
    compare(&cases[0]["query"], &receive(&old));
    compare(&cases[0]["image"], &receive(&old));
    event(Event::Vision);
    event(Event::VisionFinished);
    let encoded = encoded + 1;
    assert_eq!(ENCODED.load(Ordering::Relaxed), encoded);
    let mut ticket = start(0);
    event(Event::Vision);
    drop(old);
    for (i, delay) in [40, 125, 250, 500, 250, 125].into_iter().enumerate() {
        thread::sleep(Duration::from_millis(delay));
        let stopped = Instant::now();
        drop(ticket);
        ticket = start(i + 1);
        let interrupted = event(Event::Interrupted);
        let next = event(Event::Vision);
        assert!(interrupted >= stopped);
        assert_eq!(ENCODED.load(Ordering::Relaxed), encoded);
        println!(
            "retry {} interruption {:?} next vision {:?}",
            i + 1,
            interrupted - stopped,
            next - stopped
        );
    }
    // Exercise the second graph even when all six timed stops hit vision.
    // Wait for this ticket's vision output, then cancel during image-text.
    event(Event::VisionFinished);
    thread::sleep(Duration::from_millis(40));
    let stopped = Instant::now();
    drop(ticket);
    ticket = start(6);
    let interrupted = event(Event::Interrupted);
    let next = event(Event::Vision);
    assert!(interrupted >= stopped);
    assert_eq!(ENCODED.load(Ordering::Relaxed), encoded);
    println!(
        "image-text interruption {:?} next vision {:?}",
        interrupted - stopped,
        next - stopped
    );
    event(Event::VisionFinished);
    compare(&cases[6]["query"], &receive(&ticket));
    compare(&cases[7]["image"], &receive(&ticket));
    let cached = start(7);
    drop(ticket);
    compare(&cases[7]["query"], &receive(&cached));
    compare(&cases[7]["image"], &receive(&cached));
    assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
    assert_eq!(ENCODED.load(Ordering::Relaxed) - encoded, 1);
    assert!(events.try_recv().is_err());
    sources.close_native(&token);
    while crate::ACTIVE.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(20));
    }
    memory("after restarts");
}
