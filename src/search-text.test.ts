import {describe, expect, it, vi} from "vitest";
import {findMatchRange, safeEnd, safeStart} from "./search-text";

const family = "👨‍👩‍👧"; // 8 UTF-16 units: 👨 ZWJ 👩 ZWJ 👧
const slice = (text: string, needle: string) => {
  const range = findMatchRange(text, needle.toLocaleLowerCase());
  return range && text.slice(range.start, range.end);
};

describe("findMatchRange", () => {
  it("returns the same offsets as indexOf for ASCII and length-preserving text", () => {
    for (const [text, needle] of [["Hello Needle world", "needle"], ["abc", "x"], ["Grüße", "üß"], ["", "a"]] as const) {
      const at = text.toLocaleLowerCase().indexOf(needle);
      expect(findMatchRange(text, needle)).toEqual(at < 0 ? null : {start: at, end: at + needle.length});
    }
    expect(findMatchRange("abc", "")).toBeNull();
  });

  it("maps a match after emoji and with an emoji inside it", () => {
    expect(findMatchRange("😀😀needle", "needle")).toEqual({start: 4, end: 10});
    expect(slice("ab " + family + " Cake🎂Party", "cake🎂party")).toBe("Cake🎂Party");
  });

  it("maps Turkish İ before and within the match to original characters", () => {
    expect("İ".toLocaleLowerCase()).toHaveLength(2);
    expect(findMatchRange("İİneedle", "needle")).toEqual({start: 2, end: 8});
    expect(slice("İİİ İZMİR needle", "İZMİR NEEDLE")).toBe("İZMİR needle");
    expect(slice("İstanbul ılık", "ılık")).toBe("ılık");
    // A match starting on the second lowered unit of İ covers the whole original İ.
    expect(findMatchRange("aİb", "\u0307b")).toEqual({start: 1, end: 3});
  });

  it("maps combined Turkish and emoji prefixes", () => {
    expect(slice("İ😀" + family + "İ Grüße İZMİR 🎉 Needle", "İZMİR 🎉 NEEDLE")).toBe("İZMİR 🎉 Needle");
  });

  it("handles match at end, needle longer than text and lone surrogates", () => {
    expect(findMatchRange("İİ needle", "needle")).toEqual({start: 3, end: 9});
    expect(findMatchRange("İ", "i̇i̇i̇")).toBeNull();
    const text = "\ud800İ\udc00 needle\ud83d";
    expect(slice(text, "needle")).toBe("needle");
    expect(slice(text, "\ud83d")).toBe("\ud83d");
  });

  it("keeps Greek sigma words whole after a length-changing prefix", () => {
    expect(slice("İ ΟΔΥΣΣΕΥΣ ΣΟΦΟΣ", "ΣΟΦΟΣ")).toBe("ΣΟΦΟΣ");
    expect(slice("İ ΣΟΦΟΣ. Needle", "needle")).toBe("Needle");
  });

  it("stays exact after locale-sensitive I sequences (lt dots, tr dot removal)", () => {
    // Under lt these grow (I + accent -> i̇ + accent), under tr/az I + U+0307 shrinks.
    const prefix = "İ I\u0300\u0301 Ì Í Ĩ Į\u0301 J\u0303 aI\u0307b I\u0316\u0307 ";
    expect(slice(prefix + "Needle tail", "needle")).toBe("Needle");
    // Equal total length (tr: İ +1, I\u0307 -1) must not take the identity shortcut.
    expect(slice("İxI\u0307 Needle", "needle")).toBe("Needle");
  });

  it("returns in-range ordered offsets for every lowered substring of mixed text", () => {
    const text = "Iİ\u0307Σ\u0300ΣI\u0300ς 😀Ì\ud800J\u0303x";
    const folded = text.toLocaleLowerCase();
    for (let a = 0; a < folded.length; a++) {
      for (let b = a + 1; b <= folded.length; b++) {
        const range = findMatchRange(text, folded.slice(a, b));
        expect(range).not.toBeNull();
        if (!range) continue;
        expect(range.start >= 0 && range.start <= range.end && range.end <= text.length, a + ":" + b).toBe(true);
      }
    }
  });

  it("maps offsets in large synthetic text quickly", () => {
    const head = "İ".repeat(1000) + "a".repeat(1_500_000);
    const range = findMatchRange(head + " Needle " + "b".repeat(1000), "needle");
    expect(range).toEqual({start: head.length + 1, end: head.length + 7});
    const cyrillic = "İ" + "ж".repeat(100_000);
    expect(findMatchRange(cyrillic + "Жук", "жук")).toEqual({start: cyrillic.length, end: cyrillic.length + 3});
  });
});

