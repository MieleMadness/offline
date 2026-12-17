import { describe, expect, it } from "vitest";
import { motionFor, previewLimit, imageDataUrl, isPreviewImage, photoEntries, previewFailure } from "./archive-images";
import type { ArchiveReport } from "./archive";

const report: ArchiveReport = {
 archiveName: "example.zip", formatHint: "Facebook", totalFiles: 3, totalUncompressedBytes: 1200,
 displayedFiles: 3, entries: [
  {path:"photos/one.jpg",section:"photos",bytes:100,kind:"jpg"},
  {path:"photos/two.png",section:"photos",bytes:200,kind:"png"},
  {path:"photos/code.svg",section:"photos",bytes:900,kind:"svg"},
 ], sections: [],
};
describe("archive photo preview safety", () => {
 it("only accepts allowlisted image extensions and never previews SVG", () => {
  expect(isPreviewImage("photos/one.jpg")).toBe(true);
  expect(isPreviewImage("photos/code.svg")).toBe(false);
  expect(isPreviewImage("photos/VIDEO.mp4")).toBe(false);
  expect(photoEntries(report).map(x=>x.path)).toEqual(["photos/one.jpg","photos/two.png"]);
 });
 it("lists HEIC stills but never exposes raw HEIF or decoder errors to the browser", () => {
  expect(isPreviewImage("DCIM/IMG_002.HEIC")).toBe(true);
  expect(isPreviewImage("DCIM/IMG_003.heif")).toBe(true);
  expect(isPreviewImage("DCIM/IMG_003.heif.svg")).toBe(false);
  expect(()=>imageDataUrl({mime:"image/heic",data:"AAAA"})).toThrow();
  expect(previewFailure("HEIC preview requires Windows")).toContain("HEIF and HEVC");
  expect(previewFailure("sensitive/path.heic")).toBe("Preview unavailable");
 });
 it("only expands HEIC input and verifies local motion candidates",()=>{
  expect(previewLimit("IMG_1.HEIF")).toBe(16*1024*1024);
  expect(previewLimit("IMG_1.HEIC.jpg")).toBe(4*1024*1024);
  expect(motionFor("a/i.HEIC","a/i.MoV")).toBe("a/i.MoV");
  expect(motionFor("a/i.HEIC","renamed/v.mov",true)).toBe("renamed/v.mov");
  expect(motionFor("a/i.HEIC","../v.mov",true)).toBeUndefined();
  expect(motionFor("a/i.HEIC","https://x/v.mov",true)).toBeUndefined();
  for(const clip of ["b/i.mov","a/I.mov","a/i.mp4","a/i.mov.exe","../a/i.mov","https://a/i.mov"])
    expect(motionFor("a/i.heic",clip)).toBeUndefined();
 });
 it("constructs data URLs only from allowed MIME and base64", () => {
  expect(imageDataUrl({mime:"image/png",data:"iVBORw0K"})).toBe("data:image/png;base64,iVBORw0K");
  expect(()=>imageDataUrl({mime:"image/svg+xml",data:"YWJj"})).toThrow();
  expect(()=>imageDataUrl({mime:"image/png",data:"javascript:alert(1)"})).toThrow();
 });
});
