// Compare repeated CPU-only full-batch sampler logs from the same machine.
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
let expected;
function readRun(file) {
  const log = readFileSync(file, "utf8");
  function one(re) {
    const matches = [...log.matchAll(re)];
    assert.equal(matches.length, 1, file + " expected exactly one " + re);
    return matches[0][1];
  }
  one(/worker::batch_tests::full_batch_archive_parity /g);
  one(/test result: ok\. 1 passed/g);
  const workers = one(/Background workers (\d+)/g);
  const threads = one(/automatic inference threads (\d+ on \d+) logical processors/g);
  const photos = [...log.matchAll(/received (\S+) at /g)].map(m => m[1]);
  assert.equal(photos.length, 8, file + " expected eight photos");
  assert.equal(new Set(photos).size, 8, file + " expected distinct photos");
  const overrides = [...log.matchAll(/testing (LargerVisionBlocks|per-image CPU arena)/g)];
  assert.ok(overrides.length <= 1, file + " conflicting test overrides");
  const override = overrides[0]?.[1] ?? null;
  if (override) assert.ok(threads.startsWith("4 on "), file + " ineligible CPU policy");
  const settings = {workers, threads, photos};
  expected ??= settings;
  assert.deepEqual(settings, expected, file + " inconsistent hardware, workload or photo order");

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
  // Older controls have no cumulative verification checkpoint. Never count
  // a missing measurement as zero or silently drop runs from a comparison.
  const load = Number(one(/phase load (\d+) us/g)) / 1e6;
  const verification = log.includes("load reached LoadEnvironment")
    ? Number(one(/load reached LoadEnvironment (\d+) us/g)) / 1e6 : undefined;
  assert.ok(load + sum(seconds) <= first, file + " inconsistent model load");
  assert.ok(verification === undefined || verification <= load, file + " inconsistent checkpoints");
  return {
    seconds, cpu, active: cpu / sum(seconds), load, verification, override,
    first, firstCpu, firstActive: firstCpu / first,
    working: Number(one(/idle \+5s .*peak working set (\d+) bytes/g)) / 2 ** 20,
    privatePeak: Number(one(/CPU-only peak private (\d+) bytes/g)) / 2 ** 20,
  };
}
function summarize(files) {
  const runs = files.map(readRun);
  const testOverride = runs[0].override;
  assert.ok(runs.every(r => r.override === testOverride), "Mixed test overrides in one group");
  const totals = runs.map(r => sum(r.seconds));
  const first = runs.map(r => r.first);
  const load = runs.map(r => r.load);
  const verification = runs.map(r => r.verification);
  const complete = verification.every(seconds => seconds !== undefined);
  // Compare each image only with itself. The same number of observations
  // per image lets us pool the sample variances with equal weights.
  const perPhoto = expected.photos.map((_, i) => variance(runs.map(r => r.seconds[i])));
  return {
    runs: runs.length, testOverride,
    recognitionMeanSeconds: mean(totals),
    recognitionSampleSDSeconds: Math.sqrt(variance(totals)),
    slowestRecognitionSeconds: Math.max(...totals),
    withinPhotoPooledSDSeconds: Math.sqrt(mean(perPhoto)),
    recognitionCpuSeconds: mean(runs.map(r => r.cpu)),
    recognitionActiveProcessors: mean(runs.map(r => r.active)),
    modelLoadMeanSeconds: mean(load),
    modelLoadSampleSDSeconds: Math.sqrt(variance(load)),
    verificationMeanSeconds: complete ? mean(verification) : null,
    verificationSampleSDSeconds: complete ? Math.sqrt(variance(verification)) : null,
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
