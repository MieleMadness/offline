import { expect, it } from "vitest";

const box = (byte: number) => ({ iv: 1, ciphertext: new Uint8Array([byte, 2, 3]).buffer });

it("compares the bytes of stored ciphertext in every matcher", () => {
  expect(box(1)).toEqual(box(1));
  expect(box(1)).not.toEqual(box(9));
  expect([box(1).ciphertext]).not.toEqual([box(9).ciphertext]);
  expect(box(1)).not.toMatchObject({ ciphertext: box(9).ciphertext });
  expect(new ArrayBuffer(2)).not.toEqual(new ArrayBuffer(3));
});
