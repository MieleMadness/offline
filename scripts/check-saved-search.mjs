import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

// Uses the real saved-library view of the fictional import after process restart.
export async function checkSavedSearch({click,wait,change,evaluate,command,fixture}) {
  const input = 'input[placeholder="Search saved library"]';
  const category = async name=>evaluate(`[...document.querySelectorAll('.soc-saved-search .soc-search-tabs button')].find(el=>el.textContent.startsWith(${JSON.stringify(name)})).click();true`);
  const summary = "document.querySelector('.soc-saved-search .soc-search-summary strong')?.textContent";
  const count = "document.querySelectorAll('.soc-saved-search article').length";
  const first = "document.querySelector('.soc-saved-search article')";
  const result = text=>wait(first+"?.textContent.includes("+JSON.stringify(text)+")");
  const matches = async total=>{
    await wait(summary+"===new Intl.NumberFormat().format("+total+")+' matches'");
    await wait(count+"==="+Math.min(total,25));
  };
  const concealed = async()=>{
    await result("Account details hidden");
    assert.equal(await evaluate(`/Private fixture value|Fictional profile note|profile\\.json|<time/.test(document.querySelector('.soc-saved-search article').outerHTML)`),false);
  };
  const screenshot = async theme=>{
    await command("Emulation.setDeviceMetricsOverride",{width:theme==="dark"?600:1360,height:960,deviceScaleFactor:1,mobile:false});
    await command("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:theme}]});
    await evaluate("document.querySelector('.soc-scroll').scrollTop=0;new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    assert.ok(await evaluate("[...document.querySelectorAll('.soc-saved-search,.soc-search-hit,.soc-timeline-pages,.soc-topbar')].every(el=>el.scrollWidth<=el.clientWidth+1)"));
    if(theme==="dark") await wait("document.querySelector('.soc-sidebar').getBoundingClientRect().right<=1");
    if(theme==="light") await wait("document.querySelector('.soc-sidebar').getBoundingClientRect().left>=0");
    const shot=await command("Page.captureScreenshot",{format:"png"});
    await fs.writeFile(path.join(path.dirname(fixture),"search-"+theme+".png"),Buffer.from(shot.data,"base64"));
  };

  await click("Search saved library");
  await wait("!!document.querySelector('.soc-saved-search .soc-search-intro')");
  await change(input,"WEEKEND PLANS");
  await matches(2);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.soc-search-type')].map(el=>el.textContent)"),["Conversation","Conversation"]);
  await change(input,"Earlier HTML");
  await result("Earlier HTML message");
  await change(input,"Fictional");
  await matches(23157);
  assert.ok(await evaluate(`[...document.querySelectorAll('.soc-saved-search .soc-search-tabs button span')].every((n,i)=>
    n.textContent.trim()===new Intl.NumberFormat().format([23157,10251,12001,905][i]))`));
  await concealed();
  await screenshot("light");

  await category("Posts");
  await matches(10251);
  await result("Fictional history row 10249");
  await change(".soc-search-year:last-child select","unknown");
  await result("Fictional history row 10250");
  assert.equal(await evaluate(count),1);
  await change(".soc-search-year:last-child select","all");
  await category("Messages");
  await matches(12001);
  await change(".soc-search-year:first-of-type select","oldest");
  await result("Fictional message 0");
  await change(".soc-timeline-pages input","481");
  await click("Go");
  await result("Fictional message 12000");
  await click("View source");
  await wait("document.activeElement.querySelector('.soc-history-body')?.textContent==='Fictional message 12000'");
  await click("Back to search results");
  await result("Fictional message 12000");
  await wait("document.activeElement.textContent==='View source'");
  assert.equal(await evaluate("document.querySelector('.soc-timeline-pages input').value"),"481");
  await category("Your data");
  await matches(905);
  await concealed();
  await click("Reveal details");
  await result("Private fixture value 0");
  assert.equal(await evaluate("document.querySelectorAll('.soc-saved-search time').length"),1);
  await click("Next");
  await wait("document.querySelector('.soc-timeline-pages input').value==='2'");
  await concealed();
  await change(".soc-search-year:first-of-type select","newest");
  await wait("document.querySelector('.soc-timeline-pages input').value==='1'");
  await concealed();
  await click("Reveal details");
  await result("Private fixture value 904");
  await click("Hide details");
  await concealed();
  await change(input,"value 904");
  await wait(count+"===1");
  await concealed();
  await click("Reveal details");
  await result("Private fixture value 904");
  await click("View source");
  await wait("document.activeElement.hasAttribute('data-history-row')");
  assert.equal(await evaluate("document.activeElement.textContent.includes('Private fixture value')"),false);
  await click("Back to search results");
  await concealed();
  await click("Reveal details");
  await result("Private fixture value 904");
  await category("Everything");
  await concealed();
  await change(input,"Weekend plans");
  await matches(2);
  await screenshot("dark");
  await change(input,"No fictional match here");
  await wait("!!document.querySelector('.soc-saved-search .soc-search-intro')");
  await click("Preview");
  await wait("!!document.querySelector('.soc-search-ai')");
  await click("Saved library");
  await change(input,"profile note 904");
  await concealed();
  // A reveal held across lock must not put plaintext back into the DOM.
  await evaluate(`(()=>{
    const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);
    crypto.subtle.decrypt=async (...args)=>{
      crypto.subtle.decrypt=decrypt;
      await new Promise(resolve=>{window.resumeDisclosure=resolve});
      return decrypt(...args);
    };
    return true;
  })()`);
  await click("Reveal details");
  await wait("!!window.resumeDisclosure");
  await click("Lock preview");
  await wait("!!document.querySelector('.soc-vault-form input')");
  await evaluate("window.resumeDisclosure();new Promise(r=>setTimeout(()=>r(true),150))");
  assert.equal(await evaluate("document.body.textContent.includes('Private fixture value')"),false);
}
