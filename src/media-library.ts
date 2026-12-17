import {isPreviewImage,previewLimit} from "./archive-images";
import type {ArchiveEntry} from "./archive";

export const VIDEO_LIMIT = 64 * 1024 * 1024;
export const STREAM_LIMIT = 4 * 1024 * 1024 * 1024;
export const videoPath = (name:string) => /\.(mp4|m4v|mov|webm|3gpp?)$/i.test(name);
export type Album = {title:string; source:string; items:ArchiveEntry[]; unavailable:number};
export type MediaLibrary = {videos:ArchiveEntry[]; albums:Album[]; limited:boolean; skippedDocuments:number};

export function mediaBlob(bytes:unknown, path:string) {
  if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > VIDEO_LIMIT || !videoPath(path))
    throw new Error("Offline couldn’t read a supported video from this ZIP.");
  return new Blob([bytes],{type:/\.webm$/i.test(path) ? "video/webm" : "video/mp4"});
}

function safePath(value:unknown): value is string {
  return typeof value==="string" && value.length<=4096 && !/[\\:\x00-\x1f\x7f-\x9f]/.test(value)
    && value.split("/").every(segment=>segment && segment!=="." && segment!=="..");
}

const count = (n:number)=>Number.isSafeInteger(n) && n>=0;
function validEntry(row:ArchiveEntry) {
  return !!row && safePath(row.path) && count(row.bytes) && typeof row.kind==="string" &&
    row.zipIndex!==undefined && count(row.zipIndex) && row.zipIndex<250_000 &&
    (row.section==="photos" ? isPreviewImage(row.path) && row.bytes<=previewLimit(row.path) :
      row.section==="videos" && videoPath(row.path));
}
export function validateLibrary(value:MediaLibrary) {
  let links=0;
  if (!value || !Array.isArray(value.videos) || value.videos.length>20_000 ||
      !value.videos.every(row=>validEntry(row) && row.section==="videos") ||
      !Array.isArray(value.albums) || value.albums.length>512 ||
      typeof value.limited!=="boolean" || !count(value.skippedDocuments) ||
      value.albums.some(album=>!album || !safePath(album.source) || typeof album.title!=="string" ||
        !album.title.trim() || album.title.length>360 || !count(album.unavailable) || !Array.isArray(album.items) ||
        (links+=album.items.length)>20_000 || !album.items.every(validEntry))) {
    throw new Error("The connected ZIP returned an invalid media list.");
  }
  return value;
}

export function filterAlbums(albums:Album[],query:string) {
  const term=query.trim().toLocaleLowerCase();
  return term ? albums.filter(album=>album.title.toLocaleLowerCase().includes(term) ||
    album.items.some(item=>item.path.toLocaleLowerCase().includes(term))) : albums;
}
