import assert from 'node:assert/strict';
import {test} from 'vitest';
import {summarize} from './gallery-frames.mjs';

test('weights callbacks by total elapsed time and uses the idle refresh budget',()=>{
  const samples={gaps:[60,10,10,20],visible:32,missing:3,partial:2,peak:12};
  assert.deepEqual(summarize(samples,10),{
    intervals:4,callbacksPerSec:40,p50ms:10,p95ms:60,maxMs:60,
    slow:2,over50ms:1,visible:32,missing:3,partial:2,peak:12,
  });
  assert.equal(summarize(samples,20).slow,1);
  assert.equal(summarize(samples).slow,null);
});

test('refuses empty, stalled and invalid measurements',()=>{
  for(const gaps of [[],[0,0],[-1,17],[NaN],[Infinity]]) {
    assert.throws(()=>summarize({gaps,visible:4}));
  }
  assert.throws(()=>summarize({gaps:[10],visible:0}));
});
