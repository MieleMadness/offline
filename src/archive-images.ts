import type { ArchiveReport, ArchiveEntry } from "./archive";

export const PREVIEW_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"]);
export interface ArchiveImageResponse { mime: string; data: string }

export function isPreviewImage(path: string): boolean {
  const extension = path.split(".").pop()?.toLocaleLowerCase() ?? "";
  return PREVIEW_EXTENSIONS.has(extension);
}

export function photoEntries(report: ArchiveReport): ArchiveEntry[] {
  return report.entries.filter(entry => isPreviewImage(entry.path) && entry.bytes <= 4 * 1024 * 1024);
}

export function previewFailure(reason: unknown) {
  const message = String(reason);
  if (message.includes("HEIC preview requires")) return "Can’t open HEIC. Check Windows HEIF and HEVC support.";
  if (message.includes("dimension or 25-megapixel")) return "Image dimensions exceed the preview limit";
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
