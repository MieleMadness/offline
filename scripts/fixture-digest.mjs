import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';

// The Windows gallery harness once received more stream bytes than the
// fixture's size. Request each range explicitly and require EOF at that size.
export async function checkedDigest(file, phase) {
  const before=await file.stat();
  const hash=createHash('sha256');
  const buffer=Buffer.alloc(1024*1024);
  let bytes=0;
  while(bytes<before.size){
    const length=Math.min(before.size-bytes,buffer.length);
    const {bytesRead}=await file.read(buffer,0,length,bytes);
    assert.ok(bytesRead>0 && bytesRead<=length,phase+' ZIP incomplete or oversized read at '+bytes);
    hash.update(buffer.subarray(0,bytesRead));
    bytes+=bytesRead;
  }
  assert.equal((await file.read(buffer,0,1,bytes)).bytesRead,0,phase+' ZIP has data beyond its initial size');
  const after=await file.stat();
  assert.equal(after.size,bytes,phase+' ZIP size changed while reading');
  assert.equal(after.mtimeMs,before.mtimeMs,phase+' ZIP timestamp changed while reading');
  return {bytes,digest:hash.digest('hex')};
}

export async function fixtureDigest(path, phase) {
  const file=await open(path,'r');
  try { return await checkedDigest(file,phase); }
  finally { await file.close(); }
}
