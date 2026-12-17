import {renderToStaticMarkup} from "react-dom/server";
import {describe, expect, it, vi} from "vitest";
import type {ImportedArchive} from "../social-model";
import {Collections} from "./Collections";
import {FavoriteProvider} from "./Favorites";
import Memories from "./Memories";
import PhotoViewer from "./PhotoViewer";

const sourceSha256="b".repeat(64);
const archive:ImportedArchive={
  sourceSha256,
  report:{archiveName:"Sample",formatHint:"JSON",totalFiles:0,totalUncompressedBytes:0,displayedFiles:0,sections:[],entries:[]},
  social:{posts:[],conversations:[],dataCategories:[],filesRead:0,htmlFilesRead:0,jsonFilesRead:0,formatHint:"JSON",filesSkipped:0,warnings:[]},
  favorites:{sourceSha256,items:[
    {kind:"photo",key:"photos/cloud.png",label:"Cloud",collection:"Winter <album>"},
    {kind:"savedChat",key:"messages/inbox/snow",label:"Private chat",collection:""},
  ]},
};

describe("library discovery",()=>{
  it("renders private shortcuts only inside the unlocked provider and withholds disconnected photos",()=>{
    const panel=<Collections source={null} open={vi.fn()}/>;
    expect(renderToStaticMarkup(panel)).toBe("");
    const html=renderToStaticMarkup(<FavoriteProvider value={{archive,busy:false,save:vi.fn()}}>{panel}</FavoriteProvider>);
    expect(html).toContain("Winter &lt;album&gt;");
    expect(html).toContain("Private chat");
    expect(html).toContain("Connect the original ZIP");
    expect(html).not.toMatch(/<img|photos\/cloud|messages\/inbox/);
    expect(renderToStaticMarkup(<FavoriteProvider value={{archive:{...archive,favorites:undefined},busy:false,save:vi.fn()}}>{panel}</FavoriteProvider>)).not.toContain("Private chat");
  });

  it("offers opt-in timing and accessible navigation without autoplay",()=>{
    const html=renderToStaticMarkup(<PhotoViewer entry={{path:"photos/cloud.png",section:"photos",bytes:321,kind:"image"}}
      total={2} index={0} loading={false} sourceToken="fake" onClose={vi.fn()} onNavigate={vi.fn()}/>);
    expect(html).toContain("Slideshow");
    expect(html).toContain('aria-label="Time per photo"');
    expect(html).not.toContain("Pause");
    expect(html).toContain('aria-label="Next photo"');
  });

  it("only offers dates with a previous year and recognizes today's anniversary",()=>{
    expect(renderToStaticMarkup(<Memories calendar={new Map()} open={vi.fn()}/>)).toBe("");
    const now=new Date();
    const day=(now.getMonth()+1)*100+now.getDate();
    const timestamp=new Date(2000,now.getMonth(),now.getDate(),12).getTime()/1000;
    const html=renderToStaticMarkup(<Memories calendar={new Map([[day,[{timestamp,location:0}]]])} open={vi.fn()}/>);
    expect(html).toContain("On this day");
    expect(html).toContain("2000");
  });
});
