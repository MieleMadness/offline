import {drawThumbnail, scheduleThumbnail, thumbnailVisible} from "../thumbnails";
import {VideoButton} from "./Video";
import {videoPath} from "../media-library";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Image as ImageIcon, ImageOff } from "lucide-react";
import { imageDataUrl, motionFor, previewFailure, type ArchiveImageResponse } from "../archive-images";
import { fileName } from "../archive";

/** The active Library owns the verified ZIP token. Source paths and decoded images never persist. */
interface PhotoProps {
  sourceToken: string | null; member: string; caption?: string; compact?: boolean; fullSize?: boolean; galleryTile?: boolean;
  onMotion?: () => void; zipIndex?: number; onSettled?: () => void;
}

export function ArchivePhoto(props: PhotoProps) {
  // Never paint the preceding source's decoded pixels while effects are switching.
  return <PhotoFrame key={JSON.stringify([props.sourceToken, props.member, props.zipIndex, props.fullSize, props.galleryTile])} {...props}/>;
}

function PhotoFrame({ sourceToken, member, caption, compact = false, fullSize = false, galleryTile = false, zipIndex, onSettled, onMotion }: PhotoProps) {
  const label=caption ?? "Archived photo: "+fileName(member);
  const canvas=useRef<HTMLCanvasElement>(null);
  const node = useRef<HTMLDivElement>(null);
  const [failure,setFailure]=useState("Preview unavailable");
  const [hdr,setHdr]=useState(false);
  const [motion,setMotion]=useState<{path:string;matched:boolean}>();
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<"waiting" | "loading" | "ready" | "failed">("waiting");

  useEffect(() => {
    setUrl("");
    setStatus("waiting");
    if (!sourceToken) return;
    const target=node.current;
    const surface=canvas.current;
    if (!target) return;
    const token=sourceToken;
    // A window margin is clipped by the inner scrolling panel. Anchor the
    // gallery margin to that panel so the next row can decode before entry.
    const panel=target.closest(".soc-photo-grid")?.closest(".soc-scroll") ?? null;

    // Each trip through the viewport has its own lifetime. A late ZIP read
    // from the previous visit must never draw over a newly mounted card.
    function start(squarePixels?:number) {
      let active=true;
      const fetchImage=async()=>{
        if (!active) return;
        setStatus("loading");
        try {
          const response=await invoke<ArchiveImageResponse>("read_archive_image", {
            token, member, index:zipIndex??null, thumbnail:!!surface,
          });
          if (!active) return;
          if (surface) await drawThumbnail(response,surface,()=>active,squarePixels);
          else setUrl(imageDataUrl(response));
          if (active) {
            const path=motionFor(member,response.motion,response.assetMatch);
            setHdr(response.hdr===true);
            setMotion(path ? {path,matched:response.assetMatch===true} : undefined);
            setStatus("ready");
          }
        } catch (reason) {
          if (active) {
            setFailure(previewFailure(reason));
            setStatus("failed");
          }
        }
      };
      const cancel=surface ? scheduleThumbnail(fetchImage,()=>{
        const rect=node.current?.getBoundingClientRect();
        return !!rect && thumbnailVisible(rect,panel?.getBoundingClientRect(),window.innerHeight);
      }) : undefined;
      if (!surface) void fetchImage();
      return ()=>{
        active=false;
        cancel?.();
        if (surface) { surface.width=0; surface.height=0; }
      };
    }
    if (!surface || typeof IntersectionObserver==="undefined") return start();

    let stop:(()=>void)|undefined;
    let disposed=false;
    const observer=new IntersectionObserver(records=>{
      if (disposed) return;
      const record=records.at(-1);
      if (record?.isIntersecting) {
        // Use the observer snapshot so decoding never forces another layout.
        const {width,height}=record.boundingClientRect;
        const pixels=galleryTile && Math.abs(width-height)<1 ? width*window.devicePixelRatio : undefined;
        stop??=start(pixels);
      } else if (stop) {
        stop();
        stop=undefined;
        setStatus("waiting");
      }
    },{root:panel,rootMargin:panel?"160px 0px":"320px"});
    observer.observe(target);
    return ()=>{
      disposed=true;
      observer.disconnect();
      stop?.();
    };
  }, [sourceToken, member, zipIndex, galleryTile]);

  useEffect(() => {
    if (status === "failed") onSettled?.();
  }, [status, onSettled]);

  return <div ref={node} className={"soc-photo-frame " + (compact ? "soc-photo-compact " : "") + (fullSize ? "soc-photo-full" : "")}>
    {!fullSize && sourceToken && <canvas ref={canvas} width={0} height={0} hidden={status!=="ready"}
      role={label ? "img" : "presentation"} aria-label={label || undefined}/>}
    {status === "ready" && url
      ? <img src={url} alt={label}
          loading="lazy" decoding="async" onLoad={onSettled} onError={() => { setUrl(""); setStatus("failed"); }}/>
      : status!=="ready" && <div className="soc-photo-empty" role="status">
          {status === "failed" ? <ImageOff size={24} aria-hidden="true"/> : <ImageIcon size={24} aria-hidden="true"/>}
          <span>{!sourceToken ? "Connect original ZIP to view" : status === "failed" ? failure :
            status === "loading" ? "Opening photo…" : "Photo from archive"}</span>
        </div>}
    {status==="ready" && motion && (fullSize && onMotion
      ? <VideoButton path={motion.path} matched={motion.matched} token={sourceToken} onMotion={onMotion}/>
      : !compact && <span className="photo-motion" title={motion.matched ? "Matched by Apple asset identifier" : "Matching MOV in this folder"}>
          {motion.matched ? "Live Photo" : "Possible Live Photo"}</span>)}
    {fullSize && hdr && status==="ready" &&
      <span className="photo-range" title="Windows converts this preview to standard dynamic range. The original stays in the ZIP.">
        HDR source · SDR preview
      </span>}
    {!compact && <span className="soc-photo-caption" title={member}>{fileName(member)}</span>}
  </div>;
}

export function MediaStrip({ sourceToken, paths, count, compact = false }: {
  sourceToken: string | null; paths: readonly string[] | undefined; count: number; compact?: boolean;
}) {
  if (!paths?.length) return null;
  const items = paths.slice(0, compact ? 2 : 4);
  return <div className={"soc-inline-photos " + (compact ? "soc-inline-photos-compact" : "")}
    aria-label={items.length + " archived media references"}>
    {items.map(path => videoPath(path) ? <VideoButton key={path} token={sourceToken} path={path}/> :
      <ArchivePhoto key={path} sourceToken={sourceToken} member={path} compact={compact}/>)}
    {count > items.length && <p className="soc-photo-unavailable">
      {count - items.length} additional media reference{count - items.length === 1 ? "" : "s"} not previewed
    </p>}
  </div>;
}
