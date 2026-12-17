import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Runs only inside the owned fictional WebView created by verify-native-history.ps1.
export async function checkWorkspaceLifecycle({evaluate,command,checks,bundleText,screenshotDirectory}) {
  const owner='fictional-ui-lifecycle-owner',other='fictional-ui-other-owner',secret='Fictional secret 123456';
  const button=label=>`[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===${JSON.stringify(label)})`;
  const wait=async expression=>{
    for(let i=0;i<160;i++) { if(await evaluate(expression))return; await new Promise(resolve=>setTimeout(resolve,50)); }
    throw Error('Workspace acceptance did not reach: '+expression);
  };
  const click=label=>evaluate(`(()=>{const target=${button(label)};if(!target||target.disabled)throw Error('Unavailable button: '+${JSON.stringify(label)});target.scrollIntoView({block:'nearest'});target.click();return true})()`);
  const fill=values=>evaluate(`(()=>{const fields=[...document.querySelectorAll('.soc-vault-form input')],values=${JSON.stringify(values)};if(fields.length!==values.length)throw Error('Unexpected credential fields');fields.forEach((field,index)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,values[index]);field.dispatchEvent(new Event('input',{bubbles:true}))});return true})()`);
  const submit=()=>evaluate("document.querySelector('.soc-vault-form').requestSubmit();true");
  const locked=()=>wait(`!!${button('Unlock')}&&!${button('Unlock')}.disabled`);
  const visible="document.body.textContent.includes('Fictional native record')";
  const gate=()=>evaluate(`(()=>{
    const original=crypto.subtle.deriveKey.bind(crypto.subtle);window.__qaOriginalDerive=original;window.__qaKeyJobs=[];
    crypto.subtle.deriveKey=(...args)=>{let release;const pending=new Promise(resolve=>{release=resolve}),job={release,finished:false};window.__qaKeyJobs.push(job);return pending.then(()=>original(...args)).finally(()=>{job.finished=true})};
    if(crypto.subtle.deriveKey===original)throw Error('Could not gate derivation');return true;
  })()`);
  const release=index=>evaluate(`window.__qaKeyJobs[${index}].release();true`);
  const restore=()=>evaluate('crypto.subtle.deriveKey=window.__qaOriginalDerive;true');

  const revision=await evaluate(`(async()=>{
    const q=OfflineNativeHistoryQA,s=window.__offlineNativeSession,archive=await q.unseal(s.owner,s.snapshot,s.key);
    const salt=crypto.getRandomValues(new Uint8Array(16)),key=await q.deriveKey(${JSON.stringify(secret)},salt);
    const snapshot=await q.seal(${JSON.stringify(owner)},archive,key,salt);await q.saveSnapshot(${JSON.stringify(owner)},snapshot,null);
    const history=await q.HistoryImportSession.open(${JSON.stringify(owner)},snapshot,key,new AbortController().signal);
    await history.step(s.sourcePath);const imported=await history.step(s.sourcePath);
    if(imported.manifest.records!==501||!imported.manifest.completed)throw Error('Fictional UI history fixture did not finish');
    const first=q.createProfile([],'Fictional Alex',()=>${JSON.stringify(owner)},Date.now());
    const second=q.createProfile([first],'Fictional Robin',()=>${JSON.stringify(other)},Date.now());
    q.persistProfileCatalog([first,second],first.id);return snapshot.revision;
  })()`);
  await evaluate('setTimeout(()=>location.reload(),0);true');
  await wait(`document.readyState==='complete'&&document.querySelector('[aria-label="Current family profile"]')?.value===${JSON.stringify(owner)}&&!!document.querySelector('.soc-vault-form')`);
  await evaluate(bundleText+'\n;true');await locked();assert.equal(await evaluate(visible),false);
  checks.push('Actual packaged Offline opens the fictional saved workspace locked');

  await gate();await fill([secret]);await submit();await wait('window.__qaKeyJobs.length===1');
  await click('Cancel unlock');await locked();assert.equal(await evaluate(visible),false);
  await fill([secret]);await submit();await wait('window.__qaKeyJobs.length===2');
  await release(0);await wait('window.__qaKeyJobs[0].finished');
  assert.equal(await evaluate(visible),false);
  assert.equal(await evaluate(`!!${button('Unlock')}?.disabled&&!!${button('Cancel unlock')}&&!${button('Cancel unlock')}.disabled`),true);
  checks.push('Cancelled unlock cannot reveal plaintext or finish a newer pending unlock');

  if(screenshotDirectory) {
    await fs.mkdir(screenshotDirectory,{recursive:true});
    for(const [name,width,theme] of [['desktop',1320,'light'],['narrow-dark',600,'dark']]) {
      await command('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
      await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme},{name:'prefers-reduced-motion',value:'reduce'}]});
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))).then(()=>true)');
      const rect=await evaluate(`(()=>{const r=${button('Cancel unlock')}.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth}})()`);
      assert.ok(rect.left>=0&&rect.right<=rect.width&&rect.top>=0&&rect.bottom<=820,'Cancel unlock must remain visible');
      const colors=await evaluate(`({foreground:getComputedStyle(${button('Cancel unlock')}).color,background:getComputedStyle(document.querySelector('.soc-topbar')).backgroundColor})`);
      const luminance=color=>color.match(/[\d.]+/g).slice(0,3).map(Number).map(value=>{value/=255;return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4}).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);
      const foreground=luminance(colors.foreground),background=luminance(colors.background);
      assert.ok((Math.max(foreground,background)+0.05)/(Math.min(foreground,background)+0.05)>=4.5,'Cancel unlock must have readable text contrast');
      const screenshot=await command('Page.captureScreenshot',{format:'png'});
      await fs.writeFile(path.join(screenshotDirectory,`workspace-cancel-unlock-${name}.png`),Buffer.from(screenshot.data,'base64'));
    }
    await command('Emulation.setDeviceMetricsOverride',{width:1320,height:820,deviceScaleFactor:1,mobile:false});
    await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
  }
  const dashboard="!!document.querySelector('.dash-counts')";
  await release(1);await wait(dashboard);await restore();
  assert.equal(await evaluate(visible),false);
  await click('Saved batches');
  await wait("document.querySelector('.dash-counts strong')?.textContent==='501'");
  await evaluate("document.querySelector('.dash-counts button').click();true");
  await wait(visible);
  await click('Dashboard');
  await wait("!!document.querySelector('.dash-links button')");
  await evaluate("document.querySelector('.dash-links button').click();true");
  await wait("!!document.querySelector('.soc-saved-timeline .soc-post-text')");
  await click('Preview');await wait("!!document.querySelector('.soc-feed-main .soc-post-text')&&!document.querySelector('.soc-saved-timeline')");
  await click('Dashboard');await click('Clear recent');
  await wait("!document.querySelector('.dash-links')");
  await click('Preview');await wait(dashboard);
  checks.push('Dashboard opens first, counts 501 saved posts and restores or clears a recent saved page');
  checks.push('A fresh unlock after cancellation opens the correct protected workspace');

  const section=name=>evaluate(`[...document.querySelectorAll('.soc-nav-item')].find(item=>item.querySelector('span').textContent===${JSON.stringify(name)}).click();true`);
  await section('Photos & videos');
  await wait("document.querySelector('.soc-photo-help')?.textContent.includes('verifies the file')");
  assert.equal(await evaluate("document.querySelector('.soc-photo-open')?.disabled"),true);
  assert.equal(await evaluate("document.querySelector('.soc-photo-open img, .soc-photo-open canvas')===null"),true);
  await command('Emulation.setDeviceMetricsOverride',{width:900,height:620,deviceScaleFactor:1,mobile:false});
  const reachable=await evaluate(`(async()=>{
    const sidebar=document.querySelector('.soc-sidebar'), nav=sidebar.querySelector('.soc-nav');
    const entries=[...nav.querySelectorAll('button')];
    if(!entries.length || nav.scrollHeight>nav.clientHeight+1)return false;
    for(const control of [...entries,sidebar.querySelector('.soc-restore-nav')]) {
      control.focus();
      await new Promise(requestAnimationFrame);
      const rect=control.getBoundingClientRect();
      if(document.activeElement!==control || rect.top<0 || rect.bottom>innerHeight || rect.height<36)return false;
    }
    sidebar.scrollTop=0;
    return sidebar.scrollWidth<=sidebar.clientWidth+1;
  })()`);
  assert.ok(reachable,'Every library section and restore control must be reachable at 900 × 620');
  checks.push('Minimum-size keyboard navigation keeps the full section list and restore control reachable');
  for(const width of [1320,900,600]) {
    await command('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))).then(()=>true)');
    if(width===600)await wait("document.querySelector('.soc-sidebar').getBoundingClientRect().right<=1");
    assert.equal(await evaluate(`[...document.querySelectorAll('.soc-top-controls button,.soc-photo-toolbar button')].every(item=>{
      const rect=item.getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth&&rect.width>0;
    })`),true,'Media controls must fit at '+width);
    if(screenshotDirectory) {
      const screenshot=await command('Page.captureScreenshot',{format:'png'});
      await fs.writeFile(path.join(screenshotDirectory,`media-reconnect-${width}.png`),Buffer.from(screenshot.data,'base64'));
    }
  }
  await command('Emulation.setDeviceMetricsOverride',{width:1320,height:820,deviceScaleFactor:1,mobile:false});
  await section('My timeline');await wait(visible);
  checks.push('Saved previews show reconnect guidance and withhold image bytes until verified');

  await click('Change PIN or passphrase');await wait("document.querySelectorAll('.soc-vault-form input').length===2");
  await gate();await fill(['Fictional changed secret','Fictional changed secret']);await submit();await wait('window.__qaKeyJobs.length===1');
  if(screenshotDirectory) {
    const screenshot=await command('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(path.join(screenshotDirectory,'workspace-lock-during-credential-work.png'),Buffer.from(screenshot.data,'base64'));
  }
  await click('Lock preview');await locked();await release(0);await wait('window.__qaKeyJobs[0].finished');await restore();
  assert.equal(await evaluate(visible),false);
  assert.equal(await evaluate(`OfflineNativeHistoryQA.loadSnapshot(${JSON.stringify(owner)}).then(item=>item.revision)`),revision);
  checks.push('Lock during credential work hides records and preserves the saved revision');

  await fill([secret]);await submit();await wait(dashboard);
  assert.equal(await evaluate("!!document.querySelector('.dash-links')"),false);
  await section('My timeline');await wait(visible);
  await click('Change PIN or passphrase');await wait("!!document.querySelector('.soc-vault-form select')");
  await evaluate("(()=>{const select=document.querySelector('.soc-vault-form select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'pin');select.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
  await fill(['87654321','87654321']);await submit();await locked();
  assert.equal(await evaluate(`OfflineNativeHistoryQA.loadSnapshot(${JSON.stringify(owner)}).then(item=>item.credential)`),'pin');
  await fill(['87654321']);await submit();await wait(dashboard);
  assert.equal(await evaluate("!!document.querySelector('.dash-links')"),false);
  await section('My timeline');await wait(visible);
  checks.push('Successful PIN rotation locks the workspace and the new PIN unlocks it');

  const bookmark=".soc-post .favorite-button";
  await wait(`!!document.querySelector('${bookmark}:enabled')`);
  await evaluate(`document.querySelector('${bookmark}').click();true`);
  await wait(`document.querySelector('${bookmark}:enabled')?.getAttribute('aria-pressed')==='true'`);
  await click('Dashboard');
  await wait("!!document.querySelector('.dash-collections')");
  await evaluate("document.querySelector('.dash-collections summary').click();true");
  await click('Organize');
  await wait("!!document.querySelector('.favorite-row input')");
  await evaluate("document.querySelector('.favorite-row input').value='Fictional outings';document.querySelector('.favorite-row form').requestSubmit();true");
  await wait("document.querySelector('.favorite-row')?.textContent.includes('Fictional outings') && !document.querySelector('.favorite-row input')");

  await evaluate(`(()=>{const select=document.querySelector('[aria-label="Current family profile"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(other)});select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await wait("document.body.textContent.includes('Every memory has a place')");assert.equal(await evaluate(visible),false);
  await evaluate(`(()=>{const select=document.querySelector('[aria-label="Current family profile"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(owner)});select.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  await locked();assert.equal(await evaluate(visible),false);
  checks.push('Switching family members hides records and returning requires another unlock');
  assert.equal(await evaluate("document.body.textContent.includes('Fictional outings')"),false);
  await fill(['87654321']);await submit();await wait(dashboard);
  await wait("document.querySelector('.favorite-row')?.textContent.includes('Fictional outings')");
  await evaluate("document.querySelector('.dash-collections summary').click();document.querySelector('.favorite-row button').click();true");
  await wait(`document.querySelector('${bookmark}')?.getAttribute('aria-pressed')==='true'`);
  await evaluate(`document.querySelector('${bookmark}').click();true`);
  await wait(`document.querySelector('${bookmark}:enabled')?.getAttribute('aria-pressed')==='false'`);
  await click('Lock preview');await locked();
  checks.push('Favorite survives profile switching and unlock, reopens the post and can be removed');
  return {owner,other,secret,button,wait,click,fill,submit,locked,visible};
}
