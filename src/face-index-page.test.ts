import { expect, it } from "vitest";
import { FACE_MODEL_REVISION } from "./face-data";
import { encryptFacePage, decryptFacePage, createFaceIndexKey, openFaceIndexKey, rewrapFaceIndexKey, type FaceIndexContext, type IndexedFacePhoto } from "./face-index-page";
const context: FaceIndexContext = {owner: "fictional-owner", epoch: "11111111-1111-4111-8111-111111111111",
  sourceSha256: "a".repeat(64), modelRevision: FACE_MODEL_REVISION, page: 0};
const photos: IndexedFacePhoto[] = [{member: "photos/fictional.png", photoSha256: "b".repeat(64),
  faces: [{box: [0, 0, .2, .2], embedding: [1, ...Array(127).fill(0)]}]}];
const key = () => crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);

it("rewraps a non-extractable index key without rewriting encrypted pages", async () => {
  const oldKey = await key(), newKey = await key();
  const {key: dataKey, wrapped} = await createFaceIndexKey(context, oldKey);
  expect(dataKey.extractable).toBe(false);
  await expect(crypto.subtle.exportKey("raw", dataKey)).rejects.toThrow();
  const page = await encryptFacePage(context, photos, dataKey), original = new Uint8Array(page.ciphertext).slice();
  const rotated = await rewrapFaceIndexKey(context, wrapped, oldKey, newKey);
  const reopened = await openFaceIndexKey(context, rotated, newKey);
  expect(reopened.extractable).toBe(false);
  expect(await decryptFacePage(context, page, reopened)).toEqual(photos);
  expect(new Uint8Array(page.ciphertext)).toEqual(original);
  await expect(openFaceIndexKey(context, rotated, oldKey)).rejects.toThrow();
  expect(await decryptFacePage(context, page, await openFaceIndexKey(context, wrapped, oldKey))).toEqual(photos);
});
it("binds wrapped keys to the owner, generation, source and model and rejects tampering", async () => {
  const secret = await key(), {wrapped} = await createFaceIndexKey(context, secret);
  for (const change of [{owner: "other"}, {epoch: "22222222-2222-4222-8222-222222222222"},
    {sourceSha256: "c".repeat(64)}, {modelRevision: "c".repeat(64) + ":" + "d".repeat(64)}]) {
    await expect(openFaceIndexKey({...context, ...change}, wrapped, secret)).rejects.toThrow();
  }
  await expect(openFaceIndexKey(context, {...wrapped, ciphertext: new ArrayBuffer(49)}, secret)).rejects.toThrow();
  const modified = wrapped.ciphertext.slice(0), bytes = new Uint8Array(modified); bytes[0] = bytes[0]! ^ 1;
  await expect(openFaceIndexKey(context, {...wrapped, ciphertext: modified}, secret)).rejects.toThrow();
  await expect(rewrapFaceIndexKey(context, wrapped, await key(), secret)).rejects.toThrow();
  expect((await openFaceIndexKey(context, wrapped, secret)).extractable).toBe(false);
});

it("round-trips encrypted bounded photos including successfully scanned photos with no faces", async () => {
  const secret = await key(), input = [...photos, {member: "photos/empty.png", photoSha256: "c".repeat(64), faces: []}];
  const page = await encryptFacePage(context, input, secret);
  expect(await decryptFacePage(context, page, secret)).toEqual(input);
  expect(Object.keys(page).sort()).toEqual(["ciphertext", "iv", "version"]);
  expect(new TextDecoder().decode(page.ciphertext)).not.toContain("fictional.png");
});
it("authenticates owner, generation, source, model and page position independently", async () => {
  const secret = await key(), page = await encryptFacePage(context, photos, secret);
  for (const change of [{owner: "different-owner"}, {epoch: "22222222-2222-4222-8222-222222222222"},
    {sourceSha256: "c".repeat(64)}, {modelRevision: "c".repeat(64) + ":" + "d".repeat(64)}, {page: 1}]) {
    await expect(decryptFacePage({...context, ...change}, page, secret)).rejects.toThrow();
  }
  await expect(decryptFacePage(context, page, await key())).rejects.toThrow();
  const modified = page.ciphertext.slice(0), bytes = new Uint8Array(modified); bytes[0] = bytes[0]! ^ 1;
  await expect(decryptFacePage(context, {...page, ciphertext: modified}, secret)).rejects.toThrow();
});
it("rejects malformed vectors, traversal, duplicate members, thumbnails and oversized batches", async () => {
  const secret = await key();
  for (const input of [Array(25).fill(photos[0]), [photos[0], photos[0]],
    [{...photos[0], member: "../private.png"}], [{...photos[0], thumbnail: "private-crop"}],
    [{...photos[0], faces: [{box: [0,0,.2,.2], embedding: [1]}]}],
    [{...photos[0], faces: Array(21).fill(photos[0]!.faces[0])}]]) {
    await expect(encryptFacePage(context, input as IndexedFacePhoto[], secret)).rejects.toThrow();
  }
  await expect(encryptFacePage({...context, page: -1}, photos, secret)).rejects.toThrow();
});
