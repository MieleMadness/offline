import { expect, it } from "vitest";
import { FACE_MODEL_REVISION } from "./face-data";
import { encryptFacePage, decryptFacePage, type FaceIndexContext, type IndexedFacePhoto } from "./face-index-page";
const context: FaceIndexContext = {owner: "fictional-owner", epoch: "11111111-1111-4111-8111-111111111111",
  sourceSha256: "a".repeat(64), modelRevision: FACE_MODEL_REVISION, page: 0};
const photos: IndexedFacePhoto[] = [{member: "photos/fictional.png", photoSha256: "b".repeat(64),
  faces: [{box: [0, 0, .2, .2], embedding: [1, ...Array(127).fill(0)]}]}];
const key = () => crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);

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
