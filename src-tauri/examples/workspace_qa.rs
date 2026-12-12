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
    let profile = root.join("isolated-webview");
    assert!(!profile.exists());
    assert_eq!(std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").unwrap(), profile.as_os_str());
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows[0].visible = false;
    offline_lib::builder().setup(move |app| {
        let window = app.get_webview_window("main").unwrap();
        std::thread::spawn(move || {
            let mut test = Command::new("node")
                .current_dir(env!("CARGO_MANIFEST_DIR"))
                .arg("../scripts/check-native-history.mjs")
                .arg("in-process").arg(root.join("fictional.zip")).arg("workspace")
                .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            let mut input = test.stdin.take().unwrap();
            let output = BufReader::new(test.stdout.take().unwrap());
            for line in output.lines() {
                let message: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
                let method = message["method"].as_str().unwrap().to_owned();
                assert!(matches!(method.as_str(), "Runtime.evaluate" | "Input.dispatchKeyEvent"
                    | "Emulation.setDeviceMetricsOverride" | "Emulation.setEmulatedMedia"
                    | "Emulation.setFocusEmulationEnabled"));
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
            window.app_handle().exit(status.code().unwrap_or(1));
        });
        Ok(())
    }).run(context).expect("Start isolated workspace test");
}
