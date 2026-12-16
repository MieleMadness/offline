import {RestoreConflict, type PublishRestore} from "./recovery-stage";
import {decode64, encode64, parseBackup, serializeBackup, type PortableBackup} from "./backup";
import {readContents, saveBackupFile, withBackupReader, writeParts} from "./backup-io";
import {aad, decodeBox, encodeBox, openWorkspaceBackup, prepareWorkspaceBackup, restoreRecoveredWorkspace} from "./history-backup";
import {HistoryStore, MAX_HISTORY_STORED_PAGE_BYTES, type HistoryBackup} from "./history-store";
import {LEGACY_HISTORY_BYTES, MAX_CIPHER_BYTES, MAX_HISTORY_BACKUP_PAGES} from "./storage-limits";
import type {FamilyProfile} from "./profiles";
import {releaseScratch, type Snapshot} from "./vault";

import {storageAdvice, type ReportTransfer} from "./transfer-progress";

const PREFIX = "OFFLINE6 ";
const SLICE = 1024 * 1024;
const encoder = new TextEncoder();
const invalid = () => new Error("The backup is damaged, incomplete or has changed. Choose the original file again.");
export type SelectedBackup = PortableBackup & {size?: number; file?: {path: string; header: string}};

export function selectBackupFile(path: string, signal?: AbortSignal, report?: ReportTransfer): Promise<SelectedBackup> {
  return withBackupReader(path, async reader => {
    if (!reader.stream) return {...parseBackup(await readContents(reader)), size: reader.size};
    const header = await reader.next();
    if (!header?.startsWith(PREFIX) || !header.endsWith("\n") || header.length > 65536) throw invalid();
    const portable = parseBackup(header.slice(PREFIX.length), true);
    // Only the picker supplies the path. Never follow a path in a backup.
    return {...portable, size: reader.size, file: {path, header}};
  }, signal, (bytes,total)=>report?.({stage:"Reading backup",bytes,done:bytes,total}));
}

// Part zero is the descriptor. A fresh capsule revision binds all parts to
// this export, including successive exports of the same paused checkpoint.
function parameters(owner: string, capsule: Snapshot, index: number, iv: Uint8Array) {
  const domain = aad(owner, capsule, 6);
  const additionalData = new Uint8Array(domain.length + 4);
  additionalData.set(domain);
  new DataView(additionalData.buffer).setUint32(domain.length, index);
  return {name: "AES-GCM", iv, additionalData};
}

export async function exportWorkspaceFile(path: string, profile: FamilyProfile, snapshot: Snapshot,
  key: CryptoKey, signal?: AbortSignal, report?: ReportTransfer) {
  report?.({stage:"Preparing encrypted backup…"});
  if (snapshot.epoch) {
    const store = await HistoryStore.open(profile.id, snapshot, key, signal);
    const current = await store.checkpoint();
    if (current && (!current.manifest.totals ||
        current.manifest.totals.pageBytes + snapshot.ciphertext.byteLength + 16400 > LEGACY_HISTORY_BYTES)) {
      const savedBytes = current.manifest.totals?.pageBytes;
      const estimate = savedBytes === undefined ? undefined :
        Math.ceil((savedBytes + snapshot.ciphertext.byteLength) * 4/3) + current.manifest.pages * 64 + 65536;
      const space = report && await storageAdvice(path, estimate);
      const total = current.manifest.pages + Math.ceil(snapshot.ciphertext.byteLength/SLICE) + 1;
      let index = 0;
      report?.({stage:"Checking saved history…", space});
      return writeParts(path, async send => {
        const capsule: Snapshot = {epoch: snapshot.epoch, revision: crypto.randomUUID(),
          credential: snapshot.credential ?? "passphrase", salt: snapshot.salt.slice(),
          iv: crypto.getRandomValues(new Uint8Array(12)), ciphertext: new ArrayBuffer(0)};
        async function part(data: Uint8Array) {
          signal?.throwIfAborted();
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const cipher = await crypto.subtle.encrypt(parameters(profile.id, capsule, ++index, iv), key, data);
          try { await send(encode64(iv) + encode64(new Uint8Array(cipher)) + "\n"); }
          finally { releaseScratch(cipher); }
        }
        const verified = await store.verifyCheckpoint({
          async begin(saved, head, pages) {
            if (head.revision !== current.checkpoint.revision || head.runId !== current.checkpoint.runId ||
                saved.ciphertext.byteLength > MAX_CIPHER_BYTES || saved.ciphertext.byteLength < 16 ||
                encode64(saved.salt) !== encode64(capsule.salt) ||
                (saved.credential ?? "passphrase") !== capsule.credential) throw invalid();
            const descriptor = encoder.encode(JSON.stringify({pages, size: saved.ciphertext.byteLength,
              revision: saved.revision, iv: encode64(saved.iv), runId: head.runId,
              headRevision: head.revision, box: encodeBox(head.box)}));
            capsule.ciphertext = await crypto.subtle.encrypt(parameters(profile.id, capsule, 0, capsule.iv), key, descriptor);
            await send(PREFIX + serializeBackup(profile, capsule, 6) + "\n");
            for (let i = 0; i < saved.ciphertext.byteLength; i += SLICE) {
              await part(new Uint8Array(saved.ciphertext, i, Math.min(SLICE, saved.ciphertext.byteLength - i)));
            }
          },
          async page({box}) {
            const data = new Uint8Array(12 + box.ciphertext.byteLength);
            data.set(box.iv);
            data.set(new Uint8Array(box.ciphertext), 12);
            try { await part(data); } finally { releaseScratch(data.buffer); }
          },
        });
        if (!verified) throw invalid();
      }, signal, undefined, (bytes,final)=>report?.({
        stage:final ? "Finishing backup…" : "Writing encrypted parts",bytes,space,final,
        done:final ? undefined : index+1,total,
      }));
    }
  }
  const content = await prepareWorkspaceBackup(profile, snapshot, key, signal);
  const space = report && await storageAdvice(path,new Blob([content]).size);
  return saveBackupFile(path, content, signal, (bytes,final,total)=>report?.({
    stage:final ? "Finishing backup…" : "Writing encrypted backup",bytes,space,final,
    done:final ? undefined : bytes,total,
  }));
}

