// Opt-in native acceptance; launched only by verify-native-face-setup.ps1.
// Uses public pinned weights and a newly created, isolated debug cache.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import manifest from "../models/faces.manifest.json" with { type: "json" };

const [port, cache, mode] = process.argv.slice(2);
assert.match(port ?? "", /^\d+$/);
assert.match(path.basename(cache ?? ""), /^offline-face-setup-[a-f0-9-]{36}$/);
assert.ok(mode === "fresh" || mode === "restart");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let page;
for (let attempt = 0; attempt < 120 && !page; attempt++) {
  try {
    page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json())
      .find(item => item.type === "page" && /https?:\/\/tauri\.localhost\//.test(item.url));
  } catch { /* The owned WebView may still be starting. */ }
  if (!page) await delay(250);
}
assert.ok(page, "Owned native WebView2 target must start");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let sequence = 0;
const pending = new Map();
socket.onmessage = event => {
  const response = JSON.parse(event.data), entry = pending.get(response.id);
  if (!entry) return;
  pending.delete(response.id);
  clearTimeout(entry.timer);
  response.error ? entry.reject(Error(response.error.message)) : entry.resolve(response.result);
};
socket.onclose = () => {
  for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(Error("QA WebView closed")); }
  pending.clear();
};
function evaluate(expression) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error("Native setup acceptance timed out")); }, 660_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: {
      expression, awaitPromise: true, returnByValue: true,
    } }));
  }).then(result => {
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  });
}
const invoke = (command, args = {}) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
async function checkFiles() {
  for (const model of manifest.models) {
    const bytes = await fs.readFile(path.join(cache, model.file));
    assert.equal(bytes.length, model.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), model.sha256);
    assert.equal(await evaluate(`(async()=>{const data=await window.__TAURI_INTERNALS__.invoke('load_face_model',{id:${JSON.stringify(model.id)}});return data instanceof ArrayBuffer ? data.byteLength : -1})()`), model.bytes);
  }
  assert.deepEqual((await fs.readdir(cache)).sort(), manifest.models.map(m => m.file).sort(), "No partial download remains");
}
try {
  assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('offline.familyProfiles.v1')||'[]')"), [], "Never use an existing profile");
  if (mode === "fresh") {
    assert.deepEqual(await fs.readdir(cache), [], "Fresh test requires an empty isolated cache");
    assert.equal(await invoke("face_models_ready"), false);
    console.log("Empty native model cache confirmed; downloading pinned public weights.");
    await invoke("download_face_models");
    assert.equal(await invoke("face_models_ready"), true);
    await checkFiles();
    const first = manifest.models[0], modelPath = path.join(cache, first.file);
    const corrupt = await fs.readFile(modelPath);
    corrupt[corrupt.length - 1] ^= 1; // Preserve size: checksum must catch the corruption.
    await fs.writeFile(modelPath, corrupt);
    assert.equal(await invoke("face_models_ready"), false);
    assert.equal(await evaluate(`window.__TAURI_INTERNALS__.invoke('load_face_model',{id:${JSON.stringify(first.id)}}).then(()=>false,()=>true)`), true);
    console.log("Corrupted cached model rejected; requesting native repair.");
    await invoke("download_face_models");
    assert.equal(await invoke("face_models_ready"), true);
    await checkFiles();
  } else {
    assert.equal(await invoke("face_models_ready"), true, "Verified models survive native app restart");
    const before = await Promise.all(manifest.models.map(m => fs.stat(path.join(cache, m.file)).then(s => s.mtimeMs)));
    await invoke("download_face_models");
    const after = await Promise.all(manifest.models.map(m => fs.stat(path.join(cache, m.file)).then(s => s.mtimeMs)));
    assert.deepEqual(after, before, "Setup reuses valid models without rewriting them");
    await checkFiles();
  }
  console.log(JSON.stringify({ nativeSetup: true, mode, models: manifest.models.length,
    checksumVerified: true, binaryIPC: true, noPartialFiles: true }));
} finally { socket.close(); }
