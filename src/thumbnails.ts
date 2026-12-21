import {validatePhoto, type ArchiveImageResponse} from "./archive-images";

type VerticalBounds=Pick<DOMRect,"top"|"bottom">;
export function thumbnailVisible(card:VerticalBounds,panel:VerticalBounds|undefined,height:number) {
  const top=Math.max(panel?.top??0,0);
  const bottom=Math.min(panel?.bottom??height,height);
  return top<bottom && card.bottom>top && card.top<bottom;
}

// The gallery mounts at most 24 tiles. Give the next row time for two
// batches of reads and reuse finished pixels on a fast direction change.
// A page or profile change always clears them immediately.
export function observeThumbnail(target:Element, panel:Element|null, galleryTile:boolean,
  canvas:HTMLCanvasElement, start:(squarePixels?:number)=>()=>void, onExit:()=>void) {
  const gallery=galleryTile && !!panel;
  const rootMargin=panel ? (gallery ? "320px 0px" : "160px 0px") : "320px";
  let stop:(()=>void)|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let disposed=false;
  function release(){
    timer=undefined;
    stop?.();
    stop=undefined;
    onExit();
  }
  const observer=new IntersectionObserver(records=>{
    if (disposed) return;
    const record=records.at(-1);
    if (!record) return;
    if (record.isIntersecting) {
      clearTimeout(timer);
      timer=undefined;
      // Read dimensions from the observer to avoid a fresh layout.
      const {width,height}=record.boundingClientRect;
      const pixels=galleryTile && Math.abs(width-height)<1 ? width*window.devicePixelRatio : undefined;
      stop??=start(pixels);
    } else if (stop && timer===undefined) {
      // Never delay cancellation of queued, failed or in-flight work.
      if (gallery && !canvas.hidden && canvas.width>0 && canvas.height>0) timer=setTimeout(release,400);
      else release();
    }
  },{root:panel,rootMargin});
  observer.observe(target);
  return ()=>{
    disposed=true;
    clearTimeout(timer);
    observer.disconnect();
    stop?.();
  };
}

const EDGE=512;
export function thumbnailDimensions(width:number,height:number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1 ||
      width*height>25_000_000) throw new Error("Unsupported photo dimensions.");
  const ratio=Math.min(1,EDGE/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*ratio)),height:Math.max(1,Math.round(height*ratio))};
}

// Hold a slot from the initial ZIP request until the decoded bitmap is closed.
// Unmounted cards can leave the queue immediately without reading their file.
export function thumbnailQueue() {
  const pending=new Map<()=>Promise<void>,()=>boolean>();
  let active=0;
  function pump() {
    while(active<2 && pending.size) {
      let task=pending.keys().next().value!;
      for (const [candidate,visible] of pending) {
        if (visible()) { task=candidate; break; }
      }
      pending.delete(task);
      active++;
      void task().finally(()=>{active--;pump();});
    }
  }
  return (task:()=>Promise<void>,visible:()=>boolean=()=>true)=>{
    pending.set(task,visible);
    pump();
    return ()=>{pending.delete(task);};
  };
}
export const scheduleThumbnail=thumbnailQueue();

// Match the gallery's centered object-fit: cover without storing the clipped
// sides. Keep headroom for small changes in card width and respect HiDPI.
export function thumbnailCrop(width:number,height:number,pixels:number) {
  const size=thumbnailDimensions(width,height);
  const side=Math.min(width,height);
  const edge=Math.min(size.width,size.height,Math.max(256,Math.ceil(pixels)));
  return {x:(width-side)/2,y:(height-side)/2,side,edge};
}

export async function drawThumbnail(response:ArchiveImageResponse,canvas:HTMLCanvasElement,
  active:()=>boolean,squarePixels?:number) {
  validatePhoto(response);
  if(!active()) return;
  const raw=atob(response.data);
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<bytes.length;i++) bytes[i]=raw.charCodeAt(i);
  const bitmap=await createImageBitmap(new Blob([bytes],{type:response.mime}));
  try {
    if (!active()) return;
    const crop=squarePixels && Number.isFinite(squarePixels) && squarePixels>0
      ? thumbnailCrop(bitmap.width,bitmap.height,squarePixels) : undefined;
    const size=crop ? {width:crop.edge,height:crop.edge} : thumbnailDimensions(bitmap.width,bitmap.height);
    canvas.width=size.width;
    canvas.height=size.height;
    // Prefer CPU backing for single-draw square tiles. WebView2 otherwise
    // retains many GPU surfaces even after the corresponding canvases close.
    const context=crop ? canvas.getContext("2d",{willReadFrequently:true}) : canvas.getContext("2d");
    if(!context) throw new Error("Could not draw this photo.");
    context.imageSmoothingQuality="high";
    if(crop) context.drawImage(bitmap,crop.x,crop.y,crop.side,crop.side,0,0,crop.edge,crop.edge);
    else context.drawImage(bitmap,0,0,size.width,size.height);
  } finally {
    bitmap.close();
  }
}
