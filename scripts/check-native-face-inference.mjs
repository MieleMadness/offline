import assert from 'node:assert/strict';
import fs from 'node:fs';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const [port,fixture,assets]=process.argv.slice(2);
assert.match(port??'', /^\d+$/);
assert.ok(fixture&&assets,'Supply the fictional/public fixture ZIP and matching build assets directory');
const engineFile=fs.readdirSync(assets).filter(name=>/^face-engine-.*\.js$/.test(name));
assert.equal(engineFile.length,1,'Unique compiled face engine module');
let page;
for(let n=0;n<100&&!page;n++){try{page=(await(await fetch(`http://127.0.0.1:${port}/json`)).json()).find(page=>page.type==='page'&&page.url.includes('tauri.localhost'));}catch{}if(!page)await sleep(250);}
assert.ok(page,'Owned WebView2 target');
const socket=new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
let sequence=0;const pending=new Map(),requests=[];
socket.onmessage=event=>{const response=JSON.parse(event.data);if(response.method==='Network.requestWillBeSent')requests.push(response.params.request.url);const entry=pending.get(response.id);if(entry){pending.delete(response.id);clearTimeout(entry.timer);response.error?entry.reject(Error(response.error.message)):entry.resolve(response.result);}};
socket.onclose=()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('Owned test WebView closed'));}pending.clear();};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error("Native inference acceptance timed out"));},120000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
try{
  await call('Network.enable');
  const response=await call('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke;
    if(JSON.parse(localStorage.getItem('offline.familyProfiles.v1')||'[]').length)throw Error('Native QA profile was not isolated');
    if(!await invoke('face_models_ready'))throw Error('Verified QA model cache unavailable');
    const {archive:imported,token:initial}=await invoke('read_profile_archive',{jobId:await invoke('reserve_import'),path:${JSON.stringify(fixture)}});
    await invoke('close_media_source',{token:initial});
    let wrongRejected=false;try{await invoke('open_media_source',{path:${JSON.stringify(fixture)},expected:'0'.repeat(64)});}catch{wrongRejected=true;}
    if(!wrongRejected)throw Error('Wrong source fingerprint was accepted');
    const token=await invoke('open_media_source',{path:${JSON.stringify(fixture)},expected:imported.sourceSha256});
    let engine;
    try{
      const listing=await invoke('list_archive_photos',{token,offset:0,limit:24,query:''});const photo=listing.entries[0];
      const image=await invoke('read_archive_ai_image',{token,member:photo.path,index:photo.zipIndex});
      const bytes=Uint8Array.from(atob(image.data),char=>char.charCodeAt(0));
      const module=await import('/assets/${engineFile[0]}');
      if(typeof module.createFaceEngine!=='function')throw Error('Compiled face engine factory missing');
      let binary=true;
      engine=await module.createFaceEngine(async id=>{const data=await invoke('load_face_model',{id});binary=binary&&data instanceof ArrayBuffer;return new Uint8Array(data);});
      const first=await engine.analyze(bytes,()=>false),second=await engine.analyze(bytes,()=>false);
      if(first.length!==1||second.length!==1||first[0].embedding.length!==128)throw Error('Native face inference failed');
      const similarity=first[0].embedding.reduce((sum,value,index)=>sum+value*second[0].embedding[index],0);
      if(!Number.isFinite(similarity)||similarity<0.99)throw Error('Native embeddings were inconsistent');
      if((await engine.analyze(bytes,()=>true)).length)throw Error('Cancelled native inference returned faces');
      if(!binary)throw Error('Native model IPC was not binary');
      return {nativeWebView2:true,verifiedSource:true,wrongSourceRejected:true,binaryModelIPC:binary,faces:first.length,dimensions:128,repeatedSimilarity:similarity,cancellation:true};
    }finally{if(engine)await engine.dispose();await invoke('close_media_source',{token});}
  })()`});
  if(response.exceptionDetails)throw Error(response.exceptionDetails.exception?.description??response.exceptionDetails.text);
  const external=requests.filter(url=>/^https?:/.test(url)&&!/^https?:\/\/(tauri|ipc)\.localhost\//.test(url));
  assert.deepEqual(external,[],'No remote inference requests');
  const file=fs.openSync(fixture,'r+');fs.closeSync(file);
  console.log(JSON.stringify({...response.result.value,sourceLockReleased:true,remoteBrowserRequests:0}));
}finally{socket.close();}
