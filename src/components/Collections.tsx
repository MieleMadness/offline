import {useContext, useState} from "react";
import {ChevronRight, X} from "lucide-react";
import type {Favorite} from "../favorites";
import type {Visit} from "../recent";
import {FavoriteButton, FavoriteContext} from "./Favorites";
import PhotoViewer from "./PhotoViewer";

export function Collections({source,open}:{source:string|null; open:(view:Visit["view"], saved:boolean, visit:Visit)=>void}) {
  const library = useContext(FavoriteContext);
  const [filter,setFilter] = useState("");
  const [photo,setPhoto] = useState<string>();
  const [editing,setEditing] = useState<Favorite>();
  if (!library) return null;
  const {archive,busy,save} = library;
  const items = archive.favorites?.items ?? [];
  if (!items.length) return <p>Use the bookmark in a post, chat or photo to add it to your private favorites.</p>;
  const groups = [...new Set(items.map(item=>item.collection).filter(Boolean))].sort();
  const selected = groups.includes(filter) ? filter : "";
  const shown = items.filter(item=>!selected || item.collection === selected);
  const photos = shown.filter(item=>item.kind==="photo");
  const index = photos.findIndex(item=>item.key===photo);
  function go({kind,key,label}:Favorite) {
    if (kind === "photo") return setPhoto(key);
    if (kind === "chat" || kind === "savedChat") {
      return open("messages",kind==="savedChat",{view:"messages",query:"",title:label,id:key});
    }
    const [batch,row] = key.split("/").map(Number);
    const filters = {year:"all",query:"",mediaOnly:false};
    open("feed",kind==="savedPost",{view:"feed",...filters,...(kind==="post" ?
      {previewIndex:Number(key)} : {saved:{batch:batch!,row:row!,oldest:false,...filters}})});
  }
  return <details className="dash-collections">
    <summary>Favorites and collections ({items.length})</summary>
    <p>Private to this encrypted profile. Replacing the archive also replaces its favorites.</p>
    {!source && photos.length>0 && <p>Connect the original ZIP in Photos &amp; videos to open your saved photos.</p>}
    <label>Collection <select value={selected} onChange={e=>{setFilter(e.target.value);setEditing(undefined);}}>
      <option value="">All favorites</option>
      {groups.map(name=><option key={name}>{name}</option>)}
    </select></label>
    {shown.map(item=><div className="favorite-row" key={item.kind+"/"+item.key}>
      <button className="dash-link" type="button" disabled={item.kind==="photo" && !source} onClick={()=>go(item)}>
        <ChevronRight size={16} aria-hidden="true"/>
        <span>{item.kind==="photo" ? "Photo" : item.kind==="chat" || item.kind==="savedChat" ? "Chat" : "Post"} · {item.label}</span>
      </button>
      {editing === item ? <form onSubmit={e=>{
        e.preventDefault();
        const collection = String(new FormData(e.currentTarget).get("collection")??"").trim();
        void save(items.map(i=>i===item ? {...i,collection} : i));
      }}>
        <input aria-label="Collection name" name="collection" autoFocus maxLength={60} list="favorite-names"
          defaultValue={item.collection} placeholder="Blank for no collection"/>
        <button className="dash-link" type="submit" disabled={busy}>Save</button>
        <button type="button" className="favorite-button" aria-label="Cancel" onClick={()=>setEditing(undefined)}><X size={16}/></button>
      </form> : <button type="button" className="dash-link" onClick={()=>setEditing(item)}>{item.collection || "Organize"}</button>}
      <FavoriteButton target={item}/>
    </div>)}
    <datalist id="favorite-names">{groups.map(name=><option key={name} value={name}/>)}</datalist>
    {index>=0 && source && photo && <PhotoViewer entry={{path:photo,kind:"image",section:"photos",bytes:archive.report.entries.find(entry=>entry.path===photo)?.bytes ?? 0}}
      index={index} total={photos.length} loading={false} sourceToken={source} onClose={()=>setPhoto(undefined)}
      onNavigate={delta=>setPhoto(photos[index+delta]?.key)}/>}
  </details>;
}
