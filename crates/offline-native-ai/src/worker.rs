use super::{validate_native_query, MediaSources, NativeVector, PhotoRun, PhotoSearch};
use photo_cache::Purpose;
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[path = "photo_cache.rs"]
mod photo_cache;
#[cfg(test)]
pub(crate) use photo_cache::ENCODED;

pub(super) const UNREADABLE: &str = "Unreadable desktop photo";

enum Input {
    DesktopSearch(String, Arc<[(String, usize)]>),
    Query(String),
    Photo(String, usize),
    BackgroundPhoto(String, usize),
}

type Output = Result<NativeVector, String>;
struct Request {
    owner: Arc<Owner>,
    input: Input,
    cancelled: Arc<AtomicBool>,
    reply: mpsc::Sender<Output>,
}

// Only the worker keeps the run alive. A finished job cannot keep ORT resources
// resident through a slow poll, and a late Stop cannot affect a newer ticket.
struct ActiveRun {
    ticket: Arc<AtomicBool>,
    run: std::sync::Weak<super::InferenceRun>,
}

struct Owner {
    sources: Arc<MediaSources>,
    token: String,
    stopped: AtomicBool,
    active: Mutex<Option<ActiveRun>>,
}

impl Owner {
    fn begin_run(&self, ticket: &Arc<AtomicBool>) -> Result<Arc<super::InferenceRun>, String> {
        let run = Arc::new(super::InferenceRun::new()?);
        *self.active.lock().map_err(|_| "Photo worker stopped")? = Some(ActiveRun {
            ticket: ticket.clone(),
            run: Arc::downgrade(&run),
        });
        // Stop can precede registration. Recheck after publishing the handle.
        self.check(ticket)?;
        Ok(run)
    }

    fn interrupt(&self, ticket: Option<&Arc<AtomicBool>>) {
        let Ok(mut active) = self.active.lock() else {
            return;
        };
        if let Some(ticket) = ticket {
            if !active
                .as_ref()
                .is_some_and(|job| Arc::ptr_eq(ticket, &job.ticket))
            {
                return;
            }
        }
        let job = active.take();
        drop(active);
        if let Some(run) = job.and_then(|job| job.run.upgrade()) {
            // Cancellation flags and source checks still discard late results
            // if the runtime cannot interrupt an operator.
            let _ = run.terminate();
        }
    }

    fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        self.interrupt(None);
    }

    fn cancelled(&self, ticket: &AtomicBool) -> bool {
        self.stopped.load(Ordering::Acquire) || ticket.load(Ordering::Acquire)
    }

    // The ZIP reader already owns the verified source. Poll only atomics here,
    // without taking a registry or mailbox lock inside each read and seek.
    fn read_stop(self: &Arc<Self>, ticket: &Arc<AtomicBool>) -> impl Fn() -> bool + Send + 'static {
        let owner = self.clone();
        let ticket = ticket.clone();
        move || owner.cancelled(&ticket)
    }

    fn check_ticket(&self, cancelled: &AtomicBool) -> Result<(), String> {
        if self.cancelled(cancelled) {
            return Err("Native photo search cancelled".into());
        }
        Ok(())
    }

    fn check(&self, cancelled: &AtomicBool) -> Result<(), String> {
        self.check_ticket(cancelled)?;
        self.sources.check_native(&self.token)
    }
}

// The slot holds data, the channel only wakes the worker. Replacing an obsolete
// queued request never waits for ZIP I/O, decoding, inference or graph teardown.
// Publish the active generation and its single waiting request atomically.
// An idle switch must also retire the old authority, even with no new request.
struct Mailbox {
    owner: Arc<Owner>,
    pending: Option<Request>,
}
type Slot = Arc<Mutex<Mailbox>>;

fn mailbox(owner: &Arc<Owner>) -> Slot {
    Arc::new(Mutex::new(Mailbox {
        owner: owner.clone(),
        pending: None,
    }))
}

#[cfg(test)]
pub(super) static LOADS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

// Yield once after decoding a speculative photo, before expensive image inference.
// Reserve the existing slot for this query, but never hold its lock during inference.
// Cancellation and source switching can replace it while the model is running.
fn serve_pending_query(
    slot: &Slot,
    owner: &Arc<Owner>,
    serve: impl FnOnce(&str, &AtomicBool) -> Output,
) {
    let (text, cancelled) = {
        let mailbox = slot.lock().expect("worker slot");
        let Some(request) = mailbox.pending.as_ref() else {
            return;
        };
        let Input::Query(text) = &request.input else {
            return;
        };
        if !Arc::ptr_eq(&request.owner, owner) || request.cancelled.load(Ordering::Acquire) {
            return;
        }
        (text.clone(), request.cancelled.clone())
    };
    let result = owner
        .check(&cancelled)
        .and_then(|()| serve(&text, &cancelled));
    let mut mailbox = slot.lock().expect("worker slot");
    if mailbox
        .pending
        .as_ref()
        .is_some_and(|job| Arc::ptr_eq(&job.cancelled, &cancelled))
    {
        let request = mailbox.pending.take().expect("reserved query");
        drop(mailbox);
        let _ = request.reply.send(result);
    }
}

