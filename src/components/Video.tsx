import {useEffect, useRef, useState} from "react";
import {convertFileSrc, invoke} from "@tauri-apps/api/core";
import {Film, Play, X} from "lucide-react";
import {fileName, formatSize} from "../archive";
import {mediaBlob, STREAM_LIMIT, VIDEO_LIMIT} from "../media-library";
import "./media.css";

interface VideoProps {token:string|null; path:string; index?:number; bytes?:number; onMotion?:()=>void; matched?:boolean}

export function VideoButton(props:VideoProps) {
  const [opened,setOpened]=useState<string>();
  const key=JSON.stringify([props.token,props.path,props.index]);
  const large=(props.bytes??0)>STREAM_LIMIT;
  const name=fileName(props.path);
  useEffect(()=>{ setOpened(previous=>previous===key ? previous : undefined); },[key]);
  const hint=large ? "Over 4 GiB" : !props.token ? "Connect original ZIP" :
    props.bytes!==undefined ? (props.bytes>VIDEO_LIMIT ? "Stream · " : "")+formatSize(props.bytes) : "Play video";
  return <>
    {props.onMotion ? <button type="button" className="photo-motion" disabled={!props.token}
      title={(props.matched ? "Live Photo · " : "Possible Live Photo · matching video ") + name}
      onClick={()=>{ props.onMotion?.(); setOpened(key); }}>
      <Play size={16} aria-hidden="true"/>{props.matched ? "Play Live Photo" : "Play matching video"}
    </button> : <button type="button" className="media-video" title={props.path}
      disabled={large || !props.token} onClick={()=>setOpened(key)}
      aria-label={(props.token && !large ? "Play "+name : name)+" · "+hint}>
      {large || !props.token ? <Film size={20} aria-hidden="true"/> : <Play size={20} aria-hidden="true"/>}
      <span><strong>{name}</strong><small>{hint}</small></span>
    </button>}
    {opened===key && props.token && <Player key={key} {...props} token={props.token} close={()=>setOpened(undefined)}/>}
  </>;
}

function Player({token,path,index,bytes,close}:VideoProps & {token:string;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const video=useRef<HTMLVideoElement>(null);
  const [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  const [streaming,setStreaming]=useState((bytes??0)>VIDEO_LIMIT);
  const [waiting,setWaiting]=useState(false);
  useEffect(()=>{
    const modal=dialog.current!;
    const player=video.current!;
    const previous=document.activeElement;
    modal.showModal();
    player.disableRemotePlayback=true;
    player.disablePictureInPicture=true;
    let url:string | undefined;
    let stream:string | undefined;
    let active=true;
    const release=(id:string)=>void invoke("close_video_stream",{token,id}).catch(()=>{});
    function unload() {
      player.pause();
      player.removeAttribute("src");
      player.load();
      if (url) { URL.revokeObjectURL(url); url=undefined; }
      if (stream) { release(stream); stream=undefined; }
    }
    function failed() {
      if (!active || !player.hasAttribute("src")) return;
      unload();
      setError("Windows couldn’t play this video. The codec may be unsupported, the file damaged or the ZIP disconnected.");
    }
    function metadata(){
      if (!active) return;
      if (!player.videoWidth) {
        unload();
        setError("No playable video track was found.");
      } else setReady(true);
    }
    player.addEventListener("loadedmetadata",metadata);
    player.addEventListener("error",failed);
    async function open() {
      if (!active) return;
      const args={token,member:path,index:index??null};
      // Posts and messages contain paths without sizes. Ask the verified
      // directory which path to use before requesting any video bytes.
      const id=bytes===undefined || bytes>VIDEO_LIMIT
        ? await invoke<string|null>("open_video_stream",args) : null;
      if (!active) { if (id) release(id); return; }
      if (id) {
        stream=id;
        setStreaming(true);
        player.src=convertFileSrc(id,"offlinevideo");
      } else {
        const data=await invoke<ArrayBuffer>("read_archive_video",args);
        if (!active) return;
        url=URL.createObjectURL(mediaBlob(data,path));
        player.src=url;
      }
      // Native controls remain available if autoplay is blocked.
      void player.play().catch(()=>{});
    }
    void Promise.resolve().then(open).catch(cause=>{
      if (active) setError(typeof cause==="string" ? cause : "Cannot open this video. Reconnect the original ZIP and try again.");
    });
    return ()=>{
      active=false;
      player.removeEventListener("loadedmetadata",metadata);
      player.removeEventListener("error",failed);
      unload();
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});
    };
  },[token,path,index,bytes]);

  return <dialog ref={dialog} className="media-dialog" aria-label={"Video · "+fileName(path)}
    onCancel={e=>{e.preventDefault();close();}} onClick={e=>e.stopPropagation()}>
    <header><strong title={path}>{fileName(path)}</strong>
      <button type="button" aria-label="Close video" onClick={close}><X size={20} aria-hidden="true"/></button>
    </header>
    {!error && !ready && <p role="status">{streaming ? "Preparing video from the ZIP…" : "Opening video from the ZIP…"}</p>}
    {error && <p role="alert">{error}</p>}
    <video ref={video} controls playsInline controlsList="nodownload noremoteplayback"
      onWaiting={()=>setWaiting(true)} onSeeking={()=>setWaiting(true)}
      onSeeked={()=>setWaiting(false)} onPlaying={()=>setWaiting(false)} onCanPlay={()=>setWaiting(false)}
      hidden={!!error} aria-label={fileName(path)}/>
    <footer title={path}><span role="status">{!error && streaming &&
      (ready && waiting ? "Reading from ZIP… " : "Streaming locally · ")}</span>{path}</footer>
  </dialog>;
}
