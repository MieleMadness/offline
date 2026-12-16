//! Generated ZIP only. Run in a dedicated process to isolate the model lease.
use super::*;
use crate::{tests::Fixture, DesktopPhotos, NativeVector};
use miele_photo_ai_native::Checkpoint;
use offline_lib::desktop_photos::{dispatch, PhotoProvider, Reply, Request};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Write},
    sync::OnceLock,
};
use zip::{write::SimpleFileOptions, ZipWriter};

pub(super) static EVENTS: OnceLock<mpsc::Sender<(Checkpoint, Instant)>> = OnceLock::new();

#[test]
#[ignore = "verified CPU bundle and generated eight-photo reference, real in-flight cancellation"]
fn cancellation_under_load() {
    let threads = std::env::var("OFFLINE_TEST_INTRA_THREADS")
        .unwrap_or_else(|_| "1".into())
        .parse()
        .unwrap();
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
    let (tx, rx) = mpsc::channel();
    EVENTS.set(tx).unwrap();
    let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let worker = PhotoWorker::start_with_options(
        sources.clone(),
        a.clone(),
        bundle.clone(),
        KEEP_WARM,
        crate::SessionOptions::new(true, threads).unwrap(),
    )
    .unwrap();
    let photos = DesktopPhotos::with_worker(sources.clone(), bundle, a.clone(), worker);
    let send = |request| tauri::async_runtime::block_on(dispatch(&sources, Some(&photos), request));
    let start = |token: &str, i: usize| {
        let at = Instant::now();
        let Reply::Pending {
            id,
            done: 0,
            total: 1,
        } = send(Request::Start {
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
        println!("threads {threads} hashers {load}");
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut polls = Vec::new();
        let mut observe = |token: &str, id: &str, expected: Checkpoint| loop {
            assert!(Instant::now() < deadline);
            let at = Instant::now();
            assert!(matches!(
                poll(token, id),
                Ok(Reply::Pending { done: 0, .. })
            ));
            polls.push(at.elapsed());
            if let Ok((point, time)) = rx.recv_timeout(Duration::from_millis(20)) {
                assert_eq!(point, expected);
                break time;
            }
        };
        let first = start(&a, 7);
        observe(&a, &first, Checkpoint::Vision);
        thread::sleep(Duration::from_millis(250));
        let stop_at = Instant::now();
        cancel(&first);
        let queued = start(&a, 1);
        cancel(&queued);
        let retry = start(&a, 2);
        cancel(&first);
        let end = observe(&a, &retry, Checkpoint::VisionFinished);
        let retry_vision = observe(&a, &retry, Checkpoint::Vision);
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
        assert!(observe(&b, &current, Checkpoint::VisionFinished) > switched);
        let resumed = observe(&b, &current, Checkpoint::Vision);
        println!(
            "switch to new vision {:?}",
            resumed.duration_since(switched)
        );
        observe(&b, &current, Checkpoint::VisionFinished);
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
        observe(&a, &closing, Checkpoint::Vision);
        thread::sleep(Duration::from_millis(250));
        let closed = Instant::now();
        sources.close_native(&a);
        photos.clear(Some(&a));
        assert!(poll(&a, &closing).is_err());
        println!("close returned {:?}", closed.elapsed());
        let (point, time) = rx.recv_timeout(Duration::from_secs(90)).unwrap();
        assert_eq!(point, Checkpoint::VisionFinished);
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
