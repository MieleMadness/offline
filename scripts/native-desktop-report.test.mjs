import assert from "node:assert/strict";
import {test} from "node:test";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {report} from "./native-desktop-report.mjs";

function fixture() {
  const artifacts = Array.from({length: 10}, (_, i) => ({
    bytes: i ? 1 : 541792304, wall_us: 150, read_us: 90, hash_us: 50, other_us: 10,
    max_read_us: 80, max_read_offset: 1,
  }));
  const profile = {bundle_verification_ms: 1, verification: {wall_us: 1575, other_us: 75, artifacts}};
  const sample = (name, data) => [
    "Background workers 8",
    "Longest sampler interval 130 ms",
    "test " + name + " ... automatic inference threads 4 on 12 logical processors",
    "phase load 500000 us",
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
        ...Array.from({length: 8}, (_, i) => "received private-file-" + i + " at 4s"),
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
    firstMs: 60000, cpuMs: 144000, cpuPercent: 20, peakWorkingMiB: 600,
    peakPrivateMiB: 200, retainedPrivateMiB: 20});
  assert.doesNotMatch(JSON.stringify(r), /sensitive|private-file|startup profile/);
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
