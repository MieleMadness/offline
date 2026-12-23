import {expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {checkedDigest} from './fixture-digest.mjs';

function fixture(size, data, changed={}) {
  let calls=0;
  return {
    stat:async()=>({size,mtimeMs:1,...(calls++ ? changed : {})}),
    async read(buffer,offset,length,position) {
      const chunk=data.subarray(position,position+Math.min(length,17_000));
      return {bytesRead:chunk.copy(buffer,offset)};
    },
  };
}

it('hashes short positional reads once each, including a final partial block',async()=>{
  const data=Buffer.alloc(4_063_232+3);
  for(let i=0;i<data.length;i+=1009)data[i]=i%251;
  for(const bytes of [data,Buffer.alloc(0)]){
    expect(await checkedDigest(fixture(bytes.length,bytes),'test')).toEqual({
      bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex'),
    });
  }
});

it('rejects premature EOF, extra bytes and changed metadata',async()=>{
  const data=Buffer.from('abc');
  await expect(checkedDigest(fixture(4,data),'final')).rejects.toThrow(/final ZIP incomplete/);
  await expect(checkedDigest(fixture(2,data),'initial')).rejects.toThrow(/initial ZIP has data beyond/);
  await expect(checkedDigest(fixture(3,data,{size:2}),'test')).rejects.toThrow(/size changed/);
  await expect(checkedDigest(fixture(3,data,{mtimeMs:2}),'test')).rejects.toThrow(/timestamp changed/);
});
