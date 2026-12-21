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
        "21b13a5c2dcbe4e91e41ae9f08aa4e7ee64d07695f2f84471bff56943f73906e",
    ),
    (
        "miele-photo-ai-native/src/lib.rs",
        "ff9c0e5c65ed30f377e49703df765c25b44ec84eeeae0e19b19b70d50e45e29e",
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
        "ecfeae4763e1e9ab9396256f3e4eab770742a76405350dffab81612938f34862",
    ),
    (
        "miele-photo-ai-native/src/tokenizer.rs",
        "93ace6bba11086c3ea9d50e92e5ddd27877d1fe09c6a1b8128bf350fbb202b4c",
    ),
    (
        "miele-photo-ai-native/src/weights.rs",
        "456d7d571eea5b145f016cebcd7358dcafc671f3894808d96331a29f15255911",
    ),
    (
        "miele-photo-ai-native/src/weights/packed.rs",
        "e531601457ca296150b1bb2274a7ae1593e51429f76cd204735a26951a61e14b",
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
    let root = Path::new("../.open-photo/0.1.19");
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
