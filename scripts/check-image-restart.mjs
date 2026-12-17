import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Loaded only by the isolated Windows test host. Use the real listing, decoder
// boundary, profile encryption, React controls and query ranking. Stub inference.
const syntheticModel = `
  const revision = 'mediapipe:1.2.2:' + 'f'.repeat(64);
  const vector = (x,y) => [x,y,...Array(766).fill(0)];
  export const detectEmbeddedBundle = async () => ({});
  export const embeddedModelRevision = () => revision;
  export const embedWithBundledModel = async (_, texts) => ({
    modelRevision: revision, vectors: [texts[0] === 'vertical' ? vector(0,1) : vector(1,0)]
  });
  export async function embedImageWithBundledModel(_,bytes) {
    if(bytes[0] !== 137) throw Error('Expected native PNG data');
    const state = window.imageQA;
    const position = ++state.calls + state.offset;
    if (position === 4) await new Promise(resolve => { state.release = resolve; });
    if (position === 3 || position === 4) throw Error('Failed to decode image');
    if (position > 6) throw Error('Repeated model work');
    return {modelRevision:revision, vector:position===1 ? vector(1,0.003) : position===2 ? vector(1,0.001) : vector(0,1)};
  }
`;

const harness = `
  import React, { useState } from 'react';
  import {createRoot} from 'react-dom/client';
  import LocalSearch from './src/components/LocalSearch';
  import {invoke} from '@tauri-apps/api/core';
  import {loadSnapshot, saveSnapshot, seal, unseal, deriveKey} from './src/vault';
  export async function mount(path,expected,first) {
    const owner='fictional-image-owner';
    const state=window.imageQA={calls:0,offset:first?0:4};
    let snapshot=await loadSnapshot(owner);
    if (!!snapshot === first) throw Error('Unexpected initial protected profile');
    const salt=snapshot?.salt ?? crypto.getRandomValues(new Uint8Array(16));
    const key=await deriveKey('Fictional photo passphrase',salt);
    if(first) {
      const result=await invoke('read_profile_archive',{jobId:await invoke('reserve_import'),path});
      await invoke('close_media_source',{token:result.token});
      snapshot=await seal(owner,result.archive,key,salt);
      await saveSnapshot(owner,snapshot,null);
    }
    const initial=await unseal(owner,snapshot,key);
    if (initial.sourceSha256 !== expected) throw Error('Fictional ZIP changed');
    state.inspect=async()=>{
      const saved=await unseal(owner,await loadSnapshot(owner),key);
      const index=saved.imageIndex;
      return [index.slots.length,index.slots.filter(s=>s===null).length,index.total];
    };
    state.close=()=>invoke('close_media_source',{token:state.token});
    function TestSearch() {
      const [archive,setArchive]=useState(initial);
      const [token,setToken]=useState(null);
      async function connect(){
        state.token=await invoke('open_media_source',{path,expected});
        setToken(state.token);
        return state.token;
      }
      function createIndexWriter(){
        let previous=snapshot;
        return async archive=>{
          const next=await seal(owner,archive,key,salt,previous.epoch);
          await saveSnapshot(owner,next,previous.revision,undefined,{indexWrite:true});
          previous=snapshot=next;
          setArchive(archive);
        };
      }
      return <LocalSearch archive={archive} sourceZip={token} onConnect={connect}
        protectedPreview={true} createIndexWriter={createIndexWriter}/>;
    }
    document.getElementById('root').hidden=true;
    const host=document.body.appendChild(document.createElement('main'));
    host.className='soc-app';
    host.style.cssText='display:block;padding:24px;height:100vh;overflow:auto';
    createRoot(host).render(<TestSearch/>);
    return true;
  }
`;

export async function verifyImageRestart({mode,evaluate,command,expected,fixture,build,root}) {
  const first=mode==='image-start';
  const bundle=await build({
    stdin:{contents:harness,loader:'tsx',resolveDir:root},bundle:true,write:false,format:'iife',
    // The packaged window already supplies the styles. This isolated test
    // mounts just the JavaScript bundle, like the history restart check.
    loader:{'.css':'empty'},
    globalName:'OfflineImageQA',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'fictional-model',setup(api){
      api.onResolve({filter:/\/embedded-ai$/},()=>({path:'synthetic',namespace:'test-model'}));
      api.onLoad({filter:/.*/,namespace:'test-model'},()=>({contents:syntheticModel}));
    }}],
  });
  await evaluate(bundle.outputFiles[0].text+'\n;true');
  await evaluate(`OfflineImageQA.mount(${JSON.stringify(fixture)},${JSON.stringify(expected)},${first})`);
  const wait=async expr=>{
    for(let n=0;n<220;n++){
      if(await evaluate(expr))return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('Photo acceptance did not reach '+expr+' '+await evaluate("document.querySelector('.soc-local-search')?.innerText.slice(-500)"));
  };
  const button=label=>`[...document.querySelectorAll('.soc-local-search button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled)`;
  const click=async label=>{
    await wait('!!'+button(label));
    await evaluate(button(label)+'.click();true');
  };
  const type=async query=>evaluate(`(()=>{
    const input=document.querySelector('.soc-local-search input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(query)});
    input.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  })()`);
  await wait("!!document.querySelector('.soc-local-search summary')");
  await evaluate("document.querySelector('.soc-local-search summary').click();true");
  await wait("!!document.querySelector('.soc-photo-progress')");
  assert.equal(await evaluate("!!imageQA.token"),false);
  await type('horizontal');
  if(first){
    await click('Search images in ZIP');
    await wait("!!imageQA.release");
    await click('Pause photo search');
    await evaluate("imageQA.release();true");
    await wait('!!'+button('Resume photo search'));
    assert.equal(await evaluate("!!document.querySelector('.soc-search-results')"),false);
  }else{
    assert.deepEqual(await evaluate('imageQA.inspect()'),[4,2,6]);
    await click('Resume photo search');
    await wait("document.querySelector('.soc-search-results strong')?.textContent==='photos/test2.png'");
    await type('vertical');
    await click('Search images in ZIP');
    await wait("document.querySelector('.soc-search-results strong')?.textContent==='photos/test5.png'");
  }
  const state=await evaluate('imageQA.inspect()');
  assert.deepEqual(state,[first?4:6,2,6]);
  const calls=await evaluate('imageQA.calls');
  assert.equal(calls,first?4:2);
  await command('Emulation.setDeviceMetricsOverride',{width:900,height:720,deviceScaleFactor:1,mobile:false});
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:first?'light':'dark'}]});
  await evaluate("document.querySelector('.soc-photo-progress').scrollIntoView({block:'center'});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
  assert.ok(await evaluate("document.querySelector('.soc-photo-progress').scrollWidth<=document.querySelector('.soc-photo-progress').clientWidth+1"));
  const screenshot=await command('Page.captureScreenshot',{format:'png'});
  await fs.writeFile(path.join(path.dirname(fixture),mode+'.png'),Buffer.from(screenshot.data,'base64'));
  await evaluate("imageQA.close().then(()=>true)");
  console.error(JSON.stringify({mode,checked:state[0],skipped:state[1],calls,fictionalDataOnly:true},null,2));
}
