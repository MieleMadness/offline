import {useContext, useEffect, useMemo, useRef, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {ArrowLeft, ChevronLeft, ChevronRight, Film, Images} from "lucide-react";
import {fileName, formatNumber, type ArchiveEntry} from "../archive";
import {filterAlbums, validateLibrary, type Album, type MediaLibrary} from "../media-library";
import {galleryPage, GALLERY_PAGE_SIZE, photoNeighbor} from "../gallery";
import {RecentContext, useVisit} from "../recent";
import {ArchivePhoto} from "./ArchivePhoto";
import {VideoButton} from "./Video";
import PhotoViewer from "./PhotoViewer";

type Props = {token:string; mode:"videos"|"albums"; query:string};

export default function MediaBrowser(props:Props) {
  const [data,setData]=useState<MediaLibrary>();
  const [error,setError]=useState("");
  const [attempt,setAttempt]=useState(0);
  const {token,mode,query}=props;
  useEffect(()=>{
    let active=true;
    void invoke<MediaLibrary>("discover_media_library",{token}).then(validateLibrary).then(value=>{
      if (active) setData(value);
    }).catch(reason=>{
      if (active) setError(typeof reason==="string" ? reason : "Couldn’t read media from the connected ZIP.");
    });
    return ()=>{active=false;};
  },[token,attempt]);
  if (error) return <div className="soc-photo-index-error" role="alert">
    <p>{error}</p><button type="button" onClick={()=>{setError("");setAttempt(n=>n+1);}}>Try again</button>
  </div>;
  if (!data) return <p role="status">Finding videos and albums in the connected ZIP…</p>;
  return <>
    {data.limited && <p role="status">This ZIP reached the media scan limits. Some videos or albums may be missing.</p>}
    {mode==="albums" && data.skippedDocuments>0 && <p role="status">
      Couldn’t recognize {formatNumber(data.skippedDocuments)} album {data.skippedDocuments===1?"file":"files"}.
    </p>}
    <Results {...props} data={data} key={mode+":"+query.trim().toLocaleLowerCase()}/>
  </>;
}

function Results({token,mode,query,data}:Props & {data:MediaLibrary}) {
  const {initial}=useContext(RecentContext);
  const start=initial?.view==="photos" && initial.mode===mode && initial.query===query ? initial : undefined;
  const [album,setAlbum]=useState(()=>mode==="albums" && start?.albumIndex!==undefined ? data.albums[start.albumIndex] : undefined);
  const [position,setPosition]=useState(start?.page??0);
  const [viewer,setViewer]=useState<number>();
  const back=useRef<HTMLButtonElement>(null);
  const grid=useRef<HTMLDivElement>(null);
  const returnTo=useRef<number | undefined>(undefined);
  const term=query.trim().toLocaleLowerCase();
  const list=useMemo(()=>filterAlbums(data.albums,term),[data,term]);
  const videos=useMemo(()=>data.videos.filter(v=>v.path.toLocaleLowerCase().includes(term)),[data,term]);
  const entries=album?.items??videos;
  const photos=useMemo(()=>entries.filter(item=>item.section==="photos"),[entries]);
  const selected=viewer===undefined ? undefined : photos[viewer];
  const overview=mode==="albums" && !album;
  const page=galleryPage<Album|ArchiveEntry>(overview ? list : entries,position);
  useVisit(page.total || album ? {view:"photos",mode,page:page.page,query,
    ...(album ? {albumIndex:data.albums.indexOf(album)} : {})} : undefined);
  useEffect(()=>{
    if (album) back.current?.focus();
    else if (returnTo.current!==undefined) {
      grid.current?.querySelectorAll<HTMLButtonElement>(".media-album")[returnTo.current % GALLERY_PAGE_SIZE]?.focus();
      returnTo.current=undefined;
    }
  },[album]);

  function jump(n:number) {
    setPosition(n);
    grid.current?.scrollIntoView({block:"start"});
  }
  const title=album ? "item" : overview ? "album" : "video";
  return <>
    <div className="media-summary">
      {album && <button ref={back} type="button" onClick={()=>{
        const idx=Math.max(0,list.indexOf(album));
        returnTo.current=idx;
        setPosition(Math.floor(idx/GALLERY_PAGE_SIZE));
        setAlbum(undefined);
      }}><ArrowLeft size={16} aria-hidden="true"/> Albums</button>}
      {album && <h2>{album.title}</h2>}
      <span role="status">{formatNumber(page.total)} {title}{page.total===1?"":"s"}
        {album && album.unavailable>0 && " · "+formatNumber(album.unavailable)+" unavailable"}</span>
    </div>
    {album && <p className="media-note">{album.source}</p>}
    {page.total===0 && <p className="media-note">{album ? "These files are missing, unsupported or too large to preview." :
      term ? "No matches. Try another search or clear the search field." :
      overview ? "No named albums found. You can still browse folders in Photos." : "No supported video files found."}</p>}
    <div ref={grid} className={album && photos.length ? "media-grid media-mixed" : "media-grid"}>
      {page.items.map(row=>{
        if ("items" in row) {
          const cover=row.items.find(item=>item.section==="photos");
          return <button type="button" className="media-album" key={data.albums.indexOf(row)}
            onClick={()=>{setAlbum(row);setPosition(0);}}>
            {cover ? <ArchivePhoto sourceToken={token} member={cover.path} zipIndex={cover.zipIndex} caption="" compact/> :
              <span className="media-cover">{row.items.length ? <Film aria-hidden="true"/> : <Images aria-hidden="true"/>}</span>}
            <strong>{row.title}</strong>
            <span>{formatNumber(row.items.length)} {row.items.length===1?"item":"items"}
              {row.unavailable>0 && " · "+formatNumber(row.unavailable)+" unavailable"}</span>
            <small title={row.source}>{row.source}</small>
          </button>;
        }
        return row.section==="photos" ? <button key={row.zipIndex} type="button" className="soc-photo-open"
          aria-label={"View "+fileName(row.path)} onClick={()=>setViewer(photos.indexOf(row))}>
          <ArchivePhoto sourceToken={token} member={row.path} zipIndex={row.zipIndex} caption={fileName(row.path)}/>
        </button> : <div className="media-clip" key={row.zipIndex}>
          <VideoButton token={token} path={row.path} index={row.zipIndex} bytes={row.bytes}/>
          <small title={row.path}>{row.path.split("/").slice(0,-1).join("/") || "Top level"}</small>
        </div>;
      })}
    </div>
    {page.totalPages>1 && <div className="soc-photo-pager" role="group" aria-label="Media pages">
      <button type="button" disabled={!page.page} onClick={()=>jump(page.page-1)}>
        <ChevronLeft size={18} aria-hidden="true"/> Previous
      </button>
      <span role="status">Page {formatNumber(page.page+1)} of {formatNumber(page.totalPages)}</span>
      <button type="button" disabled={page.page+1>=page.totalPages} onClick={()=>jump(page.page+1)}>
        Next <ChevronRight size={18} aria-hidden="true"/>
      </button>
    </div>}
    {viewer!==undefined && selected && <PhotoViewer entry={selected} index={viewer} total={photos.length}
      loading={false} sourceToken={token} onClose={()=>{
        setPosition(Math.floor(entries.indexOf(selected)/GALLERY_PAGE_SIZE)); setViewer(undefined);
      }} onNavigate={delta=>{const next=photoNeighbor(viewer,delta,photos.length); if(next>=0) setViewer(next);}}/>}
    <p className="media-note">{overview ?
      "Named albums come from JSON or HTML album files in the original ZIP. Search by album name or filename." :
      "MP4, M4V, MOV, WebM and 3GP/3GPP up to 4 GiB, depending on Windows codecs. Videos over 64 MiB stream from the ZIP. Seeking in compressed clips can take longer."}</p>
  </>;
}
