use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=windows.manifest");
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("build desktop resources");

    if env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-gnu") {
        configure_mingw_manifest();
    }
}

// Recent MinGW GCC drivers append a second RT_MANIFEST even when the app
// provides one. Keep the driver's other startup/termination objects intact.
fn configure_mingw_manifest() {
    let linker = env::var_os("RUSTC_LINKER").unwrap_or_else(|| "x86_64-w64-mingw32-gcc".into());
    let Ok(output) = Command::new(linker).arg("-dumpspecs").output() else { return };
    if !output.status.success() { return; }
    let specs = String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n");
    let Some(endfile) = specs.split("\n\n").find(|s| s.starts_with("*endfile:\n")) else { return };
    const DEFAULT: &str = "%:if-exists(default-manifest.o%s)";
    if endfile.contains(DEFAULT) {
        let path = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("offline.specs");
        fs::write(&path, format!("{}\n\n", endfile.replace(DEFAULT, "")))
            .expect("write application-specific MinGW linker specs");
        println!("cargo:rustc-link-arg=-specs={}", path.display());
    }
}
