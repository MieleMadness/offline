// Collect local license files for the locked Windows and frontend dependency sets.
// Run after npm ci and cargo build. Never download missing evidence during packaging.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const read = file => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
const json = file => JSON.parse(read(file));
const target = process.argv[2] ?? run("rustc", "-vV").match(/^host: (.+)$/m)?.[1];
if (!/^x86_64-pc-windows-(gnu|msvc)$/.test(target)) throw Error("Expected a Windows x64 target");
// CI may force terminal styling even on a pipe. Keep machine inputs plain.
const args = ["--color", "never", "--locked", "--offline", "--manifest-path", "src-tauri/Cargo.toml"];
const { packages } = JSON.parse(run("cargo", "metadata", ...args, "--format-version", "1", "--filter-platform", target));
const tree = new Set(run("cargo", "tree", ...args, "--target", target, "-e", "normal", "--prefix", "none", "-f", "{p}")
  .trim().split(/\r?\n/).map(line => line.split(" (")[0]));
const { version } = json("package.json");
if (!tree.delete("offline v" + version)) throw Error("Cargo and frontend versions differ");
const upstream = json("scripts/licenses/upstream.json");
const notices = new Map();
const rows = [];
function record(label, license, url, dir, extra = []) {
  const texts = readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && /^(copying|copyright|license|licence|notice|unlicense)([._-]|$)/i.test(f.name))
    .map(f => read(join(dir, f.name))).concat(extra).filter(Boolean);
  if (!texts.length || !license) { console.error("Missing license evidence for " + label, license); process.exitCode = 1; return; }
  const refs = texts.map(text => {
    if (!notices.has(text)) notices.set(text, notices.size + 1);
    return notices.get(text);
  });
  rows.push([label, license, "Notices " + refs.join(", "), url].join(" | "));
}

function standardText(crate, filename, heading) {
  const dep = packages.find(p => p.name === crate);
  const text = read(join(dirname(dep.manifest_path), filename));
  if (!text.includes(heading)) throw Error("Check standard license text from " + crate);
  return text;
}

for (const p of packages) {
  if (!tree.delete(p.name + " v" + p.version)) continue;
  const dir = dirname(p.manifest_path);
  if (p.name === "local-ai-contract" && !p.source) continue; // first-party path dependency
  const info = join(dir, ".cargo_vcs_info.json");
  const pinned = existsSync(info) && upstream[json(info).git?.sha1];
  const extra = [];
  // Several crate archives omit the license stored at the upstream workspace root.
  if (pinned) extra.push(pinned.url + "\n" + pinned.content.trim());
  if (p.name === "selectors" && p.license === "MPL-2.0" && read(join(dir, "lib.rs")).includes("mozilla.org/MPL/2.0")) {
    extra.push(standardText("cssparser", "LICENSE", "Mozilla Public License"));
  }
  if (p.name === "fxhash" && p.version === "0.2.1" || p.name === "mac" && p.version === "0.1.1") {
    extra.push(p.name === "fxhash" ? read(join(dir, "lib.rs")).split("\n\n")[0] : "mac by Jonathan Reem");
    extra.push(standardText("base64", "LICENSE-APACHE", "Apache License"));
  }
  record("Rust " + p.name + " " + p.version, p.license,
    "https://crates.io/api/v1/crates/" + p.name + "/" + p.version + "/download", dir, extra);
}
if (tree.size) throw Error("Unmatched Rust packages: " + [...tree].join(", "));
for (const [dir, p] of Object.entries(json("package-lock.json").packages)) {
  if (!dir || p.dev) continue;
  const installed = json(join(dir, "package.json"));
  if (installed.version !== p.version) throw Error("Run npm ci before generating notices");
  const extra = [];
  const key = installed.name + "@" + installed.version;
  if (key === "@mediapipe/tasks-retrieval@1.2.2" && installed.license === "Apache-2.0") {
    extra.push(read("third_party/licenses/Apache-2.0.txt"));
  }
  if (["onnxruntime-web@1.31.1", "onnxruntime-common@1.31.1"].includes(key) && installed.license === "MIT") {
    extra.push(read("third_party/licenses/ONNX-Runtime-MIT.txt"),
      read("third_party/licenses/ONNX-Runtime-ThirdPartyNotices.txt"));
  }
  if (key === "guid-typescript@1.0.9" && installed.license === "ISC" && installed.author === "nicolas") {
    // No copyright notice in this npm archive. Do not invent one.
    extra.push("guid-typescript 1.0.9 by nicolas. ISC as declared in package.json. " +
      "This is standard text, not a supplied copyright notice. Review attribution before distribution.\n" +
      read("scripts/licenses/ISC.txt"));
  }
  record("npm " + installed.name + " " + p.version, p.license,
    "https://www.npmjs.com/package/" + installed.name + "/v/" + p.version, dir, extra);
}

const header = [
  "Offline " + version + " | Third-party notices | " + target,
  "Internal packaging rehearsal. Components retain their own licenses. Review outstanding attribution before distribution.",
  "Includes npm production packages and Rust normal dependencies, including procedural macros.",
  "Source for each unmodified dependency is available at the corresponding URL below.",
  "The project source and its separate contributor-tool notices are in Offline-source.zip.",
];
if (process.exitCode) throw Error("Incomplete license evidence");
mkdirSync("out/distribution", { recursive: true });
writeFileSync("out/distribution/THIRD-PARTY-NOTICES.txt", [
  header.join("\n"), rows.sort().join("\n"),
  ...[...notices].map(([text, id]) => "----- Notice " + id + " -----\n\n" + text),
].join("\n\n") + "\n");
console.log(target, rows.length, "dependencies,", notices.size, "notice texts");
