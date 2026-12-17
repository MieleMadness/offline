//! Optional in-process provider. The ordinary desktop build never installs one.
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::Manager;

pub(crate) mod reader;

pub const LIMIT: usize = 8;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Status,
    Reserve {
        token: String,
    },
    Start {
        token: String,
        id: String,
        query: String,
    },
    Poll {
        token: String,
        id: String,
    },
    Cancel {
        token: String,
        id: String,
    },
}

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Status {
        enabled: bool,
    },
    Reserved {
        id: String,
    },
    Pending {
        id: String,
        done: usize,
        total: usize,
    },
    Complete {
        matches: Vec<PhotoMatch>,
        skipped: usize,
    },
    Cancelled,
}

#[derive(Serialize, Debug)]
pub struct PhotoMatch {
    pub id: String,
    pub reason: String,
}

// One host-issued reservation per provider. Never hold this lock while reading
// the ZIP. Stop and publication serialize only the handoff to the worker.
#[derive(Default)]
pub struct PhotoScans(Mutex<Option<Scan>>);

struct Scan {
    token: String,
    id: String,
    claimed: bool,
    stopped: Arc<AtomicBool>,
}

impl Drop for Scan {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
    }
}

impl PhotoScans {
    fn reserve(&self, token: String) -> Result<Reply, String> {
        let id = uuid::Uuid::new_v4().to_string();
        *self.0.lock().map_err(|_| "Photo scan unavailable")? = Some(Scan {
            token,
            id: id.clone(),
            claimed: false,
            stopped: Arc::new(AtomicBool::new(false)),
        });
        Ok(Reply::Reserved { id })
    }

    fn claim(&self, token: &str, id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut slot = self.0.lock().map_err(|_| "Photo scan unavailable")?;
        let scan = slot
            .as_mut()
            .filter(|s| !s.claimed && s.token == token && s.id == id)
            .ok_or("Photo scan cancelled")?;
        scan.claimed = true;
        Ok(scan.stopped.clone())
    }

    fn finish(
        &self,
        stopped: &Arc<AtomicBool>,
        publish: impl FnOnce() -> Result<Reply, String>,
    ) -> Result<Reply, String> {
        let mut slot = self.0.lock().map_err(|_| "Photo scan unavailable")?;
        if !slot
            .as_ref()
            .is_some_and(|s| Arc::ptr_eq(stopped, &s.stopped))
        {
            return Err("Photo scan cancelled".into());
        }
        slot.take();
        publish()
    }

    pub fn clear(&self, token: Option<&str>, id: Option<&str>) {
        if let Ok(mut slot) = self.0.lock() {
            if slot
                .as_ref()
                .is_some_and(|s| token.is_none_or(|t| s.token == t) && id.is_none_or(|i| s.id == i))
            {
                slot.take();
            }
        }
    }
}

pub trait PhotoProvider: Send + Sync + 'static {
    fn scans(&self) -> &PhotoScans;
    fn start(
        &self,
        token: String,
        id: String,
        query: &str,
        members: Vec<(String, usize)>,
    ) -> Result<Reply, String>;
    fn poll(&self, token: &str, id: &str) -> Result<Reply, String>;
    fn cancel(&self, token: &str, id: &str);
    fn clear(&self, token: Option<&str>);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalidated_scan_cannot_publish_or_remove_a_newer_scan() {
        let scans = PhotoScans::default();
        let reserve = || match scans.reserve("zip".into()).unwrap() {
            Reply::Reserved { id } => id,
            _ => unreachable!(),
        };
        let id = reserve();
        let first = scans.claim("zip", &id).unwrap();
        assert!(scans.claim("zip", &id).is_err());
        let next = reserve();
        assert!(first.load(Ordering::Acquire));
        let second = scans.claim("zip", &next).unwrap();
        scans.clear(Some("zip"), Some(&id));
        assert!(scans
            .finish(&first, || panic!("stale publication"))
            .is_err());
        assert!(!second.load(Ordering::Acquire));
        scans.clear(Some("zip"), Some(&next));
        assert!(second.load(Ordering::Acquire));
        assert!(scans
            .finish(&second, || panic!("cancelled publication"))
            .is_err());
    }
}

pub(crate) fn clear(app: &tauri::AppHandle, token: Option<&str>) {
    if let Some(provider) = app.try_state::<Box<dyn PhotoProvider>>() {
        provider.clear(token);
    }
}

#[tauri::command]
pub async fn native_photo_search(
    app: tauri::AppHandle,
    sources: tauri::State<'_, crate::faces::MediaSources>,
    request: Request,
) -> Result<Reply, String> {
    let provider = app.try_state::<Box<dyn PhotoProvider>>();
    dispatch(
        &sources,
        provider.as_ref().map(|p| p.inner().as_ref()),
        request,
    )
    .await
}

pub async fn dispatch(
    sources: &crate::faces::MediaSources,
    provider: Option<&dyn PhotoProvider>,
    request: Request,
) -> Result<Reply, String> {
    if matches!(request, Request::Status) {
        return Ok(Reply::Status {
            enabled: provider.is_some(),
        });
    }
    let provider = provider.ok_or("Native photo search is unavailable.")?;
    match request {
        Request::Status => unreachable!(),
        Request::Reserve { token } => {
            sources.source(&token)?.check()?;
            provider.scans().reserve(token)
        }
        Request::Start { token, id, query } => {
            crate::search::validate_query(&query)?;
            let source = sources.source(&token)?;
            let stopped = provider.scans().claim(&token, &id)?;
            let flag = stopped.clone();
            let owner = source.clone();
            // Only the host selects candidates. Never take a model path, ZIP
            // path, member list or embedding from the renderer.
            let members = source
                .read(move |file| {
                    let mut members = vec![];
                    let stopped = || flag.load(Ordering::Acquire) || owner.check().is_err();
                    crate::media::scan_search_photos(
                        reader::scan(file, stopped)?,
                        stopped,
                        |name, _, kind, index| {
                            if matches!(kind, "jpg" | "png") {
                                members.push((name.to_owned(), index));
                            }
                            members.len() < LIMIT
                        },
                    )?;
                    Ok(members)
                })
                .await;
            provider.scans().finish(&stopped, || {
                source.check()?;
                let members = members?;
                if members.is_empty() {
                    return Ok(Reply::Complete {
                        matches: vec![],
                        skipped: 0,
                    });
                }
                provider.start(token, id, &query, members)
            })
        }
        Request::Poll { token, id } => {
            let source = sources.source(&token)?;
            let result = provider.poll(&token, &id)?;
            source.check()?;
            Ok(result)
        }
        Request::Cancel { token, id } => {
            provider.scans().clear(Some(&token), Some(&id));
            provider.cancel(&token, &id);
            Ok(Reply::Cancelled)
        }
    }
}
