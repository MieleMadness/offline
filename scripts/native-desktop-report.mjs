// Read only the four fresh CPU sampler results from test-native-desktop.ps1.
// Emit a fixed numeric schema. Never echo logs, fixture names or local paths.
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

function check(value, label) {
  if (!value) throw new Error("Invalid desktop measurement: " + label);
}

function one(log, pattern) {
  const found = [...log.matchAll(pattern)];
  check(found.length === 1, pattern.source);
  return found[0].slice(1);
}

function ms(duration) {
  const [, value, unit] = /^(\d+(?:\.\d+)?)(ns|µs|us|ms|s)$/.exec(duration) ?? [];
  const time = Number(value) * ({ns: 1e-6, µs: 1e-3, us: 1e-3, ms: 1, s: 1000})[unit];
  check(Number.isFinite(time), "duration");
  return time;
}

function positive(value) {
  const n = Number(value);
  check(Number.isSafeInteger(n) && n > 0, "counter");
  return n;
}

const mib = bytes => positive(bytes) / 1048576;

const tests = {
  Archive: "tests::desktop_tests::large_directory_scan_cancellation",
  Inference: "worker::batch_tests::cancellation_tests::cancellation_under_load",
  Restart: "worker::batch_tests::cancellation_tests::repeated_same_archive_restarts",
  Search: "worker::batch_tests::full_batch_archive_parity",
};

function workload(logs, workers) {
  let policy;
  const sampledPeakPrivateMiB = {}, longestSampleIntervalMs = {}, background = {};
  for (const [mode, name] of Object.entries(tests)) {
    const log = logs[mode];
    check(typeof log === "string" && one(log, /^test (\S+) \.\.\./gm)[0] === name, mode);
    one(log, /^test result: ok\. 1 passed; 0 failed;/gm);
    check(Number(one(log, /^Background workers (\d+)$/gm)[0]) === workers, "background workers");
    if (/^Background completed/m.test(log)) {
      check(workers > 0 && log.match(/^Background completed/gm).length === 1, "background throughput");
      const [blocks, duration] = one(log, /^Background completed (\d+) MiB in (\d+) ms$/gm);
      const completedMiB = Number(blocks), elapsedMs = positive(duration);
      check(Number.isSafeInteger(completedMiB), "completed blocks");
      background[mode] = {completedMiB, elapsedMs, mibPerSecond: 1000 * completedMiB / elapsedMs};
    }
    sampledPeakPrivateMiB[mode] = mib(one(log, /^CPU-only peak private (\d+) bytes$/gm)[0]);
    const interval = Number(one(log, /^Longest sampler interval (\d+) ms$/gm)[0]);
    check(Number.isSafeInteger(interval), "sampler interval");
    longestSampleIntervalMs[mode] = interval;
    if (mode === "Archive") continue; // Selection can create more than one worker.
    const [threads, processors] = one(log, /\bautomatic inference threads (\d+) on (\d+) logical processors$/gm).map(positive);
    check(threads <= processors && (!policy || (threads === policy.threads && processors === policy.processors)), "CPU policy");
    policy = {threads, processors};
  }
  const count = Object.keys(background).length;
  check(count === 0 || count === Object.keys(tests).length, "mixed background counters");
  return {...policy, sampledPeakPrivateMiB, longestSampleIntervalMs, ...(count && {background})};
}

function interruptions({Archive, Inference, Restart}) {
  const reads = [...Archive.matchAll(/member stop at (\d+) ms, drained (\S+), next ticket (\S+)/g)];
  check(reads.map(m => m[1]).join() === "0,2,5,10", "archive stops");
  const archive = reads.map(([, delay, drain, ticket]) => {
    const drainMs = ms(drain), ticketMs = ms(ticket);
    check(ticketMs >= drainMs, "replacement ticket");
    return {delayMs: Number(delay), drainMs, ticketMs};
  });
  one(Inference, /thread override None hashers 0/g);
  const [stopMs, retryMs] = one(Inference, /^stop to graph end (\S+), retry vision (\S+)$/gm).map(ms);
  const switchMs = ms(one(Inference, /^switch to new vision (\S+)$/gm)[0]);
  const rankedMs = ms(one(Inference, /^switch to ranked result (\S+)$/gm)[0]);
  const [close, count, p95, max] = one(Inference, /^close to release (\S+), (\d+) polls p95 (\S+) max (\S+)$/gm);
  const pollP95Ms = ms(p95), pollMaxMs = ms(max);
  check(retryMs >= stopMs && rankedMs >= switchMs && pollP95Ms <= pollMaxMs, "inference order");
  const inference = {stopMs, retryMs, switchMs, rankedMs, closeMs: ms(close), polls: positive(count), pollP95Ms, pollMaxMs};
  const retries = [...Restart.matchAll(/^(retry \d+|image-text) interruption (\S+) next vision (\S+)$/gm)];
  check(retries.map(m => m[1]).join() === "retry 1,retry 2,retry 3,retry 4,retry 5,retry 6,image-text", "restart sequence");
  const restarts = retries.map(([, stage, stop, retry]) => {
    const stopMs = ms(stop), retryMs = ms(retry);
    check(retryMs >= stopMs, "restart order");
    return {stage, stopMs, retryMs};
  });
  return {archive, inference, restarts};
}

