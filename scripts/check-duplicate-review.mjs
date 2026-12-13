import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

export async function checkDuplicateReview({first, click, wait, command, evaluate, fixture, unlock}) {
  const open = "Review possible duplicates";
  const rows = "document.querySelectorAll('.review-row')";
  const screenshot = async (name,width,theme) => {
    await command("Emulation.setDeviceMetricsOverride",{width,height:940,deviceScaleFactor:1,mobile:false});
    await command("Emulation.setEmulatedMedia",{features:[
      {name:"prefers-color-scheme",value:theme},{name:"prefers-reduced-motion",value:"reduce"}]});
    await evaluate("document.querySelector('.soc-scroll').scrollTop=0;new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    assert.ok(await evaluate("[...document.querySelectorAll('.duplicates,.review-file,.review-row')].every(el=>el.scrollWidth<=el.clientWidth+1)"));
    const shot=await command("Page.captureScreenshot",{format:"png"});
    await fs.writeFile(path.join(path.dirname(fixture),name+".png"),Buffer.from(shot.data,"base64"));
  };
  const checkpoint = await evaluate("inspectHistory()");
  await click(open);
  if (first) {
    await wait("document.querySelector('.duplicates')?.innerText.includes('No matches found')");
    assert.ok(await evaluate("document.querySelector('.duplicates').innerText.includes('Partial import')"));
  } else {
    await wait(rows+".length===25");
    console.error("Verified the first 25 duplicate groups");
    await screenshot("review-list",1320,"light");
    await click("Next");
    await wait(rows+".length===1");
    await click("Previous");
    await wait(rows+".length===25");
    await evaluate(rows+"[0].focus();true");
    await command("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,
      nativeVirtualKeyCode:13,text:"\r",unmodifiedText:"\r"});
    await command("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await wait("document.querySelectorAll('.review-file').length===25");
    assert.ok(await evaluate("document.querySelector('.duplicates').innerText.includes('Engagement counts differ')"));
    await screenshot("review-comparison",1320,"light");
    await screenshot("review-narrow",375,"dark");
    console.error("Checked comparison, different counts and narrow layout");
    await click("Next");
    await wait("document.querySelectorAll('.review-file').length===2");
    await evaluate("document.querySelectorAll('.review-file button')[1].click();true");
    await wait("!!document.querySelector('[data-review-source]')");
    assert.ok(await evaluate("document.querySelector('.review-file').textContent.includes('Record 651')"));
    await click("Back to comparison");
    await wait("document.activeElement===document.querySelectorAll('.review-file button')[1]");
    await click("Keep separate");
    await wait("document.activeElement.id==='review-undo'");
    await click("Undo");
    await wait("document.activeElement.classList.contains('review-row')");
    assert.ok(await evaluate("document.activeElement.textContent.includes('27 occurrences')"));
    console.error("Verified source return, Keep separate and Undo");
    await command("Emulation.setDeviceMetricsOverride",{width:600,height:820,deviceScaleFactor:1,mobile:false});
  }
  await click("Back to saved history");
  await wait("document.activeElement.textContent.trim()==='Review possible duplicates'");
  assert.deepEqual(await evaluate("inspectHistory()"),checkpoint);
  // Hold a real encrypted read across cancellation and lock.
  for (const cancel of [true,false]) {
    await evaluate(`(()=>{
      const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);
      window.resumeReview=null;
      crypto.subtle.decrypt=async (...args)=>{
        crypto.subtle.decrypt=decrypt;
        await new Promise(resolve=>{window.resumeReview=resolve});
        return decrypt(...args);
      };
      return true;
    })()`);
    await click(open);
    await wait("!!window.resumeReview");
    await click(cancel ? "Cancel review" : "Lock preview");
    await wait(cancel ? "!!document.querySelector('.soc-history-batches')" : "!!document.querySelector('.soc-vault-form input')");
    await evaluate("window.resumeReview();new Promise(r=>setTimeout(()=>r(true),100))");
    assert.equal(await evaluate("!!document.querySelector('.duplicates')"),false);
    if (!cancel) await unlock();
  }
  console.error("Verified review cancellation and lock");
}