describe("findMatchRange with a caller-supplied fold", () => {
  const countFolds = <T>(run: () => T): [T, number] => {
    const spy = vi.spyOn(String.prototype, "toLocaleLowerCase");
    try {
      const result = run();
      return [result, spy.mock.calls.length];
    } finally {
      spy.mockRestore();
    }
  };

  it("returns identical ranges with and without the precomputed fold", () => {
    const texts = ["Hello Needle world", "İİneedle", "aİb", "İxI\u0307 Needle", "ẞtraße STRASSE",
      "Iİ\u0307Σ\u0300ΣI\u0300ς 😀Ì\ud800J\u0303x", "e\u0301e\u0301 E\u0301 needle", "  ", ""];
    const needles = ["needle", "\u0307b", "ß", "strasse", "σ", "é", "e\u0301", " ", "i̇", "x", ""];
    for (const text of texts) {
      const folded = text.toLocaleLowerCase();
      for (const needle of needles) {
        expect(findMatchRange(text, needle, folded), JSON.stringify([text, needle])).toEqual(findMatchRange(text, needle));
      }
    }
  });

  it("does not lowercase the whole text again when the fold is supplied", () => {
    const text = "Hello Needle world";
    const folded = text.toLocaleLowerCase();
    expect(countFolds(() => findMatchRange(text, "needle"))).toEqual([{start: 6, end: 12}, 1]);
    expect(countFolds(() => findMatchRange(text, "needle", folded))).toEqual([{start: 6, end: 12}, 0]);
    expect(countFolds(() => findMatchRange(text, "absent", folded))).toEqual([null, 0]);
    // Length-changing text still lowercases runs to map offsets, but never the whole text.
    const turkish = "İİ needle";
    const turkishFolded = turkish.toLocaleLowerCase();
    const [range, calls] = countFolds(() => findMatchRange(turkish, "needle", turkishFolded));
    expect(range).toEqual({start: 3, end: 9});
    expect(countFolds(() => findMatchRange(turkish, "needle"))[1]).toBe(calls + 1);
  });

  it("skips folding entirely for an empty needle", () => {
    expect(countFolds(() => findMatchRange("İ abc", ""))).toEqual([null, 0]);
  });
});

describe("safeStart and safeEnd", () => {
  it("leave ASCII offsets unchanged", () => {
    for (let i = 0; i <= 10; i++) {
      expect(safeStart("0123456789", i)).toBe(i);
      expect(safeEnd("0123456789", i)).toBe(i);
    }
  });

  it("never split a surrogate pair", () => {
    expect(safeStart("a😀b", 2)).toBe(1);
    expect(safeEnd("a😀b", 2)).toBe(3);
  });

  it("keep a ZWJ family and skin-tone emoji whole at either boundary", () => {
    const text = "x" + family + "y";
    for (let i = 2; i <= 8; i++) {
      expect(safeStart(text, i), "start " + i).toBe(1);
      expect(safeEnd(text, i), "end " + i).toBe(9);
    }
    expect(safeStart("a👋🏽b", 3)).toBe(1);
    expect(safeEnd("a👋🏽b", 3)).toBe(5);
  });

  it("keep regional-indicator flag pairs whole", () => {
    const text = "a🇩🇪🇫🇷b"; // flags at 1..4 and 5..8
    expect(safeStart(text, 3)).toBe(1);
    expect(safeEnd(text, 3)).toBe(5);
    expect(safeStart(text, 5)).toBe(5);
    expect(safeEnd(text, 5)).toBe(5);
    expect(safeStart(text, 7)).toBe(5);
    expect(safeEnd(text, 7)).toBe(9);
  });

  it("stay in range on long attaching runs and lone surrogates", () => {
    for (const text of ["a" + "\ufe0f".repeat(200) + "b", "😀\u200d".repeat(100) + "x", "\udc00\ud800".repeat(50)]) {
      for (const i of [0, 1, 99, 100, 101, text.length - 1, text.length]) {
        const start = safeStart(text, i);
        const end = safeEnd(text, i);
        const at = Math.min(i, text.length);
        expect(start >= 0 && start <= at && end >= at && end <= text.length, i + "").toBe(true);
        expect(isLow(text.charCodeAt(start)) && isHigh(text.charCodeAt(start - 1))).toBe(false);
        expect(isLow(text.charCodeAt(end)) && isHigh(text.charCodeAt(end - 1))).toBe(false);
      }
    }
  });
});

function isHigh(unit: number) { return unit >= 0xd800 && unit <= 0xdbff; }
function isLow(unit: number) { return unit >= 0xdc00 && unit <= 0xdfff; }
