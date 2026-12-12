fn main() {
    println!("cargo:rerun-if-changed=windows.manifest");
    // Tauri attaches the common-controls resource to binaries only.
    // The standalone Windows QA example also needs version 6 at startup.
    if std::env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-msvc") {
        println!("cargo:rustc-link-arg-examples=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-examples=/MANIFESTINPUT:{}/windows.manifest", env!("CARGO_MANIFEST_DIR"));
    }
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("build desktop resources");
}
