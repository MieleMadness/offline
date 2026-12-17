import {isPreviewImage} from "./archive-images";
import type {ImportedArchive} from "./social-model";

export type Target = {kind:"post" | "savedPost" | "chat" | "savedChat" | "photo"; key:string; label:string};
export type Favorite = Target & {collection:string};
export type Favorites = {sourceSha256:string; items:Favorite[]};

export function sameTarget(a:Target,b:Target) { return a.kind === b.kind && a.key === b.key; }
export function toggleFavorite(items:Favorite[], target:Target):Favorite[] {
  if (items.some(item=>sameTarget(item,target))) return items.filter(item=>!sameTarget(item,target));
  return [{...target,collection:""},...items];
}
export function validateFavorites(value:unknown, archive:ImportedArchive):asserts value is Favorites {
  const invalid = () => new Error("This collection contains an invalid or unrelated favorite.");
  if (!value || typeof value !== "object") throw invalid();
  const {sourceSha256,items} = value as Favorites;
  if (!sourceSha256 || sourceSha256 !== archive.sourceSha256 || !Array.isArray(items) ||
    items.length > 500 || Object.keys(value).length !== 2) throw invalid();
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object" || Object.keys(item).length !== 4) throw invalid();
    const {kind,key,label,collection} = item;
    if (typeof key !== "string" || !key || key.length > 4096 || /[\x00-\x1f]/.test(key) ||
        typeof label !== "string" || !label.trim() || label.length > 150 ||
        typeof collection !== "string" || collection.length > 60 || collection !== collection.trim() ||
        /[\x00-\x1f]/.test(collection) || seen.has(kind+"|"+key)) throw invalid();
    seen.add(kind+"|"+key);
    switch(kind) {
      case "post":
        if (!/^(0|[1-9]\d{0,4})$/.test(key) || !archive.social.posts[Number(key)]) throw invalid();
        break;
      case "savedPost": {
        const [batch,row] = key.split("/").map(Number);
        if (!/^(0|[1-9]\d{0,3})\/(0|[1-9]\d{0,2})$/.test(key) || batch! >= 4096 || row! >= 500) throw invalid();
        break;
      }
      case "chat":
        if (!archive.social.conversations.some(chat=>chat.id === key)) throw invalid();
        break;
      case "savedChat": break;
      case "photo":
        if (!isPreviewImage(key) || /[:\\?#]/.test(key) || key.split("/").some(p=>!p || p==="." || p==="..")) throw invalid();
        break;
      default: throw invalid();
    }
  }
}
