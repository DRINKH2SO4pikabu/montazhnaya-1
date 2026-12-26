"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const html = require("node:fs").readFileSync(require.resolve("../src/renderer/index.html"),"utf8");

test("export profiles follow resolution and rate, preserving explicit Mbps choices",()=>{
  const rates=html.slice(html.indexOf("function exportProfileRates("),html.indexOf("const Exporter = {"));
  const method=html.slice(html.indexOf("  selectedMbps() {"),html.indexOf("  updateWarning() {",html.indexOf("  selectedMbps() {")));
  const {selectedMbps,names}=vm.runInNewContext(rates+"\n({"+method+" names:exportProfileNames})");
  assert.equal(Object.keys(names).length,36);
  for(const label of Object.values(names))assert.equal(label.split("|").length,3);
  const dom={resolution:{},fps:{},bitrate:{}};
  for(const [resolution,fps,expected] of [["1920x1080",30,[5,10,20]],["2160x3840",30,[16,35,60]],["3840x2160",60,[24,50,80]]]){
    dom.resolution.value=resolution;
    dom.fps.value=String(fps);
    const select=value=>{dom.bitrate.value=value;return selectedMbps.call({dom});};
    assert.deepEqual(["economy","balanced","maximum"].map(select),expected);
    assert.deepEqual(["2","5","10","20","40"].map(select),[2,5,10,20,40]);
  }
});
