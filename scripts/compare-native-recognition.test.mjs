import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmdirSync, unlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {onTestFinished, test} from "vitest";
import {fileURLToPath} from "node:url";

const script = fileURLToPath(new URL("./compare-native-recognition.mjs", import.meta.url));
function comparison(samples) {
  const dir = mkdtempSync(join(tmpdir(), "offline-recognition-"));
  const args = [script];
  const files = samples.map((sample, i) => {
    const path = join(dir, i + ".txt");
    writeFileSync(path, sample);
    args.push(i < samples.length / 2 ? "--before" : "--after", path);
    return path;
  });
  onTestFinished(() => {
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

// Clocks are whole microseconds. Profile fields are whole milliseconds.
function startupLog(load, verification, profile) {
  return [
    "Background workers 10",
    "test worker::batch_tests::desktop_model_startup ...",
    "automatic inference threads 4 on 12 logical processors",
    "load reached LoadEnvironment " + verification + " us",
    "startup CPU 2000000 us",
    "startup peak commit 8388608 bytes",
    "model ready working set 2048 private 1024 peak working set 4194304 bytes",
    "phase load " + load + " us",
    "startup profile " + JSON.stringify(profile),
    "after startup release working set 2048 private 1024 peak working set 4194304 bytes",
    "test result: ok. 1 passed",
    "CPU-only peak private 4194304 bytes",
  ].join("\r\n");
}

test("compare complete searches separately from identical recognition work", () => {
  const samples = [log(16, 1000000), log(24, 1000000), log(24, 1250000), log(24, 1500000)];
  for (const i of [2, 3]) samples[i] += "\r\ntesting LargerVisionBlocks";
  const {run, files} = comparison(samples);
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

test("compare isolated startup with overlapping graph and tokenizer times", () => {
  const samples = [2, 4, 2, 2].map(seconds => startupLog(seconds * 1000000, 500000, {
    bundle_verification_ms: 500, environment_ms: 50, text_graph_ms: seconds * 1000 - 1000,
    vision_graph_ms: seconds * 500, tokenizer_ms: seconds * 1000 - 600,
  }));
  const {run, files} = comparison(samples);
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

// Each run is [load us, checkpoint us, bundle ms, tokenizer ms].
const observed = [
  [1681000, 573000, 560, 907], [1620000, 621000, 600, 722],
  [1297000, 553000, 540, 631], [8262000, 7468000, 7460, 609],
];
const steady = [
  [1715000, 529000, 510, 879], [2027000, 772000, 750, 1005],
  [1284000, 469000, 450, 720], [1391000, 500000, 480, 791],
];
const profile = (bundle, tokenizer) => ({
  bundle_verification_ms: bundle, environment_ms: 0,
  text_graph_ms: 100, vision_graph_ms: 100, tokenizer_ms: tokenizer,
});
const startupRun = ([load, verification, bundle, tokenizer]) =>
  startupLog(load, verification, profile(bundle, tokenizer));
// Older complete searches have the checkpoint without a startup profile.
const legacySearch = ([load, verification]) => log(30, 1000000)
  .replace(/LoadEnvironment \d+/, "LoadEnvironment " + verification)
  .replace(/phase load \d+/, "phase load " + load);
const search = run => legacySearch(run) + "\r\n" + [
  "startup CPU 1563000 us",
  "startup peak commit 8388608 bytes",
  "model ready working set 2048 private 1024 peak working set 4194304 bytes",
  "startup profile " + JSON.stringify(profile(run[2], run[3])),
].join("\r\n");

function report(run) {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

for (const [mode, sample] of [["startup-only", startupRun], ["complete-search", search]]) {
  test("identify the observed verification stall in " + mode + " logs", () => {
    const {run} = comparison([...steady, ...observed].map(sample));
    const {previous, updated} = report(run);
    assert.equal(updated.verificationMedianSeconds, (0.573 + 0.621) / 2);
    assert.equal(updated.slowestVerificationSeconds, 7.468);
    assert.equal(updated.bundleVerificationMedianSeconds, (0.56 + 0.6) / 2);
    assert.equal(updated.slowestBundleVerificationSeconds, 7.46);
    assert.deepEqual(updated.slowestVerificationRun, {
      run: 4, modelLoadSeconds: 8.262, verificationSeconds: 7.468,
      bundleVerificationSeconds: 7.46, remainingSetupSeconds: 0.794,
      verificationLoadPercent: 100 * 7.468 / 8.262,
    });
    // Positions restart in each group. A stall in one never leaks into the other.
    assert.equal(previous.slowestVerificationRun.run, 2);
    assert.equal(previous.slowestVerificationSeconds, 0.772);
    assert.equal(updated.slowestModelLoadSeconds, 8.262);
    assert.equal(updated.startup.slowestTokenizerSeconds, 0.907);
  });

  test("keep checkpoint and bundle clocks separate in " + mode + " logs", () => {
    // Run 1 has the slowest checkpoint, run 2 the slowest bundle check and
    // run 3 the slowest load.
    const runs = [[3000000, 2000000, 400, 500], [2500000, 1500000, 1400, 500],
      [6000000, 1000000, 900, 500]];
    const {run} = comparison([...runs, ...runs].map(sample));
    const {previous} = report(run);
    assert.equal(previous.verificationMedianSeconds, 1.5);
    assert.equal(previous.bundleVerificationMedianSeconds, 0.9);
    assert.equal(previous.slowestBundleVerificationSeconds, 1.4);
    assert.deepEqual(previous.slowestVerificationRun, {
      run: 1, modelLoadSeconds: 3, verificationSeconds: 2, bundleVerificationSeconds: 0.4,
      remainingSetupSeconds: 1, verificationLoadPercent: 200 / 3,
    });
  });

  test("choose the earliest tied verification run in " + mode + " logs", () => {
    const runs = [[2000000, 500000, 500, 500], [3000000, 900000, 700, 500],
      [4000000, 900000, 900, 500]];
    const {run} = comparison([...runs, ...runs.toReversed()].map(sample));
    const {previous, updated} = report(run);
    assert.equal(previous.slowestVerificationRun.run, 2);
    assert.equal(previous.slowestVerificationRun.modelLoadSeconds, 3);
    assert.equal(updated.slowestVerificationRun.run, 1);
    assert.equal(updated.slowestVerificationRun.modelLoadSeconds, 4);
  });

  test("reject invalid verification timings in " + mode + " logs", () => {
    const samples = [...steady, ...observed].map(sample);
    const {run, files} = comparison(samples);
    report(run);
    const checkpoint = "load reached LoadEnvironment 7468000 us";
    for (const [field, bad] of [
      [checkpoint, "load reached LoadEnvironment -1 us"],
      [checkpoint, "load reached LoadEnvironment unknown us"],
      [checkpoint, "load reached LoadEnvironment 8262001 us"],
      [checkpoint, checkpoint + "\r\n" + checkpoint],
      [checkpoint, ""],
      ...["-1", "0.5", "null", '"7460"', "7469"].map(value =>
        ['"bundle_verification_ms":7460', '"bundle_verification_ms":' + value]),
      ['"bundle_verification_ms":7460,', ""],
    ]) {
      const changed = samples[7].replace(field, bad);
      assert.notEqual(changed, samples[7], field);
      writeFileSync(files[7], changed);
      assert.equal(run().status, 1, field + " to " + bad);
    }
  });
}

test("keep missing legacy verification measurements distinct from zero", () => {
  const samples = [...steady, ...observed].map(legacySearch);
  const {run, files} = comparison(samples);
  // The checkpoint alone still identifies the run. Its bundle time is unknown.
  let {updated} = report(run);
  assert.equal(updated.slowestVerificationSeconds, 7.468);
  assert.equal(updated.bundleVerificationMedianSeconds, null);
  assert.equal(updated.slowestBundleVerificationSeconds, null);
  assert.equal(updated.slowestVerificationRun.run, 4);
  assert.equal(updated.slowestVerificationRun.bundleVerificationSeconds, null);

  // One missing profile leaves group bundle statistics unknown, but keeps
  // the slowest run's own measurement.
  samples.slice(5).forEach((_, i) => writeFileSync(files[i + 5], search(observed[i + 1])));
  ({updated} = report(run));
  assert.equal(updated.bundleVerificationMedianSeconds, null);
  assert.equal(updated.slowestBundleVerificationSeconds, null);
  assert.equal(updated.slowestVerificationRun.bundleVerificationSeconds, 7.46);

  // One missing checkpoint could hide a slower run, so none is named.
  writeFileSync(files[4], samples[4].replace(/load reached LoadEnvironment [^\n]+\n/, ""));
  const mixed = report(run);
  for (const field of ["verificationMeanSeconds", "verificationMedianSeconds",
    "slowestVerificationSeconds", "slowestVerificationRun"]) {
    assert.equal(mixed.updated[field], null, field);
  }
  assert.equal(mixed.updated.slowestModelLoadSeconds, 8.262);
  assert.equal(mixed.previous.slowestVerificationRun.run, 2);
});

test("report measured zero verification times as zero", () => {
  const runs = [[1000000, 0, 0, 500], [1000000, 0, 0, 500]];
  const {run} = comparison([...runs, ...runs].map(startupRun));
  const {previous} = report(run);
  assert.equal(previous.verificationMedianSeconds, 0);
  assert.equal(previous.slowestBundleVerificationSeconds, 0);
  assert.deepEqual(previous.slowestVerificationRun, {
    run: 1, modelLoadSeconds: 1, verificationSeconds: 0, bundleVerificationSeconds: 0,
    remainingSetupSeconds: 1, verificationLoadPercent: 0,
  });
});
