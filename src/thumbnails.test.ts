import {afterEach, expect, it, vi} from "vitest";
import {drawThumbnail,observeThumbnail,thumbnailCrop,thumbnailDimensions,thumbnailQueue,thumbnailVisible} from "./thumbnails";

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

it("keeps thumbnail aspect ratio within a 512 pixel edge and never upscales",()=>{
  expect(thumbnailDimensions(1920,1280)).toEqual({width:512,height:341});
  expect(thumbnailDimensions(1,5000)).toEqual({width:1,height:512});
  expect(thumbnailDimensions(42,80)).toEqual({width:42,height:80});
  expect(thumbnailDimensions(5000,5000)).toEqual({width:512,height:512});
  for(const width of [0,NaN,1.5,5001]) expect(()=>thumbnailDimensions(width,5000)).toThrow();
});

it("admits two reads, discards cancelled cards and frees a slot when a read ends", async()=>{
  const queue=thumbnailQueue();
  const order:number[]=[];
  const gate:Array<()=>void>=[];
  const add=(n:number)=>queue(async()=>{
    order.push(n);
    await new Promise<void>(resolve=>gate.push(resolve));
  });
  add(1);add(2);
  const cancel=add(3);
  add(4);
  cancel();
  expect(order).toEqual([1,2]);
  gate[0]!();
  await vi.waitFor(()=>expect(order).toEqual([1,2,4]));
  gate[1]!();gate[2]!();
});

it("closes temporary bitmaps on draw, stale profile and unavailable canvas",async()=>{
  const close=vi.fn(),drawImage=vi.fn();
  const create=vi.fn(async()=>({width:900,height:1800,close}));
  vi.stubGlobal("createImageBitmap",create);
  const canvas={getContext:()=>({drawImage})} as unknown as HTMLCanvasElement;
  const response={mime:"image/jpeg",data:"YWJj"};
  await drawThumbnail(response,canvas,()=>true);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(),0,0,256,512);
  await drawThumbnail(response,canvas,vi.fn().mockReturnValueOnce(true).mockReturnValue(false),220);
  await expect(drawThumbnail(response,{getContext:()=>null} as unknown as HTMLCanvasElement,()=>true)).rejects.toThrow();
  expect(drawImage).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(3);
  await expect(drawThumbnail({...response,mime:"text/html"},canvas,()=>true)).rejects.toThrow();
  expect(create).toHaveBeenCalledTimes(3);
});

it("prefers visible cards over queued preloads and rechecks after scrolling",async()=>{
  const queue=thumbnailQueue(),order:string[]=[];
  let release!:()=>void;
  const busy=new Promise<void>(resolve=>{release=resolve});
  queue(()=>busy); queue(()=>busy);
  let visible=false;
  queue(async()=>{order.push("outside")},()=>false);
  queue(async()=>{order.push("visible")},()=>visible);
  visible=true; release();
  await busy; await Promise.resolve();
  expect(order).toEqual(["visible","outside"]);
});

it("prioritizes cards inside the scrolling panel over adjacent preloads",()=>{
  const panel={top:100,bottom:600};
  expect(thumbnailVisible({top:600,bottom:800},panel,820)).toBe(false);
  expect(thumbnailVisible({top:0,bottom:100},panel,820)).toBe(false);
  expect(thumbnailVisible({top:599,bottom:800},panel,820)).toBe(true);
  expect(thumbnailVisible({top:600,bottom:800},undefined,820)).toBe(true);
  expect(thumbnailVisible({top:100,bottom:450},panel,90)).toBe(false);
});

it("uses the centered square for gallery tiles without enlarging small previews",()=>{
  expect(thumbnailCrop(512,384,210)).toEqual({x:64,y:0,side:384,edge:256});
  expect(thumbnailCrop(384,512,310.5)).toEqual({x:0,y:64,side:384,edge:311});
  expect(thumbnailCrop(321,240,350)).toEqual({x:40.5,y:0,side:240,edge:240});
  expect(thumbnailCrop(2048,2048,768).edge).toBe(512);
  expect(()=>thumbnailCrop(6000,6000,120)).toThrow();
});

