use super::{validate_native_query, MediaSources, NativeVector, PhotoSearch};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::Duration,
};

enum Input {
    Query(String),
    Photo(String, usize),
}

type Output = Result<NativeVector, String>;
struct Request {
    input: Input,
    cancelled: Arc<AtomicBool>,
    reply: mpsc::Sender<Output>,
}

struct Owner {
    sources: Arc<MediaSources>,
    token: String,
    stopped: AtomicBool,
}

impl Owner {
    fn check(&self, cancelled: &AtomicBool) -> Result<(), String> {
        if self.stopped.load(Ordering::Acquire) || cancelled.load(Ordering::Acquire) {
            return Err("Native photo search cancelled".into());
        }
        self.sources.check_native(&self.token)
    }

    fn run(&self, bundle: PathBuf, queue: mpsc::Receiver<Request>) {
        let mut engine = None;
        // Revoke idle sessions too, even if the caller only invalidates the source.
        while !self.stopped.load(Ordering::Acquire)
            && self.sources.check_native(&self.token).is_ok()
        {
            let job = match queue.recv_timeout(Duration::from_millis(250)) {
                Ok(job) => job,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
            let check = |_| self.check(&job.cancelled);
            let result = (|| {
                self.check(&job.cancelled)?;
                let search = match &mut engine {
                    Some(search) => search,
                    None => engine.insert(PhotoSearch::load(
                        &self.sources,
                        &self.token,
                        &bundle,
                        check,
                    )?),
                };
                match job.input {
                    Input::Query(text) => search.query(&text, check),
                    Input::Photo(member, index) => search.photo(&member, index, check),
                }
            })();
            let _ = job.reply.send(result);
        }
    }
}

/// Scoped to one connected source. One running operation and at most one waiting.
/// Dropping the owner cancels both without joining a model call on the UI thread.
pub struct PhotoWorker {
    owner: Arc<Owner>,
    queue: mpsc::SyncSender<Request>,
}

impl Drop for PhotoWorker {
    fn drop(&mut self) {
        self.owner.stopped.store(true, Ordering::Release);
    }
}

impl PhotoWorker {
    pub fn start(
        sources: Arc<MediaSources>,
        token: String,
        bundle: PathBuf,
    ) -> Result<Self, String> {
        sources.check_native(&token)?;
        let owner = Arc::new(Owner {
            sources,
            token,
            stopped: AtomicBool::new(false),
        });
        let worker = owner.clone();
        let (queue, inbox) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("offline-photo".into())
            .spawn(move || worker.run(bundle, inbox))
            .map_err(|e| e.to_string())?;
        Ok(Self { owner, queue })
    }

    pub fn query(&self, text: &str) -> Result<PhotoTicket, String> {
        validate_native_query(text)?;
        miele_photo_ai_core::validate_query(text)?;
        self.submit(Input::Query(text.into()))
    }

    pub fn photo(&self, member: &str, index: usize) -> Result<PhotoTicket, String> {
        if member.is_empty() || member.len() > 65535 {
            return Err("Invalid ZIP member length".into());
        }
        self.submit(Input::Photo(member.into(), index))
    }

    fn submit(&self, input: Input) -> Result<PhotoTicket, String> {
        self.owner.sources.check_native(&self.owner.token)?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let (reply, result) = mpsc::channel();
        self.queue
            .try_send(Request {
                input,
                cancelled: cancelled.clone(),
                reply,
            })
            .map_err(|error| match error {
                mpsc::TrySendError::Full(_) => "Native photo queue is full",
                mpsc::TrySendError::Disconnected(_) => "Native photo worker stopped",
            })?;
        Ok(PhotoTicket {
            owner: self.owner.clone(),
            cancelled,
            result,
        })
    }
}

/// Poll until a result or error. Drop the ticket to cancel at the next checkpoint.
pub struct PhotoTicket {
    owner: Arc<Owner>,
    cancelled: Arc<AtomicBool>,
    result: mpsc::Receiver<Output>,
}

impl Drop for PhotoTicket {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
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
mod tests {
    use super::*;
    use crate::tests::Fixture;

    #[test]
    fn bounded_queue_cancellation_and_stale_delivery() {
        let f = Fixture::create();
        let sources = Arc::new(MediaSources::default());
        let token = f.connect(&sources);
        let owner = Arc::new(Owner {
            sources,
            token,
            stopped: AtomicBool::new(false),
        });
        let (queue, inbox) = mpsc::sync_channel(1);
        let worker = PhotoWorker { owner, queue };
        assert!(worker.query(&"x".repeat(501)).is_err());
        assert!(worker.photo("", 0).is_err());
        let ticket = worker.query("red").unwrap();
        assert!(ticket.try_result().unwrap().is_none());
        assert!(worker.query("busy").err().unwrap().contains("full"));
        drop(ticket);
        let request = inbox.recv().unwrap();
        assert!(worker.owner.check(&request.cancelled).is_err());

        let deliver = || {
            let ticket = worker.photo("photos/0.png", 0).unwrap();
            let request = inbox.recv().unwrap();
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
