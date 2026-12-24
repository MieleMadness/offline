// Compare repeated CPU-only startup or full-batch sampler logs from the same machine.
// One file per fresh process. Keep build groups separate even if runs alternate.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseArgs} from "node:util";

const {values} = parseArgs({options: {
  before: {type: "string", multiple: true},
  after: {type: "string", multiple: true},
}});
const {before = [], after = []} = values;
assert.ok(before.length >= 2 && before.length === after.length,
  "Supply one --before and one --after file per pair (at least two pairs)");
assert.equal(new Set([...before, ...after]).size, before.length * 2, "Use each run only once");

const sum = a => a.reduce((x, y) => x + y, 0);
const mean = a => sum(a) / a.length;
const median = a => {
  const sorted = [...a].sort((x, y) => x - y);
  return (sorted[Math.floor((a.length - 1) / 2)] + sorted[Math.floor(a.length / 2)]) / 2;
};
const variance = a => {
  const center = mean(a);
  return sum(a.map(x => (x - center) ** 2)) / (a.length - 1);
};
// Any missing measurement makes a group statistic unknown, never zero.
const known = (a, statistic) => a.every(x => x !== undefined) ? statistic(a) : null;
// Verification is the cumulative LoadEnvironment checkpoint. Bundle
// verification is a separate clock inside that interval, so never add them.
// The run is its one-based position in the group. The earliest run wins a tie.
function slowestVerification(runs) {
  const slowest = runs.reduce((a, b) => b.verification > a.verification ? b : a);
  const {load, verification, bundle} = slowest;
  return {
    run: runs.indexOf(slowest) + 1,
    modelLoadSeconds: load,
    verificationSeconds: verification,
    bundleVerificationSeconds: bundle ?? null,
    // Both clocks count whole microseconds. Round away subtraction noise.
    remainingSetupSeconds: Math.round((load - verification) * 1e6) / 1e6,
    verificationLoadPercent: 100 * verification / load,
  };
}
let expected;
function readRun(file) {
  const log = readFileSync(file, "utf8");
  function one(re) {
    const matches = [...log.matchAll(re)];
    assert.equal(matches.length, 1, file + " expected exactly one " + re);
    return matches[0][1];
  }
  const mode = one(/worker::batch_tests::(full_batch_archive_parity|desktop_model_startup) /g);
  const startupOnly = mode === "desktop_model_startup";
  one(/test result: ok\. 1 passed/g);
  const workers = one(/Background workers (\d+)/g);
  const threads = one(/automatic inference threads (\d+ on \d+) logical processors/g);
  const photos = [...log.matchAll(/received (\S+) at /g)].map(m => m[1]);
  assert.equal(photos.length, startupOnly ? 0 : 8, file + " unexpected photo count");
  assert.equal(new Set(photos).size, photos.length, file + " expected distinct photos");
  const overrides = [...log.matchAll(/testing (LargerVisionBlocks|per-image CPU arena)/g)];
  assert.ok(overrides.length <= 1, file + " conflicting test overrides");
  const override = overrides[0]?.[1] ?? null;
  if (override) assert.ok(threads.startsWith("4 on "), file + " ineligible CPU policy");
  const settings = {mode, workers, threads, photos};
  expected ??= settings;
  assert.deepEqual(settings, expected, file + " inconsistent hardware, workload or photo order");

  // Older controls have no cumulative verification checkpoint. Never count
  // a missing measurement as zero or silently drop runs from a comparison.
  const load = Number(one(/phase load (\d+) us/g)) / 1e6;
  const verification = log.includes("load reached LoadEnvironment")
    ? Number(one(/load reached LoadEnvironment (\d+) us/g)) / 1e6 : undefined;
  assert.ok(load > 0 && (verification === undefined || verification <= load),
    file + " inconsistent checkpoints");
  const base = {override, load, verification};
  // These counters end at Ready, before a query runs. Component times may overlap.
  if (startupOnly || /startup (?:profile|CPU|peak commit)/.test(log)) {
    const profile = JSON.parse(one(/startup profile (\{.*\})/g));
    const stage = key => {
      const ms = profile[key];
      assert.ok(Number.isSafeInteger(ms) && ms >= 0 && ms / 1000 <= load,
        file + " invalid " + key);
      return ms / 1000;
    };
    const cpu = Number(one(/startup CPU (\d+) us/g)) / 1e6;
    assert.ok(cpu > 0 && verification !== undefined, file + " incomplete startup");
    base.bundle = stage("bundle_verification_ms");
    assert.ok(base.bundle <= verification, file + " inconsistent verification");
    base.startup = {
      cpu, active: cpu / load,
      tokenizer: stage("tokenizer_ms"), text: stage("text_graph_ms"),
      vision: stage("vision_graph_ms"), environment: stage("environment_ms"),
      commit: Number(one(/startup peak commit (\d+) bytes/g)) / 2 ** 20,
      working: Number(one(/model ready .*peak working set (\d+) bytes/g)) / 2 ** 20,
    };
    const {environment, text, vision, tokenizer} = base.startup;
    // These three components may run together, all after environment setup.
    assert.ok(verification + environment + Math.max(text, vision, tokenizer) <= load + 1e-6,
      file + " startup stages exceed measured load");
  }
  if (startupOnly) {
    assert.equal(override, null, "Use the default desktop CPU policy for startup");
    base.retained = Number(one(/after startup release working set \d+ private (\d+) /g)) / 2 ** 20;
    one(/CPU-only peak private (\d+) bytes/g);
    return base;
  }
  // Exclude model loading, queries, decoding, preprocessing and polling.
  const stages = [...log.matchAll(/graph (vision|image text) wall (\d+) cpu (\d+) us/g)];
  assert.equal(stages.length, 16, file + " expected eight complete image calculations");
  const seconds = photos.map((_, i) => {
    const [vision, final] = stages.slice(i * 2, i * 2 + 2);
    assert.equal(vision[1], "vision");
    assert.equal(final[1], "image text");
    return (Number(vision[2]) + Number(final[2])) / 1e6;
  });
  const cpu = sum(stages.map(m => Number(m[3]))) / 1e6;
  const first = Number(one(/pass 0 (\d+(?:\.\d+)?)s max delta/g));
  const firstCpu = Number(one(/first pass CPU (\d+(?:\.\d+)?)s/g));
  assert.ok(sum(seconds) > 0, file + " missing recognition time");
  assert.ok(load + sum(seconds) <= first, file + " inconsistent model load");
  return {
    ...base, seconds, cpu, active: cpu / sum(seconds),
    first, firstCpu, firstActive: firstCpu / first,
    working: Number(one(/idle \+5s .*peak working set (\d+) bytes/g)) / 2 ** 20,
    privatePeak: Number(one(/CPU-only peak private (\d+) bytes/g)) / 2 ** 20,
  };
}
function summarize(files) {
  const runs = files.map(readRun);
  const testOverride = runs[0].override;
  assert.ok(runs.every(r => r.override === testOverride), "Mixed test overrides in one group");
  const load = runs.map(r => r.load);
  const verification = runs.map(r => r.verification);
  const bundle = runs.map(r => r.bundle);
  const summary = {
    runs: runs.length, testOverride,
    modelLoadMeanSeconds: mean(load),
    modelLoadSampleSDSeconds: Math.sqrt(variance(load)),
    verificationMeanSeconds: known(verification, mean),
    verificationSampleSDSeconds: known(verification, a => Math.sqrt(variance(a))),
    verificationMedianSeconds: known(verification, median),
    slowestVerificationSeconds: known(verification, a => Math.max(...a)),
    bundleVerificationMedianSeconds: known(bundle, median),
    slowestBundleVerificationSeconds: known(bundle, a => Math.max(...a)),
    slowestVerificationRun: known(verification, () => slowestVerification(runs)),
    modelLoadMedianSeconds: median(load),
    slowestModelLoadSeconds: Math.max(...load),
  };
  if (runs.every(r => r.startup)) {
    const metric = key => runs.map(r => r.startup[key]);
    const setup = runs.map(r => r.load - r.verification);
    const tokenizer = metric("tokenizer");
    const text = metric("text");
    const vision = metric("vision");
    summary.startup = {
      setupMeanSeconds: mean(setup),
      setupSampleSDSeconds: Math.sqrt(variance(setup)),
      tokenizerMeanSeconds: mean(tokenizer),
      tokenizerMedianSeconds: median(tokenizer),
      tokenizerSampleSDSeconds: Math.sqrt(variance(tokenizer)),
      slowestTokenizerSeconds: Math.max(...tokenizer),
      textGraphMeanSeconds: mean(text),
      textGraphMedianSeconds: median(text),
      textGraphSampleSDSeconds: Math.sqrt(variance(text)),
      slowestTextGraphSeconds: Math.max(...text),
      visionGraphMeanSeconds: mean(vision),
      visionGraphMedianSeconds: median(vision),
      visionGraphSampleSDSeconds: Math.sqrt(variance(vision)),
      slowestVisionGraphSeconds: Math.max(...vision),
      environmentMeanSeconds: mean(metric("environment")),
      cpuSeconds: mean(metric("cpu")),
      activeProcessors: mean(metric("active")),
      meanPeakWorkingMiB: mean(metric("working")),
      meanPeakCommitMiB: mean(metric("commit")),
    };
  }
  if (expected.mode === "desktop_model_startup") {
    summary.meanPrivateAfterReleaseMiB = mean(runs.map(r => r.retained));
    return summary;
  }
  const totals = runs.map(r => sum(r.seconds));
  const first = runs.map(r => r.first);
  // Compare each image only with itself. The same number of observations
  // per image lets us pool the sample variances with equal weights.
  const perPhoto = expected.photos.map((_, i) => variance(runs.map(r => r.seconds[i])));
  return {
    ...summary,
    recognitionMeanSeconds: mean(totals),
    recognitionSampleSDSeconds: Math.sqrt(variance(totals)),
    slowestRecognitionSeconds: Math.max(...totals),
    withinPhotoPooledSDSeconds: Math.sqrt(mean(perPhoto)),
    recognitionCpuSeconds: mean(runs.map(r => r.cpu)),
    recognitionActiveProcessors: mean(runs.map(r => r.active)),
    firstSearchMeanSeconds: mean(first),
    firstSearchMedianSeconds: median(first),
    firstSearchSampleSDSeconds: Math.sqrt(variance(first)),
    slowestFirstSearchSeconds: Math.max(...first),
    firstSearchCpuSeconds: mean(runs.map(r => r.firstCpu)),
    firstSearchActiveProcessors: mean(runs.map(r => r.firstActive)),
    meanPeakWorkingMiB: mean(runs.map(r => r.working)),
    meanSampledPeakPrivateMiB: mean(runs.map(r => r.privatePeak)),
  };
}
const previous = summarize(before);
const updated = summarize(after);
console.log(JSON.stringify({settings: expected, previous, updated}, null, 2));
