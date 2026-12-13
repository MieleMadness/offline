import {checkDuplicateReview} from "./check-duplicate-review.mjs";
import {checkSavedSearch} from "./check-saved-search.mjs";
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// The test-only build replaces the operating system file picker. All history
// operations use production React controls, native ZIP verification and IndexedDB.
const harness = `
  import {createRoot} from "react-dom/client";
  import SocialApp from "./src/SocialApp";
  import {invoke} from "@tauri-apps/api/core";
  import {createProfile,persistProfileCatalog} from "./src/profiles";
  import {seal,saveSnapshot,loadSnapshot,deriveKey} from "./src/vault";
  import {HistoryStore} from "./src/history-store";
  export async function mount(path,expected,first) {
    const owner="fictional-history-import";
    const secret="Fictional history passphrase";
    let snapshot=await loadSnapshot(owner);
    if (!!snapshot===first) throw Error("Unexpected initial workspace");
    const salt=snapshot?.salt ?? crypto.getRandomValues(new Uint8Array(16));
    const key=await deriveKey(secret,salt);
    if(first) {
      const result=await invoke("read_profile_archive",{jobId:await invoke("reserve_import"),path});
      await invoke("close_media_source",{token:result.token});
      if (result.archive.sourceSha256!==expected) throw Error("Source mismatch");
      const profile=createProfile([],"Fictional Morgan",()=>owner,1);
      persistProfileCatalog([profile],owner);
      snapshot=await seal(owner,result.archive,key,salt);
      await saveSnapshot(owner,snapshot,null);
    }
    window.inspectHistory=async()=>{
      const store=await HistoryStore.open(owner,snapshot,key);
      const head=await store.checkpoint();
      if (!head) return null;
      const {pages,records,completed,totals}=head.manifest;
      return [pages,records,completed,totals.skipped,totals.unsupported];
    };
    window.verifyRows=async()=>{
      const store=await HistoryStore.open(owner,snapshot,key);
      let ordinal=0, messages=0, account=0;
      const {manifest}=await store.checkpoint();
      for(let index=0;index<manifest.pages;index++){
        const rows=await store.page(index);
        for(const row of rows){
          if(row.kind==="data") {
            if(row.sourceOrdinal!==account || row.value.record.detail!=="Private fixture value "+account) throw Error("Wrong account record");
            account++;
            continue;
          }
          if(row.kind==="message") {
            if(row.value.sourcePath.endsWith("morgan_group/message_1.json") &&
                row.value.message.text!=="Fictional message "+(12000-row.sourceOrdinal)) throw Error("Wrong message position");
            messages++;
            continue;
          }
          const paired=ordinal>=600 && ordinal<=625 || ordinal>=1600 && ordinal<=1650;
          const day=Math.min(625,ordinal%1000)-599;
          const text=paired ? "Fictional field journal, day "+day+". We took the riverside trail home." : "Fictional history row "+ordinal;
          if(row.sourceOrdinal!==(ordinal<1000 ? ordinal : ordinal-1000) || row.value.text!==text ||
            row.value.sourcePath!==(ordinal<1000 ? "posts/your_posts_1.json" : "posts/your_posts_4.json")) throw Error("Wrong history position");
          ordinal++;
        }
      }
      return [ordinal,messages,account];
    };
    window.chooseFixture=path;
    window.gateDigest=()=>{
      const original=crypto.subtle.digest.bind(crypto.subtle);
      window.resumeDigest=null;
      crypto.subtle.digest=async (...args)=>{
        crypto.subtle.digest=original;
        await new Promise(resolve=>{window.resumeDigest=resolve});
        return original(...args);
      };
    };
    const root=document.createElement("div");
    document.getElementById("root").replaceWith(root);
    root.id="root";
    createRoot(root).render(<SocialApp/>);
    return true;
  }
`;