// Change only the dedicated worker here. The CPU vision session handles
// its helpers separately while the vision graph is active.
#[cfg(windows)]
mod scheduling {
    use super::super::Checkpoint;
    use super::Input;
    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, GetThreadPriority, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL,
        THREAD_PRIORITY_BELOW_NORMAL, THREAD_PRIORITY_NORMAL,
    };

    // Thread-local guard. It must not migrate to another thread.
    pub(super) struct Restore(i32, std::marker::PhantomData<*mut ()>);

    fn adjust(priority: i32) -> Option<Restore> {
        // SAFETY: the pseudo-handle only refers to the calling worker.
        unsafe {
            let thread = GetCurrentThread();
            if GetThreadPriority(thread) == THREAD_PRIORITY_NORMAL
                && SetThreadPriority(thread, priority) != 0
            {
                Some(Restore(priority, std::marker::PhantomData))
            } else {
                None
            }
        }
    }

    pub(super) fn for_job(input: &Input) -> Option<Restore> {
        if matches!(input, Input::DesktopSearch(..)) {
            return None;
        }
        adjust(THREAD_PRIORITY_BELOW_NORMAL)
    }

    // The coordinator stays at normal priority during vision. Its own
    // adjustment starts only after the vision helpers have been restored.
    pub(super) fn image_check(
        check: impl Fn(Checkpoint) -> Result<(), String>,
    ) -> impl FnMut(Checkpoint) -> Result<(), String> {
        scoped_image_check(check, foreground_image)
    }

    fn scoped_image_check(
        check: impl Fn(Checkpoint) -> Result<(), String>,
        enter: impl Fn() -> Option<Restore>,
    ) -> impl FnMut(Checkpoint) -> Result<(), String> {
        let mut priority = None;
        move |point| {
            if point == Checkpoint::ImageFinished {
                priority = None;
            }
            check(point)?;
            if point == Checkpoint::ImageText && priority.is_none() {
                priority = enter();
            }
            Ok(())
        }
    }

    fn foreground_image() -> Option<Restore> {
        #[cfg(test)]
        if std::env::var("OFFLINE_TEST_DIRECTML").as_deref() == Ok("1") {
            return None;
        }
        #[cfg(test)]
        if std::env::var("OFFLINE_TEST_NORMAL_IMAGE").as_deref() == Ok("1") {
            println!("testing normal image priority");
            return None;
        }
        if !super::foreground_cpu() {
            return None;
        }
        let guard = adjust(THREAD_PRIORITY_ABOVE_NORMAL);
        #[cfg(test)]
        if guard.is_some() {
            println!("testing foreground image priority");
        }
        guard
    }

    impl Drop for Restore {
        fn drop(&mut self) {
            // SAFETY: this guard cannot leave the thread that adjusted itself.
            unsafe {
                let thread = GetCurrentThread();
                if GetThreadPriority(thread) == self.0 {
                    SetThreadPriority(thread, THREAD_PRIORITY_NORMAL);
                }
            }
        }
    }

    #[test]
    fn final_image_priority_ends_on_completion_error_or_interruption() {
        std::thread::spawn(|| {
            use Checkpoint::*;
            // SAFETY: only query this dedicated test thread.
            let priority = || unsafe { GetThreadPriority(GetCurrentThread()) };
            let enter = || adjust(THREAD_PRIORITY_ABOVE_NORMAL);
            for finish in [true, false] {
                {
                    let mut check = scoped_image_check(
                        |_| {
                            assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
                            Ok(())
                        },
                        enter,
                    );
                    for point in [PrepareImage, Vision, VisionFinished] {
                        check(point).unwrap();
                        assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
                    }
                    check(ImageText).unwrap();
                    assert_eq!(priority(), THREAD_PRIORITY_ABOVE_NORMAL);
                    if finish {
                        check(ImageFinished).unwrap();
                        assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
                    }
                }
                // On interruption the graph returns without ImageFinished.
                assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
            }
            let mut cancelled = scoped_image_check(|_| Err("stopped".into()), enter);
            assert!(cancelled(ImageText).is_err());
            assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
        })
        .join()
        .unwrap();
    }

    #[test]
    fn image_priority_is_scoped_to_the_recognition_thread() {
        std::thread::spawn(|| {
            // SAFETY: only query this dedicated test thread.
            let priority = || unsafe { GetThreadPriority(GetCurrentThread()) };
            assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
            {
                let _guard = adjust(THREAD_PRIORITY_ABOVE_NORMAL).unwrap();
                assert_eq!(priority(), THREAD_PRIORITY_ABOVE_NORMAL);
                assert!(adjust(THREAD_PRIORITY_BELOW_NORMAL).is_none());
            }
            assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
        })
        .join()
        .unwrap();
    }

    #[test]
    fn desktop_after_background_inherits_the_original_priority() {
        // SAFETY: only query the priority of the calling thread.
        let priority = || unsafe { GetThreadPriority(GetCurrentThread()) };
        let original = priority();
        std::thread::spawn(move || {
            let desktop = Input::DesktopSearch("red".into(), vec![("image.jpg".into(), 0)].into());
            let background = Input::BackgroundPhoto("image.jpg".into(), 0);
            {
                let _guard = for_job(&background).unwrap();
                assert_eq!(priority(), THREAD_PRIORITY_BELOW_NORMAL);
                assert!(for_job(&background).is_none());
                assert!(for_job(&desktop).is_none());
                assert_eq!(priority(), THREAD_PRIORITY_BELOW_NORMAL);
            }
            assert!(for_job(&desktop).is_none());
            assert_eq!(priority(), THREAD_PRIORITY_NORMAL);
        })
        .join()
        .unwrap();
        assert_eq!(priority(), original);
    }
}

