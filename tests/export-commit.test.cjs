"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const main = require("node:fs").readFileSync(require.resolve("../electron/main.cjs"),"utf8");
const {commitExport} = require("../electron/commit-export.cjs");
test("both export paths use verified replacement", () => {
  assert.equal(main.split("await commitExport(session, outputPathTemp, outputInfo.size)").length,3);
  assert.ok(!main.includes("fs.copyFile(outputPathTemp, session.outputPath)"));
});
for (const mode of ["disk-full","truncate","cancel","success"]) {
  test("export preserves existing destination until commit: "+mode, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),"montage-"));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const outputPath = path.join(dir,"existing.mp4");
    const input = path.join(dir,"verified.mp4");
    const session = {outputPath};
    await fs.writeFile(outputPath,"old");
    await fs.writeFile(input,"new content");
    const io = {...fs, async copyFile(src,dst,flags) {
      if (mode==="disk-full" || mode==="truncate") {
        await fs.writeFile(dst,"x");
        if (mode==="disk-full") throw Object.assign(new Error("disk full"),{code:"ENOSPC"});
        return;
      }
      await fs.copyFile(src,dst,flags);
      if (mode==="cancel") session.cancelRequested=true;
    }};
    const op = commitExport(session,input,(await fs.stat(input)).size,io);
    if (mode==="success") await op;
    else if (mode==="cancel") await assert.rejects(op,{code:"PROCESS_CANCELLED"});
    else await assert.rejects(op,mode==="disk-full" ? {code:"ENOSPC"} : /Размер/);
    assert.equal(await fs.readFile(outputPath,"utf8"),mode==="success"?"new content":"old");
    assert.deepEqual((await fs.readdir(dir)).sort(),["existing.mp4","verified.mp4"]);
  });
}
