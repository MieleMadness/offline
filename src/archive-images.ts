import type { ArchiveReport, ArchiveEntry } from "./archive";

export const PREVIEW_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"]);
export interface ArchiveImageResponse { mime: string; data: string; motion?: string; assetMatch?: boolean; hdr?: boolean }

export function isPreviewImage(path: string): boolean {
  const extension = path.split(".").pop()?.toLocaleLowerCase() ?? "";
  return PREVIEW_EXTENSIONS.has(extension);
}

export const previewLimit = (path:string) => (/\.hei[cf]$/i.test(path) ? 16 : 4) * 1024 * 1024;

export function motionFor(path:string, candidate?:string, assetMatch=false) {
  if (!candidate || typeof candidate !== "string" || !/\.(hei[cf]|jpe?g)$/i.test(path)
      || !/\.mov$/i.test(candidate) || candidate.length > 4096
      || /[\\:\x00-\x1f]/.test(candidate) || candidate.split("/").some(s=>!s || s==="." || s==="..")) return;
  if (assetMatch===true || candidate.slice(0,-4)===path.slice(0,path.lastIndexOf("."))) return candidate;
}

export function photoEntries(report: ArchiveReport): ArchiveEntry[] {
  return report.entries.filter(entry => isPreviewImage(entry.path) && entry.bytes <= previewLimit(entry.path));
}

export function previewFailure(reason: unknown) {
  const message = String(reason);
  if (message.includes("HEIC preview requires")) return "Can’t open HEIC. Check Windows HEIF and HEVC support.";
  if (message.includes("16 MiB")) return "HEIC photo exceeds 16 MiB";
  if (message.includes("dimension or 50-megapixel")) return "Image dimensions exceed the preview limit";
  if (message.includes("25-megapixel safety limit")) return "Photo exceeds 25 megapixels";
  if (message.includes("4 MiB")) return "Preview exceeds 4 MiB";
  if (message.includes("Unsupported HEIC")) return "Unsupported HEIC image";
  return "Preview unavailable";
}

export function validatePhoto(value:ArchiveImageResponse) {
  if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(value.mime) ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(value.data) || value.data.length > 6 * 1024 * 1024) {
    throw new Error("Unsupported or oversized image response.");
  }
}

export function imageDataUrl(value: ArchiveImageResponse): string {
  validatePhoto(value);
  return "data:" + value.mime + ";base64," + value.data;
}
