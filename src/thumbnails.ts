import {validatePhoto, type ArchiveImageResponse} from "./archive-images";

type VerticalBounds=Pick<DOMRect,"top"|"bottom">;
export function thumbnailVisible(card:VerticalBounds,panel:VerticalBounds|undefined,height:number) {
  const top=Math.max(panel?.top??0,0);
  const bottom=Math.min(panel?.bottom??height,height);
  return top<bottom && card.bottom>top && card.top<bottom;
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

export async function drawThumbnail(response:ArchiveImageResponse,canvas:HTMLCanvasElement,active:()=>boolean) {
  // Use the same allowed file types and byte bounds as the full-size viewer.
  validatePhoto(response);
  const raw=atob(response.data);
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<bytes.length;i++) bytes[i]=raw.charCodeAt(i);
  const bitmap=await createImageBitmap(new Blob([bytes],{type:response.mime}));
  try {
    if (!active()) return;
    const {width,height}=thumbnailDimensions(bitmap.width,bitmap.height);
    canvas.width=width;
    canvas.height=height;
    const context=canvas.getContext("2d");
    if(!context) throw new Error("Could not draw this photo.");
    context.imageSmoothingQuality="high";
    context.drawImage(bitmap,0,0,width,height);
  } finally {
    bitmap.close();
  }
}
