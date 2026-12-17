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
  return <PhotoFrame key={JSON.stringify([props.sourceToken, props.member, props.zipIndex])} {...props}/>;
}

function PhotoFrame({ sourceToken, member, caption, compact = false, fullSize = false, zipIndex, onSettled }: PhotoProps) {
  const node = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<"waiting" | "loading" | "ready" | "failed">("waiting");

  useEffect(() => {
    setUrl("");
    setStatus("waiting");
    if (!sourceToken) return;
    let active = true;
    const target = node.current;
    if (!target) return;
    const fetchImage = async () => {
      if (!active) return;
      setStatus("loading");
      try {
        const response = await invoke<ArchiveImageResponse>("read_archive_image", { token: sourceToken, member, index: zipIndex ?? null });
        if (active) { setUrl(imageDataUrl(response)); setStatus("ready"); }
      } catch {
        if (active) setStatus("failed");
      }
    };
    if (typeof IntersectionObserver === "undefined") {
      void fetchImage();
      return () => { active = false; };
    }
    const observer = new IntersectionObserver(records => {
      if (!records.some(record => record.isIntersecting)) return;
      observer.disconnect();
      void fetchImage();
    }, { rootMargin: "160px" });
    observer.observe(target);
    return () => { active = false; observer.disconnect(); };
  }, [sourceToken, member, zipIndex]);

  useEffect(() => {
    if (status === "failed") onSettled?.();
  }, [status, onSettled]);

  return <div ref={node} className={"soc-photo-frame " + (compact ? "soc-photo-compact " : "") + (fullSize ? "soc-photo-full" : "")}>
    {status === "ready" && url
      ? <img src={url} alt={caption ?? "Archived photo: " + fileName(member)}
          loading="lazy" decoding="async" onLoad={onSettled} onError={() => { setUrl(""); setStatus("failed"); }}/>
      : <div className="soc-photo-empty" role="status">
          {status === "failed" ? <ImageOff size={24} aria-hidden="true"/> : <ImageIcon size={24} aria-hidden="true"/>}
          <span>{!sourceToken ? "Connect original ZIP to view" : status === "failed" ? "Preview unavailable" :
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