// One query followed by at most LIMIT images, all on the existing worker.
// The renderer may poll slowly. Queue only the small vectors, never decoded pixels.
// Stop on model and ownership errors. Unreadable entries keep their own position.
fn stream_search(
    query: NativeVector,
    members: &[(String, usize)],
    reply: &mpsc::Sender<Output>,
    check: impl Fn() -> Result<(), String>,
    mut encode: impl FnMut(&str, usize) -> Output,
) -> Result<(), String> {
    let send = |value| {
        check()?;
        reply
            .send(value)
            .map_err(|_| "Photo search closed".to_owned())
    };
    send(Ok(query))?;
    for (name, index) in members {
        check()?;
        let result = encode(name, *index);
        match result {
            Err(error) if error != UNREADABLE => return Err(error),
            entry => send(entry)?,
        }
    }
    Ok(())
}

// Keep rapid follow-up searches warm without holding the model for the
// remaining lifetime of an open archive. No timer runs without a model.
const KEEP_WARM: Duration = Duration::from_secs(5 * 60);
const REVOKE_POLL: Duration = Duration::from_millis(250);

fn run(
    sources: Arc<MediaSources>,
    bundle: PathBuf,
    slot: Slot,
    wake: mpsc::Receiver<()>,
    keep_warm: Duration,
    options: Option<super::SessionOptions>,
) {
    let mut cache = photo_cache::PhotoCache::default();
    let mut engine: Option<PhotoSearch<'_>> = None;
    let mut idle_since = Instant::now();
    loop {
        if engine.is_some() {
            match wake.recv_timeout(REVOKE_POLL) {
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Ok(()) | Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        } else if wake.recv().is_err() {
            break;
        }
        let (owner, job) = {
            let mut mailbox = slot.lock().expect("worker slot");
            (mailbox.owner.clone(), mailbox.pending.take())
        };
        // The graph only holds the verified model. All archive access goes
        // through a checked token. Only the generation-bound image cache persists.
        // A concurrent switch invalidates this snapshot at the next check.
        cache.bind(&owner);
        // A queued request takes precedence over optional idle eviction.
        // Revocation always wins, including when a request is queued.
        if sources.check_native(&owner.token).is_err()
            || (job.is_none() && idle_since.elapsed() >= keep_warm)
        {
            cache = photo_cache::PhotoCache::default();
            engine = None;
        } else if let Some(search) = &mut engine {
            if search.token != owner.token {
                search.token.clone_from(&owner.token);
            }
        }
        let Some(job) = job else {
            continue;
        };
        debug_assert!(Arc::ptr_eq(&job.owner, &owner));
        #[cfg(windows)]
        let _priority = scheduling::for_job(&job.input);
        #[cfg(test)]
        let clock = (!matches!(&job.input, Input::Query(_))).then(batch_tests::phase_clock);
        let check = |point| {
            #[cfg(test)]
            if let Some(clock) = &clock {
                batch_tests::measure(clock, point);
            }
            if point == super::Checkpoint::ArtifactRead {
                // PhotoSearch polls the admitted source at this same checkpoint.
                job.owner.check_ticket(&job.cancelled)
            } else {
                job.owner.check(&job.cancelled)
            }
        };
        let result = (|| {
            job.owner.check(&job.cancelled)?;
            let search = match &mut engine {
                Some(search) => search,
                None => {
                    // Recheck power after idle eviction without rebuilding a warm
                    // session or dropping cached vectors during a search.
                    let options = match options {
                        Some(fixed) => fixed,
                        None => worker_options(automatic_threads())?,
                    };
                    // Only overlap setup for an explicit foreground batch.
                    // The shared engine also checks thread and provider policy.
                    let options = if matches!(&job.input, Input::DesktopSearch(..)) {
                        #[cfg(test)]
                        let options = if std::env::var("OFFLINE_TEST_PER_IMAGE_ARENA").as_deref()
                            == Ok("1")
                        {
                            println!("testing per-image CPU arena");
                            options.with_per_image_cpu_arena()
                        } else {
                            options
                        };
                        #[cfg(test)]
                        let options = if std::env::var("OFFLINE_TEST_LARGER_VISION_BLOCKS")
                            .as_deref()
                            == Ok("1")
                        {
                            println!("testing LargerVisionBlocks");
                            options.with_larger_vision_blocks()
                        } else {
                            options
                        };
                        options.with_parallel_cpu_load()
                    } else {
                        options
                    };
                    let search = PhotoSearch::load_with_options(
                        &sources,
                        &job.owner.token,
                        &bundle,
                        options,
                        check,
                    )?;
                    #[cfg(test)]
                    LOADS.fetch_add(1, Ordering::Relaxed);
                    engine.insert(search)
                }
            };
            let background = matches!(job.input, Input::BackgroundPhoto(..));
            let vector = match job.input {
                Input::Query(text) => search.query(&text, check),
                Input::DesktopSearch(text, members) => {
                    let run = owner.begin_run(&job.cancelled)?;
                    let query = search.query_with_run(&text, Some(&run), check)?;
                    let active = || owner.check(&job.cancelled);
                    return stream_search(query, &members, &job.reply, active, |member, index| {
                        // Read through the registered handle even for a cache hit.
                        let read = sources.native_photo_checked(
                            &owner.token,
                            member,
                            index,
                            owner.read_stop(&job.cancelled),
                        );
                        active()?;
                        let bytes = read.map_err(|_| UNREADABLE)?;
                        cache.resolve(Purpose::Desktop, bytes, active, |rgb| {
                            #[cfg(windows)]
                            let check = scheduling::image_check(check);
                            search.encode_photo(rgb, PhotoRun::Desktop(&run), check)
                        })
                    });
                }
                Input::Photo(member, index) | Input::BackgroundPhoto(member, index) => {
                    let active = || owner.check(&job.cancelled);
                    active()?;
                    let bytes = sources.native_photo_checked(
                        &owner.token,
                        &member,
                        index,
                        owner.read_stop(&job.cancelled),
                    )?;
                    cache.resolve(Purpose::Single, bytes, active, |rgb| {
                        if background {
                            serve_pending_query(&slot, &job.owner, |text, cancelled| {
                                search.query(text, |_| job.owner.check(cancelled))
                            });
                        }
                        // A pending query has its own ticket. Publish the image's
                        // cancellation handle only once control returns to it.
                        let run = owner.begin_run(&job.cancelled)?;
                        search.encode_photo(rgb, PhotoRun::Single(&run), check)
                    })
                }
            }?;
            job.reply
                .send(Ok(vector))
                .map_err(|_| "Photo search closed".to_owned())
        })();
        // Start the clock after the complete batch, including slow inference.
        idle_since = Instant::now();
        if let Err(error) = result {
            #[cfg(test)]
            batch_tests::observe_interruption(&error);
            let _ = job.reply.send(Err(error));
        }
    }
}

/// Scoped to one connected source. One running operation and at most one waiting.
/// Dropping the owner cancels both without joining a model call on the UI thread.
pub struct PhotoWorker {
    owner: Arc<Owner>,
    slot: Slot,
    wake: mpsc::SyncSender<()>,
}

impl Drop for PhotoWorker {
    fn drop(&mut self) {
        self.owner.stop();
    }
}

// Keep the smaller pool if mains power or energy saver status is unknown.
#[cfg(windows)]
fn mains_without_saver() -> bool {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = SYSTEM_POWER_STATUS::default();
    // SAFETY: the OS writes one initialized, correctly sized status buffer.
    let success = unsafe { GetSystemPowerStatus(&mut status) };
    success != 0 && status.ACLineStatus == 1 && status.SystemStatusFlag == 0
}

#[cfg(not(windows))]
fn mains_without_saver() -> bool {
    false
}

fn worker_threads(available: usize, mains: bool) -> usize {
    match available {
        12.. if mains => 4,
        8.. => 2,
        _ => 1,
    }
}

#[cfg(windows)]
pub(super) fn foreground_cpu() -> bool {
    let available = thread::available_parallelism().map_or(1, usize::from);
    worker_threads(available, mains_without_saver()) == 4
}

fn automatic_threads() -> usize {
    let available = thread::available_parallelism().map_or(1, usize::from);
    let threads = worker_threads(available, mains_without_saver());
    #[cfg(test)]
    println!("automatic inference threads {threads} on {available} logical processors");
    threads
}

fn worker_options(threads: usize) -> Result<super::SessionOptions, String> {
    Ok(super::SessionOptions::new(true, threads)?
        .without_cpu_arena()
        .with_unpadded_vision()
        .with_balanced_cpu_scheduling()
        .with_streamed_text_weights()
        .with_streamed_vision_weights())
}

impl PhotoWorker {
    pub fn start(
        sources: Arc<MediaSources>,
        token: String,
        bundle: PathBuf,
    ) -> Result<Self, String> {
        Self::start_with_idle_timeout(sources, token, bundle, KEEP_WARM)
    }

    fn start_with_idle_timeout(
        sources: Arc<MediaSources>,
        token: String,
        bundle: PathBuf,
        keep_warm: Duration,
    ) -> Result<Self, String> {
        Self::start_with_options(sources, token, bundle, keep_warm, None)
    }

    fn start_with_options(
        sources: Arc<MediaSources>,
        token: String,
        bundle: PathBuf,
        keep_warm: Duration,
        options: Option<super::SessionOptions>,
    ) -> Result<Self, String> {
        sources.check_native(&token)?;
        let owner = Arc::new(Owner {
            sources,
            token,
            stopped: AtomicBool::new(false),
            active: Mutex::new(None),
        });
        let slot = mailbox(&owner);
        let worker_slot = slot.clone();
        let registry = owner.sources.clone();
        let (wake, inbox) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("offline-photo".into())
            .spawn(move || run(registry, bundle, worker_slot, inbox, keep_warm, options))
            .map_err(|e| e.to_string())?;
        Ok(Self { owner, slot, wake })
    }

    /// Invalidate all outstanding tickets and retain the single worker thread.
    /// Archive registration and closure stay with the desktop owner.
    pub fn switch_source(&mut self, token: String) -> Result<(), String> {
        self.owner.sources.check_native(&token)?;
        {
            let mut mailbox = self
                .slot
                .lock()
                .map_err(|_| "Native photo worker stopped")?;
            self.owner.stop();
            mailbox.pending.take();
            self.owner = Arc::new(Owner {
                sources: self.owner.sources.clone(),
                token,
                stopped: AtomicBool::new(false),
                active: Mutex::new(None),
            });
            mailbox.owner = self.owner.clone();
        }
        self.notify()
    }

    fn notify(&self) -> Result<(), String> {
        match self.wake.try_send(()) {
            Ok(()) | Err(mpsc::TrySendError::Full(())) => Ok(()),
            Err(mpsc::TrySendError::Disconnected(())) => Err("Native photo worker stopped".into()),
        }
    }

    #[cfg(test)]
    pub(crate) fn has_pending(&self) -> bool {
        self.slot.lock().unwrap().pending.is_some()
    }
    pub fn query(&self, text: &str) -> Result<PhotoTicket, String> {
        validate_native_query(text)?;
        miele_photo_ai_core::validate_query(text)?;
        self.submit(Input::Query(text.into()))
    }

    pub(super) fn desktop_search(
        &self,
        text: &str,
        members: Arc<[(String, usize)]>,
    ) -> Result<PhotoTicket, String> {
        validate_native_query(text)?;
        miele_photo_ai_core::validate_query(text)?;
        if members.is_empty() || members.len() > offline_lib::desktop_photos::LIMIT {
            return Err("Invalid photo comparison size".into());
        }
        if members
            .iter()
            .any(|(name, _)| name.is_empty() || name.len() > 65535)
        {
            return Err("Invalid ZIP member length".into());
        }
        self.submit(Input::DesktopSearch(text.into(), members))
    }

    pub fn photo(&self, member: &str, index: usize) -> Result<PhotoTicket, String> {
        self.submit_photo(member, index, Input::Photo)
    }

    /// Submit speculative work only. A pending background ticket can be
    /// displaced by a direct query or photo. The caller may resubmit it later.
    pub fn background_photo(&self, member: &str, index: usize) -> Result<PhotoTicket, String> {
        self.submit_photo(member, index, Input::BackgroundPhoto)
    }

    fn submit_photo(
        &self,
        member: &str,
        index: usize,
        kind: fn(String, usize) -> Input,
    ) -> Result<PhotoTicket, String> {
        if member.is_empty() || member.len() > 65535 {
            return Err("Invalid ZIP member length".into());
        }
        self.submit(kind(member.into(), index))
    }

    fn submit(&self, input: Input) -> Result<PhotoTicket, String> {
        self.owner.sources.check_native(&self.owner.token)?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let (reply, result) = mpsc::channel();
        {
            let mut mailbox = self
                .slot
                .lock()
                .map_err(|_| "Native photo worker stopped")?;
            if let Some(job) = mailbox
                .pending
                .as_ref()
                .filter(|job| !job.cancelled.load(Ordering::Acquire))
            {
                if !matches!(job.input, Input::BackgroundPhoto(..))
                    || matches!(input, Input::BackgroundPhoto(..))
                {
                    return Err("Native photo queue is full".into());
                }
                let _ = job
                    .reply
                    .send(Err("Background photo deferred for interactive work".into()));
            }
            mailbox.pending = Some(Request {
                owner: self.owner.clone(),
                input,
                cancelled: cancelled.clone(),
                reply,
            });
        }
        self.notify()?;
        Ok(PhotoTicket {
            owner: self.owner.clone(),
            cancelled,
            result,
        })
    }
}

/// Drop cancels the ticket and interrupts its active image or desktop graph.
pub struct PhotoTicket {
    owner: Arc<Owner>,
    cancelled: Arc<AtomicBool>,
    result: mpsc::Receiver<Output>,
}

impl Drop for PhotoTicket {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        self.owner.interrupt(Some(&self.cancelled));
    }
}

