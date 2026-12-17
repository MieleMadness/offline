import {useEffect, useRef, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {Film, Play, X} from "lucide-react";
import {fileName, formatSize} from "../archive";
import {mediaBlob, VIDEO_LIMIT} from "../media-library";
import "./media.css";

interface VideoProps {token:string|null; path:string; index?:number; bytes?:number}

export function VideoButton(props:VideoProps) {
  const [opened,setOpened]=useState<string>();
  const key=JSON.stringify([props.token,props.path,props.index]);
  const large=(props.bytes??0)>VIDEO_LIMIT;
  const name=fileName(props.path);
  useEffect(()=>{ setOpened(previous=>previous===key ? previous : undefined); },[key]);
  const hint=large ? "Over 64 MiB" : !props.token ? "Connect original ZIP" :
    props.bytes!==undefined ? formatSize(props.bytes) : "Play video";
  return <>
    <button type="button" className="media-video" title={props.path}
      disabled={large || !props.token} onClick={()=>setOpened(key)}
      aria-label={(props.token && !large ? "Play "+name : name)+" · "+hint}>
      {large || !props.token ? <Film size={20} aria-hidden="true"/> : <Play size={20} aria-hidden="true"/>}
      <span><strong>{name}</strong><small>{hint}</small></span>
    </button>
    {opened===key && props.token && <Player key={key} {...props} token={props.token} close={()=>setOpened(undefined)}/>}
  </>;
}

function Player({token,path,index,close}:VideoProps & {token:string;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const video=useRef<HTMLVideoElement>(null);
  const [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  useEffect(()=>{
    const modal=dialog.current!;
    const player=video.current!;
    const previous=document.activeElement;
    modal.showModal();
    player.disableRemotePlayback=true;
    player.disablePictureInPicture=true;
    let url:string | undefined;
    let active=true;
    void invoke<ArrayBuffer>("read_archive_video",{token,member:path,index:index??null}).then(data=>{
      if (!active) return;
      url=URL.createObjectURL(mediaBlob(data,path));
      player.src=url;
      // The user requested playback. Native controls remain available if autoplay is blocked.
      void player.play().catch(()=>{});
    }).catch(cause=>{
      if (active) setError(typeof cause==="string" ? cause : "Cannot open this video. Reconnect the original ZIP and try again.");
    });
    return ()=>{
      active=false;
      player.pause();
      player.removeAttribute("src");
      player.load();
      if (url) URL.revokeObjectURL(url);
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});
    };
  },[token,path,index]);

  return <dialog ref={dialog} className="media-dialog" aria-label={"Video · "+fileName(path)}
    onCancel={e=>{e.preventDefault();close();}} onClick={e=>e.stopPropagation()}>
    <header><strong title={path}>{fileName(path)}</strong>
      <button type="button" aria-label="Close video" onClick={close}><X size={20} aria-hidden="true"/></button>
    </header>
    {!error && !ready && <p role="status">Opening video from the original ZIP…</p>}
    {error && <p role="alert">{error}</p>}
    <video ref={video} controls playsInline controlsList="nodownload noremoteplayback"
      hidden={!!error} aria-label={fileName(path)} onLoadedMetadata={e=>{
        if (!e.currentTarget.videoWidth) { e.currentTarget.pause(); setError("No playable video track was found."); }
        else setReady(true);
      }} onError={()=>setError("Windows couldn’t play this video. The codec may be unsupported or the file damaged.")}/>
    <footer title={path}>{path}</footer>
  </dialog>;
}
