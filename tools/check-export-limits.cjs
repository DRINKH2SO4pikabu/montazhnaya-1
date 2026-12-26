"use strict";
// Exercise the renderer's actual guards without allocating gigabytes of PCM.
const fs=require("node:fs");
const vm=require("node:vm");
const {validateFrameSequenceSettings}=require("../electron/frame-sequence.cjs");
const html=fs.readFileSync(require.resolve("../src/renderer/index.html"),"utf8");
const method=name=>{
  const start=html.indexOf("  async "+name+"(");
  const end=html.indexOf("\n  },",start);
  if(start<0||end<0) throw new Error("Missing renderer method "+name);
  return html.slice(start,end+4);
};
const reachedMix=new Error("reached mixer");
async function check(seconds) {
  const sources=[{media:{id:"a",kind:"audio",file:new Blob(["x"])},clip:{timelineStart:0,duration:seconds}}];
  const ctx=vm.runInNewContext("({"+method("decodeAudioBuffers")+","+method("renderOfflineAudioMix")+"})",{
    window:{
      AudioContext:class {
        async decodeAudioData(){return {length:seconds*48000,numberOfChannels:2};}
        async close(){}
      },
      OfflineAudioContext:class {constructor(){throw reachedMix;}}
    },
    clamp:(n,min,max)=>Math.min(max,Math.max(min,n))
  });
  ctx.collectOfflineAudioSources=async()=>sources;
  ctx.state={rangeStart:0,rangeEnd:seconds,frameSequenceMode:true,audioBuffers:new Map(),audioBufferOffsets:new Map(),audioDecodeErrors:[]};
  let decode=true,mix=true;
  try {await ctx.decodeAudioBuffers();} catch(e) {
    if(!e.message.includes("лимит памяти")) throw e;
    decode=false;
  }
  ctx.state.audioBuffers.set("a",{});
  try {await ctx.renderOfflineAudioMix();} catch(e) {
    if(e!==reachedMix) {
      if(!e.message.includes("лимит WAV")) throw e;
      mix=false;
    }
  }
  console.log("In-memory path:",seconds,"seconds, stereo 48 kHz: decoded buffer guard",decode,"WAV guard",mix);
}
(async()=>{
  const assert=require("node:assert/strict");
  for(const [durations,outputDuration,expected] of [
    [[300],300,false],[[301],5,true],[[5],301,true],[[180,180],60,true],[[null],1,true],[[3600],3600,true]
  ]){
    const window={montazhnaya:{prepareMixSource(){}},AudioContext:class {
      async decodeAudioData(){return {length:48000,numberOfChannels:2};}
      async close(){}
    }};
    const renderer=vm.runInNewContext("({"+method("decodeAudioBuffers")+"})",{window});
    renderer.state={frameSequenceMode:true,framePlan:{outputDuration},audioBuffers:new Map(),
      audioBufferOffsets:new Map(),audioDecodeErrors:[]};
    renderer.collectOfflineAudioSources=async()=>durations.map((duration,id)=>({
      media:{id,kind:"audio",duration,file:new Blob(["x"])},clip:{timelineStart:0,duration:outputDuration}
    }));
    await renderer.decodeAudioBuffers();
    assert.equal(!!renderer.state.windowedAudio,expected);
    assert.equal(renderer.state.audioBuffers.size,expected?0:durations.length);
  }
  console.log("PASS: Electron selects bounded mixing for long, combined and unknown durations.");
  for (const seconds of [699,700,1398,1399,2700,3600]) await check(seconds);
  for (const fps of [24,25,30,60]) {
    const allowed=duration=>{
      try {
        validateFrameSequenceSettings({suggestedName:"qa.mp4",expectedWidth:1920,expectedHeight:1080,
          streamFrames:true,audioExpected:false,expectedFrameCount:fps*duration,expectedFps:fps,expectedDuration:duration});
        return true;
      } catch(e) {
        if(!e.message.includes("Количество кадров")) throw e;
        return false;
      }
    };
    console.log("Frame cap at",fps,"FPS: 30 minutes",allowed(1800),"60 minutes",allowed(3600));
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
