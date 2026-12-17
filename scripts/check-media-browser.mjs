import assert from "node:assert/strict";

// Mount the production album controls in the owned, isolated QA WebView.
// The host supplies styles and the caller owns the fictional media token.
export async function checkMediaBrowser({build,root,evaluate,token}) {
  const bundle=await build({
    stdin:{loader:"tsx",resolveDir:root,contents:`
      import {createRoot} from "react-dom/client";
      import MediaBrowser from "./src/components/MediaBrowser";
      const host=document.createElement('div');
      host.style.cssText="position:fixed;inset:0;overflow:auto;z-index:10000;background:var(--canvas)";
      document.body.appendChild(host);
      const root=createRoot(host);
      const mount=token=>root.render(<MediaBrowser token={token} mode="albums" query="Colors"/>);
      const button=selector=>host.querySelector(selector);
      const surface=()=>host.querySelector("canvas:not([hidden])");
      // Move the card out of the preload margin, then bring it back.
      const shift=away=>{ host.style.paddingTop=away ? "200vh" : "0"; host.scrollTop=0; };
      let old;
      function remember() { old=surface(); }
      function dispose() {
        root.unmount();
        host.remove();
        return !!old && !old.isConnected && old.width===0 && old.height===0;
      }
      export {mount,button,surface,shift,remember,dispose};
    `},
    bundle:true,write:false,format:"iife",platform:"browser",jsx:"automatic",
    globalName:"MediaQA",loader:{".css":"empty"},define:{"process.env.NODE_ENV":'"production"'}
  });
  await evaluate(bundle.outputFiles[0].text+"\n;true");
  const wait=async expr=>{
    for(let i=0;i<350;i++) {
      if(await evaluate(expr))return;
      await new Promise(resolve=>setTimeout(resolve,60));
    }
    const info=await evaluate('(()=>{const v=MediaQA.button("video");return [v?.readyState,v?.networkState,v?.error?.message,MediaQA.button("dialog")?.innerText]})()');
    throw Error("Media browser timed out waiting for "+expr+" "+JSON.stringify(info));
  };
  let cleared;
  try {
    await evaluate(`MediaQA.mount(${JSON.stringify(token)});true`);
    await wait('MediaQA.surface()?.width===2');
    assert.equal(await evaluate('MediaQA.button(".media-album").textContent.includes("1 unavailable")'),true);
    await evaluate('MediaQA.shift(true);true');
    await wait('MediaQA.button("canvas")?.width===0');
    await evaluate('MediaQA.shift(false);true');
    await wait('MediaQA.surface()?.width===2');
    await evaluate('MediaQA.button(".media-album").click();true');
    await wait('!!MediaQA.button(".soc-photo-open") && MediaQA.surface()?.height===2');
    await evaluate('MediaQA.remember();MediaQA.button(".soc-photo-open").click();true');
    await wait('MediaQA.button(".soc-photo-full img")?.naturalWidth===2');
    await evaluate('MediaQA.button(".soc-viewer-close").click();true');
    await wait('!MediaQA.button(".soc-viewer-close")');
    await evaluate(`MediaQA.button('.media-video[title="videos/broken.3GP"]').click();true`);
    await wait('!!MediaQA.button("dialog [role=alert]")');
    await wait('!MediaQA.button("dialog video").hasAttribute("src")');
    await evaluate('MediaQA.button("dialog button").click();true');
    await wait('!MediaQA.button("dialog")');
    await evaluate('MediaQA.button(".media-video").click();true');
    await wait('MediaQA.button("dialog[open] video")?.videoWidth===32');
    await evaluate('MediaQA.button("dialog button").click();true');
    await wait('!MediaQA.button("dialog")');
    for (const name of ["stored","deflated"]) {
      await evaluate(`MediaQA.button('.media-video[title="videos/${name}.webm"]').click();true`);
      await wait('MediaQA.button("dialog[open] video")?.videoWidth===32');
      const start=await evaluate(`(async()=>{
        const v=MediaQA.button("dialog video");
        v.muted=true;
        await v.play();
        v.pause();
        v.currentTime=2.55;
        return [v.currentSrc.includes("offlinevideo"),v.currentSrc.includes("videos/"),v.duration];
      })()`);
      assert.equal(start[0],true);
      assert.equal(start[1],false);
      assert.ok(start[2]>2.6);
      await wait('(()=>{const v=MediaQA.button("dialog video");return !v.seeking && v.readyState>=2 && v.currentTime>2.5})()');
      await evaluate('MediaQA.button("dialog video").currentTime=0.06;true');
      await wait('(()=>{const v=MediaQA.button("dialog video");return !v.seeking && v.readyState>=2 && v.currentTime<0.1})()');
      await evaluate('MediaQA.button("dialog button").click();true');
      await wait('!MediaQA.button("dialog")');
      console.error("Large video playback and seek verified",name);
    }
  } finally {
    cleared=await evaluate("MediaQA.dispose()");
  }
  assert.equal(cleared,true,"Unmount must clear the thumbnail surface");
}