it("draws the visible gallery pixels and preserves rectangular and full-resolution source data",async()=>{
  const close=vi.fn(), drawImage=vi.fn();
  const bitmap={width:512,height:288,close};
  const create=vi.fn(async()=>bitmap);
  vi.stubGlobal("createImageBitmap",create);
  const getContext=vi.fn(()=>({drawImage}));
  const canvas={getContext} as unknown as HTMLCanvasElement;
  const source={mime:"image/jpeg",data:"YWJj"};
  await drawThumbnail(source,canvas,()=>true,200);
  expect(getContext).toHaveBeenCalledWith("2d",{willReadFrequently:true});
  expect(drawImage).toHaveBeenCalledWith(bitmap,112,0,288,288,0,0,256,256);
  expect([canvas.width,canvas.height]).toEqual([256,256]);
  await drawThumbnail(source,canvas,()=>true);
  expect(drawImage).toHaveBeenLastCalledWith(bitmap,0,0,512,288);
  expect([canvas.width,canvas.height]).toEqual([512,288]);
  await drawThumbnail(source,canvas,()=>false,200);
  expect(create).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  expect(source.data).toBe("YWJj");
});

function watchTile(gallery=true){
  vi.useFakeTimers();
  vi.stubGlobal("window",{devicePixelRatio:1.5});
  let emit!:(entries:Partial<IntersectionObserverEntry>[])=>void;
  const disconnect=vi.fn();
  const panel={} as Element;
  vi.stubGlobal("IntersectionObserver",class {
    constructor(callback:typeof emit,options:IntersectionObserverInit){
      emit=callback;
      expect(options.root).toBe(panel);
      expect(options.rootMargin).toBe(gallery?"320px 0px":"160px 0px");
    }
    observe(){}
    disconnect=disconnect;
  });
  const canvas={width:0,height:0} as HTMLCanvasElement;
  const stop=vi.fn(()=>{canvas.width=canvas.height=0});
  const start=vi.fn(()=>stop), exit=vi.fn();
  const dispose=observeThumbnail({} as Element,panel,gallery,canvas,start,exit);
  const enter=()=>emit([{isIntersecting:true,boundingClientRect:{width:220,height:220} as DOMRectReadOnly}]);
  const leave=()=>emit([{isIntersecting:false}]);
  return {canvas,stop,start,exit,dispose,enter,leave,disconnect};
}

it("reuses a completed gallery thumbnail on reversal and releases it after scrolling away",()=>{
  const {canvas,start,stop,exit,dispose,enter,leave}=watchTile();
  enter();
  expect(start).toHaveBeenCalledWith(330);
  canvas.width=canvas.height=330;
  leave();
  vi.advanceTimersByTime(300);
  enter();
  vi.advanceTimersByTime(500);
  expect(start).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  expect(canvas.width).toBe(330);
  leave();
  vi.advanceTimersByTime(400);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(exit).toHaveBeenCalledTimes(1);
  expect(canvas.width).toBe(0);
  enter();
  expect(start).toHaveBeenCalledTimes(2);
  dispose();
});

it("cancels unfinished work immediately and clears pending releases on profile or page change",()=>{
  const {canvas,start,stop,exit,dispose,enter,leave,disconnect}=watchTile();
  enter(); leave();
  expect(stop).toHaveBeenCalledTimes(1);
  enter();
  canvas.width=canvas.height=256;
  leave(); dispose();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(canvas.height).toBe(0);
  enter();
  vi.runAllTimers();
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(exit).toHaveBeenCalledOnce();
});

it("keeps inline photo cleanup immediate",()=>{
  const {canvas,start,stop,enter,leave,dispose}=watchTile(false);
  enter();
  expect(start).toHaveBeenCalledWith(undefined);
  canvas.width=canvas.height=240;
  leave();
  expect(stop).toHaveBeenCalledOnce();
  dispose();
});
