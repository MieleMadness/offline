import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import path from "node:path";

export async function checkGalleryScale({fixture,invoke,evaluate}) {
  const file=path.join(path.dirname(fixture),"gallery-scale.zip");
  const digest=async()=>createHash("sha256").update(await readFile(file)).digest("hex");
  const expected=await digest();
  const token=await invoke("open_media_source",{path:file,expected});
  const sessionId=crypto.randomUUID();
  const page=(offset,folder=null,query="")=>invoke("page_photo_gallery",{sessionId,offset,limit:24,folder,query});
  await invoke("begin_photo_gallery",{sessionId,token});
  let last;
  try {
    const start=performance.now();
    const first=await page(0);
    assert.equal(first.total,20016);
    const indexed=performance.now();
    const end=await page(19992);
    assert.equal(end.entries.at(-1).zipIndex,20015);
    const folder=await page(9984,"photos/Lake");
    assert.equal(folder.total,10008);
    assert.ok(folder.entries.every(item=>item.path.startsWith("photos/Lake/")));
    const found=await page(0,"photos/Lakes","shot-20015");
    assert.deepEqual(found.entries.map(item=>item.zipIndex),[20015]);
    for(let n=0;n<20;n++) {
      const offset=((n*337)%834)*24;
      assert.equal((await page(offset)).entries[0].zipIndex,offset);
    }
    const paged=performance.now();
    const rows=[...first.entries.slice(0,12),...end.entries.slice(-12)];
    for(const item of rows) {
      last={token,member:item.path,index:item.zipIndex,thumbnail:true};
      const image=await invoke("read_archive_image",last);
      assert.equal(image.mime,"image/png");
      assert.equal(await evaluate(`(async()=>{const img=new Image();img.src="data:image/png;base64,"+${JSON.stringify(image.data)};await img.decode();return img.naturalWidth*img.naturalHeight})()`),4);
    }
    const decoded=performance.now();
    console.error("Gallery scale",JSON.stringify({photos:first.total,indexMs:Math.round(indexed-start),
      pageAndSearchMs:Math.round(paged-indexed),readAndDecode24Ms:Math.round(decoded-paged)}));
    await assert.rejects(invoke("read_archive_image",{...last,index:0}),/match/);
  } finally {
    await invoke("end_photo_gallery",{sessionId});
    await invoke("close_media_source",{token});
  }
  await assert.rejects(invoke("read_archive_image",last),/closed/);
  assert.equal(await digest(),expected);
}
