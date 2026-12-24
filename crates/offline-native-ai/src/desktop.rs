use crate::{MediaSources, NativeVector, PhotoTicket, PhotoWorker};
use offline_lib::desktop_photos::{PhotoMatch, PhotoProvider, PhotoScans, Reply, LIMIT};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

pub struct DesktopPhotos {
    sources: Arc<MediaSources>,
    bundle: PathBuf,
    state: Mutex<Option<Session>>,
    scans: PhotoScans,
}

struct Session {
    worker: PhotoWorker,
    token: String,
    job: Option<Job>,
}

struct Job {
    id: String,
    members: Arc<[(String, usize)]>,
    done: usize,
    query: Option<NativeVector>,
    ticket: PhotoTicket,
    scores: Vec<(f64, String)>,
}

pub(super) fn similarity(a: &NativeVector, b: &NativeVector) -> f64 {
    let (mut dot, mut left, mut right) = (0., 0., 0.);
    for (&x, &y) in a.values().iter().zip(b.values()) {
        let (x, y) = (f64::from(x), f64::from(y));
        dot += x * y;
        left += x * x;
        right += y * y;
    }
    if left == 0. || right == 0. {
        return 0.;
    }
    (dot / (left * right).sqrt()).clamp(-1., 1.)
}

impl Job {
    fn progress(&self) -> Reply {
        Reply::Pending {
            id: self.id.clone(),
            done: self.done,
            total: self.members.len(),
        }
    }

    // Drain only ready results, bounded by the host-selected member count.
    // Never wait on a ZIP read, model load or graph while holding the state lock.
    fn advance(&mut self) -> Result<Reply, String> {
        while self.done < self.members.len() {
            match self.ticket.try_result() {
                Ok(None) => return Ok(self.progress()),
                Ok(Some(vector)) => {
                    if let Some(query) = &self.query {
                        self.scores.push((
                            similarity(query, &vector),
                            self.members[self.done].0.clone(),
                        ));
                        self.done += 1;
                    } else {
                        self.query = Some(vector);
                    }
                }
                Err(error) if self.query.is_some() && error == crate::worker::UNREADABLE => {
                    self.done += 1
                }
                Err(error) => return Err(error),
            }
        }
        self.scores.sort_by(|a, b| b.0.total_cmp(&a.0));
        Ok(Reply::Complete {
            skipped: self.done - self.scores.len(),
            matches: self
                .scores
                .drain(..)
                .map(|(score, id)| PhotoMatch {
                    id,
                    reason: format!("Visual similarity {score:.3} · EmbeddingGemma 2"),
                })
                .collect(),
        })
    }
}

impl DesktopPhotos {
    #[cfg(test)]
    pub(crate) fn with_worker(
        sources: Arc<MediaSources>,
        bundle: PathBuf,
        token: String,
        worker: PhotoWorker,
    ) -> Self {
        Self {
            sources,
            bundle,
            scans: PhotoScans::default(),
            state: Mutex::new(Some(Session {
                worker,
                token,
                job: None,
            })),
        }
    }

    pub fn new(sources: Arc<MediaSources>, bundle: PathBuf) -> Self {
        Self {
            sources,
            bundle,
            scans: PhotoScans::default(),
            state: Mutex::new(None),
        }
    }
}

impl PhotoProvider for DesktopPhotos {
    fn scans(&self) -> &PhotoScans {
        &self.scans
    }

    fn start(
        &self,
        token: String,
        id: String,
        query: &str,
        members: Vec<(String, usize)>,
    ) -> Result<Reply, String> {
        if members.is_empty() || members.len() > LIMIT {
            return Err("Invalid photo comparison size".into());
        }
        let mut state = self.state.lock().map_err(|_| "Photo search unavailable")?;
        self.sources.check_native(&token)?;
        if let Some(session) = state.as_mut() {
            if session.token != token {
                session.worker.switch_source(token.clone())?;
                session.token = token;
            }
            session.job = None;
        } else {
            let worker =
                PhotoWorker::start(self.sources.clone(), token.clone(), self.bundle.clone())?;
            *state = Some(Session {
                worker,
                token,
                job: None,
            });
        }
        let session = state.as_mut().expect("active photo session");
        let members: Arc<[(String, usize)]> = members.into();
        let ticket = session.worker.desktop_search(query, members.clone())?;
        let job = Job {
            id,
            members,
            done: 0,
            query: None,
            ticket,
            scores: vec![],
        };
        let progress = job.progress();
        session.job = Some(job);
        Ok(progress)
    }

    fn poll(&self, token: &str, id: &str) -> Result<Reply, String> {
        let mut state = self.state.lock().map_err(|_| "Photo search unavailable")?;
        let session = state
            .as_mut()
            .filter(|s| s.token == token)
            .ok_or("Photo comparison closed")?;
        let job = session
            .job
            .as_mut()
            .filter(|j| j.id == id)
            .ok_or("Photo comparison cancelled")?;
        let result = job.advance();
        if !matches!(result, Ok(Reply::Pending { .. })) {
            session.job = None;
        }
        result
    }

    fn cancel(&self, token: &str, id: &str) {
        if let Ok(mut state) = self.state.lock() {
            if let Some(session) = state.as_mut() {
                if session.token == token && session.job.as_ref().is_some_and(|j| j.id == id) {
                    session.job = None;
                }
            }
        }
    }

    fn clear(&self, token: Option<&str>) {
        self.scans.clear(token, None);
        if let Ok(mut state) = self.state.lock() {
            if let Some(closed) = token {
                // The registry already revoked the source. Keep one thread so
                // an immediate switch cannot race a second model allocation.
                // Its idle loop releases graphs if no new source arrives.
                if let Some(session) = state.as_mut().filter(|s| s.token == closed) {
                    session.job = None;
                }
            } else {
                *state = None;
            }
        }
    }
}
