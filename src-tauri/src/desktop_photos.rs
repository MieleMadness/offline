//! Optional in-process provider. The ordinary desktop build never installs one.
use serde::{Deserialize, Serialize};
use tauri::Manager;

pub(crate) mod reader;

pub const LIMIT: usize = 8;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Status,
    Start { token: String, query: String },
    Poll { token: String, id: String },
    Cancel { token: String, id: String },
}

#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Status {
        enabled: bool,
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

pub trait PhotoProvider: Send + Sync + 'static {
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
        Request::Start { token, query } => {
            crate::search::validate_query(&query)?;
            let source = sources.source(&token)?;
            // Only the host selects candidates. Never take a model path, ZIP
            // path, member list or embedding from the renderer.
            let members = source
                .read(|file| {
                    let mut members = vec![];
                    crate::media::scan_photo_members(
                        reader::open(file)?,
                        |name, _, kind, index| {
                            if matches!(kind, "jpg" | "png") {
                                members.push((name.to_owned(), index));
                            }
                            members.len() < LIMIT
                        },
                    )?;
                    Ok(members)
                })
                .await?;
            source.check()?;
            if members.is_empty() {
                return Ok(Reply::Complete {
                    matches: vec![],
                    skipped: 0,
                });
            }
            provider.start(token, uuid::Uuid::new_v4().to_string(), &query, members)
        }
        Request::Poll { token, id } => {
            let source = sources.source(&token)?;
            let result = provider.poll(&token, &id)?;
            source.check()?;
            Ok(result)
        }
        Request::Cancel { token, id } => {
            provider.cancel(&token, &id);
            Ok(Reply::Cancelled)
        }
    }
}
