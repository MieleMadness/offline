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

fn start(sources: &MediaSources, provider: &DesktopPhotos, token: &str, total: usize) -> String {
    let reply = send(
        sources,
        provider,
        Request::Start {
            token: token.into(),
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
            query: "landscape".into()
        }
    )
    .is_err());
    sources.close_native(&b);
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
