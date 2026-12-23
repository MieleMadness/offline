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
        "d429a70ace09337ba5883e40f1c3116e4941e5cbeda995af32acf612b25b07ae",
    ),
    (
        "miele-photo-ai-native/src/lib.rs",
        "a022911b91e044b59fae9c24a5f45547ecf84b4b0cc1c94fb79558364ff38029",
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
        "359fce9964a4ddfbd7e5dbcad240e122d5a45599e2748d43c4f20a73cea0ec2f",
    ),
    (
        "miele-photo-ai-native/src/startup.rs",
        "3886e92e462efdabf00ad64c92ca1dc5e5f1105b2715735288e447f907c2dc8f",
    ),
    (
        "miele-photo-ai-native/src/tokenizer.rs",
        "3b08f84550a063ea15edf528054e9ca02d1d3eb9d4bc8f0cd429108f4f1c98e8",
    ),
    (
        "miele-photo-ai-native/src/weights.rs",
        "b716e5e4776b99eeb3c46ce31cc29fdd6691be3adab29cf94a75b0c241efd068",
    ),
    (
        "miele-photo-ai-native/src/weights/packed.rs",
        "3cdcab7d79873d9732d3c1988d2f76108241faf0e26c3afec5925b33f2c0a9ef",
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
    let root = Path::new("../.open-photo/0.1.22");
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
