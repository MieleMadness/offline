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
        "d9581dde7c6a2c1787d0571803b84a5c2cf75f970a49f4d7cc1c885df945973f",
    ),
    (
        "miele-photo-ai-native/src/lib.rs",
        "ffe49e564ae763c28a48b9e1db41ee144a2eda806b11a4540441e0b4a0a89041",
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
        "0ec185afaf85f5800704ec85d00399cf710873299ba3330ad64e76c40ba053a1",
    ),
    (
        "miele-photo-ai-native/src/startup.rs",
        "2d88fe63dddd6656fdd925872263c3966f738bd76ddf82ef946ed2e704bd822f",
    ),
    (
        "miele-photo-ai-native/src/weights.rs",
        "f60a7ee3cf1dcc1f62d618c6c2c4d2ff16e14401c629b2aa589f17835395e41d",
    ),
    (
        "miele-photo-ai-native/src/weights/text.rs",
        "da41b65dfc540a8f8a076246a30a3296cf7c04adc05c423370943c3a5aea66ae",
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
    let root = Path::new("../.open-photo/0.1.17");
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
