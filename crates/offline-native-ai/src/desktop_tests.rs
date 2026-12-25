use super::Fixture;
use crate::{DesktopPhotos, MediaSources};
use offline_lib::desktop_photos::{dispatch, PhotoProvider, Reply, Request, LIMIT};
use std::{
    io::{Cursor, Write},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use zip::{write::SimpleFileOptions, ZipWriter};

fn send(
    sources: &MediaSources,
    provider: &DesktopPhotos,
    request: Request,
) -> Result<Reply, String> {
    tauri::async_runtime::block_on(dispatch(sources, Some(provider), request))
}

fn reserve(sources: &MediaSources, provider: &DesktopPhotos, token: &str) -> String {
    match send(
        sources,
        provider,
        Request::Reserve {
            token: token.into(),
        },
    )
    .unwrap()
    {
        Reply::Reserved { id } => id,
        _ => panic!("missing scan reservation"),
    }
}

#[test]
fn only_the_current_unclaimed_reservation_can_scan() {
    let sources = MediaSources::default();
    let photos = DesktopPhotos::new(
        Arc::new(sources.clone()),
        PathBuf::from("missing-test-model"),
    );
    let fixture = Fixture::create();
    let a = fixture.connect(&sources);
    let b = fixture.connect(&sources);
    let begin = |token: &str, id: &str| {
        send(
            &sources,
            &photos,
            Request::Start {
                token: token.into(),
                id: id.into(),
                query: "green".into(),
            },
        )
    };
    let stale = reserve(&sources, &photos, &a);
    let current = reserve(&sources, &photos, &a);
    assert!(begin(&a, &stale).is_err());
    assert!(begin(&b, &current).is_err());
    send(
        &sources,
        &photos,
        Request::Cancel {
            token: a.clone(),
            id: stale,
        },
    )
    .unwrap();
    assert!(matches!(begin(&a, &current), Ok(Reply::Pending { .. })));
    assert!(begin(&a, &current).is_err());
    let stopped = reserve(&sources, &photos, &a);
    send(
        &sources,
        &photos,
        Request::Cancel {
            token: a.clone(),
            id: stopped.clone(),
        },
    )
    .unwrap();
    assert!(begin(&a, &stopped).is_err());
    let reset = reserve(&sources, &photos, &b);
    photos.clear(None);
    assert!(begin(&b, &reset).is_err());
    sources.close_native(&a);
    sources.close_native(&b);
}

fn start(sources: &MediaSources, provider: &DesktopPhotos, token: &str, total: usize) -> String {
    let reply = send(
        sources,
        provider,
        Request::Start {
            token: token.into(),
            id: reserve(sources, provider, token),
            query: "a colorful gradient landscape".into(),
        },
    )
    .unwrap();
    let Reply::Pending {
        id,
        done,
        total: found,
    } = reply
    else {
        panic!("missing ticket")
    };
    assert_eq!((done, found), (0, total));
    id
}

#[test]
#[ignore = "generated 60,000-entry directory with photos at the end, no inference"]
fn large_directory_scan_cancellation() {
    use std::{
        future::Future,
        task::{Context, Waker},
    };
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for i in 0..60_000 {
        zip.start_file(format!("text/{i}.txt"), options).unwrap();
    }
    for i in 0..LIMIT {
        zip.start_file(format!("photos/{i}.jpg"), options).unwrap();
        zip.write_all(b"scan only").unwrap();
    }
    let archive = Fixture::from_bytes(zip.finish().unwrap().into_inner());
    let sources = MediaSources::default();
    let token = archive.connect(&sources);
    let photos = DesktopPhotos::new(
        Arc::new(sources.clone()),
        PathBuf::from("missing-test-model"),
    );
    let cancel = |id: &str| {
        send(
            &sources,
            &photos,
            Request::Cancel {
                token: token.clone(),
                id: id.into(),
            },
        )
        .unwrap()
    };
    for delay in [0, 2, 5, 10] {
        let id = reserve(&sources, &photos, &token);
        let mut scan = Box::pin(dispatch(
            &sources,
            Some(&photos),
            Request::Start {
                token: token.clone(),
                id: id.clone(),
                query: "green".into(),
            },
        ));
        // Submit the blocking read before Stop. No extra timer or worker is
        // needed to race the host's actual file-read future.
        assert!(scan
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending());
        std::thread::sleep(Duration::from_millis(delay));
        let stopped = Instant::now();
        assert!(matches!(cancel(&id), Reply::Cancelled));
        let acknowledged = stopped.elapsed();
        assert_eq!(
            tauri::async_runtime::block_on(scan).unwrap_err(),
            "Photo scan cancelled"
        );
        println!(
            "cancel at {delay} ms, ack {acknowledged:?}, drained {:?}",
            stopped.elapsed()
        );
    }
    // A cache hit also reopens the directory to validate the member. Time the
    // handoff from an in-progress member read to a new scan on the same handle.
    for delay in [0, 2, 5, 10] {
        use std::sync::atomic::{AtomicBool, Ordering};
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let (entered, wait) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let first = std::cell::Cell::new(true);
            let reading = scope.spawn(|| {
                sources.native_photo_checked(&token, "photos/0.jpg", 60_000, move || {
                    if first.replace(false) {
                        entered.send(()).unwrap();
                    }
                    flag.load(Ordering::Acquire)
                })
            });
            wait.recv_timeout(Duration::from_secs(10)).unwrap();
            std::thread::sleep(Duration::from_millis(delay));
            let now = Instant::now();
            stop.store(true, Ordering::Release);
            assert_eq!(
                reading.join().unwrap().unwrap_err(),
                "Native photo search cancelled"
            );
            let drained = now.elapsed();
            let id = start(&sources, &photos, &token, LIMIT);
            println!(
                "member stop at {delay} ms, drained {drained:?}, next ticket {:?}",
                now.elapsed()
            );
            cancel(&id);
        });
    }
    for _ in 0..3 {
        let begin = Instant::now();
        let id = start(&sources, &photos, &token, LIMIT);
        println!("scan to ticket {:?}", begin.elapsed());
        cancel(&id);
    }
    sources.close_native(&token);
    photos.clear(None);
}

