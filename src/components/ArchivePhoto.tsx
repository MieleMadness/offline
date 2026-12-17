import {drawThumbnail, scheduleThumbnail} from "../thumbnails";
import {VideoButton} from "./Video";
import {videoPath} from "../media-library";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Image as ImageIcon, ImageOff } from "lucide-react";
import { imageDataUrl, type ArchiveImageResponse } from "../archive-images";
import { fileName } from "../archive";

/** The active Library owns the verified ZIP token. Source paths and decoded images never persist. */
interface PhotoProps {
  sourceToken: string | null; member: string; caption?: string; compact?: boolean; fullSize?: boolean;
  zipIndex?: number; onSettled?: () => void;
}

export function ArchivePhoto(props: PhotoProps) {
  // Never paint the preceding source's decoded pixels while effects are switching.
  return <PhotoFrame key={JSON.stringify([props.sourceToken, props.member, props.zipIndex, props.fullSize])} {...props}/>;
}

function PhotoFrame({ sourceToken, member, caption, compact = false, fullSize = false, zipIndex, onSettled }: PhotoProps) {
  const label=caption ?? "Archived photo: "+fileName(member);
  const canvas=useRef<HTMLCanvasElement>(null);
  const node = useRef<HTMLDivElement>(null);
  const [failure,setFailure]=useState("Preview unavailable");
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

    // Each trip through the viewport has its own lifetime. A late ZIP read
    // from the previous visit must never draw over a newly mounted card.
    function start() {
      let active=true;
      const fetchImage=async()=>{
        if (!active) return;
        setStatus("loading");
        try {
          const response=await invoke<ArchiveImageResponse>("read_archive_image", {
            token, member, index:zipIndex??null,
          });
          if (!active) return;
          if (surface) await drawThumbnail(response,surface,()=>active);
          else setUrl(imageDataUrl(response));
          if (active) setStatus("ready");
        } catch (reason) {
          if (active) {
            if (String(reason).includes("25-megapixel safety limit")) setFailure("Photo exceeds 25 megapixels");
            setStatus("failed");
          }
        }
      };
      const cancel=surface ? scheduleThumbnail(fetchImage) : undefined;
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
      if (records.at(-1)?.isIntersecting) {
        stop??=start();
      } else if (stop) {
        stop();
        stop=undefined;
        setStatus("waiting");
      }
    },{rootMargin:"320px"});
    observer.observe(target);
    return ()=>{
      disposed=true;
      observer.disconnect();
      stop?.();
    };
  }, [sourceToken, member, zipIndex]);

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
