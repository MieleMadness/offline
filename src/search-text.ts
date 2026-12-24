// Offset helpers for keyword excerpts. Matching stays on the whole lowercased
// string (unchanged semantics); these helpers only map the matched offsets back
// to the original text and keep excerpt boundaries off surrogate halves and
// emoji joiner sequences.

export interface MatchRange {start: number; end: number}

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** Code points that attach to the previous character: ZWJ, variation selectors, skin tones, tags, keycap. */
const attaches = (cp: number) => cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) ||
  (cp >= 0x1f3fb && cp <= 0x1f3ff) || (cp >= 0xe0020 && cp <= 0xe007f) || cp === 0x20e3;

const width = (cp: number) => cp > 0xffff ? 2 : 1;

function codePointBefore(text: string, index: number): number {
  const low = text.charCodeAt(index - 1);
  if (isLow(low) && index >= 2 && isHigh(text.charCodeAt(index - 2))) return text.codePointAt(index - 2) ?? low;
  return low;
}

const MARK = /\p{M}/uy;
const DOT_ABOVE = "\u0307"; // tr/az drop it after I, the only casing rule that shortens text

/**
 * An ASCII unit not followed by a combining mark lowercases to exactly one unit
 * in every locale, and no casing context (lt More_Above, tr Before_Dot/After_I)
 * reaches across it, so lowered lengths can be summed piecewise around it.
 */
function independent(text: string, i: number): boolean {
  if (text.charCodeAt(i) >= 0x80) return false;
  if (!(text.charCodeAt(i + 1) >= 0x80)) return true; // ASCII next or end (NaN)
  MARK.lastIndex = i + 1;
  return !MARK.test(text);
}

const range = (start: number, end: number): MatchRange => ({start, end: Math.max(start, end)});

/**
 * Locate `needle` (already lowercased) in `text` the same way as
 * `text.toLocaleLowerCase().indexOf(needle)`, but return original-text offsets.
 * Lowercasing can change length (U+0130 İ becomes two units, lt adds dots, tr
 * drops U+0307), so lowered offsets are mapped back run by run: ASCII units
 * count one each without allocating, other runs are lowercased as a whole and
 * only the run holding a match boundary is walked per code point (clamped).
 * Callers that already folded `text` may pass `folded`; it must equal
 * `text.toLocaleLowerCase()` exactly, so a located hit is not lowercased twice.
 */
export function findMatchRange(text: string, needle: string, folded?: string): MatchRange | null {
  if (!needle) return null;
  folded ??= text.toLocaleLowerCase();
  const at = folded.indexOf(needle);
  if (at < 0) return null;
  const stop = at + needle.length;
  if (folded.length === text.length && !text.includes(DOT_ABOVE)) return {start: at, end: stop};
  let lowered = 0;
  let start = -1;
  for (let i = 0; i < text.length;) {
    if (independent(text, i)) {
      if (start < 0 && lowered >= at) start = i;
      if (++lowered >= stop) return range(start, i + 1);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < text.length && !independent(text, j)) j++;
    const run = text.slice(i, j);
    const limit = lowered + run.toLocaleLowerCase().length;
    if (start < 0 ? limit <= at : limit < stop) { lowered = limit; i = j; continue; }
    if (limit - lowered === run.length && !run.includes(DOT_ABOVE)) {
      if (start < 0) start = i + at - lowered;
      if (limit >= stop) return range(start, i + stop - lowered);
      lowered = limit; i = j;
      continue;
    }
    for (let k = i; k < j;) {
      const step = Math.min(width(text.codePointAt(k) ?? 0), j - k);
      // Context rules can make per-code-point lengths drift; the run total is authoritative.
      const next = k + step >= j ? limit : Math.min(limit, lowered + text.slice(k, k + step).toLocaleLowerCase().length);
      if (start < 0 && next > at) start = k;
      if (next >= stop) return range(start, k + step);
      lowered = next;
      k += step;
    }
    lowered = limit;
    i = j;
  }
  return range(start < 0 ? text.length : start, text.length);
}

const isFlagHalf = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;

/** True when `index` (a code point boundary) splits a regional-indicator flag pair. */
function splitsFlag(text: string, index: number): boolean {
  if (index < 2 || index + 1 >= text.length || !isFlagHalf(text.codePointAt(index) ?? 0)) return false;
  let count = 0;
  for (let i = index; count < 64 && i >= 2 && isFlagHalf(codePointBefore(text, i)); i -= 2) count++;
  return count % 2 === 1;
}

/** Move an excerpt start back so it never begins inside a surrogate pair, flag or emoji sequence. */
export function safeStart(text: string, start: number): number {
  let index = Math.max(0, Math.min(text.length, start));
  if (index > 0 && index < text.length && isLow(text.charCodeAt(index)) && isHigh(text.charCodeAt(index - 1))) index--;
  if (splitsFlag(text, index)) index -= 2;
  for (let guard = 0; guard < 64 && index > 0 && index < text.length; guard++) {
    const previous = codePointBefore(text, index);
    if (!attaches(text.codePointAt(index) ?? 0) && previous !== 0x200d) break;
    index -= width(previous);
  }
  return index;
}

/** Move an excerpt end forward so it never ends inside a surrogate pair, flag or emoji sequence. */
export function safeEnd(text: string, end: number): number {
  let index = Math.max(0, Math.min(text.length, end));
  if (index > 0 && index < text.length && isHigh(text.charCodeAt(index - 1)) && isLow(text.charCodeAt(index))) index++;
  if (splitsFlag(text, index)) index += 2;
  for (let guard = 0; guard < 64 && index > 0 && index < text.length; guard++) {
    const next = text.codePointAt(index) ?? 0;
    if (!attaches(next) && codePointBefore(text, index) !== 0x200d) break;
    index += width(next);
  }
  return index;
}
