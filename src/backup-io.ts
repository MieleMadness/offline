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

async function transfer(path: string, content?: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const outgoing = content === undefined ? null : parts(content);
  const expected = outgoing?.at(-1)?.end ?? null;
  const [token, size] = await invoke<[string, number]>("start_backup_transfer", {path, size: expected});
  let committed = false;
  try {
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_FILE || expected !== null && expected !== size) throw invalid();
    const incoming: string[] = [];
    for (let offset = 0, i = 0; offset < size; i++) {
      signal?.throwIfAborted();
      const part = outgoing?.[i];
      if (outgoing && !part) throw invalid();
      const [end, data] = await invoke<[number, string]>("transfer_backup_chunk",
        {token, offset, chunk: part?.chunk ?? null});
      if (!Number.isSafeInteger(end) || end <= offset || end > size || end - offset > MAX_CHUNK ||
          end !== (part?.end ?? offset + byteLength(data))) throw invalid();
      if (!outgoing) incoming.push(data);
      offset = end;
    }
    signal?.throwIfAborted();
    await invoke("end_backup_transfer", {token, commit: true});
    committed = true;
    return incoming.join("");
  } finally {
    if (!committed) await invoke("end_backup_transfer", {token, commit: false}).catch(() => {});
  }
}

export function readBackupFile(path: string) { return transfer(path); }
export async function saveBackupFile(path: string, content: string, signal?: AbortSignal) {
  await transfer(path, content, signal);
}