#[test]
fn desktop_scopes_requests_to_the_active_source_and_job() {
    let sources = MediaSources::default();
    let photos = DesktopPhotos::new(
        Arc::new(sources.clone()),
        PathBuf::from("missing-test-model"),
    );
    assert!(matches!(
        tauri::async_runtime::block_on(dispatch(&sources, None, Request::Status)),
        Ok(Reply::Status { enabled: false })
    ));
    assert!(matches!(
        send(&sources, &photos, Request::Status),
        Ok(Reply::Status { enabled: true })
    ));
    let f = Fixture::create();
    let a = f.connect(&sources);
    let b = f.connect(&sources);
    assert!(send(
        &sources,
        &photos,
        Request::Start {
            token: a.clone(),
            id: reserve(&sources, &photos, &a),
            query: "  ".into()
        }
    )
    .is_err());
    let first = start(&sources, &photos, &a, 3);
    sources.close_native(&a);
    photos.clear(Some(&a));
    let next = start(&sources, &photos, &b, 3);
    let poll = |token: &str, id: &str| {
        send(
            &sources,
            &photos,
            Request::Poll {
                token: token.into(),
                id: id.into(),
            },
        )
    };
    assert!(poll(&a, &first).is_err());
    assert!(poll(&a, &next).is_err());
    send(
        &sources,
        &photos,
        Request::Cancel {
            token: b.clone(),
            id: next.clone(),
        },
    )
    .unwrap();
    assert!(poll(&b, &next).unwrap_err().contains("cancelled"));
    let active = start(&sources, &photos, &b, 3);
    photos.clear(None);
    assert!(poll(&b, &active).is_err());
    sources.close_native(&a);
    assert!(send(
        &sources,
        &photos,
        Request::Start {
            token: a,
            id: "closed".into(),
            query: "landscape".into()
        }
    )
    .is_err());
    sources.close_native(&b);
}

