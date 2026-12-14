import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Opt-in Windows acceptance. Only a newly created, fictional browser profile is used.
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const { build } = require('esbuild');
const edgeExecutable = process.env.OFFLINE_EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
await fs.access(edgeExecutable);
const bundle = await build({stdin: {resolveDir: root, contents: `
  export {preparePreviewBackup} from './src/preview-backup';
  export {parseBackup} from './src/backup';
  export {seal,unseal,saveSnapshot,loadSnapshot,deleteSnapshot} from './src/vault';
  export {prepareWorkspaceBackup,openWorkspaceBackup,restoreRecoveredWorkspace} from './src/history-backup';
  export {HistoryImportSession} from './src/history-import';
  export {default as historyReaderContract} from './fixtures/history-reader-v2.json';
  export {default as React} from 'react';
  export {createRoot} from 'react-dom/client';
  export {default as RestoreBackup} from './src/components/RestoreBackup';
  export {HistoryStore} from './src/history-store';
  export * from './src/vault-db';
`}, bundle: true, write: false, format: 'iife', globalName: 'OfflineBackupQA', platform: 'browser', jsx: 'automatic',
  define: {'process.env.NODE_ENV': '"production"'}});
const server = http.createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Offline fictional backup acceptance</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'offline-backup-qa-'));
const browser = spawn(edgeExecutable, [
  '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-component-update',
  '--disable-sync', `--user-data-dir=${profileDir}`, '--remote-debugging-port=0', url,
], {windowsHide: true, stdio: 'ignore'});
let spawnFailure;
browser.on('error', error => { spawnFailure = error; });
let socket;
const requests = new Map();
let sequence = 0;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function command(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { requests.delete(id); reject(Error(`Timed out: ${method}`)); }, 20000);
    requests.set(id, {resolve, reject, timer});
    socket.send(JSON.stringify({id, method, params}));
  });
}
try {
  let port;
  for (let i = 0; i < 80 && !port; i++) {
    if (spawnFailure) throw spawnFailure;
    try { port = (await fs.readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
    catch { await delay(250); }
  }
  assert.ok(port, 'Isolated Edge DevTools must start');
  let page;
  for (let i = 0; i < 40 && !page; i++) {
    page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(item => item.type === 'page' && item.url === url);
    if (!page) await delay(100);
  }
  assert.ok(page, 'Only the owned acceptance page may be used');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = event => {
    const message = JSON.parse(event.data), entry = requests.get(message.id);
    if (!entry) return;
    requests.delete(message.id); clearTimeout(entry.timer);
    message.error ? entry.reject(Error(message.error.message)) : entry.resolve(message.result);
  };
  socket.onclose = () => {
    for (const entry of requests.values()) { clearTimeout(entry.timer); entry.reject(Error('Owned browser closed')); }
    requests.clear();
  };
  let context;
  for (let i = 0; i < 80; i++) {
    context = (await command('Runtime.evaluate', {expression: '({url:location.href,state:document.readyState,secure:isSecureContext})', returnByValue: true})).result.value;
    if (context.url === url && context.state === 'complete' && context.secure) break;
    await delay(100);
  }
  assert.ok(context.url === url && context.state === 'complete' && context.secure, JSON.stringify(context));
  const loaded = await command('Runtime.evaluate', {expression: bundle.outputFiles[0].text + '\n;true', returnByValue: true});
  if (loaded.exceptionDetails) throw Error(loaded.exceptionDetails.exception?.description ?? loaded.exceptionDetails.text);
  await command('Emulation.setDeviceMetricsOverride', {width: 1320, height: 820, deviceScaleFactor: 1, mobile: false});
  const css = await fs.readFile(path.join(root, 'src/social.css'), 'utf8');
  await command('Runtime.evaluate', {expression: `(()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(css)};document.head.append(s)})()`});
  const result = await command('Runtime.evaluate', {awaitPromise: true, returnByValue: true, expression: `(async()=>{
    const q=OfflineBackupQA, checks=[];
    function ok(value,label){if(!value)throw Error(label);checks.push(label)}
    async function blocked(action,match){try{await action()}catch(e){if(match.test(e.message||e.name||''))return;throw e}throw Error('Expected rejection')}
    const profile={id:'fictional-browser-owner',displayName:'Fictional',accent:'#3B748B',createdAt:1};
    const archive={report:{archiveName:'fictional.zip',formatHint:'JSON',totalFiles:0,totalUncompressedBytes:0,displayedFiles:0,entries:[],sections:[]},social:{posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,formatHint:'JSON',filesSkipped:0,warnings:['Private fictional acceptance text']}};
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const snapshot=await q.seal(profile.id,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await new Promise((resolve,reject)=>{
      const request=indexedDB.open(q.VAULT_DATABASE,2);
      request.onupgradeneeded=()=>{request.result.createObjectStore(q.SNAPSHOTS);request.result.createObjectStore(q.HISTORY_HEADS);request.result.createObjectStore(q.HISTORY_PAGES).createIndex('owner','owner')};
      request.onsuccess=()=>{const db=request.result,tx=db.transaction(q.SNAPSHOTS,'readwrite');tx.objectStore(q.SNAPSHOTS).put(snapshot,profile.id);tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}};request.onerror=()=>reject(request.error);
    });
    const migrated=await q.loadSnapshot(profile.id);
    ok(migrated.revision===snapshot.revision&&JSON.stringify([...new Uint8Array(migrated.ciphertext)])===JSON.stringify([...new Uint8Array(snapshot.ciphertext)]),'Vault version-2 migration preserves encrypted snapshot bytes');
    let oldVersionRejected=false;
    await new Promise((resolve,reject)=>{const request=indexedDB.open(q.VAULT_DATABASE,2);request.onerror=()=>{oldVersionRejected=request.error.name==='VersionError';resolve()};request.onsuccess=()=>{request.result.close();reject(Error('Older writer unexpectedly opened an upgraded vault'))}});
    ok(oldVersionRejected,'Vault version gate rejects older writers');
    const content=await q.preparePreviewBackup(profile,snapshot);
    ok(!content.includes('Private fictional acceptance text'),'No plaintext archive text in backup');
    const recovered=q.parseBackup(content);
    ok(JSON.stringify(await q.unseal(profile.id,recovered.snapshot,key))===JSON.stringify(archive),'Encrypted backup round-trip in real Edge IndexedDB');
    const otherId='fictional-other-owner',other=await q.seal(otherId,archive,key,snapshot.salt);
    await q.saveSnapshot(otherId,other,null);
    await (await q.HistoryStore.open(otherId,other,key)).append('b'.repeat(64),null,[],null);
    await q.preparePreviewBackup(profile,snapshot);ok(true,'Other workspace history does not block this workspace');
    const store=await q.HistoryStore.open(profile.id,snapshot,key);
    await store.append('a'.repeat(64),null,[{kind:'post',id:'fictional-post',value:{text:'Fictional history'}}],'next');
    await blocked(()=>q.preparePreviewBackup(profile,snapshot),/additional history/);
    ok((await store.page(0))[0].value.text==='Fictional history','Incomplete history export refused without changing encrypted pages');
    const next=await q.seal(profile.id,archive,key,snapshot.salt);
    await q.saveSnapshot(profile.id,next,snapshot.revision);
    await blocked(()=>q.preparePreviewBackup(profile,snapshot),/workspace changed/);ok(true,'Stale revision rejected');
    await q.preparePreviewBackup(profile,next);ok(true,'Explicit replacement cleanup permits a coherent preview backup');
    await blocked(()=>q.preparePreviewBackup(profile,next,AbortSignal.abort()),/abort/i);ok(true,'Aborted session cannot export');
    const db=await q.openVaultDatabase();
    await new Promise((resolve,reject)=>{const tx=db.transaction(q.HISTORY_PAGES,'readwrite');tx.objectStore(q.HISTORY_PAGES).put({owner:'fictional-wrong-owner'},[profile.id,crypto.randomUUID(),0]);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});db.close();
    await blocked(()=>q.preparePreviewBackup(profile,next),/additional history/);ok(true,'Primary-key probe detects a mislabelled orphan page');
    const fullProfile={...profile,id:'fictional-full-history-owner'};
    const fullSnapshot=await q.seal(fullProfile.id,archive,key,snapshot.salt);
    await q.saveSnapshot(fullProfile.id,fullSnapshot,null);
    const fullStore=await q.HistoryStore.open(fullProfile.id,fullSnapshot,key);
    const row=[{kind:'message',id:'fictional-history-message',value:{text:'Private fictional page'}}];
    const first=await fullStore.append('c'.repeat(64),null,row,'part-1');
    const checkpoint=await fullStore.append('c'.repeat(64),first.checkpoint,row,'resume-after-recovery');
    const fullContent=await q.prepareWorkspaceBackup(fullProfile,fullSnapshot,key);
    ok(JSON.parse(fullContent).version===3&&!fullContent.includes('Private fictional page'),'Version-3 complete history container contains no plaintext records');
    const downgraded=JSON.parse(fullContent);downgraded.version=2;
    await blocked(()=>q.openWorkspaceBackup(q.parseBackup(JSON.stringify(downgraded)),key),/OperationError/i);ok(true,'History container downgrade cannot discard pages');
    const fullRecovery=await q.openWorkspaceBackup(q.parseBackup(fullContent),key);
    await q.deleteSnapshot(fullProfile.id,fullSnapshot.revision);
    const add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(value,...args){if(this.name===q.HISTORY_PAGES&&value.index===1)throw new DOMException('Fictional quota failure','QuotaExceededError');return add.call(this,value,...args)};
    try{await blocked(()=>q.restoreRecoveredWorkspace(fullProfile.id,fullRecovery,key),/Storage is full.*restore the encrypted backup again/)}finally{IDBObjectStore.prototype.add=add}
    ok(await q.loadSnapshot(fullProfile.id)===null,'Real IndexedDB transaction rolls the snapshot back on a later page failure');
    await q.restoreRecoveredWorkspace(fullProfile.id,fullRecovery,key);
    const restored=await q.HistoryStore.open(fullProfile.id,fullRecovery.snapshot,key);
    ok(JSON.stringify(await restored.checkpoint())===JSON.stringify(checkpoint)&&JSON.stringify(await restored.page(1))===JSON.stringify(row),'Complete encrypted history and resume cursor recover in real IndexedDB');
    ok((await restored.append('c'.repeat(64),checkpoint.checkpoint,row,null)).manifest.records===3,'Recovered history can resume without losing earlier pages');
    await blocked(()=>q.restoreRecoveredWorkspace(fullProfile.id,fullRecovery,key),/already has saved data/);ok(true,'Complete recovery cannot replace an occupied workspace');
    const importProfile={...profile,id:'fictional-coordinator-owner'};
    const importArchive={...archive,sourceSha256:q.historyReaderContract.sourceSha256};
    const importSnapshot=await q.seal(importProfile.id,importArchive,key,snapshot.salt);
    await q.saveSnapshot(importProfile.id,importSnapshot,null);
    const reader=async request=>({...structuredClone(q.historyReaderContract),owner:request.owner,epoch:request.epoch});
    const signal=new AbortController();
    const session=await q.HistoryImportSession.open(importProfile.id,importSnapshot,key,signal.signal,reader);
    const imported=await session.step('C:/fictional-import.zip');
    const importStore=await q.HistoryStore.open(importProfile.id,importSnapshot,key);
    ok(imported.manifest.completed&&imported.manifest.records===1&&(await importStore.receipt(0)).parserRevision==='offline.facebook-records.v2','Coordinator commits the Rust/TypeScript Unicode contract and encrypted receipt in real IndexedDB');
    const importContent=await q.prepareWorkspaceBackup(importProfile,importSnapshot,key);
    ok(JSON.parse(importContent).version===4&&!importContent.includes(q.historyReaderContract.document.sourcePath),'Version-4 recovery protects reader receipts and source provenance');
    const importDowngrade=JSON.parse(importContent);importDowngrade.version=3;
    await blocked(()=>q.openWorkspaceBackup(q.parseBackup(JSON.stringify(importDowngrade)),key),/OperationError/i);ok(true,'Reader receipt backups cannot be downgraded to version 3');
    const importRecovery=await q.openWorkspaceBackup(q.parseBackup(importContent),key);
    await q.deleteSnapshot(importProfile.id,importSnapshot.revision);
    await q.restoreRecoveredWorkspace(importProfile.id,importRecovery,key);
    const resumed=await q.HistoryImportSession.open(importProfile.id,importRecovery.snapshot,key,signal.signal,async()=>{throw Error('Completed history must not request another native batch')});
    ok((await resumed.step('C:/fictional-import.zip')).manifest.completed&&JSON.stringify(await (await q.HistoryStore.open(importProfile.id,importRecovery.snapshot,key)).receipt(0))===JSON.stringify(imported.receipt),'Reader receipts and completed checkpoints survive encrypted recovery');
    const cancelledId='fictional-cancelled-reader',cancelledSnapshot=await q.seal(cancelledId,importArchive,key,snapshot.salt);
    await q.saveSnapshot(cancelledId,cancelledSnapshot,null);
    let resolveReader,requested,startReader;const requestedPromise=new Promise(resolve=>startReader=resolve);
    const cancelledSignal=new AbortController();
    const cancelled=await q.HistoryImportSession.open(cancelledId,cancelledSnapshot,key,cancelledSignal.signal,request=>{requested=request;startReader();return new Promise(resolve=>resolveReader=resolve)});
    const late=cancelled.step('C:/fictional-import.zip');await requestedPromise;cancelledSignal.abort();resolveReader(await reader(requested));
    await blocked(()=>late,/abort/i);ok(await (await q.HistoryStore.open(cancelledId,cancelledSnapshot,key)).checkpoint()===null,'An aborted coordinator cannot commit a late native result');
    const retrySignal=new AbortController(),retry=await q.HistoryImportSession.open(cancelledId,cancelledSnapshot,key,retrySignal.signal,reader);
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,...args){if(this.name===q.HISTORY_HEADS)throw new DOMException('Fictional coordinator quota','QuotaExceededError');return put.call(this,value,...args)};
    try{await blocked(()=>retry.step('C:/fictional-import.zip'),/Fictional coordinator quota/)}finally{IDBObjectStore.prototype.put=put}
    const retried=await retry.step('C:/fictional-import.zip');
    ok(retried.manifest.pages===1&&retried.manifest.records===1,'Failed reader commits retry without duplicate pages or records');
    // Component smoke only: native dialog/file reads are mocked to the generated fictional backup.
    window.__TAURI_INTERNALS__={invoke:async command=>{
      if(command==='plugin:dialog|open')return 'fictional.offlinevault';
      if(command==='backup_free_bytes')return 1024*1024*1024;
      if(command==='start_backup_transfer')return ['fictional-transfer',new TextEncoder().encode(fullContent).length];
      if(command==='transfer_backup_chunk')return [new TextEncoder().encode(fullContent).length,fullContent];
      if(command==='end_backup_transfer')return;
      throw Error('Unexpected native command in fictional component test: '+command);
    }};
    const host=document.createElement('div');document.body.append(host);
    q.createRoot(host).render(q.React.createElement(q.RestoreBackup,{getSessionPreview:()=>null,onCancel:()=>{},onRestore:async (_backup,_secret,_preview,signal,report)=>{report({stage:'Verifying backup parts',done:7,total:10,bytes:Math.floor(_backup.size*0.7)});await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))}}));
    let choose;
    for(let i=0;i<80&&!choose;i++){await new Promise(resolve=>setTimeout(resolve,20));choose=[...document.querySelectorAll('button')].find(button=>button.textContent==='Choose backup file')}
    if(!choose)throw Error('Restore component did not render');choose.click();
    for(let i=0;i<80&&!document.querySelector('#soc-recovery-secret');i++)await new Promise(resolve=>setTimeout(resolve,20));
    ok(!!document.querySelector('#soc-recovery-secret')&&document.body.textContent.includes('Encrypted preview and history'),'Restore component identifies a history backup using mocked native reads');
    ok(host.textContent.includes('available for this app'),'Restore shows estimated space and available storage');
    const input=host.querySelector('#soc-recovery-secret');
    const startRestore=async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'fictional');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(resolve=>setTimeout(resolve,40));
      host.querySelector('button[type=submit]').click();
      for(let i=0;i<80&&!host.querySelector('.soc-transfer button');i++)await new Promise(resolve=>setTimeout(resolve,20));
    };
    await startRestore();
    ok(host.querySelector('progress')?.value===70 && host.textContent.includes('Cancel restore'),'Accessible progress and cancellation');
    host.querySelector('.soc-transfer button').click();
    for(let i=0;i<80&&!host.textContent.includes('Restore canceled');i++)await new Promise(resolve=>setTimeout(resolve,20));
    ok(input.value==='' && !input.disabled && host.textContent.includes('Restore canceled'),'Cancellation clears the secret and permits retry');
    await startRestore();
    ok(host.querySelector('progress')?.value===70,'Retry starts a fresh transfer');
    host.querySelector('.soc-transfer').scrollIntoView({block:'center'});
    return {checks,browser:navigator.userAgent,origin:location.origin,fictionalDataOnly:true};
  })()`});
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  assert.equal(result.result.value.checks.length, 27);
  if (process.env.OFFLINE_BACKUP_SCREENSHOT) {
    const capture = await command('Page.captureScreenshot', {format: 'png'});
    await fs.writeFile(process.env.OFFLINE_BACKUP_SCREENSHOT, Buffer.from(capture.data, 'base64'));
  }
  await command('Emulation.setDeviceMetricsOverride', {width:375,height:750,deviceScaleFactor:1,mobile:false});
  const fits=await command('Runtime.evaluate',{expression:"document.querySelector('.soc-transfer').scrollIntoView({block:'center'});document.querySelector('.soc-transfer button').getBoundingClientRect().right<=innerWidth && document.querySelector('.soc-transfer').scrollWidth<=document.querySelector('.soc-transfer').clientWidth",returnByValue:true});
  assert.equal(fits.result.value,true);
  if(process.env.OFFLINE_BACKUP_SCREENSHOT){
    const narrow=await command('Page.captureScreenshot',{format:'png'});
    await fs.writeFile(process.env.OFFLINE_BACKUP_SCREENSHOT+'.narrow.png',Buffer.from(narrow.data,'base64'));
  }
  console.log(JSON.stringify(result.result.value, null, 2));
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    await command('Browser.close').catch(() => {});
    socket.close();
  }
  if (browser.exitCode === null) {
    await delay(500);
    if (browser.exitCode === null) spawnSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});
  }
  await new Promise(resolve => server.close(resolve));
  const resolved = path.resolve(profileDir);
  if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('offline-backup-qa-')) {
    await fs.rm(resolved, {recursive: true, force: true}).catch(() => {});
  }
}
