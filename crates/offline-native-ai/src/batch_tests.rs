//! Compare every vector from a full desktop ticket, including warm searches.
use super::*;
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
    println!(
        "{phase} working set {} private {} peak working set {} bytes",
        counters.WorkingSetSize, counters.PrivateUsage, counters.PeakWorkingSetSize
    );
}

#[cfg(not(windows))]
fn memory(_: &str) {}

#[test]
#[ignore = "requires Open Photo's full synthetic batch and a verified CPU model"]
fn full_batch_archive_parity() {
    run_batch(false);
}

#[test]
#[ignore = "128 warm searches and a real five-minute idle period with the verified CPU model"]
fn sustained_archive_search() {
    run_batch(true);
}

fn run_batch(sustained: bool) {
    let names = [
        "portrait.jpg",
        "wide.jpg",
        "alpha.png",
        "half-turn.jpg",
        "flipped.jpg",
        "transpose.jpg",
        "transverse.jpg",
        "limit.jpg",
    ];
    assert_eq!(names.len(), LIMIT);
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
    let worker =
        PhotoWorker::start_with_idle_timeout(sources.clone(), token.clone(), bundle, keep_warm)
            .unwrap();
    let loads = LOADS.load(Ordering::Relaxed);
    let encodes = ENCODED.load(Ordering::Relaxed);
    memory("before model");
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
                memory(name);
            }
        }
        assert_eq!(ENCODED.load(Ordering::Relaxed) - encodes, LIMIT);
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
        let elapsed = begin.elapsed();
        assert!(Instant::now() < deadline);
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
    memory("after idle release");
    sources.check_native(&token).unwrap();
    sources.close_native(&token);
    assert!(worker.query("red").is_err());
}
