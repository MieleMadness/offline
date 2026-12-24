//! Windows scheduling for an explicit CPU vision call. ORT still owns the
//! four-thread pool and decides how to distribute every operator.
use ort::environment::ThreadManager;
use std::{
    os::windows::io::{AsHandle, AsRawHandle, OwnedHandle},
    sync::{Arc, OnceLock},
    thread::{Builder, JoinHandle},
};
use windows_sys::Win32::System::Threading::{
    GetThreadPriority, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_NORMAL,
};

// One caller plus three helpers. Duplicate the handles, never store IDs
// that Windows could recycle after a model or workspace is closed.
const HELPERS: usize = 3;

#[derive(Default, Clone)]
pub(super) struct VisionPool(Arc<[OnceLock<OwnedHandle>; HELPERS]>);

impl ThreadManager for VisionPool {
    type Thread = JoinHandle<()>;

    fn create(&self, work: impl FnOnce() + Send + 'static) -> ort::Result<Self::Thread> {
        let thread = Builder::new()
            .spawn(work)
            .map_err(|e| ort::Error::new(e.to_string()))?;
        // Failing to record a handle only disables the scheduling hint.
        if let Ok(mut handle) = thread.as_handle().try_clone_to_owned() {
            for slot in self.0.iter() {
                match slot.set(handle) {
                    Ok(()) => break,
                    Err(unused) => handle = unused,
                }
            }
        }
        Ok(thread)
    }

    fn join(thread: Self::Thread) -> ort::Result<()> {
        thread
            .join()
            .map_err(|_| ort::Error::new("Vision helper stopped unexpectedly"))
    }
}

pub(super) struct Restore<'a>([Option<&'a OwnedHandle>; HELPERS]);

fn adjust(thread: &OwnedHandle, from: i32, to: i32) -> bool {
    // SAFETY: the session owns a live duplicate of this thread's handle.
    unsafe {
        let handle = thread.as_raw_handle();
        GetThreadPriority(handle) == from && SetThreadPriority(handle, to) != 0
    }
}

impl VisionPool {
    pub(super) fn foreground(&self) -> Option<Restore<'_>> {
        if self.0.iter().any(|slot| slot.get().is_none()) || !super::worker::foreground_cpu() {
            return None;
        }
        let guard = self.raise();
        #[cfg(test)]
        println!(
            "foreground vision helpers {}",
            guard.0.iter().flatten().count()
        );
        Some(guard)
    }

    fn raise(&self) -> Restore<'_> {
        Restore(std::array::from_fn(|i| {
            self.0[i].get().filter(|thread| {
                adjust(thread, THREAD_PRIORITY_NORMAL, THREAD_PRIORITY_ABOVE_NORMAL)
            })
        }))
    }
}

impl Drop for Restore<'_> {
    fn drop(&mut self) {
        for handle in self.0.iter().flatten() {
            adjust(handle, THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_NORMAL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Threading::THREAD_PRIORITY_BELOW_NORMAL;

    #[test]
    fn restores_only_the_changed_helpers_and_joins_the_session() {
        let pool = VisionPool::default();
        assert!(pool.foreground().is_none());
        let threads: Vec<_> = (0..HELPERS)
            .map(|_| pool.clone().create(std::thread::park).unwrap())
            .collect();
        let priority = |i: usize| {
            // SAFETY: the test retains the join handles until the end.
            unsafe { GetThreadPriority(threads[i].as_raw_handle()) }
        };
        assert!(adjust(
            pool.0[0].get().unwrap(),
            THREAD_PRIORITY_NORMAL,
            THREAD_PRIORITY_BELOW_NORMAL
        ));
        for _ in 0..2 {
            {
                let _priority = pool.raise();
                assert_eq!(priority(0), THREAD_PRIORITY_BELOW_NORMAL);
                assert_eq!(priority(1), THREAD_PRIORITY_ABOVE_NORMAL);
                assert_eq!(priority(2), THREAD_PRIORITY_ABOVE_NORMAL);
                assert!(pool.raise().0.iter().all(Option::is_none));
            }
            assert_eq!(priority(0), THREAD_PRIORITY_BELOW_NORMAL);
            assert_eq!(priority(1), THREAD_PRIORITY_NORMAL);
            assert_eq!(priority(2), THREAD_PRIORITY_NORMAL);
        }
        for thread in threads {
            thread.thread().unpark();
            VisionPool::join(thread).unwrap();
        }
    }
}