/// Closes the archive inside the host's own call, at the last moment before it
/// could publish. Real locking has the same effect from another thread.
#[derive(Default)]
struct ClosingProvider {
    scans: offline_lib::desktop_photos::PhotoScans,
    calls: std::sync::atomic::AtomicUsize,
    started: std::sync::atomic::AtomicUsize,
    close_at_scan: Option<usize>,
    sources: MediaSources,
    token: String,
}

impl PhotoProvider for ClosingProvider {
    fn scans(&self) -> &offline_lib::desktop_photos::PhotoScans {
        use std::sync::atomic::Ordering::Relaxed;
        if self.close_at_scan == Some(self.calls.fetch_add(1, Relaxed)) {
            self.sources.close_native(&self.token);
        }
        &self.scans
    }
    fn start(
        &self,
        _: String,
        id: String,
        _: &str,
        members: Vec<(String, usize)>,
    ) -> Result<Reply, String> {
        self.started
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(Reply::Pending {
            id,
            done: 0,
            total: members.len(),
        })
    }
    fn poll(&self, _: &str, _: &str) -> Result<Reply, String> {
        if self.close_at_scan.is_none() {
            self.sources.close_native(&self.token);
        }
        Ok(Reply::Complete {
            matches: vec![],
            skipped: 0,
        })
    }
    fn cancel(&self, _: &str, _: &str) {}
    fn clear(&self, _: Option<&str>) {}
}

#[test]
fn host_discards_a_scan_or_result_that_finishes_after_the_archive_closed() {
    use std::sync::atomic::Ordering::Relaxed;
    let fixture = Fixture::create();
    // Reserve, claim and publish each ask for the scan slot once, in this order.
    for close_at_scan in [Some(2), None, Some(usize::MAX)] {
        let sources = MediaSources::default();
        let token = fixture.connect(&sources);
        let provider = ClosingProvider {
            close_at_scan,
            sources: sources.clone(),
            token: token.clone(),
            ..Default::default()
        };
        let call =
            |request| tauri::async_runtime::block_on(dispatch(&sources, Some(&provider), request));
        let Reply::Reserved { id } = call(Request::Reserve {
            token: token.clone(),
        })
        .unwrap() else {
            panic!("missing scan reservation")
        };
        let begun = call(Request::Start {
            token: token.clone(),
            id: id.clone(),
            query: "green".into(),
        });
        if close_at_scan == Some(2) {
            assert!(begun.unwrap_err().contains("closed"));
            assert_eq!(provider.started.load(Relaxed), 0);
            continue;
        }
        assert!(matches!(begun, Ok(Reply::Pending { total: 3, .. })));
        let reply = call(Request::Poll {
            token: token.clone(),
            id,
        });
        if close_at_scan.is_none() {
            assert!(reply.unwrap_err().contains("closed"));
        } else {
            // The same result is delivered while the archive is still open.
            assert!(matches!(reply, Ok(Reply::Complete { .. })));
            sources.close_native(&token);
        }
    }
}

