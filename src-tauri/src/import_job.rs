use serde::Serialize;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex};
use tauri::{ipc::Channel, State};

#[derive(Serialize)]
pub struct Progress {
    stage: &'static str,
    percent: u8,
}

struct Slot {
    id: String,
    started: bool,
    stop: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Imports(Mutex<Option<Slot>>);

impl Imports {
    pub(crate) fn reserve(&self) -> Result<String, String> {
        let mut slot = self.0.lock().map_err(|_| "Import unavailable.")?;
        if slot.is_some() {
            return Err("Another import is already in progress.".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        *slot = Some(Slot { id: id.clone(), started: false, stop: Arc::default() });
        Ok(id)
    }

    pub fn start(&self, id: &str, channel: Option<Channel<Progress>>) -> Result<Reporter, String> {
        let mut slot = self.0.lock().map_err(|_| "Import unavailable.")?;
        let job = slot.as_mut().filter(|s| s.id == id && !s.started).ok_or("Import cancelled.")?;
        job.started = true;
        Ok(Reporter { stop: job.stop.clone(), channel, last: None })
    }

    pub fn stop(&self, id: Option<&str>) {
        if let Ok(mut slot) = self.0.lock() {
            if slot.as_ref().is_some_and(|s| id.is_none() || id == Some(s.id.as_str())) {
                if let Some(job) = slot.take() {
                    job.stop.store(true, Ordering::Release);
                }
            }
        }
    }
}

pub struct Reporter {
    stop: Arc<AtomicBool>,
    channel: Option<Channel<Progress>>,
    last: Option<(&'static str, u8)>,
}

impl Reporter {
    pub fn check(&self) -> Result<(), String> {
        if self.stop.load(Ordering::Acquire) { return Err("Import cancelled.".into()); }
        Ok(())
    }

    pub fn report(&mut self, stage: &'static str, done: u64, total: u64) -> Result<(), String> {
        self.check()?;
        let percent = (done.saturating_mul(100) / total.max(1)).min(100) as u8;
        if self.last != Some((stage, percent)) {
            self.last = Some((stage, percent));
            if let Some(channel) = &self.channel {
                channel.send(Progress { stage, percent }).map_err(|_| "Import interrupted.")?;
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub fn reserve_import(imports: State<'_, Imports>) -> Result<String, String> {
    imports.reserve()
}

#[tauri::command]
pub fn cancel_import(job_id: String, imports: State<'_, Imports>) {
    imports.stop(Some(&job_id));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_before_start_and_stale_cleanup_are_isolated() {
        let jobs = Imports::default();
        let first = jobs.reserve().unwrap();
        jobs.stop(Some(&first));
        assert!(jobs.start(&first, None).is_err());
        let next = jobs.reserve().unwrap();
        assert!(jobs.reserve().is_err());
        let mut reporter = jobs.start(&next, None).unwrap();
        assert!(jobs.start(&next, None).is_err());
        jobs.stop(Some(&first));
        reporter.report("verify", 1, 3).unwrap();
        assert_eq!(reporter.last, Some(("verify", 33)));
        jobs.stop(None);
        assert!(reporter.report("verify", 2, 3).is_err());
    }
}
