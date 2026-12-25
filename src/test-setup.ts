import { expect } from "vitest";

// toEqual treats any two ArrayBuffers as equal, whatever they contain. The storage
// tests compare ciphertext, so compare the bytes in every matcher.
expect.addEqualityTesters([(a: unknown, b: unknown) => {
  if (!(a instanceof ArrayBuffer) || !(b instanceof ArrayBuffer)) return undefined;
  const left = new Uint8Array(a), right = new Uint8Array(b);
  return left.length === right.length && left.every((byte, i) => byte === right[i]);
}]);
