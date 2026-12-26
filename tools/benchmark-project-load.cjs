"use strict";
// Isolate project deserialization from disk, decoding and UI drawing.
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const source = fs.readFileSync(require.resolve("../src/renderer/index.html"),"utf8");
const env = {project:{},AppState:{},blobRegistry:new Map(),TRACK_DEFS:[{id:"V1",kind:"video"}],
  DEFAULT_FPS:30, MIN_CLIP_DURATION:0.05, isFinite, Math, Map, Number, Array, Infinity};
vm.runInNewContext(source.slice(source.indexOf("function validateProjectJSON("),source.indexOf("/* Object URLs остаются")) +
  source.slice(source.indexOf("function roundToFrame("),source.indexOf("function timecode(")),env);
for (const n of [1000,10000]) {
  const media = Array.from({length:n},(_,i)=>({id:"m"+i,kind:"image",duration:1}));
  const clips = media.map((m,i)=>({id:"c"+i,mediaId:m.id,timelineStart:3*i,duration:3}));
  const data = {app:"Montazhnaya",tracks:[{id:"V1",kind:"video",clips}],media};
  const times = [];
  for(let i=0;i<6;i++) {
    const start = performance.now();
    env.deserializeProject(data);
    if(i) times.push(performance.now()-start);
    const result = env.project.tracks[0].clips;
    assert.equal(result.length,n);
    assert.ok(result.every((c,j)=>c.mediaId===media[j].id && c.duration===3 && c.timelineStart===3*j));
  }
  console.log(n,"median ms",times.sort((a,b)=>a-b)[2].toFixed(2),times.map(t=>t.toFixed(2)));
}
