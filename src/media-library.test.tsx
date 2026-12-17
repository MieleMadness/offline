import {renderToStaticMarkup} from "react-dom/server";
import {describe,expect,it} from "vitest";
import {MediaStrip} from "./components/ArchivePhoto";
import {VideoButton} from "./components/Video";
import {filterAlbums,mediaBlob,validateLibrary,STREAM_LIMIT,VIDEO_LIMIT,type MediaLibrary} from "./media-library";

const clip={path:"Lake/Day.MP4",kind:"mp4",bytes:90,section:"videos" as const,zipIndex:10};
const album={title:"Summer",source:"albums/0.json",items:[clip],unavailable:2};
const data:MediaLibrary={albums:[album],videos:[clip],skippedDocuments:0,limited:false};

describe("connected media",()=>{
  it("filters by title and member without dropping albums that share a title",()=>{
    const other={...album,source:"albums/1.json",items:[]};
    expect(validateLibrary(data)).toBe(data);
    expect(filterAlbums([album,other]," SUMMER ")).toEqual([album,other]);
    expect(filterAlbums([album,other],"day.mp4")).toEqual([album]);
  });
  it("checks native bounds and paths even inside albums",()=>{
    for(const change of [{zipIndex:250000},{path:"../bad.mp4"},{path:"https://example.org/a.mp4"},
      {bytes:-1},{path:"file.html"},{section:"photos" as const,path:"a.png",bytes:5*1024*1024}]) {
      expect(()=>validateLibrary({...data,albums:[{...album,items:[{...clip,...change}]}]})).toThrow();
    }
    expect(()=>validateLibrary({...data,videos:Array(20001).fill(clip)})).toThrow();
    expect(()=>validateLibrary({...data,albums:[{...album,items:Array(20001).fill(clip)}]})).toThrow();
  });
  it("limits the player to binary responses and fixed media types",()=>{
    const buf=new ArrayBuffer(16);
    expect(mediaBlob(buf,"x.WEBM").type).toBe("video/webm");
    for(const path of ["phone.3GP","phone.3gpp"]) {
      expect(mediaBlob(buf,path).type).toBe("video/mp4");
      expect(renderToStaticMarkup(<MediaStrip sourceToken="test" paths={[path]} count={1}/>)).toContain("Play "+path);
    }
    expect(()=>mediaBlob(buf,"phone.3gpp.exe")).toThrow();
    expect(mediaBlob(buf,"x.mov").type).toBe("video/mp4");
    expect(()=>mediaBlob(buf,"x.svg")).toThrow();
    expect(()=>mediaBlob("https://example.org/r.mp4","r.mp4")).toThrow();
    expect(()=>mediaBlob(new ArrayBuffer(0),"r.mp4")).toThrow();
  });
  it("requires an explicit play action and shows size and connection limits",()=>{
    const html=renderToStaticMarkup(<MediaStrip sourceToken="test" paths={[clip.path]} count={1}/>);
    expect(html).toContain("Play Day.MP4");
    expect(html).not.toContain("<video");
    expect(renderToStaticMarkup(<VideoButton path={clip.path} token={null}/>)).toContain("Connect original ZIP");
    for(const bytes of [VIDEO_LIMIT+1,STREAM_LIMIT]){
      const playable=renderToStaticMarkup(<VideoButton path={clip.path} bytes={bytes} token="test"/>);
      expect(playable).toContain("Stream");
      expect(playable).not.toContain("disabled");
    }
    const large=renderToStaticMarkup(<VideoButton path={clip.path} bytes={STREAM_LIMIT+1} token="test"/>);
    expect(large).toContain("disabled");
    expect(large).toContain("Over 4 GiB");
    expect(renderToStaticMarkup(<VideoButton path={clip.path} bytes={VIDEO_LIMIT} token="test"/>)).not.toContain("disabled");
  });
});
