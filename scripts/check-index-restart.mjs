import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function verifyIndexRestart({mode, evaluate, command, invoke, bundle, expected, fixture}) {
  const first = mode === 'index-start';
  const switching = mode === 'index-switch';
  const finished = mode === 'index-resume';
  const other = 'fictional-second-owner';
  const profile = 'fictional-cold-index-owner';
  const wait = async expression => {
    for (let i = 0; i < 220; i++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('Index test did not reach ' + expression);
  };
  const button = label => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled)`;
  const click = async label => {
    await wait('!!' + button(label));
    await evaluate(button(label) + '.click();true');
  };
  const profiles = await evaluate("JSON.parse(localStorage.getItem('offline.familyProfiles.v1')||'[]').map(p=>p.id)");
  assert.deepEqual(profiles, first ? [] : [profile,other]);
  if (first) {
    await evaluate(bundle + '\n;true');
    await evaluate(`(async()=>{
      const q=OfflineNativeHistoryQA, owner=${JSON.stringify(profile)};
      const p=q.createProfile([], 'Fictional Devon',()=>owner,1);
      const archive={
        sourceSha256:${JSON.stringify(expected)},
        report:{archiveName:'fictional.zip',formatHint:'JSON',totalFiles:1,totalUncompressedBytes:1000,displayedFiles:0,entries:[],sections:[]},
        social:{posts:Array.from({length:49},(_,i)=>({id:'p'+i,text:'Fictional index row '+i,sourcePath:'posts.json',
          timestamp:null,author:null,mediaCount:0})),conversations:[],dataCategories:[],filesRead:1,jsonFilesRead:1,
          htmlFilesRead:0,filesSkipped:0,formatHint:'JSON',warnings:[]}};
      const salt=crypto.getRandomValues(new Uint8Array(16)),key=await q.deriveKey('Fictional index passphrase',salt);
      q.persistProfileCatalog([p,q.createProfile([p],'Fictional Alex',()=>${JSON.stringify(other)},2)],owner);
      await q.saveSnapshot(owner,await q.seal(owner,archive,key,salt),null);
      setTimeout(()=>location.reload(),0);
    })()`);
  }
  await wait("!!document.querySelector('.soc-vault-form input')");
  assert.equal(await evaluate("document.body.textContent.includes('Fictional index row')"),false);
  await evaluate(bundle + '\n;true');
  await evaluate(`(()=>{
    const input=document.querySelector('.soc-vault-form input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fictional index passphrase');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await click('Unlock');
  await wait("!!document.querySelector('.dash-counts')");
  await evaluate("document.querySelector('.dash-counts button').click();true");
  await wait("document.body.textContent.includes('Fictional index row')");
  await evaluate("Array.from(document.querySelectorAll('.soc-nav button')).find(b=>b.textContent.includes('Search library')).click();true");
  await wait("!!document.querySelector('.soc-local-search summary')");
  await evaluate("document.querySelector('.soc-local-search summary').click();true");
  const meter = "document.querySelector('.soc-index-progress progress')";
  const saved = "document.querySelector('.soc-index-progress p').textContent";
  if (first) {
    await click('Build text index');
    await wait(saved + ".includes('section 16.')");
    await wait("window.__TAURI_INTERNALS__.invoke('next_section').then(n=>n===32)");
    await click('Pause indexing');
    await invoke('release_batch');
    await wait(saved + ".includes('section 32.')");
    await wait('!!' + button('Resume text index'));
    assert.equal(await evaluate(meter+'.value'),32);
  } else {
    await wait('!!' + button('Resume text index'));
    assert.equal(await evaluate(meter+'.value'),32);
    assert.equal(await evaluate(saved+".includes('section 32.')"),true);
  }
  if (finished) {
    await click('Resume text index');
    await wait(saved+".includes('Saved and encrypted.')");
    assert.equal(await invoke('next_section'),49);
    assert.equal(await evaluate(meter+'.value'),49);
  }
  const state = await evaluate(`(async()=>{
    const q=OfflineNativeHistoryQA,owner=${JSON.stringify(profile)},s=await q.loadSnapshot(owner);
    const a=await q.unseal(owner,s,await q.deriveKey('Fictional index passphrase',s.salt));
    return [a.textCheckpoint?.index.vectors.length??0,a.textIndex?.vectors.length??0];
  })()`);
  assert.deepEqual(state,finished?[0,49]:[32,0]);
  await command('Emulation.setDeviceMetricsOverride',{width:900,height:720,deviceScaleFactor:1,mobile:false});
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:first?'light':'dark'}]});
  await evaluate("document.querySelector('.soc-index-progress').scrollIntoView({block:'center'});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
  assert.ok(await evaluate("document.querySelector('.soc-index-progress').scrollWidth<=document.querySelector('.soc-index-progress').clientWidth+1"));
  const screenshot=await command('Page.captureScreenshot',{format:'png'});
  await fs.writeFile(path.join(path.dirname(fixture),mode+'.png'),Buffer.from(screenshot.data,'base64'));
  if (!finished) {
    // Lock or switch with a new batch in flight. Its late result must not replace section 32.
    await click('Resume text index');
    await wait("window.__TAURI_INTERNALS__.invoke('next_section').then(n=>n===48)");
    const select = id => evaluate(`(()=>{
      const picker=document.querySelector('[aria-label="Current family profile"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(picker,${JSON.stringify(id)});
      picker.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    })()`);
    if (switching) {
      await select(other);
      await wait("!document.body.textContent.includes('Fictional index row')");
    } else {
      await click('Lock preview');
      await wait("!!document.querySelector('.soc-vault-form input')");
    }
    await invoke('release_batch');
    if (switching) {
      assert.equal(await evaluate(`OfflineNativeHistoryQA.loadSnapshot(${JSON.stringify(other)}).then(s=>!s)`),true);
      await select(profile);
      await wait("!!document.querySelector('.soc-vault-form input')");
    }
    assert.equal(await evaluate("document.body.textContent.includes('Fictional index row')"),false);
  } else {
    await evaluate(`(()=>{
      const input=document.querySelector('.soc-local-search input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fictional');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await click('Search text');
    await wait("!!document.querySelector('.soc-local-search .soc-search-results li')");
  }
  console.error(JSON.stringify({mode,partial:state[0],complete:state[1],fictionalDataOnly:true},null,2));
}