#[test]
#[ignore = "generated 24 MP ZIP and verified local CPU model"]
fn desktop_large_photo_search() {
    use image::{ImageFormat, RgbImage};
    let model = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
    let report: serde_json::Value = serde_json::from_slice(
        &std::fs::read(std::env::var_os("OPENPHOTO_LARGE_REPORT").unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(report["syntheticOnly"], true);
    assert_eq!(report["kind"], "generated-gradient-6000x4000-cpu-v1");
    let rgb = RgbImage::from_fn(6000, 4000, |x, y| {
        image::Rgb([(x * 255 / 5999) as u8, (y * 255 / 3999) as u8, 64])
    });
    let mut png = Cursor::new(Vec::new());
    rgb.write_to(&mut png, ImageFormat::Png).unwrap();
    drop(rgb);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for i in 0..=LIMIT {
        zip.start_file(format!("photos/test-{i}.png"), SimpleFileOptions::default())
            .unwrap();
        zip.write_all(if i == 1 {
            b"invalid"
        } else {
            png.get_ref().as_slice()
        })
        .unwrap();
    }
    let f = Fixture::from_bytes(zip.finish().unwrap().into_inner());
    let sources = MediaSources::default();
    let token = f.connect(&sources);
    let photos = DesktopPhotos::new(Arc::new(sources.clone()), model);
    let initial = crate::worker::ENCODED.load(std::sync::atomic::Ordering::Relaxed);
    let id = start(&sources, &photos, &token, LIMIT);
    let time = Instant::now();
    let deadline = time + Duration::from_secs(300);
    let mut previous = 0;
    loop {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(150));
        match send(
            &sources,
            &photos,
            Request::Poll {
                token: token.clone(),
                id: id.clone(),
            },
        )
        .unwrap()
        {
            Reply::Pending {
                done,
                total,
                id: current,
            } => {
                assert_eq!(current, id);
                assert_eq!(total, LIMIT);
                assert!(done >= previous);
                if done > previous {
                    println!("completed {done} at {:?}", time.elapsed());
                }
                previous = done;
            }
            Reply::Complete { matches, skipped } => {
                assert_eq!(skipped, 1);
                assert_eq!(matches.len(), LIMIT - 1);
                let vector = |name: &str| {
                    crate::NativeVector::new(
                        report[name]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|x| x.as_f64().unwrap() as f32)
                            .collect(),
                    )
                    .unwrap()
                };
                let score = crate::desktop::similarity(&vector("query"), &vector("image"));
                for (m, index) in matches.iter().zip((0..LIMIT).filter(|i| *i != 1)) {
                    assert_eq!(m.id, format!("photos/test-{index}.png"));
                    assert_eq!(
                        m.reason,
                        format!("Visual similarity {score:.3} · EmbeddingGemma 2")
                    );
                }
                println!("ranked {} at {:?}", matches.len(), time.elapsed());
                break;
            }
            _ => panic!("unexpected desktop state"),
        }
    }
    use std::sync::atomic::Ordering;
    let encodes = || crate::worker::ENCODED.load(Ordering::Relaxed);
    // Seven valid ZIP entries are byte-identical. Reuse the embedding but
    // preserve every entry's own name and stable ranking position.
    assert_eq!(encodes() - initial, 1);
    let repeat = |token: &str, total: usize, expected: usize, query: &str| {
        let started = Instant::now();
        let Reply::Pending {
            id, total: count, ..
        } = send(
            &sources,
            &photos,
            Request::Start {
                token: token.into(),
                id: reserve(&sources, &photos, token),
                query: query.into(),
            },
        )
        .unwrap()
        else {
            panic!("missing search job")
        };
        assert_eq!(count, total);
        loop {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(200));
            match send(
                &sources,
                &photos,
                Request::Poll {
                    token: token.into(),
                    id: id.clone(),
                },
            )
            .unwrap()
            {
                Reply::Complete { matches, skipped } => {
                    assert_eq!(matches.len(), expected);
                    assert_eq!(skipped, total - expected);
                    println!(
                        "repeat total={total} time={:?} encodes={}",
                        started.elapsed(),
                        encodes() - initial
                    );
                    break;
                }
                Reply::Pending { .. } => {}
                _ => panic!("cancelled"),
            }
        }
    };
    repeat(&token, LIMIT, LIMIT - 1, "a blue sky");
    assert_eq!(encodes() - initial, 1);
    let other = Fixture::create();
    let b = other.connect(&sources);
    repeat(&b, 3, 3, "red");
    assert_eq!(encodes() - initial, 4);
    repeat(&b, 3, 3, "checkerboard");
    assert_eq!(encodes() - initial, 4);
    // A new owner must not reuse the first archive's embedding after returning.
    repeat(&token, LIMIT, LIMIT - 1, "green");
    assert_eq!(encodes() - initial, 5);
    let replacement = start(&sources, &photos, &b, 3);
    photos.clear(Some(&token));
    std::thread::sleep(Duration::from_millis(200));
    assert!(matches!(
        send(
            &sources,
            &photos,
            Request::Poll {
                token: b.clone(),
                id: replacement.clone()
            }
        ),
        Ok(Reply::Pending { .. })
    ));
    photos.cancel(&b, &replacement);
    assert!(send(
        &sources,
        &photos,
        Request::Poll {
            token: b.clone(),
            id: replacement
        }
    )
    .is_err());
    sources.close_native(&b);
    sources.close_native(&token);
    photos.clear(None);
}
