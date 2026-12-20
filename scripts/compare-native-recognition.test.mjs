import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmdirSync, unlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const script = fileURLToPath(new URL("./compare-native-recognition.mjs", import.meta.url));
function log(first, vision) {
  const lines = [
    "Background workers 8",
    "test worker::batch_tests::full_batch_archive_parity ...",
    "automatic inference threads 4 on 12 logical processors",
    "load reached LoadEnvironment 1000000 us",
    "phase load " + (vision === 1000000 ? first - 15 : 2) * 1000000 + " us",
  ];
  for (let i = 0; i < 8; i++) {
    lines.push(
      "graph vision wall " + vision + " cpu 2000000 us",
      "graph image text wall 500000 cpu 500000 us",
      "received image-" + i + ".jpg at 10s",
    );
  }
  return lines.concat([
    "first pass CPU 24s",
    "pass 0 " + first + "s max delta 0",
    "idle +5s working set 4096 private 2048 peak working set 8388608 bytes",
    "test result: ok. 1 passed",
    "CPU-only peak private 4194304 bytes",
  ]).join("\r\n");
}

test("compare complete searches separately from identical recognition work", t => {
  const dir = mkdtempSync(join(tmpdir(), "offline-recognition-"));
  const args = [script];
  const samples = [log(16, 1000000), log(24, 1000000), log(24, 1250000), log(24, 1500000)];
  for (const i of [2, 3]) samples[i] += "\r\ntesting LargerVisionBlocks";
  const files = samples.map((sample, i) => {
    const path = join(dir, i + ".txt");
    writeFileSync(path, sample);
    args.push(i < 2 ? "--before" : "--after", path);
    return path;
  });
  t.after(() => {
    for (const file of files) unlinkSync(file);
    rmdirSync(dir);
  });
  const run = () => spawnSync(process.execPath, args, {encoding: "utf8"});
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const {previous, updated} = JSON.parse(result.stdout);
  assert.equal(previous.testOverride, null);
  assert.equal(updated.testOverride, "LargerVisionBlocks");
  assert.equal(previous.modelLoadSampleSDSeconds, Math.sqrt(32));
  assert.equal(previous.verificationMeanSeconds, 1);
  assert.equal(previous.verificationSampleSDSeconds, 0);
  assert.equal(previous.firstSearchMeanSeconds, 20);
  assert.equal(previous.firstSearchMedianSeconds, 20);
  assert.equal(previous.firstSearchSampleSDSeconds, Math.sqrt(32));
  assert.equal(previous.slowestFirstSearchSeconds, 24);
  assert.equal(previous.firstSearchCpuSeconds, 24);
  assert.equal(previous.firstSearchActiveProcessors, 1.25);
  assert.equal(previous.recognitionSampleSDSeconds, 0);
  assert.equal(updated.firstSearchSampleSDSeconds, 0);
  assert.equal(updated.recognitionSampleSDSeconds, Math.sqrt(2));
  assert.equal(updated.withinPhotoPooledSDSeconds, Math.sqrt(1 / 32));

  writeFileSync(files[3], samples[3].replace(/load reached LoadEnvironment [^\n]+\n/, ""));
  const legacy = JSON.parse(run().stdout);
  assert.equal(legacy.updated.verificationMeanSeconds, null);
  assert.equal(legacy.updated.verificationSampleSDSeconds, null);
  for (const [field, bad] of [
    ["phase load 2000000 us", "phase load 500000 us"],
    ["workers 8", "workers 10"],
    ["testing LargerVisionBlocks", ""],
    ["testing LargerVisionBlocks", "testing per-image CPU arena"],
    ["testing LargerVisionBlocks", "testing LargerVisionBlocks\r\ntesting per-image CPU arena"],
    ["image-0.jpg", "image-1.jpg"],
    ["graph vision", "graph image text"],
    ["pass 0 24s", "pass 0 1s"],
    ["first pass CPU", "missing"],
  ]) {
    writeFileSync(files[3], samples[3].replace(field, bad));
    assert.equal(run().status, 1, field);
  }
});
