import {createContext, useContext, type ReactNode} from "react";
import {Bookmark} from "lucide-react";
import {sameTarget, toggleFavorite, type Target, type Favorite} from "../favorites";
import type {ImportedArchive, FeedPost} from "../social-model";
import {dateLabel} from "../social-model";

interface Library {
  archive:ImportedArchive;
  busy:boolean;
  save:(items:Favorite[])=>Promise<void>;
}
export const FavoriteContext = createContext<Library|null>(null);
export function FavoriteProvider({value,children}:{value:Library|null; children:ReactNode}) {
  return <FavoriteContext.Provider value={value}>{children}</FavoriteContext.Provider>;
}

export function FavoriteButton({target}:{target:Target}) {
  const library = useContext(FavoriteContext);
  if (!library || !target.key) return null;
  const items = library.archive.favorites?.items ?? [];
  const selected = items.some(item=>sameTarget(item,target));
  return <button type="button" className="favorite-button" disabled={library.busy} aria-pressed={selected}
    title={selected ? "Remove from favorites" : "Add to favorites"}
    aria-label={(selected ? "Remove from favorites, " : "Add to favorites, ")+target.label}
    onClick={()=>void library.save(toggleFavorite(items,{...target,label:target.label.slice(0,150)}))}>
    <Bookmark aria-hidden="true" size={18} fill={selected ? "currentColor" : "none"}/>
  </button>;
}

export function FavoritePost({post,position}:{post:FeedPost; position?:string}) {
  const library = useContext(FavoriteContext);
  if (!library) return null;
  const key = position ?? String(library.archive.social.posts.indexOf(post));
  if (key === "-1") return null;
  return <FavoriteButton target={{kind:position ? "savedPost":"post",key,
    label:dateLabel(post.timestamp)+" · "+(post.text.trim().slice(0,75) || "Post with media")}}/>;
}
