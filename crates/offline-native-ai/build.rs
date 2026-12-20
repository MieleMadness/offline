//! Cargo's lockfile records path dependencies by version only. Check the actual
//! inputs as well, even when the preparation step was skipped on a rebuild.
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

const INPUTS: &[(&str, &str)] = &[
    (
        "miele-photo-ai-core/Cargo.toml",
        "bd86bf6da2c011d031f92a340db8747e088bf159ffc646314e63e755be0caa4c",
    ),
    (
        "miele-photo-ai-core/src/lib.rs",
        "fca3924040083388717d25fb4d47587e3987a17028bbfd85c94807b907b00215",
    ),
    (
        "miele-photo-ai-native/Cargo.toml",
        "3e0bda77d053e4e6f807b5e58a07ee80194ae5a215194b24a8fdfd83f353dfa6",
    ),
    (
        "miele-photo-ai-native/src/lib.rs",
        "f7e032b2fc0aa52bd30b10360b1dfc7159e60db7ad48d1b05a060a905ba946b7",
    ),
    (
        "miele-photo-ai-native/src/directml_probe.rs",
        "2167e23dffe4beceaeb4e0cf5ced6d894881bc9770f6a3679d2e4d239bd3d198",
    ),
    (
        "miele-photo-ai-native/src/directml_probe/attention.rs",
        "43f94a7a53a284a36747fce6ea410091975fb58a1095e753b614beb498be0494",
    ),
    (
        "miele-photo-ai-native/src/graph.rs",
        "2f31b5bce59c6bf06500741e5ce2b0ad8e22a7a4ec14400ab11db4be1d93759a",
    ),
    (
        "miele-photo-ai-native/src/startup.rs",
        "c6f3fca1de44785703023fe51ead9db6230e7d47bb5ccc923aec54cf4f8d579b",
    ),
    (
        "miele-photo-ai-native/src/weights.rs",
        "4f908e320b341543138d4cc3929dbd125d6a96f84ae586249f2c69da0698ab5b",
    ),
    (
        "miele-photo-ai-native/src/weights/vision.rs",
        "3ebdaa119c0eac7257616321609626e20bf0c1214e62883d135d819ce38dc270",
    ),
    (
        "miele-photo-ai-native/models/gemma-models.json",
        "cc6a1bbdfcaaafd40c3f2c4fd644dea48c7ac4c30d8db44fc428fde23b55ed8b",
    ),
];
fn main() {
    // This optional binary links the desktop library directly. Tauri only
    // attaches the application's manifest to its own package's binaries.
    if std::env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-msvc") {
        let manifest =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/windows.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-bin=offline-native-ai=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-bin=offline-native-ai=/MANIFESTINPUT:{}",
            manifest.display()
        );
    }
    let root = Path::new("../.open-photo/0.1.14");
    println!("cargo:rerun-if-changed={}", root.display());
    for (file, expected) in INPUTS {
        let bytes = fs::read(root.join(file)).expect("run scripts/prepare-native-ai.mjs first");
        assert_eq!(
            format!("{:x}", Sha256::digest(bytes)),
            *expected,
            "unexpected Open Photo input: {file}"
        );
    }
}
