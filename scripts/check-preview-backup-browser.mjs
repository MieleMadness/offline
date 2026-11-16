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
  export {seal,unseal,saveSnapshot,loadSnapshot} from './src/vault';
  export {HistoryStore} from './src/history-store';
  export * from './src/vault-db';
`}, bundle: true, write: false, format: 'iife', globalName: 'OfflineBackupQA', platform: 'browser'});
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
  const result = await command('Runtime.evaluate', {awaitPromise: true, returnByValue: true, expression: `(async()=>{
    const q=OfflineBackupQA, checks=[];
    function ok(value,label){if(!value)throw Error(label);checks.push(label)}
    async function blocked(action,match){try{await action()}catch(e){if(match.test(e.message))return;throw e}throw Error('Expected rejection')}
    const profile={id:'fictional-browser-owner',displayName:'Fictional',accent:'#3B748B',createdAt:1};
    const archive={report:{archiveName:'fictional.zip',formatHint:'JSON',totalFiles:0,totalUncompressedBytes:0,displayedFiles:0,entries:[],sections:[]},social:{posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,formatHint:'JSON',filesSkipped:0,warnings:['Private fictional acceptance text']}};
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const snapshot=await q.seal(profile.id,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await q.saveSnapshot(profile.id,snapshot,null);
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
    return {checks,browser:navigator.userAgent,origin:location.origin,fictionalDataOnly:true};
  })()`});
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  assert.equal(result.result.value.checks.length, 8);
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