const counter = n => Number.isSafeInteger(n) && n >= 0;
const stages = ["check", "path", "open", "capture", "close"];

// Detailed profiles split each file's other_us. The longest checkpoint is
// already included in check_us. Directory work outside file timers stays separate.
function fileTiming(artifacts, slowestIndex) {
  const fields = [...stages, "max_check"].map(stage => stage + "_us");
  if (!artifacts.some(a => fields.some(key => Object.hasOwn(a, key)))) return;
  const rows = artifacts.map(a => {
    check(fields.every(key => counter(a[key])) && a.max_check_us <= a.check_us, "file timings");
    const times = stages.map(stage => a[stage + "_us"]);
    const residual = a.other_us - times.reduce((sum, us) => sum + us, 0);
    check(residual >= 0, "file timing total");
    return [...times, residual];
  });

  const categories = [...stages, "residual"];
  const totals = Object.fromEntries(categories.map((category, i) =>
    [category + "Ms", rows.reduce((sum, row) => sum + row[i], 0) / 1000]));
  const slowest = rows[slowestIndex];
  const peak = Math.max(...slowest);
  return {
    ...totals, maxCheckMs: Math.max(...artifacts.map(a => a.max_check_us)) / 1000,
    maxFileOtherCategory: slowest.indexOf(peak) === slowest.lastIndexOf(peak)
      ? categories[slowest.indexOf(peak)] : null,
    maxFileOtherCategoryMs: peak / 1000,
  };
}

// Only the streamed CPU desktop policy captures both graphs and the bounded
// constant prefixes. Legacy workers omitted these counters entirely.
function capturedBytes(artifacts, timing) {
  if (!artifacts.some(a => Object.hasOwn(a, "captured_bytes"))) return;
  const expected = [0, 0, 0, 0, 0, 32170510, 495165, 466944, 162495, 199680];
  const sizes = artifacts.map(a => a.captured_bytes);
  check(timing && artifacts.every((a, i) => sizes[i] === expected[i] && sizes[i] <= a.bytes),
    "captured bytes");
  return {tokenizer: sizes[5], graphs: sizes[6] + sizes[8], constants: sizes[7] + sizes[9]};
}

function startup(log) {
  const loadUs = positive(one(log, /^phase load (\d+) us$/gm)[0]);
  const profile = JSON.parse(one(log, /^startup profile (\{.*\})$/gm)[0]);
  const {artifacts, wall_us: wall, other_us: overhead} = profile.verification;
  check(Array.isArray(artifacts) && artifacts.length === 10 && counter(wall) && counter(overhead)
    && wall <= loadUs && Math.floor(wall / 1000) === profile.bundle_verification_ms, "verification clock");
  let bytes = 0, total = overhead, read = 0, hash = 0, longest = 0;
  for (const a of artifacts) {
    check([a.bytes, a.wall_us, a.read_us, a.hash_us, a.other_us, a.max_read_us, a.max_read_offset].every(counter)
      && a.bytes > 0 && a.read_us + a.hash_us + a.other_us === a.wall_us
      && a.max_read_us <= a.read_us && a.max_read_offset <= a.bytes, "artifact counters");
    bytes += a.bytes;
    total += a.wall_us;
    read += a.read_us;
    hash += a.hash_us;
    longest = Math.max(longest, a.max_read_us);
  }
  check(total === wall && bytes === 541792313, "pinned bundle totals");
  const cpuMs = positive(one(log, /^startup CPU (\d+) us$/gm)[0]) / 1000;
  // Keep the residual outside the file loop separate. A slow metadata check
  // must not look like time spent reading the model weights.
  const slowest = artifacts.reduce((a, b) => a.other_us >= b.other_us ? a : b);
  const maxFileOtherIndex = artifacts.indexOf(slowest);
  const timing = fileTiming(artifacts, maxFileOtherIndex);
  const captured = capturedBytes(artifacts, timing);
  return {loadMs: loadUs / 1000, cpuMs, verifyMs: wall / 1000, readMs: read / 1000, hashMs: hash / 1000,
    outsideFilesMs: overhead / 1000, maxFileOtherMs: slowest.other_us / 1000,
    maxFileOtherIndex, ...(timing && {fileTiming: timing}), ...(captured && {capturedBytes: captured}),
    otherMs: (wall - read - hash) / 1000, longestReadMs: longest / 1000};
}

