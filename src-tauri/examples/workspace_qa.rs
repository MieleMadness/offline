// Test-only Windows host. No listener or automation commands in the shipped binary.
#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    use std::time::Duration;
    use tauri::Manager;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler as Callback;
    use windows_core::HSTRING;

    let root = std::path::PathBuf::from(std::env::var_os("OFFLINE_SYNTHETIC_ROOT").unwrap());
    // PowerShell may expand RUNNER~1 while Rust keeps the 8.3 spelling.
    // Resolve the full existing directory so a junction cannot escape the root.
    let resolved = root.canonicalize().expect("Resolve isolated fixture directory");
    let temp = std::env::temp_dir().canonicalize().expect("Resolve Windows temp");
    assert_eq!(resolved.parent(), Some(temp.as_path()));
    assert_eq!(resolved.file_name(), root.file_name());
    let name = root.file_name().unwrap().to_str().unwrap();
    uuid::Uuid::parse_str(name.strip_prefix("offline-native-history-").unwrap()).unwrap();
    let phase = std::env::args().nth(1).unwrap_or_else(|| "workspace".into());
    assert!(matches!(phase.as_str(), "workspace" | "history-start" | "history-resume" | "image-start" | "image-resume" | "index-start" | "index-switch" | "index-resume"
        | "recovery-interrupt" | "recovery-resume" | "recovery-restore"
        | "large-start" | "large-resume" | "large-interrupt" | "large-pressure" | "large-commit" | "large-restore" | "large-reopen"));
    let folder = match phase.as_str() {
        "workspace" => "isolated-webview",
        "large-start" | "large-resume" => "isolated-large",
        "large-interrupt" | "large-pressure" | "large-commit" | "large-restore" | "large-reopen" => "isolated-large-restore",
        "history-start" | "history-resume" => "isolated-import",
        "recovery-interrupt" | "recovery-resume" => "isolated-recovery",
        "recovery-restore" => "isolated-restore",
        "image-start" | "image-resume" => "isolated-image",
        _ => "isolated-index",
    };
    let profile = root.join(folder);
    if phase == "large-pressure" || phase == "large-reopen" || phase == "large-commit" || phase == "large-restore" || phase == "large-resume" || phase == "image-resume" || phase == "history-resume" || phase == "recovery-resume" {
        assert_eq!(profile.canonicalize().unwrap(), resolved.join(folder));
    } else if phase == "index-resume" || phase == "index-switch" {
        assert_eq!(profile.canonicalize().unwrap(), resolved.join("isolated-index"));
        fictional::NEXT.store(32, std::sync::atomic::Ordering::Release);
    } else {
        assert!(!profile.exists());
    }
    assert_eq!(std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").unwrap(), profile.as_os_str());
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows[0].visible = false;
    let mut builder = offline_lib::builder();
    if phase.starts_with("index-") {
        builder = builder.invoke_handler(tauri::generate_handler![
            fictional::ai_search_status, fictional::ai_text_model_revision,
            fictional::ai_embed_texts, fictional::release_batch, fictional::next_section
        ]);
    }
    builder.setup(move |app| {
        let window = app.get_webview_window("main").unwrap();
        std::thread::spawn(move || {
            let mut test = Command::new("node")
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .arg("../scripts/check-native-history.mjs")
                .arg("in-process").arg(root.join("fictional.zip")).arg(&phase)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            let mut input = test.stdin.take().unwrap();
            let output = BufReader::new(test.stdout.take().unwrap());
            for line in output.lines() {
                let message: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
                let method = message["method"].as_str().unwrap().to_owned();
                if method == "Storage.overrideQuotaForOrigin" {
                    assert!(matches!(phase.as_str(), "recovery-resume" | "recovery-restore" | "large-commit"));
                    let origin = &message["params"]["origin"];
                    assert!(matches!(origin.as_str(), Some("http://tauri.localhost" | "https://tauri.localhost")));
                    assert!(message["params"] == serde_json::json!({"origin":origin})
                        || message["params"] == serde_json::json!({"origin":origin,"quotaSize":1}));
                } else {
                    assert!(matches!(method.as_str(), "Runtime.evaluate" | "Runtime.getHeapUsage" | "Input.dispatchKeyEvent"
                        | "Emulation.setDeviceMetricsOverride" | "Emulation.setEmulatedMedia"
                        | "Page.captureScreenshot" | "Emulation.setFocusEmulationEnabled"));
                }
                let params = message["params"].to_string();
                let (tx, rx) = std::sync::mpsc::channel();
                window.with_webview(move |view| {
                    let callback = Callback::create(Box::new(move |status, result| {
                        let _ = tx.send(status.map(|_| result).map_err(|e| e.to_string()));
                        Ok(())
                    }));
                    // SAFETY: the controller and callback are used on the WebView's UI thread.
                    unsafe {
                        view.controller().CoreWebView2().unwrap()
                            .CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &callback)
                            .expect("WebView2 test command");
                    }
                }).unwrap();
                let id = &message["id"];
                let reply = match rx.recv_timeout(Duration::from_secs(30)).expect("WebView2 callback") {
                    Ok(raw) => serde_json::json!({"id":id,"result":serde_json::from_str::<serde_json::Value>(&raw).unwrap()}),
                    Err(message) => serde_json::json!({"id":id,"error":{"message":message}}),
                };
                writeln!(input, "{reply}").unwrap();
            }
            let status = test.wait().unwrap();
            // Deliberately skip Tauri teardown with a pending IndexedDB write.
            // This exit belongs only to the disposable recovery test process.
            if matches!(phase.as_str(), "recovery-interrupt" | "large-interrupt" | "large-commit") && status.code() == Some(73) {
                std::process::exit(73);
            }
            window.app_handle().exit(status.code().unwrap_or(1));
        });
        Ok(())
    }).run(context).expect("Start isolated workspace test");
}

// Synthetic model only for the restart phases of this example.
// No model, network request or test command is added to the application.
#[cfg(windows)]
mod fictional {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    pub static NEXT: AtomicUsize = AtomicUsize::new(0);
    static RELEASE: AtomicBool = AtomicBool::new(false);

    #[tauri::command]
    pub fn ai_search_status() -> serde_json::Value {
        serde_json::json!({"textReady":true,"imagesReady":false})
    }
    #[tauri::command]
    pub fn ai_text_model_revision() -> &'static str { "fictional-cold-start-v1" }

    #[tauri::command]
    pub fn release_batch() { RELEASE.store(true, Ordering::Release); }

    #[tauri::command]
    pub fn next_section() -> usize { NEXT.load(Ordering::Acquire) }

    #[tauri::command]
    pub async fn ai_embed_texts(texts: Vec<String>, query: bool) -> Result<serde_json::Value, String> {
        if !query {
            let start = NEXT.load(Ordering::Acquire);
            if texts.iter().enumerate().any(|(i,t)| *t != format!("Fictional index row {}", start+i)) {
                return Err("The index restarted at the wrong section".into());
            }
            NEXT.store(start + texts.len(), Ordering::Release);
            if start == 16 || (start == 32 && std::env::args().nth(1).as_deref() != Some("index-resume")) {
                tauri::async_runtime::spawn_blocking(|| {
                    for _ in 0..600 {
                        if RELEASE.swap(false, Ordering::AcqRel) { return Ok(()); }
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                    Err("Pause was not requested")
                }).await.map_err(|_| "Test batch interrupted")??;
            }
        }
        Ok(serde_json::json!({"modelRevision":ai_text_model_revision(),"vectors":vec![[1,2];texts.len()]}))
    }
}
