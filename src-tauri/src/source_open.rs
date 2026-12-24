//! The one place that opens a user's original ZIP for reading.
//! Windows can block here for seconds, and the call cannot be interrupted.
use std::{
    fs::{File, OpenOptions},
    path::Path,
};

pub(crate) fn open_locked(path: &str) -> Result<File, String> {
    if !Path::new(path)
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("zip"))
    {
        return Err("Choose a ZIP archive.".into());
    }
    #[cfg(test)]
    probe::opening(path);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ: refuse modification/deletion while bound.
    }
    options.open(path).map_err(|_| {
        "The ZIP could not be opened read-only. Close programs modifying it and retry.".into()
    })
}

/// Counts opens of one fixture, or holds one to imitate a slow Windows open.
/// Keyed by path, so parallel tests do not see each other.
#[cfg(test)]
pub(crate) mod probe {
    use std::{
        collections::HashMap,
        sync::{
            mpsc::{channel, Receiver, Sender},
            LazyLock, Mutex,
        },
        time::Duration,
    };

    type Hold = (Sender<()>, Receiver<()>);
    #[derive(Default)]
    struct Watch {
        opens: usize,
        hold: Option<Hold>,
    }
    static WATCHED: LazyLock<Mutex<HashMap<String, Watch>>> = LazyLock::new(Default::default);
    pub(crate) const LIMIT: Duration = Duration::from_secs(20);

    pub(super) fn opening(path: &str) {
        let hold = {
            let mut watched = WATCHED.lock().unwrap();
            let watch = watched.entry(path.to_owned()).or_default();
            watch.opens += 1;
            watch.hold.take()
        };
        if let Some((entered, release)) = hold {
            let _ = entered.send(());
            // A failed test drops its sender, which also ends the wait.
            let _ = release.recv_timeout(LIMIT);
        }
    }

    pub(crate) fn opens(path: &str) -> usize {
        WATCHED.lock().unwrap().get(path).map_or(0, |w| w.opens)
    }

    /// The next open reports to the receiver, then waits for the sender.
    pub(crate) fn hold_next(path: &str) -> (Receiver<()>, Sender<()>) {
        let (entered, started) = channel();
        let (resume, release) = channel();
        WATCHED
            .lock()
            .unwrap()
            .entry(path.to_owned())
            .or_default()
            .hold = Some((entered, release));
        (started, resume)
    }
}