// The worker encodes serially. The polling thread may log receipt of one
// result after the next decode, so group only the worker's own checkpoints.
function imageTimings(log, photos, firstPass, firstMs, cpuMs, startup) {
  const events = [...log.matchAll(/^(phase|graph) (archive and decode|preprocess|vision|image text)\b(.*)$/gm)];
  check(events.length === 6 * photos.length, "image checkpoint count");
  // Power policy can change between photos. Absence also covers older workers.
  const helpers = [...log.matchAll(/^foreground vision helpers\b(.*)$/gm)];
  let hint = 0;
  let next = 0, elapsed = 0, cpu = 0;
  function stage(name, graph = false) {
    const event = events[next++];
    check(event[1] === (graph ? "graph" : "phase") && event[2] === name, "image checkpoint order");
    const times = (graph ? /^ wall (\d+) cpu (\d+) us$/ : /^ (\d+) us$/).exec(event[3]);
    check(times, "image checkpoint format");
    return times.slice(1).map(positive);
  }
  const images = photos.map((photo, index) => {
    const [archive] = stage("archive and decode");
    const [preprocess] = stage("preprocess");
    const placement = helpers[hint];
    let raisedVisionHelpers;
    if (placement && placement.index < events[next].index) {
      check(placement.index > events[next - 1].index && /^ [0-3]$/.test(placement[1]), "vision helpers");
      raisedVisionHelpers = Number(placement[1]);
      hint++;
    }
    const [vision, visionCpu] = stage("vision", true);
    check(stage("vision")[0] === vision, "vision clock");
    const [text, textCpu] = stage("image text", true);
    check(stage("image text")[0] === text, "image text clock");
    check(events[next - 1].index < photo.index && photo.index < firstPass.index, "image receipt order");
    elapsed += archive + preprocess + vision + text;
    cpu += visionCpu + textCpu;
    return {index, ...(raisedVisionHelpers !== undefined && {raisedVisionHelpers}), archiveDecodeMs: archive / 1000, preprocessMs: preprocess / 1000,
      visionMs: vision / 1000, visionCpuMs: visionCpu / 1000,
      imageTextMs: text / 1000, imageTextCpuMs: textCpu / 1000,
      recognitionMs: (vision + text) / 1000, recognitionCpuMs: (visionCpu + textCpu) / 1000};
  });
  check(hint === helpers.length, "vision helper order");
  check(counter(elapsed) && counter(cpu) && elapsed + Math.round(startup.loadMs * 1000) <= Math.round(firstMs * 1000)
    && cpu + Math.round(startup.cpuMs * 1000) <= Math.round(cpuMs * 1000), "image totals");
  return images;
}

function parity(log, processors, startup) {
  const photos = [...log.matchAll(/^received (\S+) at (\S+)$/gm)];
  check(photos.length === 8 && new Set(photos.map(m => m[1])).size === 8, "distinct photos");
  const passes = [...log.matchAll(/^pass (\d+) (\S+) max delta (\S+)$/gm)];
  check(passes.map(m => m[1]).join() === "0,1,2,3,4,5,6,7", "search passes");
  const times = passes.map(m => ms(m[2]));
  const deltas = passes.map(m => Number(m[3]));
  check(deltas.every(d => d >= 0 && d <= 1e-5), "reference comparison");
  const firstMs = times.shift();
  const cpuMs = ms(one(log, /^first pass CPU (\S+)$/gm)[0]);
  check(firstMs > 0 && cpuMs > 0, "first search");
  const releaseMs = ms(one(log, /^released after (\S+)$/gm)[0]);
  const [, retained, peak] = one(log, /^idle \+5s working set (\d+) private (\d+) peak working set (\d+) bytes$/gm);
  const images = imageTimings(log, photos, passes[0], firstMs, cpuMs, startup);
  return {photos: photos.length, images, maxDelta: Math.max(...deltas), firstMs, cpuMs,
    cpuPercent: 100 * cpuMs / firstMs / processors, repeatMs: times,
    releaseMs, peakWorkingMiB: mib(peak), retainedPrivateMiB: mib(retained)};
}

