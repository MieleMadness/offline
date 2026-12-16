import {MAX_STREAM_FILE} from "./storage-limits";
import {invoke} from "@tauri-apps/api/core";

const MAX_FILE = 128 * 1024 * 1024;
const MAX_CHUNK = 2 * 1024 * 1024;
const invalid = () => new Error("The encrypted backup transfer is incomplete. Try again.");
const encoder = new TextEncoder();

// The body is base64. Visible profile metadata may contain multibyte text.
function byteLength(text: string) {
  return /^[\x00-\x7f]*$/.test(text) ? text.length : encoder.encode(text).length;
}

function parts(content: string) {
  if (!content.length || content.length > MAX_FILE) throw invalid();
  const result = [];
  let bytes = 0;
  for (let start = 0; start < content.length;) {
    let end = Math.min(start + MAX_CHUNK, content.length);
    let chunk = content.slice(start, end);
    if (byteLength(chunk) > MAX_CHUNK) {
      end = start + Math.floor(MAX_CHUNK / 3);
      chunk = content.slice(start, end);
    }
    if (/[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);
    if (!chunk.length) throw invalid();
    start += chunk.length;
    bytes += byteLength(chunk);
    if (bytes > MAX_FILE) throw invalid();
    result.push({chunk, end: bytes});
  }
  return result;
}

type Reader = {stream: boolean; size: number; next: () => Promise<string | null>; finish: () => Promise<void>};


export async function withBackupReader<T>(path: string, read: (reader: Reader) => Promise<T>, signal?: AbortSignal,
  progress?: (offset:number, size:number) => void) {
  signal?.throwIfAborted();
  const [token, size, stream = false] = await invoke<[string, number, boolean]>("start_backup_transfer", {path, size: null});
  let offset = 0, closed = false;
  try {
    if (!Number.isSafeInteger(size) || size < 1 || size > (stream ? MAX_STREAM_FILE : MAX_FILE)) throw invalid();
    return await read({
      stream, size,
      async next() {
        signal?.throwIfAborted();
        if (closed) throw invalid();
        if (offset === size) return null;
        const [end, data] = await invoke<[number, string]>("transfer_backup_chunk", {token, offset, chunk: null});
        if (!Number.isSafeInteger(end) || end <= offset || end > size || end - offset > MAX_CHUNK ||
            end !== offset + byteLength(data)) throw invalid();
        offset = end;
        progress?.(end, size);
        signal?.throwIfAborted();
        return data;
      },
      async finish() {
        signal?.throwIfAborted();
        if (closed || offset !== size) throw invalid();
        await invoke("end_backup_transfer", {token, commit: true, ...(stream ? {length: offset} : {})});
        closed = true;
      },
    });
  } finally {
    if (!closed) await invoke("end_backup_transfer", {token, commit: false}).catch(() => {});
  }
}

export async function readContents(reader: Reader) {
  if (reader.stream) throw invalid();
  const incoming: string[] = [];
  for (let chunk; (chunk = await reader.next()) !== null;) incoming.push(chunk);
  await reader.finish();
  return incoming.join("");
}

export function readBackupFile(path: string) { return withBackupReader(path, readContents); }

export async function writeParts(path: string, produce: (send: (chunk: string) => Promise<void>) => Promise<void>,
  signal?: AbortSignal, size?: number, progress?: (bytes:number, final:boolean) => void) {
  signal?.throwIfAborted();
  const stream = size === undefined;
  const [token, limit, streaming = false] = await invoke<[string, number, boolean]>("start_backup_transfer",
    stream ? {path, size: null, stream: true} : {path, size});
  let offset = 0, committed = false;
  try {
    if (streaming !== stream || limit !== (size ?? MAX_STREAM_FILE)) throw invalid();
    await produce(async chunk => {
      signal?.throwIfAborted();
      const bytes = byteLength(chunk);
      if (bytes < 1 || bytes > MAX_CHUNK || offset + bytes > limit) throw invalid();
      const [end] = await invoke<[number, string]>("transfer_backup_chunk", {token, offset, chunk});
      if (end !== offset + bytes) throw invalid();
      offset = end;
      progress?.(end,false);
    });
    signal?.throwIfAborted();
    if (!offset || !stream && offset !== size) throw invalid();
    progress?.(offset,true);
    await invoke("end_backup_transfer", {token, commit: true, ...(stream ? {length: offset} : {})});
    committed = true;
    return offset;
  } finally {
    if (!committed) await invoke("end_backup_transfer", {token, commit: false}).catch(() => {});
  }
}

export async function saveBackupFile(path: string, content: string, signal?: AbortSignal,
  progress?: (bytes:number, final:boolean, size:number) => void) {
  signal?.throwIfAborted();
  const outgoing = parts(content);
  const size = outgoing.at(-1)!.end;
  await writeParts(path, async send => {
    for (const {chunk} of outgoing) await send(chunk);
  }, signal, size, (bytes,final) => progress?.(bytes,final,size));
  return size;
}