export async function checkImportRestart({mode, evaluate, command, fixture, build, root}) {
  const first=mode==='history-start';
  const file=path.join(path.dirname(fixture),'history.zip');
  const hash=async()=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const expected=await hash();
  const bundle=await build({
    stdin:{contents:harness,loader:'tsx',resolveDir:root},bundle:true,write:false,format:'iife',
    globalName:'OfflineImportQA',platform:'browser',jsx:'automatic',loader:{'.css':'empty','.txt':'text','.md':'text','.wasm':'empty'},
    define:{'process.env.NODE_ENV':'"production"','import.meta.env.BASE_URL':'"/"'},
    plugins:[{name:'fictional-picker',setup(api){
      api.onResolve({filter:/^@tauri-apps\/plugin-dialog$/},()=>({path:'picker',namespace:'qa-picker'}));
      api.onLoad({filter:/.*/,namespace:'qa-picker'},()=>({contents:
        'export const open=async()=>window.chooseFixture;export const save=async()=>null;'}));
    }}],
  });
  await evaluate(bundle.outputFiles[0].text+'\n;true');
  await evaluate(`OfflineImportQA.mount(${JSON.stringify(file)},${JSON.stringify(expected)},${first})`);
  const wait=async expr=>{
    for(let n=0;n<1200;n++){
      if(await evaluate(expr)) return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('Import acceptance did not reach '+expr+' '+await evaluate("document.body.innerText.slice(0,1200)"));
  };
  const button=label=>`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled)`;
  const click=async label=>{
    await wait('!!'+button(label));
    await evaluate(button(label)+'.click();true');
  };
  const unlock=async()=>{
    await wait("!!document.querySelector('.soc-vault-form input')");
    await evaluate(`(()=>{
      const input=document.querySelector('.soc-vault-form input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fictional history passphrase');
      input.dispatchEvent(new Event('input',{bubbles:true}));return true;
    })()`);
    await click('Unlock');
    await click('Saved history');
  };
  const release=()=>evaluate("window.resumeDigest();true");
  const gate=async label=>{
    await evaluate("window.gateDigest();true");
    await click(label);
    await wait('!!window.resumeDigest');
  };
  const state="document.querySelector('.soc-history-status')?.textContent";
  await unlock();
  if(first) {
    await evaluate('window.chooseFixture='+JSON.stringify(fixture)+';true');
    await click('Start history import');
    await wait("document.querySelector('.soc-history-error')?.textContent.includes('differs')");
    assert.equal(await evaluate('inspectHistory()'),null);
    await evaluate('window.chooseFixture='+JSON.stringify(file)+';true');
    await gate('Start history import');
    await click('Cancel import');  await release();
    await wait('!!'+button('Start history import'));
    assert.equal(await evaluate('inspectHistory()'),null);

    await gate('Start history import');
    await evaluate("[...document.querySelectorAll('.soc-nav-item')].find(item=>item.querySelector('span')?.textContent==='My timeline').click();true");
    await wait("!document.querySelector('.soc-history-page')");
    await release();
    await click('Saved history');
    await wait('!!'+button('Start history import'));
    assert.equal(await evaluate('inspectHistory()'),null);
    await gate('Start history import');
    await click('Pause import'); await release();
    await wait('!!'+button('Resume import'));
    assert.deepEqual(await evaluate('inspectHistory()'),[1,500,false,0,0]);
    await gate('Resume import');
    await click('Lock preview'); await release();
    await wait("!!document.querySelector('.soc-vault-form input')");
    assert.deepEqual(await evaluate('inspectHistory()'),[1,500,false,0,0]);
    assert.equal(await evaluate("!!document.querySelector('[data-history-row]')"),false);
    await unlock();
    await wait('!!'+button('Resume import'));
  } else {
    assert.deepEqual(await evaluate('inspectHistory()'),[1,500,false,0,0]);
    await click('Import one batch');
    await wait(state+"?.includes(new Intl.NumberFormat().format(1000)+' saved records')");
    await wait('!!'+button('Resume import'));
    assert.deepEqual(await evaluate('inspectHistory()'),[2,1000,false,0,0]);
    await click('Resume import');
    await wait(state+"?.includes('Source scan ended')");
    await wait("!!document.querySelector('.soc-history-batches')");
    assert.deepEqual(await evaluate('inspectHistory()'),[76,23184,true,1,1]);
    assert.deepEqual(await evaluate('verifyRows()'),[10251,12028,905]);
    assert.equal(await evaluate('!!'+button('Resume import')),false);
    await click('Next batch');
    await wait("document.querySelector('[data-history-row] .soc-history-body')?.textContent==='Fictional history row 500'");
  }
  await command('Emulation.setDeviceMetricsOverride',{width:first?900:600,height:820,deviceScaleFactor:1,mobile:false});
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:first?'light':'dark'}]});
  await evaluate("document.querySelector('.soc-scroll').scrollTop=0;new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
  assert.ok(await evaluate("document.querySelector('.soc-history-page').scrollWidth<=document.querySelector('.soc-history-page').clientWidth+1"));
  if(!first) await wait("document.querySelector('.soc-sidebar').getBoundingClientRect().right<=1");
  const screenshot=await command('Page.captureScreenshot',{format:'png'});
  await fs.writeFile(path.join(path.dirname(fixture),mode+'.png'),Buffer.from(screenshot.data,'base64'));
  await checkDuplicateReview({first,click,wait,command,evaluate,fixture,unlock});
  if(first){
    await click("Search saved library");
    await wait("!!document.querySelector('.soc-saved-search')");
    await evaluate(`(()=>{
      const input=document.querySelector('input[placeholder="Search saved library"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fictional');
      input.dispatchEvent(new Event('input',{bubbles:true}));return true;
    })()`);
    await wait("document.querySelector('.soc-saved-search .soc-search-summary strong')?.textContent==='500 matches'");
    await click("Continue in Saved history");
  }
  await click('View saved timeline');
  const topPost = "document.querySelector('.soc-saved-timeline .soc-post-text')?.textContent";
  const expectRow = n => wait(topPost+"==='Fictional history row "+n+"'");
  await expectRow(first ? 499 : 10249);
  if(!first) assert.ok(await evaluate("document.querySelector('.soc-saved-timeline article .soc-post-counts').textContent.includes('Likes 47')"));
  assert.equal(await evaluate("document.querySelectorAll('.soc-saved-timeline article').length"),25);
  assert.equal(await evaluate("document.querySelector('.soc-timeline-info').textContent.includes('Partial import')"),first);
  assert.ok(await evaluate("[...document.querySelectorAll('.soc-topbar,.soc-feed-main,.soc-timeline-pages')].every(el=>el.scrollWidth<=el.clientWidth+1)"));
  const timeline=await command('Page.captureScreenshot',{format:'png'});
  await fs.writeFile(path.join(path.dirname(fixture),mode.replace('history','timeline')+'.png'),Buffer.from(timeline.data,'base64'));
  await click('Dashboard');
  await click('Saved batches');
  await wait("document.querySelector('.dash-counts strong')?.textContent===new Intl.NumberFormat().format("+(first?500:10251)+")");
  assert.equal(await evaluate("document.querySelector('.dash').textContent.includes('Partial import')"),first);
  assert.equal(await evaluate("/Private fixture value|Fictional profile note|Fictional history row/.test(document.querySelector('.dash').textContent)"),false);
  const expectedViews=first?1875:2375;
  assert.equal(await evaluate("document.querySelector('.dash-engagement tbody td').textContent===new Intl.NumberFormat().format("+expectedViews+")"),true);
  assert.equal(await evaluate("document.querySelector('.dash-engagement tbody tr:nth-child(2) td').textContent"),first?'0':'47');
  if(!first) {
    for(const [theme,width] of [['light',1320],['dark',900],['dark',375]]) {
      await command('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
      await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme},{name:'prefers-reduced-motion',value:'reduce'}]});
      await evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
      assert.ok(await evaluate("[...document.querySelectorAll('.dash,.dash-counts,.dash-links,.dash-columns,.dash-engagement')].every(el=>el.scrollWidth<=el.clientWidth+1)"));
      await evaluate("document.querySelector('.dash-engagement').scrollIntoView({block:'center'});new Promise(r=>requestAnimationFrame(()=>r(true)))");
      const detail=await command('Page.captureScreenshot',{format:'png'});
      await fs.writeFile(path.join(path.dirname(fixture),'engagement-'+width+'.png'),Buffer.from(detail.data,'base64'));
      await evaluate("document.querySelector('.soc-scroll').scrollTop=0;new Promise(r=>requestAnimationFrame(()=>r(true)))");
      const shot=await command('Page.captureScreenshot',{format:'png'});
      await fs.writeFile(path.join(path.dirname(fixture),'dashboard-'+width+'.png'),Buffer.from(shot.data,'base64'));
    }
    await command('Emulation.setDeviceMetricsOverride',{width:600,height:820,deviceScaleFactor:1,mobile:false});
    await evaluate("document.querySelector('.dash-bars button').click();true");
    await wait("document.querySelectorAll('.dash-bars [role=img]').length===12");
  }
  if(first) await evaluate("document.querySelector('.dash-links button').click();true");
  else await evaluate("document.querySelector('.dash-engagement tbody tr:nth-child(2) button').click();true");
  await expectRow(first ? 499 : 10249);
  if(!first) await wait("document.activeElement.closest('article')?.querySelector('.soc-post-counts')?.textContent.includes('Likes 47')");
  const change=async(selector,value)=>evaluate(`(()=>{
    const field=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)});
    field.dispatchEvent(new Event(field.tagName==='INPUT'?'input':'change',{bubbles:true}));
    return true;
  })()`);
  if (!first) {
    await click('Next');
    await expectRow(10224);
    await click('Dashboard');
    await wait("!!document.querySelector('.dash-links button')");
    await evaluate("document.querySelector('.dash-links button').click();true");
    await expectRow(10224);
    await click('View source');
    await wait("document.activeElement.querySelector('.soc-history-body')?.textContent==='Fictional history row 10224'");
    await click('Back to saved post');
    await expectRow(10224);
    await wait("document.activeElement.textContent==='View source'");
    assert.equal(await evaluate("document.querySelector('.soc-timeline-pages input').value"),'2');
    await change('.soc-timeline-pages input','411');
    await click('Go');
    await expectRow(10250);
    assert.equal(await evaluate("document.querySelectorAll('.soc-saved-timeline article').length"),1);
    await change('[aria-label="Sort saved posts"]','oldest');
    await expectRow(0);
    await change('[aria-label="Filter saved posts by year"]','unknown');
    await expectRow(10250);
    await change('[aria-label="Filter saved posts by year"]','all');
    await expectRow(0);
    await change('input[placeholder="Search saved posts"]','ROW 10249');
    await expectRow(10249);
    assert.equal(await evaluate("document.querySelectorAll('.soc-saved-timeline article').length"),1);
    await click('View source');
    await wait("document.activeElement.querySelector('.soc-history-body')?.textContent==='Fictional history row 10249'");
    // Balanced reads interleave 25 chat batches and 2 account batches between post files.
    assert.equal(await evaluate("document.querySelector('#history-batch-number').value"),'48');
    assert.ok(await evaluate("document.querySelector('.soc-history-source').textContent.includes('posts/your_posts_4.json')"));
    await click('Back to saved post');
    await expectRow(10249);
    await wait("document.activeElement.textContent==='View source'");
    assert.equal(await evaluate("document.querySelector('select[aria-label^=Sort]').value"),'oldest');
    assert.equal(await evaluate("document.querySelector('input[type=search]').value"),'ROW 10249');
    await click('View source');
    await click('View saved conversations');
    const firstMessage="document.querySelector('.soc-saved-messages .soc-message-bubble p')?.textContent";
    const expectText=text=>wait(firstMessage+"==="+JSON.stringify(text));
    await expectText('Earlier HTML message');
    const threadSelector='.soc-saved-messages .soc-thread';
    assert.equal(await evaluate("document.querySelectorAll('.soc-saved-messages .soc-message').length"),25);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('${threadSelector} strong')].slice(0,2).map(el=>el.textContent)`),
      ['Weekend plans','Weekend plans']);
    for(const theme of ['dark','light']){
      await command('Emulation.setDeviceMetricsOverride',{width:theme==='dark'?600:1360,height:950,deviceScaleFactor:1,mobile:false});
      await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
      await evaluate("document.querySelector('.soc-scroll').scrollTop=0;new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
      assert.ok(await evaluate("[...document.querySelectorAll('.soc-saved-messages,.soc-chat,.soc-chat-messages,.soc-timeline-pages')].every(el=>el.scrollWidth<=el.clientWidth+1)"));
      const shot=await command('Page.captureScreenshot',{format:'png'});
      await fs.writeFile(path.join(path.dirname(fixture),'messages-'+theme+'.png'),Buffer.from(shot.data,'base64'));
    }
    await click('Next');
    await expectText('Fictional message 24');
    await click('Dashboard');
    await wait("document.querySelector('.dash-links strong')?.textContent==='Weekend plans'");
    await evaluate("document.querySelector('.dash-links button').click();true");
    await expectText('Fictional message 24');
    await click('View source');
    await wait("document.activeElement.querySelector('.soc-history-body')?.textContent==='Fictional message 24'");
    await click('Back to saved message');
    await expectText('Fictional message 24');
    await wait("document.activeElement.textContent==='View source'");
    assert.equal(await evaluate("document.querySelector('.soc-timeline-pages input').value"),'2');
    await change('.soc-timeline-pages input','481');
    await click('Go');
    await expectText('Fictional message 11999');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.soc-message-bubble p')].map(el=>el.textContent)"),
      ['Fictional message 11999','Fictional message 12000','Undated HTML message']);
    await change('[aria-label="Sort saved messages"]','newest');
    await expectText('Fictional message 12000');
    await change('[aria-label="Filter saved messages by year"]','unknown');
    await expectText('Undated HTML message');
    await change('[aria-label="Filter saved messages by year"]','all');
    await expectText('Fictional message 12000');
    await evaluate("document.querySelector('.soc-saved-messages input[type=checkbox]').click();true");
    await expectText('Fictional message 101');
    assert.equal(await evaluate("document.querySelectorAll('.soc-message').length"),1);
    await evaluate("document.querySelector('[aria-label=\"Next conversations\"]').click();true");
    await expectText('Club note 24');
    await evaluate("document.querySelector('[aria-label=\"Previous conversations\"]').click();true");
    await expectText('Earlier HTML message');
    await evaluate(`document.querySelectorAll('${threadSelector}')[1].click();true`);
    await expectText('Separate chat');
    assert.equal(await evaluate("document.querySelectorAll('.soc-message').length"),1);
    await change('input[placeholder="Search saved messages"]','Fictional message 11999');
    await expectText('Fictional message 11999');
    await click('Show in conversation');
    await wait("document.activeElement.closest('.soc-message')?.querySelector('.soc-message-bubble p')?.textContent==='Fictional message 11999'");
    assert.equal(await evaluate("document.querySelector('.soc-timeline-pages input').value"),'481');
    assert.equal(await evaluate("document.querySelectorAll('.soc-message').length"),3);
    await change('input[placeholder="Search saved messages"]','EARLIER HTML');
    await expectText('Earlier HTML message');
    assert.equal(await evaluate(`document.querySelectorAll('${threadSelector}').length`),1);
    await click('Preview');
    await wait("!!document.querySelector('.soc-chat-filters')");
    assert.equal(await evaluate("document.body.textContent.includes('Earlier HTML message')"),false);
    await click('Saved messages');
    await expectText('Earlier HTML message');
    await click('Lock preview');
    await wait("!!document.querySelector('.soc-vault-form input')");
    assert.equal(await evaluate("document.body.textContent.includes('Earlier HTML message')"),false);
    await unlock();
    await checkSavedSearch({click,wait,change,evaluate,command,fixture});
  } else {
    // Hold one real encrypted read across lock, then release it after the view is gone.
    await evaluate(`(()=>{
      const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);
      crypto.subtle.decrypt=async (...args)=>{
        crypto.subtle.decrypt=decrypt;
        await new Promise(resolve=>{window.resumeTimeline=resolve});
        return decrypt(...args);
      };
      return true;
    })()`);
    await change('input[placeholder="Search saved posts"]','row 42');
    await wait('!!window.resumeTimeline');
    await click('Lock preview');
    await wait("!!document.querySelector('.soc-vault-form input')");
    await evaluate("window.resumeTimeline();new Promise(r=>setTimeout(()=>r(true),150))");
    assert.equal(await evaluate("document.body.textContent.includes('Fictional history row')"),false);
  }
  assert.equal(await hash(),expected);
  const handle=await fs.open(file,'r+'); await handle.close();
  console.error(JSON.stringify({mode,checkpoint:await evaluate('inspectHistory()'),fictionalDataOnly:true},null,2));
}
