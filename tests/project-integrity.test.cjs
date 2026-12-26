"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../src/renderer/index.html"), "utf8");
function renderer(names, globals) {
  const code = names.map(name => {
    const start = source.search(new RegExp("^(?:async )?function " + name + "\\(", "m"));
    assert.notEqual(start, -1, name);
    return source.slice(start, source.indexOf("\n}", start) + 2);
  }).join("\n");
  vm.runInNewContext(code, globals);
  return globals;
}
for (const json of [{}, {app:"Montazhnaya", media:[], tracks:[{id:"V1", clips:{}}]}]) {
  test("invalid JSON project leaves live edits intact " + JSON.stringify(json), async () => {
    const calls = [];
    const env = renderer(["handleProjectFile", "validateProjectJSON"], {
      confirmIfDirty: async () => { calls.push("confirm"); return true; },
      resetProjectState: () => calls.push("reset"),
      deserializeProject: value => env.validateProjectJSON(value),
      toastKey: key => calls.push(key), localizedDynamicText: String
    });
    await env.handleProjectFile(new Blob([JSON.stringify(json)]));
    assert.deepEqual(calls, ["notification.project.openFailed"]);
  });
}
test("a legacy project can omit clips and optional metadata", () => {
  renderer(["validateProjectJSON"], {}).validateProjectJSON({app:"Montazhnaya", tracks:[{id:"V1"}], media:[]});
});

function saveHarness() {
  const calls = [];
  const anchor = {click(){ calls.push("click"); }, remove(){}};
  const app = {dirty:true};
  let callback;
  const env = renderer(["saveProjectToFile","setDirty", "downloadProject"], {
    AppState:app, $:()=>null, Blob, serializeProject:()=>({}), localizedDynamicText:String,
    document:{createElement:()=>anchor, body:{appendChild(){}}},
    URL:{createObjectURL:()=>"blob:local", revokeObjectURL(){}},
    setTimeout:()=>1,clearTimeout(){}, clearAutosave:()=>calls.push("clear"),
    toastKey:key=>calls.push(key),
    window:{montazhnaya:{onProjectDownload:fn=>{callback=fn; return ()=>calls.push("off");}}}
  });
  return {env,app,calls,done:(state,url="blob:local")=>callback({url,state})};
}
for (const state of ["cancelled","interrupted","completed"]) {
  test("JSON download " + state + " acknowledges only a confirmed save", async () => {
    const h = saveHarness();
    await h.env.saveProjectToFile();
    assert.deepEqual(h.calls, ["click"]);
    h.done("completed","blob:other");
    assert.equal(h.app.dirty,true);
    h.done(state);
    assert.equal(h.app.dirty,state!=="completed");
    assert.equal(h.calls.includes("clear"),state==="completed");
    assert.equal(h.calls.includes("notification.project.jsonSavedWithoutMedia"),state==="completed");
  });
}
test("a completed older download cannot clear subsequent edits",async()=>{
  const h=saveHarness();
  await h.env.saveProjectToFile();
  h.env.setDirty(true);
  h.done("completed");
  assert.equal(h.app.dirty,true);
  assert.ok(!h.calls.includes("clear"));
});
