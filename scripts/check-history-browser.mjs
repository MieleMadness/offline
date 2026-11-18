import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Actual packaged UI; all profiles, records and source documents are fictional.
export async function checkHistoryBrowser({evaluate,command,checks,screenshotDirectory,owner,other,button,wait,click,fill,submit,locked}) {
  const count="document.querySelectorAll('[data-history-row]').length";
  const first="document.querySelector('[data-history-row] .soc-history-body')?.textContent";
  await command('Emulation.setFocusEmulationEnabled',{enabled:true});
  await fill(['87654321']);await submit();await wait(`!!${button('Lock preview')}`);
  await evaluate(`${button('Saved history')}.scrollIntoView({block:'nearest'});${button('Saved history')}.focus();true`);
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
  await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await wait(`${count}===25`);
  assert.equal(await evaluate(first),'Fictional native record 0');
  assert.equal(await evaluate("document.querySelector('.soc-top-search')===null"),true);
  assert.ok((await evaluate("document.querySelector('.soc-history-status').textContent")).includes('501'));
  await click('Next records');await wait(`${first}==='Fictional native record 25'`);
  assert.equal(await evaluate(count),25);
  checks.push('Keyboard navigation opens saved history and record paging mounts at most 25 rows');

  await click('Next batch');await wait(`${count}===1&&${first}==='Fictional native record 500'`);
  await wait("document.activeElement===document.querySelector('.soc-history-source h2')");
  assert.ok((await evaluate("document.querySelector('.soc-history-source').textContent")).includes('posts/your_posts_1.json'));
  await evaluate("(()=>{const field=document.querySelector('#history-batch-number');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'1');field.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
  await click('Go');await wait(`${count}===25&&${first}==='Fictional native record 0'`);
  checks.push('Native 500+1 history and source receipts survive PIN rotation and support direct batch navigation');

  if(screenshotDirectory) {
    await evaluate("document.querySelector('.soc-scroll').scrollTop=0;true");
    const screenshot=await command('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(screenshotDirectory,'saved-history-desktop.png'),Buffer.from(screenshot.data,'base64'));
  }
  await evaluate(`(()=>{
    const original=crypto.subtle.decrypt.bind(crypto.subtle);window.__historyOriginalDecrypt=original;
    window.__historyReadStarted=false;window.__historyReadFinished=false;
    crypto.subtle.decrypt=(...args)=>{window.__historyReadStarted=true;return new Promise(resolve=>{window.__historyReadRelease=resolve}).then(()=>original(...args)).finally(()=>{window.__historyReadFinished=true})};return true;
  })()`);
  await click('Next batch');await wait('window.__historyReadStarted');
  await click('Lock preview');await locked();
  await evaluate('crypto.subtle.decrypt=window.__historyOriginalDecrypt;window.__historyReadRelease();true');
  await wait('window.__historyReadFinished');
  assert.equal(await evaluate(count),0);assert.equal(await evaluate(`${button('Saved history')}.disabled`),true);
  checks.push('Lock removes saved rows and a late decrypted batch cannot reopen the view');

  // Seed an independent empty encrypted workspace, then exercise its empty state.
  await evaluate(`(async()=>{
    const q=OfflineNativeHistoryQA,saved=await q.loadSnapshot(${JSON.stringify(owner)});
    const keyA=await q.deriveKey('87654321',saved.salt),archive=await q.unseal(${JSON.stringify(owner)},saved,keyA);
    const empty={...archive,social:{...archive.social,posts:[],conversations:[],dataCategories:[]}};
    const salt=crypto.getRandomValues(new Uint8Array(16)),key=await q.deriveKey('Fictional Robin secret 123',salt);
    const snapshot=await q.seal(${JSON.stringify(other)},empty,key,salt);await q.saveSnapshot(${JSON.stringify(other)},snapshot,null);
    window.__historyRobin={key,snapshot,source:archive.sourceSha256};return true;
  })()`);
  await evaluate(`(()=>{const select=document.querySelector('[aria-label="Current family profile"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(other)});select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await locked();await fill(['Fictional Robin secret 123']);await submit();await wait(`!!${button('Lock preview')}`);
  await click('Saved history');await wait("document.body.textContent.includes('No additional history saved')");
  assert.equal(await evaluate(count),0);
  checks.push('Another unlocked family member sees only their own empty saved-history state');

  // These manual encrypted receipt fixtures exercise the consumer, not native parsing.
  await evaluate(`(async()=>{
    const q=OfflineNativeHistoryQA,s=window.__historyRobin,store=await q.HistoryStore.open(${JSON.stringify(other)},s.snapshot,s.key);
    const rows=[{kind:'data',id:'fictional-private',value:{record:{title:'Fictional private title',detail:'Fictional private detail',timestamp:null,sourcePath:'account/fictional.json'}}},
      {kind:'message',id:'fictional-markup',value:{title:'Fictional chat',sourcePath:'messages/fictional.json',message:{sender:'Fictional Robin',timestamp:null,text:'<img src=x onerror="window.__offlineHistoryInjected=true">'}}},
      ...Array.from({length:24},(_,i)=>({kind:'post',id:'fictional-row-'+i,value:{text:'Fictional stored review '+i}}))];
    const cursor=JSON.stringify({version:2,parserRevision:'offline.facebook-records.v2',owner:${JSON.stringify(other)},epoch:s.snapshot.epoch,sourceSha256:s.source,document:1,offset:0});
    const receipt={version:1,parserRevision:'offline.facebook-records.v2',requestCursor:null,documentIndex:0,candidateFiles:2,document:{entryIndex:3,sourcePath:'account/fictional.json',format:'JSON'},diagnostic:null};
    const first=await store.append(s.source,null,rows,cursor,receipt);
    await store.append(s.source,first.checkpoint,[],null,{...receipt,requestCursor:cursor,documentIndex:1,document:{entryIndex:4,sourcePath:'account/damaged.json',format:'JSON'},diagnostic:'invalid-json'});return true;
  })()`);
  await evaluate("[...document.querySelectorAll('.soc-nav-item')].find(item=>item.querySelector('span')?.textContent==='My timeline').click();true");
  await click('Saved history');await wait(`${count}===25`);
  assert.equal(await evaluate("document.querySelector('.soc-history-records').textContent.includes('Fictional private title')"),false);
  assert.equal(await evaluate("document.querySelector('.soc-history-records img')===null&&!window.__offlineHistoryInjected"),true);
  assert.ok((await evaluate("document.querySelector('.soc-history-records').textContent")).includes('<img src=x'));
  await click('Show data record');await wait("document.querySelector('.soc-history-records').textContent.includes('Fictional private detail')");
  await click('Next records');await wait(`${count}===1`);await click('Previous records');await wait(`${count}===25`);
  assert.equal(await evaluate("document.querySelector('.soc-history-records').textContent.includes('Fictional private title')"),false);
  checks.push('Account details require reveal, paging clears consent and exported markup stays inert text');

  await click('Next batch');await wait("document.querySelector('.soc-history-source')?.textContent.includes('could not be decoded as JSON')");
  assert.equal(await evaluate(count),0);
  if(screenshotDirectory) {
    await command('Emulation.setDeviceMetricsOverride',{width:600,height:820,deviceScaleFactor:1,mobile:false});
    await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'},{name:'prefers-reduced-motion',value:'reduce'}]});
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))).then(()=>true)');
    await wait("document.querySelector('.soc-sidebar').getBoundingClientRect().right<=1");
    await evaluate("document.querySelector('.soc-scroll').scrollTop=0;true");
    assert.equal(await evaluate("document.querySelector('.soc-history-page').scrollWidth<=document.querySelector('.soc-history-page').clientWidth"),true);
    assert.equal(await evaluate(`(()=>{const r=${button('Lock preview')}.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})()`),true);
    const screenshot=await command('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(screenshotDirectory,'saved-history-diagnostic-narrow-dark.png'),Buffer.from(screenshot.data,'base64'));
  }
  checks.push('A zero-record batch retains its encrypted source warning without claiming complete decoding');
}