// Sum the original microseconds. A long graph contributes proportionally
// more than a short one, and no startup or idle time dilutes active CPU.
function batch(report, key) {
  return report.search.images.reduce((total, image) => total + Math.round(image[key] * 1000), 0) / 1000;
}

function utilization(report, phase) {
  return 100 * batch(report, phase + "CpuMs") / batch(report, phase + "Ms") / report.processors;
}

// The caller supplies every ceiling. Use the worst observation for each.
// test-native-desktop.ps1 starts from native-desktop-limits.json.
const measurements = {
  ticketMs: r => Math.max(...r.archive.map(a => a.ticketMs)),
  stopMs: r => Math.max(r.inference.stopMs, ...r.restarts.map(a => a.stopMs)),
  retryMs: r => Math.max(r.inference.retryMs, ...r.restarts.map(a => a.retryMs)),
  pollMaxMs: r => r.inference.pollMaxMs,
  verifyMs: r => Math.max(...Object.values(r.loads).map(load => load.verifyMs)),
  verifyOtherMs: r => Math.max(...Object.values(r.loads).map(load => load.otherMs)),
  batchVisionMs: r => batch(r, "visionMs"),
  batchVisionCpuMs: r => batch(r, "visionCpuMs"),
  batchVisionCpuPercent: r => utilization(r, "vision"),
  batchRecognitionMs: r => batch(r, "recognitionMs"),
  batchRecognitionCpuMs: r => batch(r, "recognitionCpuMs"),
  batchRecognitionCpuPercent: r => utilization(r, "recognition"),
  recognitionMs: r => Math.max(...r.search.images.map(image => image.recognitionMs)),
  firstMs: r => r.search.firstMs,
  cpuMs: r => r.search.cpuMs,
  cpuPercent: r => r.search.cpuPercent,
  peakWorkingMiB: r => r.search.peakWorkingMiB,
  peakPrivateMiB: r => Math.max(...Object.values(r.sampledPeakPrivateMiB)),
  retainedPrivateMiB: r => r.search.retainedPrivateMiB,
};

function validate(limits) {
  check(limits && typeof limits === "object" && !Array.isArray(limits), "limits");
  for (const [key, ceiling] of Object.entries(limits)) {
    check(Object.hasOwn(measurements, key) && Number.isFinite(ceiling) && ceiling > 0, "limit");
  }
}

export function report({workerSha256, referenceSha256, backgroundWorkers, logs, limits}) {
  check([workerSha256, referenceSha256].every(h => typeof h === "string" && /^[0-9a-f]{64}$/i.test(h)), "input hashes");
  check(Number.isInteger(backgroundWorkers) && backgroundWorkers >= 0 && backgroundWorkers <= 12, "load");
  const policy = workload(logs, backgroundWorkers);
  const {archive, inference, restarts} = interruptions(logs);
  const loads = {inference: startup(logs.Inference), restart: startup(logs.Restart), search: startup(logs.Search)};
  const search = parity(logs.Search, policy.processors, loads.search);
  check(Object.values(loads).every(load => Boolean(load.fileTiming) === Boolean(loads.search.fileTiming)),
    "mixed file timing profiles");
  check(Object.values(loads).every(load => Boolean(load.capturedBytes) === Boolean(loads.search.capturedBytes)),
    "mixed capture profiles");
  validate(limits);
  const data = {schema: "offline-desktop-cpu-v1", workerSha256, referenceSha256, backgroundWorkers,
    ...policy, loads, archive, inference, restarts, search};
  const metrics = Object.fromEntries(Object.entries(measurements).map(([key, get]) => [key, get(data)]));
  const exceeded = Object.keys(limits).filter(key => metrics[key] > limits[key]);
  return {...data, metrics, limits, exceeded};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, ""));
    if (process.argv[2] === "--check-limits") {
      validate(input);
    } else {
      const result = report(input);
      console.log(JSON.stringify(result, null, 2));
      if (result.exceeded.length) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message.startsWith("Invalid desktop measurement:") ? error.message : "Invalid desktop input");
    process.exitCode = 2;
  }
}
