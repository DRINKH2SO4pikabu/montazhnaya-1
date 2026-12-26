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

test("switching projects during import discards all pending media and releases URLs", async () => {
  const project = {media:[]};
  const old = project.media;
  const revoked = [];
  const env = renderer(["importFiles","releaseAssetUrls","registerAssetBlob"], {
    project, blobRegistry:new Map(), console:{info(){}},
    URL:{revokeObjectURL:url=>revoked.push(url)},
    createAssetFromFile:async file=>{
      if (file.name === "2") project.media = [];
      return {id:file.name,kind:"image",url:"blob:"+file.name};
    },
    renderMediaLibrary(){},History:{record(){}},toast(){},uiT:String,uiCount:String
  });
  const result = await env.importFiles([{name:"1"},{name:"2"},{name:"3"}]);
  assert.equal(result.length,0);
  assert.equal(env.blobRegistry.size,0);
  assert.equal(old.length+project.media.length,0);
  assert.deepEqual(revoked.sort(),["blob:1","blob:2"]);
});

for (const switchProject of [false,true]) {
  test("portable load preserves preview resources or releases stale results, switched="+switchProject,async()=>{
    const blobRegistry = new Map(), revoked = [], calls = [];
    const AppState = {projectRevision:1};
    const json = {app:"Montazhnaya",tracks:[],media:[{id:"a",kind:"audio",name:"voice.ogg"}]};
    const entries = new Map([
      ["project.json", Buffer.from(JSON.stringify(json))],
      ["manifest.json", Buffer.from(JSON.stringify({format:"montazhnaya-package",media:{a:{path:"voice"}}}))],
      ["voice",Buffer.from("placeholder")]
    ]);
    const env = renderer(["handleProjectFile","validateProjectJSON","releaseAssetUrls","registerAssetBlob"],{
      AppState, blobRegistry, TextDecoder, File, ZipPackage:{read:async()=>entries,safeName:String},
      createAssetFromFile:async file=>{
        if (switchProject) AppState.projectRevision++;
        return {url:"blob:original",playbackUrl:"blob:preview",file};
      },
      confirmIfDirty:async()=>true,resetProjectState:()=>calls.push("reset"),
      URL:{revokeObjectURL:url=>revoked.push(url)}, deserializeProject(){},
      clearAutosave(){},refreshAfterLoad(){}, missingMediaCount:()=>0,uiCount:String,
      toastKey:key=>calls.push(key),localizedDynamicText:String
    });
    await env.handleProjectFile(new File([Uint8Array.of(80,75,3,4)],"a.montazhnaya"));
    if (switchProject) {
      assert.ok(!calls.includes("reset"));
      assert.equal(blobRegistry.size,0);
      assert.deepEqual(revoked.sort(),["blob:original","blob:preview"]);
    } else {
      assert.equal(blobRegistry.get("a").playbackUrl,"blob:preview");
      assert.ok(calls.includes("status.project.portable.opened"));
    }
  });
}

test("restoring an autosave keeps the recovery copy and enables close protection", async()=>{
  const data = JSON.stringify({app:"Montazhnaya",tracks:[],media:[{id:"a",kind:"audio"}]});
  let stored = data;
  let dirty = false;
  const env = renderer(["checkAutosaveOnStartup","validateProjectJSON"],{
    AUTOSAVE_KEY:"test",localStorage:{getItem:()=>stored},clearAutosave:()=>{stored=null;},
    confirmDialog:async()=>true,uiT:String,uiCount:String,toastKey(){},
    resetProjectState(){},deserializeProject(){},refreshAfterLoad(){dirty=false;},
    setDirty:value=>{dirty=value;},missingMediaCount:()=>1
  });
  assert.equal(await env.checkAutosaveOnStartup(),true);
  assert.equal(stored,data);
  assert.equal(dirty,true);
});
