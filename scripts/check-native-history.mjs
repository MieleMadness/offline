import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fixtureDigest} from './fixture-digest.mjs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const [port, fixture, mode='history', screenshotDirectory] = process.argv.slice(2);
assert.ok(['history','workspace','index-start','index-switch','index-resume','image-start','image-resume','history-start','history-resume',
  'large-start','large-resume','large-interrupt','large-pressure','large-commit','large-restore','large-reopen','recovery-interrupt','recovery-resume','recovery-restore'].includes(mode));
assert.match(path.basename(path.dirname(fixture ?? '')), /^offline-native-history-[a-f0-9-]{36}$/);
assert.equal(path.basename(fixture), 'fictional.zip');
const fingerprint = async (phase='initial') => {
  const {bytes,digest:actual}=await fixtureDigest(fixture,phase);
  if(process.env.OFFLINE_GALLERY_STRESS){
    assert.equal(bytes,Number(process.env.OFFLINE_GALLERY_BYTES),phase+' ZIP size differs from PowerShell');
    assert.ok(actual===process.env.OFFLINE_GALLERY_SHA?.toLowerCase(),phase+' ZIP digest differs from PowerShell');
    console.error('ZIP check',phase,bytes,'bytes matched');
  }
  return actual;
};
const expected=await fingerprint(), owner='fictional-native-history-owner', epoch='12345678-1234-4234-8234-123456789abc';
const scope={owner,epoch,expected};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function connect() {
  if(port==='in-process') {
    // The Windows test binary owns these pipes and only its own WebView2.
    const {createInterface}=await import('node:readline');
    const stream=createInterface({input:process.stdin});
    const transport={
      send:message=>process.stdout.write(message+'\n'),
      close:()=>{stream.close();process.stdin.destroy()},
    };
    stream.on('line',data=>transport.onmessage({data}));
    stream.on('close',()=>transport.onclose?.());
    return transport;
  }
  let page, discovery='No response';
  for(let i=0;i<180&&!page;i++) {
    try {
      const response=await fetch(`http://127.0.0.1:${port}/json/list`,{signal:AbortSignal.timeout(1500)});
      const targets=await response.json();
      page=targets.find(item=>item.type==='page'&&/^https?:\/\/tauri\.localhost(?:\/|$)/.test(item.url));
      discovery=`HTTP ${response.status}, ${targets.length} targets, ${targets.filter(t=>t.type==='page').length} pages`;
    } catch (error) { discovery=error.cause?.code??error.name; }
    if(!page)await delay(250);
  }
  assert.ok(page,'Owned Offline WebView2 must start. Last discovery result: '+discovery);
  const socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject});
  return socket;
}
const socket=await connect();
let sequence=0;const requests=new Map();
socket.onmessage=event=>{
  const message=JSON.parse(event.data),entry=requests.get(message.id);if(!entry)return;
  requests.delete(message.id);clearTimeout(entry.timer);message.error?entry.reject(Error(message.error.message)):entry.resolve(message.result);
};
socket.onclose=()=>{for(const entry of requests.values()){clearTimeout(entry.timer);entry.reject(Error('Owned WebView closed'))}requests.clear()};
function command(method,params) {
  return new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{requests.delete(id);reject(Error('Native history acceptance timed out'))},30000);
    requests.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression) {
  const result=await command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.exception?.value??result.exceptionDetails.text);
  return result.result.value;
}
const invoke=(command,args={})=>evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`);
async function writable() {try{const file=await fs.open(fixture,'r+');await file.close();return true}catch{return false}}
const checks=[];
async function run() {
  let ready=false, lastError;
  for(let i=0;i<180&&!ready;i++) {
    try { ready=await evaluate("document.readyState==='complete'&&!!window.__TAURI_INTERNALS__&&localStorage.length>=0"); }
    catch (error) { lastError=error.message; }
    if(!ready)await delay(250);
  }
  if(!ready) console.error(mode,lastError,await evaluate("[document.readyState,location.protocol,typeof window.__TAURI_INTERNALS__]").catch(e=>e.message));
  assert.ok(ready,'Owned Offline application document must finish loading');
  const root=fileURLToPath(new URL('../',import.meta.url)), require=createRequire(path.join(root,'package.json'));
  const {build}=require('esbuild');
  if (mode==='workspace' && port==='in-process' && process.env.OFFLINE_GALLERY_STRESS) {
    const {stressGallery}=await import('./check-gallery-stress.mjs');
    return stressGallery({invoke,build,root,fixture,expected,fingerprint,writable,evaluate,command});
  }
  if (mode.startsWith('large-')) {
    assert.equal(port,'in-process');
    const {checkLargeHistory}=await import('./check-large-history.mjs');
    await checkLargeHistory({mode,evaluate,command,fixture,build,root});
    return;
  }
  if (mode.startsWith('recovery-')) {
    assert.equal(port,'in-process');
    const {checkRecovery}=await import('./check-import-recovery.mjs');
    await checkRecovery({mode,evaluate,command,fixture,build,root});
    return;
  }
  if (mode.startsWith('history-')) {
    assert.equal(port,'in-process');
    const {checkImportRestart}=await import('./check-import-restart.mjs');
    await checkImportRestart({mode,evaluate,command,fixture,build,root});
    assert.equal(await fingerprint(),expected);
    return;
  }
  if (mode.startsWith('image-')) {
    assert.equal(port,'in-process');
    const {verifyImageRestart}=await import('./check-image-restart.mjs');
    await verifyImageRestart({mode,evaluate,command,expected,fixture,build,root});
    assert.equal(await fingerprint(),expected);
    assert.equal(await writable(),true);
    return;
  }
  const bundle=await build({stdin:{resolveDir:root,contents:`
    export {HistoryImportSession} from './src/history-import';
    export {HistoryStore} from './src/history-store';
    export {seal,unseal,saveSnapshot,loadSnapshot,deriveKey} from './src/vault';
    export {persistProfileCatalog,createProfile} from './src/profiles';
    export {createNativeHistoryReader} from './src/history-source';
    export {invoke,Channel} from '@tauri-apps/api/core';
  `},bundle:true,write:false,format:'iife',globalName:'OfflineNativeHistoryQA',platform:'browser'});
  if (mode.startsWith('index-')) {
    assert.equal(port,'in-process');
    const {verifyIndexRestart}=await import('./check-index-restart.mjs');
    await verifyIndexRestart({mode,evaluate,command,invoke,bundle:bundle.outputFiles[0].text,expected,fixture});
    assert.equal(await fingerprint(),expected);
    return;
  }
  assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('offline.familyProfiles.v1')||'[]')"),[],'Never use an existing family profile');
  checks.push('Fresh isolated Offline WebView2 profile');
  const wrong=await invoke('reserve_history_source',{...scope,expected:'0'.repeat(64)});
  await assert.rejects(invoke('open_history_source',{...scope,expected:'0'.repeat(64),token:wrong,path:fixture}),/does not match/);
  assert.equal(await writable(),true);checks.push('Wrong SHA is rejected and releases the native source');
  const connected=await invoke('open_media_source',{path:fixture,expected});
  const history=await invoke('reserve_history_source',scope);
  try {
    await invoke('open_history_source',{...scope,token:history,path:'',mediaToken:connected});
    const page=await invoke('read_history_source',{...scope,token:history,cursor:null});
    assert.equal(page.records.length,500);
    await invoke('close_media_source',{token:connected});
    await assert.rejects(invoke('read_history_source',{...scope,token:history,cursor:page.nextCursor}),/closed/);
  } finally {
    await invoke('cancel_history_source',{...scope,token:history});
    await invoke('close_media_source',{token:connected});
  }
  assert.equal(await writable(),true);
  checks.push('History reads a connected ZIP without a path and refuses a second page after disconnect');
  await evaluate(bundle.outputFiles[0].text+'\n;true');
  const result=await evaluate(`(async()=>{
    const q=OfflineNativeHistoryQA,sourcePath=${JSON.stringify(fixture)},sourceSha=${JSON.stringify(expected)};
    const {archive:imported,token}=await q.invoke('read_profile_archive',{jobId:await q.invoke('reserve_import'),path:sourcePath});
    await q.invoke('close_media_source',{token});
    if(imported.sourceSha256!==sourceSha)throw Error('Initial verified import fingerprint differs');
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const owner='fictional-native-encrypted-owner',snapshot=await q.seal(owner,imported,key,crypto.getRandomValues(new Uint8Array(16)));
    await q.saveSnapshot(owner,snapshot,null);
    // Tauri's internal invoke property is immutable. Observe the real factory's
    // injectable transport while forwarding every command to actual native IPC.
    const commands=[],controller=new AbortController();
    const reader=q.createNativeHistoryReader(controller.signal,(command,args)=>{commands.push(command);return q.invoke(command,args)});
    const session=await q.HistoryImportSession.open(owner,snapshot,key,controller.signal,reader);
    window.__offlineNativeSession={session,controller,snapshot,key,owner,commands,sourcePath};
    const first=await session.step(sourcePath);
    return {first:first.manifest,commands,receipt:first.receipt};
  })()`);
  assert.equal(result.first.records,500);assert.equal(result.first.completed,false);assert.equal(await writable(),false);
  checks.push('Real native batch commits 500 encrypted records while retaining the source lock');
  const end=await evaluate(`(async()=>{const s=window.__offlineNativeSession,q=OfflineNativeHistoryQA;const end=await s.session.step(s.sourcePath);const store=await q.HistoryStore.open(s.owner,s.snapshot,s.key);return {manifest:end.manifest,receipt:await store.receipt(1),row:(await store.page(1))[0],commands:s.commands}})()`);
  assert.equal(end.manifest.records,501);assert.equal(end.manifest.pages,2);assert.equal(end.manifest.completed,true);
  assert.equal(end.row.value.text,'Fictional native record 500');assert.equal(end.receipt.document.sourcePath,'posts/your_posts_1.json');
  assert.equal(end.commands.filter(name=>name==='open_history_source').length,1);
  assert.equal(end.commands.filter(name=>name==='read_history_source').length,2);
  checks.push('Actual coordinator IPC reuses one verified source across both windows');
  assert.equal(await writable(),true);checks.push('Native EOF releases the cached read-only file handle');

  const token=await invoke('reserve_history_source',scope);
  await assert.rejects(invoke('cancel_history_source',{...scope,token,owner:'fictional-other-owner'}),/another workspace/);
  checks.push('Cross-workspace source cancellation is rejected');
  await evaluate(`window.__offlineOpening=window.__TAURI_INTERNALS__.invoke('open_history_source',${JSON.stringify({...scope,token,path:fixture})}).then(()=>({ok:true}),error=>({ok:false,error:String(error)}));true`);
  for(let i=0;i<100&&await writable();i++)await delay(5);
  await invoke('cancel_history_source',{...scope,token});
  const opening=await evaluate('window.__offlineOpening'); // Cancellation may race hash completion; both outcomes must release.
  await assert.rejects(invoke('read_history_source',{...scope,token,cursor:null}),/closed|cancelled/);
  assert.equal(await writable(),true);checks.push('Cancellation racing native verification closes the token and releases its handle');
  const tokens=[];
  for(let i=0;i<4;i++)tokens.push(await invoke('reserve_history_source',scope));
  await assert.rejects(invoke('reserve_history_source',scope),/Close another/);
  for(const token of tokens)await invoke('cancel_history_source',{...scope,token});
  checks.push('Native reservations remain bounded and are reusable after cleanup');
  assert.equal(await fingerprint(),expected);checks.push('Original fictional ZIP bytes remain unchanged');
  assert.equal(checks.length,10);
  const cancelled=await evaluate(`(async()=>{
    const {invoke,Channel}=OfflineNativeHistoryQA, jobId=await invoke("reserve_import");
    let cancellation;
    const progress=new Channel(({stage})=>{
      if(stage==="verify"&&!cancellation)cancellation=invoke("cancel_import",{jobId});
    });
    try {
      const result=await invoke("read_profile_archive",{jobId,progress,path:${JSON.stringify(fixture)}});
      await invoke("close_media_source",{token:result.token});
      return false;
    } catch(error) {
      await cancellation;
      return !!cancellation && String(error).includes("cancelled");
    }
  })()`);
  assert.equal(cancelled,true);
  assert.equal(await writable(),true);
  checks.push("Cancelling during hash verification releases the original ZIP");
  const events=await evaluate(`(async()=>{
    const {invoke,Channel}=OfflineNativeHistoryQA, events=[];
    const progress=new Channel(value=>events.push(value));
    const result=await invoke("read_profile_archive",{
      jobId:await invoke("reserve_import"),progress,path:${JSON.stringify(fixture)}
    });
    await invoke("close_media_source",{token:result.token});
    return events;
  })()`);
  assert.deepEqual([...new Set(events.map(event=>event.stage))],["verify","inventory","organize","preview"]);
  assert.ok(events.length<=404);
  for(const event of events) {
    assert.deepEqual(Object.keys(event).sort(),["percent","stage"]);
    assert.ok(Number.isInteger(event.percent) && event.percent>=0 && event.percent<=100);
  }
  assert.equal(events.at(-1).percent,100);
  assert.equal(await fingerprint(),expected);
  checks.push("A fresh import reports only bounded progress and leaves the original unchanged");
  if (port==='in-process' && mode==='workspace') {
    const {checkGalleryScale}=await import('./check-gallery-scale.mjs');
    await checkGalleryScale({fixture,invoke,evaluate});
    checks.push('20,016 photos, exact folder search, distant paging and source revocation');
  }
  const connection=await invoke('read_profile_archive',{jobId:await invoke('reserve_import'),path:fixture});
  assert.equal(connection.archive.sourceSha256,expected);
  assert.ok(!JSON.stringify(connection.archive).includes(connection.token));
  assert.equal(await writable(),false);
  const member='photos/test.png',args={offset:0,limit:24,query:''};
  const inline=await invoke('read_archive_image',{token:connection.token,member,index:null});
  assert.equal(inline.mime,'image/png');
  await invoke('close_media_source',{token:connection.token});
  assert.equal(await writable(),true);
  checks.push('Import keeps its verified handle for inline photos without saving the token');
  await assert.rejects(invoke('open_media_source',{path:fixture,expected:'0'.repeat(64)}),/does not match/);
  assert.equal(await writable(),true);
  const media=await invoke('open_media_source',{path:fixture,expected});
  assert.equal(await writable(),false);
  const sessionId='fictional-gallery';
  await invoke('begin_photo_gallery',{sessionId,token:media});
  const page=await invoke('page_photo_gallery',{sessionId,...args});
  assert.equal(page.total,port==='in-process'?6:1);
  assert.equal(page.entries[0].path,member);
  assert.deepEqual(await invoke('list_archive_photos',{token:media,...args}),page);
  const photo={token:media,member,index:page.entries[0].zipIndex};
  const pair=await Promise.all([invoke('read_archive_image',photo),invoke('read_archive_ai_image',photo)]);
  assert.deepEqual(pair,[inline,inline]);
  checks.push('Reconnect verifies SHA-256 and serves the same image to gallery and AI readers');
  const mediaPath=path.join(path.dirname(fixture),'media.zip');
  const hashMedia=async()=>(await fixtureDigest(mediaPath,'media')).digest;
  const mediaHash=await hashMedia();
  const clips=await invoke('open_media_source',{path:mediaPath,expected:mediaHash});
  const damaged={token:clips,member:'photos/broken.HEIC',index:null};
  await assert.rejects(invoke('read_archive_image',{...damaged,thumbnail:true}),/HEIC/);
  await assert.rejects(invoke('read_archive_ai_image',damaged),/JPEG/);
  assert.equal((await invoke('read_archive_image',{token:clips,member:'photos/test.png',index:0})).mime,'image/png');
  checks.push('Unreadable HEIC leaves the next photo usable and stays out of AI inference');
  const library=await invoke('discover_media_library',{token:clips});
  assert.equal(library.videos.length,4);
  assert.equal(library.albums.length,1);
  const [album]=library.albums;
  assert.equal(album.title,'Colors');
  assert.equal(album.unavailable,1);
  assert.deepEqual(album.items,[{...page.entries[0],zipIndex:0},...library.videos]);
  const video={token:clips,member:'videos/colors.webm',index:library.videos[0].zipIndex};
  await assert.rejects(invoke('read_archive_video',{...video,index:0}),/match/);
  const dimensions=await evaluate(`(async()=>{
    const bytes=await window.__TAURI_INTERNALS__.invoke('read_archive_video',${JSON.stringify(video)});
    if (!(bytes instanceof ArrayBuffer)) throw Error('Expected binary video');
    const url=URL.createObjectURL(new Blob([bytes],{type:'video/webm'}));
    const clip=document.createElement('video');
    try {
      clip.muted=true;
      clip.src=url;
      await clip.play();
      return [clip.videoWidth,clip.videoHeight];
    } finally {
      clip.pause();
      clip.removeAttribute('src');
      clip.load();
      URL.revokeObjectURL(url);
    }
  })()`);
  assert.deepEqual(dimensions,[32,24]);
  for(const entry of library.videos.slice(1,3)){
    assert.ok(entry.bytes>64*1024*1024);
    await assert.rejects(invoke('read_archive_video',{token:clips,member:entry.path,index:entry.zipIndex}),/64 MiB/);
  }
  if (port==='in-process') {
    const {checkMediaBrowser}=await import('./check-media-browser.mjs');
    await checkMediaBrowser({build,root,evaluate,token:clips});
    checks.push('Stored and compressed WebM over 64 MiB play and seek in both directions');
    checks.push('Numbered nested album, undecodable phone clip cleanup and successful next playback');
    checks.push('Album cover and item thumbnails, full viewer, video dialog and thumbnail cleanup');
  }
  await invoke('close_media_source',{token:clips});
  assert.equal(await hashMedia(),mediaHash);
  await assert.rejects(invoke('read_archive_video',video),/closed/);
  checks.push('Mixed album preserves the missing count and its local VP8 clip plays in WebView2');
  await invoke('close_media_source',{token:media});
  assert.equal(await writable(),true);
  await assert.rejects(invoke('page_photo_gallery',{sessionId,...args}),/closed/);
  await invoke('end_photo_gallery',{sessionId});
  for(const name of ['read_archive_image','read_archive_ai_image','list_archive_photos','ai_image_search','discover_media_library','read_archive_video']) {
    await assert.rejects(invoke(name,{...args,...photo,query:'red'}),/closed/);
    await assert.rejects(invoke(name,{...args,member,path:fixture,query:'red'}),/token/);
  }
  checks.push('Closing revokes cached pages and every media reader rejects closed or missing tokens');
  if(mode==='workspace') {
    const beforeReload=await invoke('open_media_source',{path:fixture,expected});
    assert.equal(await writable(),false);
    const {checkWorkspaceLifecycle}=await import('./check-workspace-lifecycle.mjs');
    const lifecycle=await checkWorkspaceLifecycle({evaluate,command,checks,bundleText:bundle.outputFiles[0].text,screenshotDirectory});
    await assert.rejects(invoke('list_archive_photos',{token:beforeReload,...args}),/closed/);
    assert.equal(await writable(),true);
    checks.push('Reload releases media connections even without renderer cleanup');
    const {checkHistoryBrowser}=await import('./check-history-browser.mjs');
    try { await checkHistoryBrowser({evaluate,command,checks,screenshotDirectory,...lifecycle}); }
    catch(error) {
      console.error(await evaluate("JSON.stringify({heading:document.querySelector('.soc-crumb strong')?.textContent,historyError:document.querySelector('.soc-history-error')?.textContent,focused:document.activeElement?.textContent?.slice(0,100),historySelected:document.querySelector('.soc-nav-item[aria-current]')?.textContent,rows:document.querySelectorAll('[data-history-row]').length})"));
      if(screenshotDirectory) {
        const screenshot=await command('Page.captureScreenshot',{format:'png'});
        await fs.writeFile(path.join(screenshotDirectory,'saved-history-failure.png'),Buffer.from(screenshot.data,'base64'));
      }
      throw error;
    }
  }
  assert.equal(await fingerprint(),expected,'UI acceptance must also preserve the original fictional ZIP');
  (port==='in-process'?console.error:console.log)(JSON.stringify({checks,openingCancelled:!opening.ok,fixtureBytes:(await fs.stat(fixture)).size,fictionalDataOnly:true},null,2));
}
try { await run(); } finally { socket.close(); }
