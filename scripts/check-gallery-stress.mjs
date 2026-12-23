import assert from 'node:assert/strict';

// Test-only synthetic profile. The production thumbnail component owns
// visibility, scheduling, image decode and canvas disposal.
export async function stressGallery({invoke,build,root,fixture,expected,fingerprint,writable,evaluate,command}) {
  const [count,passes,reopenEvery=0]=process.env.OFFLINE_GALLERY_STRESS.split(',').map(Number);
  assert.ok([50000,100000,200000,250000].includes(count) && Number.isInteger(passes) && passes>=1 && passes<=30);
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const mark=async label=>{
    const h=await command('Runtime.getHeapUsage',{});
    console.error(label,'heap',h.usedSize,'backing',h.backingStorageSize);
    await pause(700);
  };
  const mode=process.env.OFFLINE_GALLERY_FRAMES;
  if(mode==='Auto'||mode==='Software'){
    const {probe}=await import('./gallery-frames.mjs');
    console.error('Frame mode',mode,JSON.stringify(await evaluate('('+probe.toString()+')()')));
  }
  // Delay delivery only in the synthetic card bundle. Keep the real ZIP
  // read and the two production queue slots in the measured path.
  const thumbnailProbe={name:'thumbnail-probe',setup(builder){
    builder.onResolve({filter:/^@tauri-apps\/api\/core$/},args=>{
      if(args.importer.endsWith('ArchivePhoto.tsx')) return {path:'thumbnail-probe',namespace:'qa'};
    });
    builder.onLoad({filter:/^thumbnail-probe$/,namespace:'qa'},()=>({resolveDir:root,contents:`
      import {invoke as native} from '@tauri-apps/api/core';
      export async function invoke(cmd,args){
        const probe=window.galleryProbe;
        if(!probe || cmd!=='read_archive_image' || !args.thumbnail) return native(cmd,args);
        probe.reads++;
        const response=await native(cmd,args);
        if(probe.delay) await new Promise(resolve=>setTimeout(resolve,probe.delay));
        return response;
      }
    `}));
  }};
  const ui=await build({plugins:[thumbnailProbe],stdin:{resolveDir:root,loader:'tsx',contents:`
    import {createRoot} from "react-dom/client";
    import {ArchivePhoto} from "./src/components/ArchivePhoto";
    const host=document.createElement("div");
    host.style.cssText="position:fixed;top:0;left:0;z-index:10000;height:420px;width:490px;overflow:auto;display:grid;grid-template-columns:repeat(2,220px);grid-auto-rows:210px;background:white";
    document.body.appendChild(host);
    const app=createRoot(host);
    const rows=()=>Array.from(host.querySelectorAll("canvas"));
    let old=[];
    export function mount(token,entries){
      old=rows();
      host.scrollTop=0;
      app.render(entries.map(row=><ArchivePhoto galleryTile key={row.zipIndex} sourceToken={token} member={row.path} zipIndex={row.zipIndex}/>));
    }
    export function move(row){host.scrollTop=row*210;}
    export function state(){
      const cards=rows();
      const first=Math.round(host.scrollTop/210)*2;
      return [cards.length,cards.filter(c=>c.width>0).length,
        cards.length>0 && cards.slice(first,first+4).every(c=>c.width>0 && c.width<=512 && c.height<=512),
        old.every(c=>!c.isConnected && !c.width && !c.height)];
    }
    export function expand(token,entries){
      old=rows();
      host.id="frame-panel";
      host.className="soc-scroll";
      host.style.cssText="position:fixed;top:0;left:0;z-index:10000;height:min(640px,100vh);width:min(960px,100vw);background:white";
      host.scrollTop=0;
      app.render(<div className="soc-photo-grid" style={{gridTemplateColumns:"repeat(4,minmax(0,1fr))"}}>
        {entries.map(row=><article className="soc-photo-card" key={row.zipIndex}>
          <button type="button" className="soc-photo-open">
            <ArchivePhoto galleryTile sourceToken={token} member={row.path} zipIndex={row.zipIndex}/>
          </button>
        </article>)}
      </div>);
    }
    export function released(){
      const distant=rows().filter(c=>c.parentElement.getBoundingClientRect().top>host.clientHeight+320);
      return distant.length>0 && distant.every(c=>c.width===0 && c.height===0);
    }
    export function ready(){
      const cards=rows();
      return host.scrollTop===0 && cards.length===24 && host.querySelector(".soc-photo-grid")!==null &&
        cards.every(c=>c.parentElement.getBoundingClientRect().top>=host.clientHeight || (!c.hidden && c.width>0));
    }
    export function dispose(){
      old=rows();app.unmount();host.remove();
      const final=state();
      old=[];
      return final;
    }
  `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',globalName:'ScrollQA',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}});
  await evaluate(ui.outputFiles[0].text+';true');
  await mark('Before open');
  const unique=process.env.OFFLINE_GALLERY_UNIQUE==='1';
  const prefix=process.env.OFFLINE_GALLERY_PREFIX??'photos/';
  const rootAt=i=>process.env.OFFLINE_GALLERY_DISJOINT==='1'?'Root-'+i+'/'+prefix:prefix;
  // The first filter must run before any other search, including exact folders.
  // Alternate unrelated terms to force full scans instead of narrowing results.
  const sample=async(sessionId,pass)=>{
    const ms=[];
    for(const [query,target] of [
      ['ORIGINALS/LAKES/FOLDER-'+(count-1)+'/SHOT-',count-1],
      ['nonexistent-files/',-1],['Lake/FOLDER-0/',0],
      ['Lakes/folder-1/shot-1.jpg',1],['SHOT-'+(count-2)+'.JPG',count-2],
    ]){
      const at=performance.now();
      const result=await invoke('page_photo_gallery',{sessionId,offset:0,limit:24,folder:null,query});
      ms.push(Math.round(performance.now()-at));
      assert.equal(result.total,target===-1?0:1);
      assert.deepEqual(result.entries.map(row=>row.zipIndex),target===-1?[]:[target]);
    }
    console.error('Search sample',pass,JSON.stringify(ms));
  };
  const measureSearch=unique && process.env.OFFLINE_GALLERY_REOPEN==='1';
  let connectionStarted=performance.now();
  const opening=connectionStarted;
  let token;
  if(process.env.OFFLINE_GALLERY_IMPORT==='1'){
    // Keep the full inventory in WebView2, as the app does. Return only counts
    // and the ephemeral source token to the harness.
    const result=await evaluate(`(async()=>{
      const call=window.__TAURI_INTERNALS__.invoke;
      const {archive,token}=await call('read_profile_archive',{jobId:await call('reserve_import'),path:${JSON.stringify(fixture)}});
      return {token,hash:archive.sourceSha256,total:archive.report.totalFiles,shown:archive.report.entries.length};
    })()`);
    console.error('Profile import ms',Math.round(performance.now()-opening));
    const movies=process.env.OFFLINE_GALLERY_LIVE==='1'?1:0;
    const assets=process.env.OFFLINE_GALLERY_ASSETS==='1'?1+Number(process.env.OFFLINE_GALLERY_EXTRA_MOVIES):0;
    assert.equal(result.total,count+movies+assets+Number(process.env.OFFLINE_PAYLOAD_GIB||0));
    assert.equal(result.shown,5000);
    assert.equal(result.hash,expected);
    token=result.token;
  }else{
    const attempts=Number(process.env.OFFLINE_GALLERY_VERIFY_PASSES??1);
    assert.ok(Number.isInteger(attempts) && attempts>=1 && attempts<=5);
    for(let pass=1;pass<=attempts;pass++){
      const since=performance.now();
      connectionStarted=since;
      token=await invoke('open_media_source',{path:fixture,expected});
      console.error('Verify source ms',Math.round(performance.now()-since),'pass',pass);
      assert.equal(await writable(),false,'verified ZIP should deny write access');
      if(pass<attempts){
        if(measureSearch){
          const sessionId=crypto.randomUUID();
          const start=performance.now();
          await invoke('begin_photo_gallery',{sessionId,token});
          const first=await invoke('page_photo_gallery',{sessionId,offset:0,limit:24,folder:null,query:''});
          console.error('Connection sample',pass,JSON.stringify({indexMs:Math.round(performance.now()-start),throughPageMs:Math.round(performance.now()-since)}));
          assert.equal(first.total,count);
          assert.equal(first.entries[0].path,rootAt(0)+'Lake/Folder-0/shot-0.jpg');
          await sample(sessionId,pass);
          await invoke('end_photo_gallery',{sessionId});
        }
        await invoke('close_media_source',{token});
        // A write-capable open between passes can perturb subsequent Windows
        // opens. Check token revocation here and probe release on final close.
        await assert.rejects(invoke('begin_photo_gallery',{token,sessionId:crypto.randomUUID()}),/closed/);
      }
    }
  }
  let sessionId=crypto.randomUUID();
  const page=(offset,folder=null,query='')=>invoke('page_photo_gallery',{sessionId,offset,limit:24,folder,query});
  const start=performance.now();
  await invoke('begin_photo_gallery',{sessionId,token});
  const first=await page(0);
  assert.equal(first.total,count);
  assert.equal(first.entries[0].path,rootAt(0)+(unique?'Lake/Folder-0/':'Lake/')+'shot-0.jpg');
  const initialIndexMs=Math.round(performance.now()-start);
  if(measureSearch) console.error('Connection sample','final',JSON.stringify({indexMs:initialIndexMs,throughPageMs:Math.round(performance.now()-connectionStarted)}));
  if(process.env.OFFLINE_GALLERY_REOPEN!=='1') await mark('Index ms '+initialIndexMs);
  if(process.env.OFFLINE_GALLERY_REOPEN==='1'){
    // Time the first visible canvases separately from ZIP verification.
    // Each subsequent visit starts a new gallery on the same connection.
    for(let visit=0;visit<3;visit++){
      const since=visit===0?start:performance.now();
      if(visit){
        sessionId=crypto.randomUUID();
        await invoke('begin_photo_gallery',{sessionId,token});
      }
      const current=visit===0?first:await page(0);
      const indexed=visit===0?initialIndexMs:Math.round(performance.now()-since);
      assert.deepEqual(current,first);
      const render=performance.now();
      await evaluate(`ScrollQA.expand(${JSON.stringify(token)},${JSON.stringify(current.entries)});true`);
      for(let i=0;i<500 && !await evaluate('ScrollQA.ready()');i++) await pause(10);
      assert.ok(await evaluate('ScrollQA.ready()'),'first gallery viewport did not settle');
      const drawn=Math.round(performance.now()-render);
      console.error('Gallery visit',visit+1,JSON.stringify({indexMs:indexed,visibleMs:drawn,totalMs:Math.round(performance.now()-since)}));
      await evaluate('ScrollQA.mount(null,[]);true');
      await pause(250);
      assert.deepEqual(await evaluate('ScrollQA.state()'),[0,0,false,true]);
      if(measureSearch && visit===0) await sample(sessionId,'final');
      if(visit<2){
        await invoke('end_photo_gallery',{sessionId});
        await assert.rejects(page(0),/no longer open/);
      }
    }
    assert.deepEqual(await evaluate('ScrollQA.dispose()'),[0,0,false,true]);
  }

  const read=()=>invoke('read_archive_image',{token,index:0,member:first.entries[0].path,thumbnail:true});
  for(let i=0;i<2;i++){
    const at=performance.now();
    assert.equal((await read()).mime,'image/jpeg');
    console.error('Thumbnail',i,'ms',Math.round(performance.now()-at));
  }
  if(process.env.OFFLINE_GALLERY_LIVE==='1'){
    const measure=async(label,read)=>{
      const start=performance.now();
      const result=await read();
      console.error('Viewer',label,'ms',Math.round(performance.now()-start));
      return result;
    };
    const image=(i,thumbnail=false)=>invoke('read_archive_image',{token,index:i,member:first.entries[i].path,thumbnail});
    const still=await measure('full',()=>image(3));
    assert.equal(still.mime,'image/jpeg');
    assert.ok(!still.motion);
    const movie=first.entries[1].path.replace(/\.jpg$/,'.MoV');
    for(const thumbnail of [true,false]){
      const pair=await measure(thumbnail?'paired thumbnail':'paired full',()=>image(1,thumbnail));
      assert.equal(pair.motion,movie);
      assert.ok(!pair.assetMatch);
    }
    const args={token,member:movie,index:null};
    const size=await measure('clip access',async()=>{
      assert.equal(await invoke('open_video_stream',args),null);
      return evaluate(`window.__TAURI_INTERNALS__.invoke('read_archive_video',${JSON.stringify(args)}).then(b=>b.byteLength)`);
    });
    assert.equal(size,34);
    if(process.env.OFFLINE_GALLERY_ASSETS==='1'){
      for(const thumbnail of [true,false]){
        const pair=await measure(thumbnail?'asset thumbnail':'asset full',()=>image(2,thumbnail));
        const inScope=Number(process.env.OFFLINE_GALLERY_EXTRA_MOVIES)<=16382;
        const duplicate=process.env.OFFLINE_GALLERY_DUPLICATE==='1';
        if(inScope===duplicate){
          assert.ok(!pair.motion && !pair.assetMatch);
        }else{
          assert.equal(pair.motion,duplicate?'other/movie-0.mov':'elsewhere/renamed.MOV');
          assert.equal(pair.assetMatch,true);
        }
      }
    }
  }
  if(unique){
    await assert.rejects(invoke('read_archive_image',{token,index:0,member:first.entries[1].path,thumbnail:true}),/match/);
    const timed=async(label,offset,folder=null,query='')=>{
      const t=performance.now();
      const result=await page(offset,folder,query);
      console.error('Unique',label,'ms',Math.round(performance.now()-t));
      return result;
    };
    const row=(await timed('jump',count-24)).entries.at(-1);
    assert.equal(row.zipIndex,count-1);
    assert.equal(row.path,rootAt(count-1)+'Lakes/Folder-'+(count-1)+'/shot-'+(count-1)+'.jpg');
    const at=performance.now();
    assert.equal((await invoke('read_archive_image',{token,index:row.zipIndex,member:row.path,thumbnail:true})).mime,'image/jpeg');
    console.error('Last-page thumbnail ms',Math.round(performance.now()-at));
    const exact=await timed('folder',0,rootAt(count-1)+'Lakes/Folder-'+(count-1));
    assert.deepEqual(exact.entries.map(r=>r.zipIndex),[count-1]);
    const hit=await timed('search',0,null,'ORIGINALS/LAKES/FOLDER-'+(count-1)+'/SHOT-');
    assert.deepEqual(hit.entries.map(r=>r.path),[row.path]);
    const firstHits=await timed('broad',0,null,'lakes/folder-');
    assert.equal(firstHits.total,count/2);
    const lastHits=await timed('repeat',count/2-24,null,' Lakes/FOLDER- ');
    assert.equal(lastHits.total,count/2);
    assert.equal(lastHits.entries.at(-1).path,row.path);
    const narrower=await timed('narrow',0,null,'lakes/folder-'+(count-1)+'/');
    assert.deepEqual(narrower.entries.map(r=>r.zipIndex),[count-1]);
    const reset=await timed('reset',0,null,'lake/folder-0/');
    assert.deepEqual(reset.entries.map(r=>r.zipIndex),[0]);
  }
  if(process.env.OFFLINE_GALLERY_STARTUP==='1'){
    await invoke('end_photo_gallery',{sessionId});
    await assert.rejects(page(0),/no longer open/);
    await invoke('close_media_source',{token});
    await assert.rejects(read(),/closed/);
    assert.equal(await writable(),true,'final close should release the ZIP');
    assert.equal(await fingerprint('final'),expected);
    console.error('Gallery stress passed');
    return;
  }
  const filtered=performance.now();
  if(!unique) assert.equal((await page(0,prefix+'Lake')).total,count/2);
  const match=await page(0,unique?null:prefix+'Lakes','shot-'+(count-1)+'.jpg');
  assert.deepEqual(match.entries.map(r=>r.zipIndex),[count-1]);
  console.error('Folder and search ms',Math.round(performance.now()-filtered));
  const latencies=[];
  for(let i=0;i<24;i++){
    const t=performance.now();
    const offset=(i*7919)%(count-24);
    assert.equal((await page(offset)).entries[0].zipIndex,offset);
    latencies.push(performance.now()-t);
  }
  console.error('24 page jumps ms',Math.round(latencies.reduce((a,b)=>a+b,0)));
  let peak=0,last;
  for(let pass=0;pass<passes;pass++){
    if(pass && reopenEvery && pass%reopenEvery===0) {
      await evaluate('ScrollQA.mount(null,[]);true');
      await pause(500);
      assert.deepEqual(await evaluate('ScrollQA.state()'),[0,0,false,true]);
      await invoke('end_photo_gallery',{sessionId});
      await assert.rejects(page(0),/no longer open/);
      await mark('Closed before pass '+pass);
      sessionId=crypto.randomUUID();
      await invoke('begin_photo_gallery',{sessionId,token});
      assert.equal((await page(0)).total,count);
    }
    const offset=[0,count-24,Math.floor(count/2)][pass%3];
    const {entries}=await page(offset);
    last=entries.at(-1);
    const t=performance.now();
    await evaluate(`ScrollQA.mount(${JSON.stringify(token)},${JSON.stringify(entries)});true`);
    const times=[];
    for(const row of [0,3,6,10,2,9,0]){
      const at=performance.now();
      await evaluate('ScrollQA.move('+row+');true');
      let settled=false;
      while(performance.now()-at<90000){
        await pause(50);
        const [mounted,live,ok,cleared]=await evaluate('ScrollQA.state()');
        assert.ok(mounted<=24 && live<=24);
        peak=Math.max(live,peak);
        if(mounted===24 && ok && cleared){settled=true;break;}
      }
      assert.ok(settled,'visible mixed thumbnails must settle');
      times.push(Math.round(performance.now()-at));
    }
    await mark('Pass '+pass+' settleMs '+JSON.stringify(times)+' elapsedMs '+Math.round(performance.now()-t)+' peakCards '+peak);
  }
  // Reverse direction rapidly without waiting for intermediate decodes.
  if(passes>1){
    const t=performance.now();
    for(let i=0;i<40;i++){
      await evaluate('ScrollQA.move('+(i*7%11)+');true');
      await pause(16);
    }
    await evaluate('ScrollQA.move(10);true');
    let ready=false;
    for(let i=0;i<200;i++){
      await pause(50);
      const [mounted,live,ok]=await evaluate('ScrollQA.state()');
      assert.equal(mounted,24);
      peak=Math.max(peak,live);
      if(ok){ ready=true; break; }
    }
    assert.ok(ready,'final viewport must recover after rapid reversals');
    await mark('Rapid scroll elapsedMs '+Math.round(performance.now()-t)+' peakCards '+peak);
  }
  if(mode==='Auto'||mode==='Software'){
    const {runFrames}=await import('./gallery-frames.mjs');
    const {entries}=await page(count-24);
    await runFrames({evaluate,entries,token});
    if(process.env.OFFLINE_GALLERY_VIEWER==='1'){
      const tiles=await evaluate(`Array.from(document.querySelectorAll('#frame-panel canvas:not([hidden])')).filter(c=>c.width).map(c=>{
        const ctx=c.getContext('2d');
        return [c.width,c.height,ctx.getImageData(c.width/2,c.height/2,1,1).data[3]];
      })`);
      assert.ok(tiles.length>0 && tiles.every(([w,h,a])=>w===h && w<=512 && a===255),'expected opaque square gallery tiles');
    }
  }
  assert.deepEqual(await evaluate('ScrollQA.dispose()'),[0,0,false,true]);
  if(process.env.OFFLINE_GALLERY_VIEWER==='1') await checkViewer({build,root,evaluate,token,entries:first.entries.slice(0,2)});
  await invoke('end_photo_gallery',{sessionId});
  await assert.rejects(page(0),/no longer open/);
  await pause(1200);
  await mark('After gallery');
  if(process.env.OFFLINE_GALLERY_CLOSE==='1'){
    await pause(4100);
    await mark('Gallery closed 6s');
    await pause(8300);
    await mark('Gallery closed 15s');
  }
  await invoke('close_media_source',{token});
  await assert.rejects(invoke('read_archive_image',{token,index:last.zipIndex,member:last.path,thumbnail:true}),/closed/);
  await pause(1500);
  await mark('After source');
  assert.equal(await writable(),true,'final close should release the ZIP');
  assert.equal(await fingerprint('final'),expected);
  console.error('Gallery stress passed');
}

// Exercise the production viewer after scrolling. Leave this opt-in so the
// matched close measurements exclude full-size image decoding.
async function checkViewer({build,root,evaluate,token,entries}){
  const ui=await build({stdin:{resolveDir:root,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {useState} from 'react';
    import PhotoViewer from './src/components/PhotoViewer';
    const host=document.createElement('div');
    document.body.appendChild(host);
    const app=createRoot(host);
    function Test({token,entries}){
      const [index,setIndex]=useState(null);
      return <>
        <button id="qa-open" onClick={()=>setIndex(0)}>Open still</button>
        {index!==null && <PhotoViewer sourceToken={token} entry={entries[index]} index={index}
          total={entries.length} loading={false} onClose={()=>setIndex(null)}
          onNavigate={delta=>setIndex(i=>i+delta)}/>}
      </>;
    }
    export function start(token,entries){app.render(<Test token={token} entries={entries}/>);}
    export function dispose(){app.unmount();host.remove();}
  `},bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',globalName:'ViewerQA',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}});
  await evaluate(ui.outputFiles[0].text+';true');
  const waitFor=async(expression)=>{
    for(let i=0;i<150;i++){
      if(await evaluate(expression))return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('Viewer state did not settle: '+expression);
  };
  const key=name=>evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'${name}',bubbles:true,cancelable:true}))`);
  await evaluate(`ViewerQA.start(${JSON.stringify(token)},${JSON.stringify(entries)});true`);
  try{
    await waitFor('!!document.getElementById("qa-open")');
    await evaluate('document.getElementById("qa-open").focus();document.getElementById("qa-open").click();true');
    await waitFor('document.activeElement.classList.contains("soc-viewer-close")');
    const image=(width,height)=>waitFor(`(()=>{
      const img=document.querySelector(".soc-viewer-image img");
      return img?.naturalWidth===${width} && img.naturalHeight===${height};
    })()`);
    await image(320,240);
    await key('ArrowRight');
    await image(720,1280);
    await key('ArrowLeft');
    await image(320,240);
    await key('Escape');
    await waitFor('document.activeElement.id==="qa-open" && !document.querySelector(".soc-viewer-close")');
    console.error('Full-size dimensions, navigation and focus passed');
  }finally{
    await evaluate('ViewerQA.dispose();true');
  }
}
