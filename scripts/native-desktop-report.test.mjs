import assert from "node:assert/strict";
import {test} from "vitest";
import {spawnSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {report} from "./native-desktop-report.mjs";

function fixture(configure) {
  const artifacts = Array.from({length: 10}, (_, i) => ({
    bytes: i ? 1 : 541792304, wall_us: 150, read_us: 90, hash_us: 50, other_us: 10,
    max_read_us: 80, max_read_offset: 1,
  }));
  configure?.(artifacts);
  const wall = artifacts.reduce((total, a) => total + a.wall_us, 75);
  const profile = {bundle_verification_ms: Math.floor(wall / 1000),
    verification: {wall_us: wall, other_us: 75, artifacts}};
  const sample = (name, data) => [
    "Background workers 8",
    "Longest sampler interval 130 ms",
    "test " + name + " ... automatic inference threads 4 on 12 logical processors",
    "phase load " + Math.max(500000, wall + 100000) + " us",
    "startup CPU 800000 us",
    "startup profile " + JSON.stringify(profile),
    ...data, "test result: ok. 1 passed; 0 failed; 37 filtered out",
    "CPU-only peak private 209715200 bytes",
  ].join("\r\n");
  const batch = "worker::batch_tests::";
  const cancel = batch + "cancellation_tests::";
  return {workerSha256: "0".repeat(64), referenceSha256: "a".repeat(64),
    backgroundWorkers: 8, limits: {}, logs: {
      Archive: sample("tests::desktop_tests::large_directory_scan_cancellation",
        [0, 2, 5, 10].map(n => "member stop at " + n + " ms, drained 850µs, next ticket 65ms")),
      Inference: sample(cancel + "cancellation_under_load", [
        "thread override None hashers 0",
        "stop to graph end 11ms, retry vision 340.5ms",
        "switch to new vision 330ms",
        "switch to ranked result 8.23s",
        "close to release 400ms, 150 polls p95 7us max 10µs",
      ]),
      Restart: sample(cancel + "repeated_same_archive_restarts", [
        ...Array.from({length: 6}, (_, i) => "retry " + (i + 1) + " interruption 12ms next vision 330ms"),
        "image-text interruption 30ms next vision 500ms",
      ]),
      Search: sample(batch + "full_batch_archive_parity", [
        ...Array.from({length: 8}, (_, i) => [
          "phase archive and decode 30000 us",
          "phase preprocess 40000 us",
          "graph vision wall 2000000 cpu 5000000 us",
          "phase vision 2000000 us",
          "graph image text wall 250000 cpu 500000 us",
          "phase image text 250000 us",
          "received private-file-" + i + " at " + (39 + i * 3) + "s",
        ]).flat(),
        "first pass CPU 144s",
        "pass 0 60s max delta 1e-7",
        ...Array.from({length: 7}, (_, i) => "pass " + (i + 1) + " 100ms max delta 2e-7"),
        "released after 2.1s",
        "idle +5s working set 30000000 private 20971520 peak working set 629145600 bytes",
        "sensitive-local-path",
      ]),
    }};
}

test("reports only measured values and preserves all seven replacements", () => {
  const r = report(fixture());
  assert.equal(r.archive[0].drainMs, 0.85);
  assert.equal(r.inference.pollMaxMs, 0.01);
  assert.equal(r.inference.rankedMs, 8230);
  assert.equal(r.restarts.length, 7);
  assert.equal(r.longestSampleIntervalMs.Restart, 130);
  assert.equal(r.search.repeatMs.length, 7);
  assert.equal(r.search.maxDelta, 2e-7);
  assert.deepEqual(r.loads.search, {loadMs: 500, cpuMs: 800, outsideFilesMs: 0.075,
    maxFileOtherMs: 0.01, maxFileOtherIndex: 0, verifyMs: 1.575, readMs: 0.9, hashMs: 0.5,
    otherMs: 0.175, longestReadMs: 0.08});
  assert.deepEqual(r.metrics, {ticketMs: 65, stopMs: 30, retryMs: 500, pollMaxMs: 0.01,
    verifyMs: 1.575, verifyOtherMs: 0.175, batchVisionMs: 16000, batchVisionCpuMs: 40000,
    batchVisionCpuPercent: 250 / 12, batchRecognitionMs: 18000, batchRecognitionCpuMs: 44000,
    batchRecognitionCpuPercent: 4400000 / 18000 / 12,
    recognitionMs: 2250, firstMs: 60000, cpuMs: 144000,
    cpuPercent: 20, peakWorkingMiB: 600, peakPrivateMiB: 200, retainedPrivateMiB: 20});
  assert.doesNotMatch(JSON.stringify(r), /sensitive|private-file|startup profile/);
});

test("attributes both graph clocks to the same photo even if polling lags", () => {
  const input = fixture();
  const receipt = "received private-file-0 at 39s";
  const decode = "phase archive and decode 30000 us";
  input.logs.Search = input.logs.Search
    .replace(receipt + "\r\n" + decode, decode + "\r\n" + receipt)
    .replace("vision wall 2000000", "vision wall 1900000")
    .replace("phase vision 2000000", "phase vision 1900000")
    .replace("text wall 250000", "text wall 375000")
    .replace("phase image text 250000", "phase image text 375000");
  input.limits = {recognitionMs: 2260, firstMs: 60000};
  const {search, metrics, exceeded} = report(input);
  assert.deepEqual(search.images.map(i => i.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(search.images[0], {
    index: 0, archiveDecodeMs: 30, preprocessMs: 40, visionMs: 1900, visionCpuMs: 5000,
    imageTextMs: 375, imageTextCpuMs: 500, recognitionMs: 2275, recognitionCpuMs: 5500,
  });
  assert.equal(search.images[1].recognitionMs, 2250);
  // The slowest vision and image-text graphs belong to different photos.
  assert.equal(metrics.recognitionMs, 2275);
  assert.equal(metrics.batchVisionCpuPercent, 4000000 / 15900 / 12);
  assert.equal(metrics.batchRecognitionCpuPercent, 4400000 / 18025 / 12);
  assert.deepEqual(exceeded, ["recognitionMs"]);
});

test("limits recognition CPU separately from first search and vision", () => {
  const input = fixture();
  input.limits = {cpuPercent: 20, batchRecognitionCpuPercent: 20, batchVisionCpuPercent: 21,
    batchRecognitionMs: 18000, batchRecognitionCpuMs: 43999};
  assert.deepEqual(report(input).exceeded, ["batchRecognitionCpuPercent", "batchRecognitionCpuMs"]);
});

test("counts work over each entire process, allowing older logs without counters", () => {
  const input = fixture();
  assert.ok(!Object.hasOwn(report(input), "background"));
  for (const mode of Object.keys(input.logs)) {
    input.logs[mode] += "\r\nBackground completed " + (mode === "Search" ? 101 : 0) + " MiB in 500 ms";
  }
  const {background} = report(input);
  assert.deepEqual(background.Search, {completedMiB: 101, elapsedMs: 500, mibPerSecond: 202});
  assert.equal(background.Restart.mibPerSecond, 0);
  const original = input.logs.Search;
  for (const line of ["", "Background completed 1 MiB in 0 ms", "Background completed -1 MiB in 4 ms",
    "Background completed 9007199254740992 MiB in 100 ms",
    "Background completed 1 MiB in 5 ms\nBackground completed 1 MiB in 5 ms"]) {
    input.logs.Search = original.replace(/Background completed.*/, line);
    assert.throws(() => report(input), /Invalid desktop measurement/);
  }
  input.logs.Search = original;
  input.backgroundWorkers = 0;
  for (const mode of Object.keys(input.logs)) {
    input.logs[mode] = input.logs[mode].replace("workers 8", "workers 0");
  }
  assert.throws(() => report(input), /background throughput/);
});

test("reports applied helper priorities per photo and budgets both vision clocks", () => {
  const input = fixture();
  input.limits = {batchVisionMs: 16000, batchVisionCpuMs: 39999};
  let index = 0;
  input.logs.Search = input.logs.Search.replaceAll("graph vision", () => {
    const count = [3, 0, 2][index++];
    return count === undefined ? "graph vision" : "foreground vision helpers " + count + "\r\ngraph vision";
  });
  const {search, exceeded} = report(input);
  assert.deepEqual(search.images.slice(0, 3).map(image => image.raisedVisionHelpers), [3, 0, 2]);
  assert.ok(!Object.hasOwn(search.images[3], "raisedVisionHelpers"));
  assert.deepEqual(exceeded, ["batchVisionCpuMs"]);
});

test("rejects invalid, repeated and misplaced vision priority markers", () => {
  const marker = "foreground vision helpers 3\r\n";
  for (const [anchor, insertion] of [
    ["graph vision", "foreground vision helpers 4\r\n"],
    ["graph vision", "foreground vision helpers -1\r\n"],
    ["graph vision", marker + marker],
    ["phase preprocess", marker],
    ["phase vision", marker],
    ["pass 0", marker],
  ]) {
    const input = fixture();
    input.logs.Search = input.logs.Search.replace(anchor, insertion + anchor);
    assert.throws(() => report(input), /vision helper/);
  }
});

test("rejects incomplete, inconsistent and out-of-order per-photo timings", () => {
  for (const [from, to] of [
    ["phase preprocess", "missing phase"],
    ["phase image text 250000 us\r\nreceived private-file-0 at 39s", "received private-file-0 at 39s\r\nphase image text 250000 us"],
    ["phase vision", "phase image text"],
    ["graph image text", "graph vision"],
    ["phase vision 2000000", "phase vision 1999999"],
    ["phase image text 250000", "phase image text 250001"],
    ["cpu 5000000", "cpu -1"],
    ["cpu 5000000", "cpu 9007199254740992"],
    ["cpu 5000000", "cpu 144000000"],
    ["phase preprocess 40000", "phase preprocess 60000000"],
    ["pass 0", "phase preprocess 1 us\npass 0"],
  ]) {
    const input = fixture();
    input.logs.Search = input.logs.Search.replace(from, to);
    assert.throws(() => report(input), /Invalid desktop measurement/, from);
  }
});

function detailedFixture(change = () => {}) {
  return fixture(artifacts => {
    for (const a of artifacts) {
      Object.assign(a, {check_us: 3, max_check_us: 2, path_us: 1, open_us: 2, capture_us: 1, close_us: 1});
    }
    change(artifacts);
  });
}

test("keeps the longest checkpoint inside the check total and separates other sources of delay", () => {
  const input = detailedFixture(artifacts => {
    const delayed = artifacts[7];
    delayed.wall_us += 30_000_000;
    delayed.other_us += 30_000_000;
    delayed.check_us += 30_000_000;
    delayed.max_check_us = 30_000_000;
    delayed.path = "sensitive-file";
  });
  const {loads} = report(input);
  for (const load of Object.values(loads)) {
    assert.equal(load.maxFileOtherIndex, 7);
    assert.equal(load.otherMs, 30000.175);
    assert.equal(load.outsideFilesMs, 0.075);
    assert.deepEqual(load.fileTiming, {
      checkMs: 30000.03, maxCheckMs: 30000, pathMs: 0.01, openMs: 0.02,
      captureMs: 0.01, closeMs: 0.01, residualMs: 0.02,
      maxFileOtherCategory: "check", maxFileOtherCategoryMs: 30000.003,
    });
  }
  assert.doesNotMatch(JSON.stringify(loads), /sensitive-file/);
});

test("identifies dominant file timing and preserves unmeasured time or ties", () => {
  for (const category of ["path", "open", "capture", "close", "residual"]) {
    const input = detailedFixture(artifacts => {
      const delayed = artifacts[4];
      delayed.wall_us += 30_000_000;
      delayed.other_us += 30_000_000;
      if (category !== "residual") delayed[category + "_us"] += 30_000_000;
    });
    const load = report(input).loads.restart;
    assert.equal(load.maxFileOtherIndex, 4);
    assert.equal(load.fileTiming.maxFileOtherCategory, category);
    assert.ok(load.fileTiming[category + "Ms"] >= 30000);
  }
  const tie = detailedFixture(artifacts => { artifacts[0].open_us = 3; });
  assert.equal(report(tie).loads.search.fileTiming.maxFileOtherCategory, null);
});

test("rejects partial, invalid or mixed file timing profiles", () => {
  for (const change of [
    a => { delete a[7].capture_us; },
    a => { a[1].max_check_us = 4; },
    a => { a[9].path_us = 4; },
    a => { a[2].check_us = -1; },
    a => { a[1].open_us = null; },
    a => { a[0].close_us = 0.5; },
  ]) {
    assert.throws(() => report(detailedFixture(change)), /file timing/);
  }
  const oneField = fixture(a => { a[9].max_check_us = 0; });
  assert.throws(() => report(oneField), /file timing/);
  const mixed = detailedFixture();
  mixed.logs.Inference = fixture().logs.Inference;
  assert.throws(() => report(mixed), /mixed file timing/);
});

function captureFixture(change = () => {}) {
  return detailedFixture(artifacts => {
    const bytes = [5031, 1599, 1788, 560, 1565, 32170510, 495165, 313724928, 162495, 195228672];
    const captured = [0, 0, 0, 0, 0, bytes[5], bytes[6], 466944, bytes[8], 199680];
    artifacts.forEach((a, i) => Object.assign(a, {bytes: bytes[i], captured_bytes: captured[i]}));
    change(artifacts);
  });
}

test("reports captured tokenizer, graphs and constants only when measured", () => {
  for (const load of Object.values(report(captureFixture()).loads)) {
    assert.deepEqual(load.capturedBytes, {tokenizer: 32170510, graphs: 657660, constants: 666624});
  }
  for (const legacy of [fixture(), detailedFixture()]) {
    for (const load of Object.values(report(legacy).loads)) assert.ok(!Object.hasOwn(load, "capturedBytes"));
  }
});

test("rejects missing, inconsistent and mixed capture counts", () => {
  for (const change of [
    a => { delete a[0].captured_bytes; },
    a => { a[1].captured_bytes = 1; },
    a => { a[2].captured_bytes = -1; },
    a => { a[5].captured_bytes = "32170510"; },
    a => { a[6].captured_bytes--; a[8].captured_bytes++; },
    a => { a[7].captured_bytes = a[7].bytes; },
    a => { a[7].captured_bytes--; a[9].captured_bytes++; },
    a => { a[9].bytes = 1; a[0].bytes += 195228671; },
  ]) {
    assert.throws(() => report(captureFixture(change)), /captured bytes/);
  }
  const mixed = captureFixture();
  mixed.logs.Restart = detailedFixture().logs.Restart;
  assert.throws(() => report(mixed), /mixed capture profiles/);
});

test("flags verification delays even when the full search is fast", () => {
  const delayed = field => detailedFixture(artifacts => {
    const file = artifacts[7];
    file.wall_us += 30_000_000;
    file[field] += 30_000_000;
    if (field === "other_us") file.open_us += 30_000_000;
  });
  for (const mode of ["Inference", "Restart", "Search"]) {
    const input = detailedFixture();
    input.limits = {verifyMs: 30000, verifyOtherMs: 1000, firstMs: 60000};
    for (const field of ["read_us", "hash_us", "other_us"]) {
      input.logs[mode] = delayed(field).logs[mode];
      const {metrics, exceeded} = report(input);
      assert.equal(metrics.verifyMs, 30001.575);
      assert.deepEqual(exceeded, field === "other_us" ? ["verifyMs", "verifyOtherMs"] : ["verifyMs"]);
    }
  }
});

test("uses independent maxima for verification and time outside reading and hashing", () => {
  const input = fixture();
  input.logs.Restart = fixture(([a]) => { a.wall_us += 5000; a.other_us += 5000; }).logs.Restart;
  input.logs.Inference = fixture(([a]) => { a.wall_us += 8000; a.read_us += 8000; }).logs.Inference;
  input.limits = {verifyMs: 9.575, verifyOtherMs: 5};
  const {metrics, exceeded} = report(input);
  assert.equal(metrics.verifyMs, 9.575);
  assert.equal(metrics.verifyOtherMs, 5.175);
  assert.deepEqual(exceeded, ["verifyOtherMs"]);
});

test("default limits accept a normal run and catch each recorded verification stall", () => {
  const limits = JSON.parse(readFileSync(new URL("./native-desktop-limits.json", import.meta.url), "utf8"));
  assert.deepEqual(report({...fixture(), limits}).exceeded, []);
  // Recorded totals. Only the 30.02 s run has a breakdown: 29.38 s outside reads and hashing.
  for (const ms of [7468, 21095, 30020]) {
    const input = fixture(artifacts => {
      artifacts[7].other_us += ms * 1000;
      artifacts[7].wall_us += ms * 1000;
    });
    // Leave room in the first search for the longer load.
    input.logs.Search = input.logs.Search.replace("pass 0 60s", "pass 0 89s");
    assert.deepEqual(report({...input, limits}).exceeded, ["verifyMs", "verifyOtherMs"]);
  }
  const leak = fixture();
  leak.logs.Search = leak.logs.Search.replace("private 20971520", "private 73400320");
  assert.deepEqual(report({...leak, limits}).exceeded, ["retainedPrivateMiB"]);
});

test("checks only explicit limits and never skips the slowest run", () => {
  const input = fixture();
  input.limits = {stopMs: 25, retryMs: 500, peakPrivateMiB: 199};
  assert.deepEqual(report(input).exceeded, ["stopMs", "peakPrivateMiB"]);
  for (const limits of [{stopMs: -1}, {retryMs: "200"}, {pollMs: 5}, {cpuMs: Infinity}, [], null]) {
    assert.throws(() => report({...input, limits}), /limit/);
  }
});

test("CLI fails closed on invalid input and reports exceeded ceilings", () => {
  const script = fileURLToPath(new URL("./native-desktop-report.mjs", import.meta.url));
  const run = (data, ...args) => spawnSync(process.execPath, [script, ...args],
    {input: JSON.stringify(data), encoding: "utf8"});
  assert.equal(run({stopMs: 10}, "--check-limits").status, 0);
  assert.equal(run({stop: 10}, "--check-limits").status, 2);
  const input = fixture();
  input.limits = {stopMs: 10};
  const result = run(input);
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).exceeded, ["stopMs"]);
  input.logs.Search = "private-file";
  const invalid = run(input);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.doesNotMatch(invalid.stderr, /private-file/);
});

test("rejects incomplete, mixed, misordered and inconsistent evidence", () => {
  for (const [mode, from, to] of [
    ["Search", "test result: ok", "test result: FAILED"],
    ["Archive", "workers 8", "workers 0"],
    ["Search", "interval 130", "interval NaN"],
    ["Archive", "stop at 5", "stop at 10"],
    ["Archive", "850µs", "800ms"],
    ["Inference", "hashers 0", "hashers 4"],
    ["Inference", "p95 7us", "p95 12µs"],
    ["Restart", "retry 3", "retry 1"],
    ["Restart", "image-text", "retry 7"],
    ["Restart", "30ms next", "NaNms next"],
    ["Restart", "on 12", "on 16"],
    ["Restart", "threads 4", "threads 2"],
    ["Search", "pass 7", "pass 8"],
    ["Search", "1e-7", "2e-5"],
    ["Search", "2e-7", "NaN"],
    ["Search", "file-0", "file-1"],
    ["Search", "idle +5s", "idle +1s"],
    ["Search", "541792304", "541792305"],
    ["Search", '"read_us":90', '"read_us":91'],
    ["Search", '"wall_us":1575', '"wall_us":1576'],
    ["Search", "phase load 500000", "phase load 100"],
    ["Search", "CPU-only", "GPU"],
  ]) {
    const input = fixture();
    input.logs[mode] = input.logs[mode].replace(from, to);
    assert.throws(() => report(input), /Invalid desktop measurement/, from);
  }
});