impl PhotoTicket {
    pub fn try_result(&self) -> Result<Option<NativeVector>, String> {
        let result = self.result.try_recv();
        // A result can be sitting in the mailbox when the workspace changes.
        self.owner.check(&self.cancelled)?;
        match result {
            Ok(value) => value.map(Some),
            Err(mpsc::TryRecvError::Empty) => Ok(None),
            Err(mpsc::TryRecvError::Disconnected) => Err("Native photo worker stopped".into()),
        }
    }
}

#[cfg(test)]
#[path = "batch_tests.rs"]
mod batch_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Fixture;

    #[test]
    #[ignore = "generated archive and local CPU model, accelerated idle clock"]
    fn idle_desktop_releases_and_reopens_the_same_archive() {
        let sources = Arc::new(MediaSources::default());
        let fixture = Fixture::create();
        let token = fixture.connect(&sources);
        let bundle = PathBuf::from(std::env::var_os("OFFLINE_TEST_GEMMA").unwrap());
        let worker = PhotoWorker::start_with_idle_timeout(
            sources.clone(),
            token.clone(),
            bundle,
            Duration::from_secs(2),
        )
        .unwrap();
        let start = Instant::now();
        let wait = || {
            assert!(start.elapsed() < Duration::from_secs(240));
            thread::sleep(Duration::from_millis(20));
        };
        let search = || {
            let ticket = worker
                .desktop_search("red", vec![("photos/0.png".into(), 0)].into())
                .unwrap();
            let receive = || loop {
                if let Some(vector) = ticket.try_result().unwrap() {
                    break vector;
                }
                wait();
            };
            let query = receive();
            let image = receive();
            (query, image)
        };
        let loads = LOADS.load(Ordering::Relaxed);
        let encodes = ENCODED.load(Ordering::Relaxed);
        #[cfg(windows)]
        let before = crate::RECLAIMS.load(Ordering::Relaxed);
        let (query, image) = search();
        assert!(crate::Lease::acquire().is_err());
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 1);
        assert_eq!(ENCODED.load(Ordering::Relaxed) - encodes, 1);
        println!("first batch {:?}", start.elapsed());
        let idle = Instant::now();
        while crate::Lease::acquire().is_err() {
            wait();
        }
        println!("released after {:?}", idle.elapsed());
        #[cfg(windows)]
        assert_eq!(crate::RECLAIMS.load(Ordering::Relaxed), before + 1);
        sources.check_native(&token).unwrap();
        let (reloaded_query, reloaded_image) = search();
        assert_eq!(LOADS.load(Ordering::Relaxed) - loads, 2);
        assert_eq!(ENCODED.load(Ordering::Relaxed) - encodes, 2);
        for (before, after) in [(query, reloaded_query), (image, reloaded_image)] {
            for (a, b) in before.values().iter().zip(after.values()) {
                assert!((a - b).abs() <= 1e-5);
            }
        }
        sources.close_native(&token);
        while crate::Lease::acquire().is_err() {
            wait();
        }
        #[cfg(windows)]
        assert_eq!(crate::RECLAIMS.load(Ordering::Relaxed), before + 2);
        assert!(worker.query("blue").is_err());
    }

    #[test]
    fn batch_finishes_without_polling_and_preserves_skips() {
        let (reply, results) = mpsc::channel();
        let members = [
            ("first".into(), 9),
            ("invalid".into(), 7),
            ("last".into(), 4),
        ];
        let vector = |value| NativeVector([value; 512]);
        stream_search(
            vector(1.),
            &members,
            &reply,
            || Ok(()),
            |_, index| {
                if index == 7 {
                    Err(UNREADABLE.into())
                } else {
                    Ok(vector(index as f32))
                }
            },
        )
        .unwrap();
        drop(reply);
        let values: Vec<_> = results
            .into_iter()
            .map(|entry| entry.map(|v| v.values()[0]))
            .collect();
        assert_eq!(values, vec![Ok(1.), Ok(9.), Err(UNREADABLE.into()), Ok(4.)]);
    }

    #[test]
    fn cancellation_or_model_failure_stops_the_batch_before_the_next_read() {
        let members = [("first".into(), 2), ("second".into(), 3)];
        for cancel in [false, true] {
            let (reply, results) = mpsc::channel();
            let stopped = AtomicBool::new(false);
            let result = stream_search(
                NativeVector([0.; 512]),
                &members,
                &reply,
                || {
                    if stopped.load(Ordering::Relaxed) {
                        Err("cancelled".to_owned())
                    } else {
                        Ok(())
                    }
                },
                |_, index| {
                    assert_eq!(index, 2);
                    if cancel {
                        stopped.store(true, Ordering::Relaxed);
                        Ok(NativeVector([1.; 512]))
                    } else {
                        Err("graph failed".into())
                    }
                },
            );
            assert_eq!(
                result.unwrap_err(),
                if cancel { "cancelled" } else { "graph failed" }
            );
            assert_eq!(results.try_iter().count(), 1);
        }
    }

    #[test]
    fn worker_stays_bounded_on_small_and_large_hosts() {
        for mains in [false, true] {
            for n in 0..8 {
                assert_eq!(worker_threads(n, mains), 1);
            }
            for n in 8..12 {
                assert_eq!(worker_threads(n, mains), 2);
            }
        }
        for n in [12, 16, 64, usize::MAX] {
            assert_eq!(worker_threads(n, false), 2);
            assert_eq!(worker_threads(n, true), 4);
        }
    }

    #[test]
    fn obsolete_ticket_cannot_detach_the_current_interrupt_handle() {
        let source = Fixture::create();
        let sources = Arc::new(MediaSources::default());
        let token = source.connect(&sources);
        let current = Arc::new(AtomicBool::new(false));
        let owner = Arc::new(Owner {
            sources,
            token,
            stopped: AtomicBool::new(false),
            active: Mutex::new(Some(ActiveRun {
                ticket: current.clone(),
                run: std::sync::Weak::new(),
            })),
        });
        let (_, result) = mpsc::channel();
        drop(PhotoTicket {
            owner: owner.clone(),
            cancelled: Arc::new(AtomicBool::new(false)),
            result,
        });
        assert!(owner.active.lock().unwrap().is_some());
        let (_, result) = mpsc::channel();
        drop(PhotoTicket {
            owner: owner.clone(),
            cancelled: current.clone(),
            result,
        });
        assert!(owner.active.lock().unwrap().is_none());
        assert!(current.load(Ordering::Acquire));
        owner.sources.close_native(&owner.token);
    }

    #[test]
    fn stop_during_member_scan_releases_the_same_verified_handle_for_retry() {
        use std::{
            cell::Cell,
            io::{Cursor, Write},
        };
        use zip::{write::SimpleFileOptions, ZipWriter};

        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let stored =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for n in 0..200 {
            zip.start_file(format!("{n}.txt"), stored).unwrap();
        }
        let mut png = Cursor::new(Vec::new());
        image::RgbImage::new(4, 4)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        zip.start_file("photo.png", stored).unwrap();
        zip.write_all(png.get_ref()).unwrap();
        let fixture = Fixture::from_bytes(zip.finish().unwrap().into_inner());
        let sources = Arc::new(MediaSources::default());
        let token = fixture.connect(&sources);
        let owner = Arc::new(Owner {
            sources: sources.clone(),
            token: token.clone(),
            stopped: AtomicBool::new(false),
            active: Mutex::new(None),
        });
        let (_, result) = mpsc::channel();
        let ticket = PhotoTicket {
            owner: owner.clone(),
            cancelled: Arc::new(AtomicBool::new(false)),
            result,
        };
        let stop = owner.read_stop(&ticket.cancelled);
        // Pause at a known point inside central directory parsing. Drop the real
        // ticket from the caller, then let the blocking thread observe Stop.
        let (entered, wait) = mpsc::channel();
        let (resume, paused) = mpsc::channel();
        let timeout = Duration::from_secs(10);
        thread::scope(|scope| {
            let calls = Cell::new(0);
            let reading = scope.spawn(|| {
                sources.native_photo_checked(&token, "photo.png", 200, move || {
                    calls.set(calls.get() + 1);
                    if calls.get() == 100 {
                        entered.send(()).unwrap();
                        paused.recv_timeout(timeout).unwrap();
                    }
                    stop()
                })
            });
            wait.recv_timeout(timeout).unwrap();
            drop(ticket);
            resume.send(()).unwrap();
            assert_eq!(
                reading.join().unwrap().unwrap_err(),
                "Native photo search cancelled"
            );
        });
        let retry = Arc::new(AtomicBool::new(false));
        let read =
            || sources.native_photo_checked(&token, "photo.png", 200, owner.read_stop(&retry));
        assert_eq!(read().unwrap(), png.into_inner());
        owner.stop();
        assert_eq!(read().unwrap_err(), "Native photo search cancelled");
        sources.close_native(&token);
        assert!(read().unwrap_err().contains("closed"));
    }

    /// A desktop provider whose worker never runs. The test plays the worker, so
    /// it decides exactly when each native result arrives.
    struct Manual {
        sources: MediaSources,
        photos: crate::DesktopPhotos,
        slot: Slot,
        _inbox: mpsc::Receiver<()>,
    }

    impl Manual {
        fn new(sources: &MediaSources, token: &str) -> Self {
            let shared = Arc::new(sources.clone());
            let owner = Arc::new(Owner {
                sources: shared.clone(),
                token: token.into(),
                stopped: AtomicBool::new(false),
                active: Mutex::new(None),
            });
            let (wake, _inbox) = mpsc::sync_channel(1);
            let slot = mailbox(&owner);
            let worker = PhotoWorker {
                owner,
                slot: slot.clone(),
                wake,
            };
            Self {
                sources: sources.clone(),
                photos: crate::DesktopPhotos::with_worker(
                    shared,
                    PathBuf::from("missing-test-model"),
                    token.into(),
                    worker,
                ),
                slot,
                _inbox,
            }
        }

        fn send(
            &self,
            request: offline_lib::desktop_photos::Request,
        ) -> Result<offline_lib::desktop_photos::Reply, String> {
            tauri::async_runtime::block_on(offline_lib::desktop_photos::dispatch(
                &self.sources,
                Some(&self.photos),
                request,
            ))
        }

        /// Start a search and take its job, as the worker thread would.
        fn search(&self, token: &str) -> (String, Request) {
            use offline_lib::desktop_photos::{Reply, Request as Ask};
            let token = token.to_owned();
            let Ok(Reply::Reserved { id }) = self.send(Ask::Reserve {
                token: token.clone(),
            }) else {
                panic!("missing scan reservation")
            };
            let reply = self.send(Ask::Start {
                token,
                id: id.clone(),
                query: "green".into(),
            });
            assert!(matches!(reply, Ok(Reply::Pending { done: 0, .. })));
            let job = self.slot.lock().unwrap().pending.take().unwrap();
            (id, job)
        }

        fn poll(
            &self,
            token: &str,
            id: &str,
        ) -> Result<offline_lib::desktop_photos::Reply, String> {
            self.send(offline_lib::desktop_photos::Request::Poll {
                token: token.into(),
                id: id.into(),
            })
        }
    }

    /// The query and all three photos, finished by the worker.
    fn complete(job: &Request) -> bool {
        (0..4).all(|n| {
            job.reply
                .send(NativeVector::new(vec![1. + n as f32; 512]))
                .is_ok()
        })
    }

    #[test]
    fn finished_native_results_never_outlive_their_archive_or_search() {
        use offline_lib::desktop_photos::{PhotoProvider, Reply, Request as Ask};
        // Two people who own the same ZIP hold separate connections.
        let fixture = Fixture::create();
        for change in [
            "none",
            "switch",
            "lock",
            "clear",
            "close",
            "cancel",
            "search again",
        ] {
            let sources = MediaSources::default();
            let a = fixture.connect(&sources);
            let b = fixture.connect(&sources);
            assert_ne!(a, b);
            let host = Manual::new(&sources, &a);
            let (id, job) = host.search(&a);
            assert!(complete(&job));
            // Every result now waits in the ticket and nobody has polled yet.
            let mut next = None;
            match change {
                "none" => {}
                "switch" => next = Some((b.clone(), host.search(&b))),
                "lock" => {
                    sources.close_native(&a);
                    host.photos.clear(Some(&a));
                }
                // The provider also drops its results without the registry.
                "clear" => host.photos.clear(Some(&a)),
                // The registry closes first. Until the provider follows, only
                // the source check stands between the result and the screen.
                "close" => sources.close_native(&a),
                "cancel" => {
                    let reply = host.send(Ask::Cancel {
                        token: a.clone(),
                        id: id.clone(),
                    });
                    assert!(matches!(reply, Ok(Reply::Cancelled)));
                }
                _ => next = Some((a.clone(), host.search(&a))),
            }
            if change == "none" {
                let Ok(Reply::Complete { matches, skipped }) = host.poll(&a, &id) else {
                    panic!("missing result")
                };
                assert_eq!((matches.len(), skipped), (3, 0));
                assert!(host.poll(&a, &id).is_err(), "delivered twice");
            } else {
                assert!(host.poll(&a, &id).is_err(), "{change}");
                // Also refused below the host's own check.
                assert!(host.photos.poll(&a, &id).is_err(), "{change}");
                assert!(job.owner.check(&job.cancelled).is_err(), "{change}");
                if change != "close" {
                    assert!(!complete(&job), "{change} kept the ticket open");
                }
            }
            if let Some((token, (id, _job))) = next {
                // The new search starts empty and does not inherit any result.
                assert!(matches!(
                    host.poll(&token, &id),
                    Ok(Reply::Pending {
                        done: 0,
                        total: 3,
                        ..
                    })
                ));
            }
            if change != "search again" && change != "none" && change != "cancel" {
                assert!(host.sources.check_native(&b).is_ok());
            }
            drop(host);
            sources.close_native(&a);
            // Closing one owner's connection leaves the other's untouched.
            assert!(sources.native_photo(&a, "photos/0.png", 0).is_err());
            assert!(sources.native_photo(&b, "photos/0.png", 0).is_ok());
            sources.close_native(&b);
        }
    }

    #[test]
    fn host_admits_only_the_first_photos_of_the_connected_zip() {
        use std::io::{Cursor, Write};
        use zip::{write::SimpleFileOptions, ZipWriter};
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let mut add = |name: String| {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"fictional").unwrap();
        };
        for name in ["notes.txt", "photos/a.heic", "photos/a.gif", "photos/a.mp4"] {
            add(name.into());
        }
        for n in 0..12 {
            add(format!(
                "photos/{n}.{}",
                if n % 2 == 0 { "jpg" } else { "png" }
            ));
        }
        let fixture = Fixture::from_bytes(zip.finish().unwrap().into_inner());
        let sources = MediaSources::default();
        let token = fixture.connect(&sources);
        let host = Manual::new(&sources, &token);
        let (_, job) = host.search(&token);
        let Input::DesktopSearch(query, members) = &job.input else {
            panic!("missing desktop search")
        };
        assert_eq!(query, "green");
        let expected: Vec<_> = (0..offline_lib::desktop_photos::LIMIT)
            .map(|n| {
                let kind = if n % 2 == 0 { "jpg" } else { "png" };
                (format!("photos/{n}.{kind}"), n + 4)
            })
            .collect();
        assert_eq!(members[..], expected[..]);
        drop(host);
        sources.close_native(&token);
    }

    #[test]
    fn bounded_queue_cancellation_and_stale_delivery() {
        let f = Fixture::create();
        let sources = Arc::new(MediaSources::default());
        let token = f.connect(&sources);
        let owner = Arc::new(Owner {
            sources,
            token,
            stopped: AtomicBool::new(false),
            active: Mutex::new(None),
        });
        let (wake, _inbox) = mpsc::sync_channel(1);
        let mut worker = PhotoWorker {
            slot: mailbox(&owner),
            owner,
            wake,
        };
        assert!(worker.query(&"x".repeat(501)).is_err());
        assert!(worker.photo("", 0).is_err());
        assert!(worker.desktop_search("red", Arc::from([])).is_err());
        assert!(worker
            .desktop_search(
                "red",
                vec![("valid".into(), 0); offline_lib::desktop_photos::LIMIT + 1].into()
            )
            .is_err());
        assert!(worker
            .desktop_search("red", vec![("".into(), 0)].into())
            .is_err());
        let ticket = worker.query("red").unwrap();
        assert!(ticket.try_result().unwrap().is_none());
        assert!(worker.query("busy").err().unwrap().contains("full"));
        drop(ticket);
        let request = worker.slot.lock().unwrap().pending.take().unwrap();
        assert!(worker.owner.check(&request.cancelled).is_err());

        let old = worker.query("old").unwrap();
        assert!(worker.switch_source("missing".into()).is_err());
        assert!(old.try_result().unwrap().is_none());
        worker.switch_source(worker.owner.token.clone()).unwrap();
        assert!(old.try_result().err().unwrap().contains("cancelled"));
        let background = worker.background_photo("photos/0.png", 0).unwrap();
        assert!(worker.background_photo("photos/1.png", 1).is_err());
        let user = worker.query("red square").unwrap();
        assert!(background.try_result().err().unwrap().contains("deferred"));
        assert!(worker.photo("photos/1.png", 1).is_err());
        drop(user);
        let background = worker.background_photo("photos/0.png", 0).unwrap();
        let explicit = worker.photo("photos/1.png", 1).unwrap();
        assert!(background.try_result().err().unwrap().contains("deferred"));
        assert!(worker.query("red").is_err());
        drop(explicit);
        let pending = worker.query("first").unwrap();
        let mut replacement = None;
        serve_pending_query(&worker.slot, &worker.owner, |text, _| {
            assert_eq!(text, "first");
            assert!(worker.query("full").is_err());
            drop(pending);
            replacement = Some(worker.query("replacement").unwrap());
            Err("stale".into())
        });
        let next = replacement.unwrap();
        assert!(next.try_result().unwrap().is_none());
        serve_pending_query(&worker.slot, &worker.owner, |text, _| {
            assert_eq!(text, "replacement");
            NativeVector::new(vec![0.; 512])
        });
        assert!(next.try_result().unwrap().is_some());
        assert!(!worker.has_pending());
        let explicit = worker.photo("photos/1.png", 1).unwrap();
        serve_pending_query(&worker.slot, &worker.owner, |_, _| panic!("took photo"));
        assert!(worker.has_pending());
        drop(explicit);
        let obsolete = worker.query("obsolete").unwrap();
        drop(obsolete);
        let deliver = || {
            let ticket = worker.photo("photos/0.png", 0).unwrap();
            let request = worker.slot.lock().unwrap().pending.take().unwrap();
            assert!(request.reply.send(NativeVector::new(vec![0.; 512])).is_ok());
            ticket
        };
        assert!(deliver().try_result().unwrap().is_some());
        let late = deliver();
        let orphan = deliver();
        worker.owner.sources.close_native(&worker.owner.token);
        assert!(late.try_result().err().unwrap().contains("closed"));
        assert!(worker.query("red").is_err());
        drop(worker);
        assert!(orphan.try_result().err().unwrap().contains("cancelled"));
    }
}
