import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmdirSync, unlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

const script = fileURLToPath(new URL("./compare-native-recognition.mjs", import.meta.url));
function comparison(t, samples) {
  const dir = mkdtempSync(join(tmpdir(), "offline-recognition-"));
  const args = [script];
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
  return {run, files};
}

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
  const samples = [log(16, 1000000), log(24, 1000000), log(24, 1250000), log(24, 1500000)];
  for (const i of [2, 3]) samples[i] += "\r\ntesting LargerVisionBlocks";
  const {run, files} = comparison(t, samples);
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

test("compare isolated startup with overlapping graph and tokenizer times", t => {
  const samples = [2, 4, 2, 2].map(seconds => [
    "Background workers 10",
    "test worker::batch_tests::desktop_model_startup ...",
    "automatic inference threads 4 on 12 logical processors",
    "load reached LoadEnvironment 500000 us",
    "startup CPU 2000000 us",
    "startup peak commit 8388608 bytes",
    "model ready working set 2048 private 1024 peak working set 4194304 bytes",
    "phase load " + seconds * 1000000 + " us",
    "startup profile " + JSON.stringify({
      bundle_verification_ms: 500, environment_ms: 50, text_graph_ms: seconds * 1000 - 1000,
      vision_graph_ms: seconds * 500, tokenizer_ms: seconds * 1000 - 600,
    }),
    "after startup release working set 2048 private 1024 peak working set 4194304 bytes",
    "test result: ok. 1 passed",
    "CPU-only peak private 4194304 bytes",
  ].join("\r\n"));
  const {run, files} = comparison(t, samples);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const {previous, updated} = JSON.parse(result.stdout);
  assert.equal(previous.modelLoadMedianSeconds, 3);
  assert.equal(previous.slowestModelLoadSeconds, 4);
  assert.equal(previous.modelLoadSampleSDSeconds, Math.sqrt(2));
  assert.equal(previous.startup.setupMeanSeconds, 2.5);
  assert.equal(previous.startup.tokenizerMeanSeconds, 2.4);
  assert.equal(previous.startup.tokenizerMedianSeconds, 2.4);
  assert.equal(previous.startup.tokenizerSampleSDSeconds, Math.sqrt(2));
  assert.equal(previous.startup.slowestTokenizerSeconds, 3.4);
  assert.equal(updated.startup.tokenizerMedianSeconds, 1.4);
  assert.equal(previous.startup.textGraphMeanSeconds, 2);
  assert.equal(previous.startup.textGraphMedianSeconds, 2);
  assert.equal(previous.startup.textGraphSampleSDSeconds, Math.sqrt(2));
  assert.equal(previous.startup.slowestTextGraphSeconds, 3);
  assert.equal(updated.startup.textGraphSampleSDSeconds, 0);
  assert.equal(previous.startup.visionGraphMeanSeconds, 1.5);
  assert.equal(previous.startup.visionGraphMedianSeconds, 1.5);
  assert.equal(previous.startup.visionGraphSampleSDSeconds, Math.sqrt(0.5));
  assert.equal(previous.startup.slowestVisionGraphSeconds, 2);
  assert.equal(updated.startup.visionGraphSampleSDSeconds, 0);
  assert.equal(previous.startup.activeProcessors, 0.75);
  assert.equal(previous.meanPrivateAfterReleaseMiB, 1024 / 2 ** 20);
  assert.equal(previous.startup.meanPeakCommitMiB, 8);
  assert.equal(previous.startup.meanPeakWorkingMiB, 4);
  assert.equal(updated.startup.tokenizerSampleSDSeconds, 0);
  assert.equal(updated.firstSearchMeanSeconds, undefined);
  for (const bad of [
    log(16, 1000000),
    samples[3].replace("startup CPU", "missing"),
    samples[3].replace("tokenizer_ms", "missing"),
    samples[3].replace("text_graph_ms", "missing"),
    samples[3].replace("vision_graph_ms", "missing"),
    samples[3].replace('"vision_graph_ms":1000', '"vision_graph_ms":1500'),
    samples[3].replace('"text_graph_ms":1000', '"text_graph_ms":1500'),
    samples[3].replace("1400", "4900"),
    samples[3].replace("500000 us", "400000 us"),
    samples[3].replace("startup peak commit", "missing"),
  ]) {
    writeFileSync(files[3], bad);
    assert.equal(run().status, 1);
  }
});