async function restoreStream(backup: SelectedBackup, key: CryptoKey, publish: PublishRestore, authenticated: () => void, signal?: AbortSignal, report?: ReportTransfer) {
  const {file, snapshot: capsule, profile: {id: owner}} = backup;
  if (!file || !capsule.epoch) throw invalid();
  const epoch = capsule.epoch;
  const bytes = await crypto.subtle.decrypt(parameters(owner, capsule, 0, capsule.iv), key, capsule.ciphertext);
  authenticated();
  const meta = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
  if (!Number.isSafeInteger(meta?.pages) || meta.pages < 1 || meta.pages > MAX_HISTORY_BACKUP_PAGES ||
      !Number.isSafeInteger(meta.size) || meta.size < 16 || meta.size > MAX_CIPHER_BYTES ||
      ![meta.revision, meta.runId, meta.headRevision].every(v => typeof v === "string" && /^[a-zA-Z0-9-]{8,100}$/.test(v))) {
    throw invalid();
  }
  const head: HistoryBackup["head"] = {owner, epoch, runId: meta.runId, revision: meta.headRevision,
    box: decodeBox(meta.box, 16 * 1024)};
  const iv = decode64(meta.iv, 12);
  if (iv.length !== 12) throw invalid();
  await withBackupReader(file.path, async reader => {
    if (!reader.stream || await reader.next() !== file.header) throw invalid();
    let index = 0;
    async function part(max: number) {
      const line = await reader.next();
      if (!line?.endsWith("\n") || line.length < 41) throw invalid();
      const nonce = decode64(line.slice(0,16), 12);
      if (nonce.length !== 12) throw invalid();
      const cipher = decode64(line.slice(16,-1), max + 16);
      try { return new Uint8Array(await crypto.subtle.decrypt(parameters(owner, capsule, ++index, nonce), key, cipher)); }
      finally { releaseScratch(cipher.buffer); }
    }
    const snapshot: Snapshot = {...capsule, revision: meta.revision, iv, ciphertext: new ArrayBuffer(meta.size)};
    try {
      for (let i = 0; i < meta.size; i += SLICE) {
        const length = Math.min(SLICE, meta.size - i);
        const data = await part(length);
        if (data.length !== length) throw invalid();
        new Uint8Array(snapshot.ciphertext, i, length).set(data);
        releaseScratch(data.buffer);
      }
      async function* pages() {
        for (let i = 0; i < meta.pages; i++) {
          const data = await part(12 + MAX_HISTORY_STORED_PAGE_BYTES + 16);
          if (data.length < 28) throw invalid();
          const box = {iv: data.slice(0,12), ciphertext: data.slice(12).buffer};
          releaseScratch(data.buffer);
          try { yield {owner, epoch, runId: head.runId, index: i, box}; }
          finally { releaseScratch(box.ciphertext); }
        }
        // Exact EOF must be confirmed by both sides before catalog publication.
        await reader.finish();
      }
      await HistoryStore.restoreParts(backup.profile, snapshot, key, head, meta.pages, pages(), publish, signal);
    } finally { releaseScratch(snapshot.ciphertext); }
  }, signal, (bytes,total)=>report?.({stage:"Verifying backup parts", bytes,done:bytes,total}));
}

export async function recoverWorkspaceFile(backup: SelectedBackup, key: CryptoKey,
  publish: PublishRestore, signal?: AbortSignal, report?: ReportTransfer) {
  signal?.throwIfAborted();
  report?.({stage:"Verifying backup…"});
  let unlocked = false;
  let verified = false;
  const install: PublishRestore = async commit => {
    signal?.throwIfAborted();
    report?.({stage:"Saving the verified profile…", final:true});
    verified = true;
    await publish(commit);
  };
  try {
    if (backup.recoveryVersion === 6) return await restoreStream(backup, key, install, () => {unlocked=true}, signal, report);
    const recovered = await openWorkspaceBackup(backup, key, signal);
    await install(() => restoreRecoveredWorkspace(backup.profile.id, recovered, key, signal));
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof DOMException && error.name === "QuotaExceededError") {
      throw new DOMException("Storage is full. Free space on this device, then restore the encrypted backup again.", error.name);
    }
    if (verified || error instanceof RestoreConflict) throw error;
    if (unlocked) throw new Error("The backup unlocked, but verification stopped. Check disk space and retry with the complete backup file.", {cause:error});
    throw new Error("Incorrect PIN or passphrase, or the backup is damaged or incomplete.", {cause:error});
  }
}
