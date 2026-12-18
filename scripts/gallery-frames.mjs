export async function probe(){
  const gl=document.createElement('canvas').getContext('webgl');
  const ext=gl?.getExtension('WEBGL_debug_renderer_info');
  const renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unknown';
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  const ticks=await new Promise(resolve=>{
    let n=0;
    const next=()=>{ if(++n<60) requestAnimationFrame(next); };
    requestAnimationFrame(next);
    setTimeout(()=>resolve(n),1000);
  });
  return {renderer,ticks,visibility:document.visibilityState,width:innerWidth,height:innerHeight};
}

// Evaluated inside the isolated WebView. Read geometry once per run so
// instrumentation doesn't force layout on every scroll change.
export async function sample(duration,cycles){
  const panel=document.getElementById('frame-panel');
  const height=panel.clientHeight;
  const range=panel.scrollHeight-height;
  const top=panel.getBoundingClientRect().top;
  const cards=Array.from(panel.querySelectorAll('canvas'),canvas=>{
    const rect=canvas.parentElement.getBoundingClientRect();
    return {canvas,y:rect.top-top+panel.scrollTop,h:rect.height};
  });
  if(cards.length!==24 || range<200 || cards.some(c=>c.h<100) || document.hidden)
    throw Error('Expected a scrollable, active gallery of 24 cards');
  const gaps=[];
  let first,previous,missing=0,visible=0,partial=0,peak=0,furthest=0;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Animation callbacks stalled')),duration+4000);
    function tick(){
      const now=performance.now();
      first??=now;
      const progress=Math.min(1,(now-first)/duration);
      const offset=panel.scrollTop;
      furthest=Math.max(furthest,offset);
      if(previous!==undefined){
        gaps.push(now-previous);
        let incomplete=false,live=0;
        for(const {canvas,y,h} of cards){
          const ready=!canvas.hidden && canvas.width>0 && canvas.height>0;
          if(ready) live++;
          if(Math.min(y+h,offset+height)-Math.max(y,offset)<h/4) continue;
          visible++;
          if(!ready){ missing++; incomplete=true; }
        }
        if(incomplete) partial++;
        peak=Math.max(peak,live);
      }
      previous=now;
      if(cycles) panel.scrollTop=range*(1-Math.abs(2*((progress*cycles)%1)-1));
      if(progress<1) return requestAnimationFrame(tick);
      clearTimeout(timeout);
      resolve({gaps,missing,visible,partial,peak,range,furthest,height,width:panel.clientWidth});
    }
    requestAnimationFrame(tick);
  });
}

export function summarize({gaps,missing,visible,partial,peak},budget){
  if(!gaps.length || !visible || gaps.some(n=>!Number.isFinite(n)||n<0)) throw Error('Invalid frame samples');
  const ordered=[...gaps].sort((a,b)=>a-b);
  const percentile=p=>ordered[Math.ceil(p*gaps.length)-1];
  const round=n=>Math.round(n*10)/10;
  const total=gaps.reduce((a,b)=>a+b,0);
  if(!total) throw Error('No elapsed time');
  return {
    intervals:gaps.length,callbacksPerSec:round(1000*gaps.length/total),
    p50ms:round(percentile(.5)),p95ms:round(percentile(.95)),maxMs:round(percentile(1)),
    slow:budget?gaps.filter(n=>n>1.5*budget).length:null,
    over50ms:gaps.filter(n=>n>50).length,partial,missing,visible,peak,
  };
}

export async function runFrames({evaluate,entries,token}){
  await evaluate(`ScrollQA.expand(${JSON.stringify(token)},${JSON.stringify(entries)});true`);
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  for(let i=0;i<100 && !await evaluate('ScrollQA.ready()');i++) await wait(100);
  if(!await evaluate('ScrollQA.ready()')) throw Error('Initial viewport did not load');
  const run=(ms,cycles)=>evaluate('('+sample.toString()+')('+ms+','+cycles+')');
  await wait(500);
  const idle=await run(1500,0);
  const base=summarize(idle);
  // On this four-column grid the next full row is inside the preload margin.
  if(idle.peak<=idle.visible/idle.gaps.length || idle.peak===24)
    throw Error('Expected bounded offscreen preloading in the gallery panel');
  if(!base.p50ms || base.intervals<10) throw Error('Insufficient idle callbacks');
  console.error('Idle',idle.width,idle.height,'range',idle.range,JSON.stringify(base));
  console.error('Frames begin');
  await wait(1200);
  for(const [name,cycles] of [['steady',3],['fast',9]]){
    const result=await run(6000,cycles);
    if(result.furthest<result.range*.85) throw Error('Insufficient scroll travel');
    console.error('Frames',name,JSON.stringify(summarize(result,base.p50ms)));
  }
  await wait(500);
  if(!await evaluate('ScrollQA.released()')) throw Error('Distant cards retained canvas pixels');
  if(!await evaluate('ScrollQA.ready()')) throw Error('Final viewport did not recover');
  console.error('Frames end');
}
