import {afterEach, expect, it, vi} from "vitest";
import {drawThumbnail,thumbnailDimensions,thumbnailQueue,thumbnailVisible} from "./thumbnails";

afterEach(()=>vi.unstubAllGlobals());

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
  await drawThumbnail(response,canvas,()=>false);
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
