"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const {spawnSync,execFileSync} = require("node:child_process");
const {processAudioWindow,wavSize} = require("../electron/windowed-audio.cjs");
const {validateFrameSequenceSettings,buildRawRgbaPipeFfmpegArgs} = require("../electron/frame-sequence.cjs");
const {estimateExportStorage} = require("../electron/disk-space.cjs");

test("one hour WAV is admitted only by a matching streaming session",()=>{
  const req={suggestedName:"qa",windowedAudio:true,streamFrames:true,expectedFrameCount:90000,
    expectedDuration:3600,expectedFps:25,expectedWidth:128,expectedHeight:72,
    expectedAudioBytes:691200044,audioExpected:true,frameTransport:"rgba"};
  const settings=validateFrameSequenceSettings(req);
  assert.equal(estimateExportStorage({...settings,audioBytes:req.expectedAudioBytes}).audioBytes,691200044);
  for(const change of [{windowedAudio:false},{streamFrames:false},{expectedAudioBytes:691200040},{audioExpected:false}]){
    assert.throws(()=>validateFrameSequenceSettings({...req,...change}));
  }
  assert.throws(()=>wavSize(6000));
  const args=buildRawRgbaPipeFfmpegArgs({...settings,outputPath:"test.mp4",audioPath:"audio.wav"});
  assert.ok(!args.includes("-shortest"));
  assert.equal(args[args.indexOf("-frames:v")+1],"90000");
  assert.equal(args[args.indexOf("-t")+1],"3600.000000");
});

test("reject cancelled, busy, malformed and out-of-order windows before IO",async()=>{
  const s={windowedAudio:true,duration:1,expectedAudioBytes:wavSize(1),mixSources:new Map([["m",{frames:48000}]])};
  for(const req of [{action:"read",mediaId:"m",first:47999,count:2},{action:"append",first:1,data:new ArrayBuffer(4)},
    {action:"append",first:0,data:new ArrayBuffer(3)},{action:"append",first:0,data:new ArrayBuffer(192004)},
    {action:"prepare",mediaId:"m",endFrame:1},{action:"other"}]){
    await assert.rejects(processAudioWindow(s,req));
  }
  await assert.rejects(processAudioWindow({...s,mixPending:true},{}),/недоступно/);
  await assert.rejects(processAudioWindow({...s,cancelRequested:true},{}),{code:"PROCESS_CANCELLED"});
});

test("FFmpeg prefix to PCM windows to exact stereo WAV with cleanup",
  {skip:spawnSync("ffmpeg",["-version"]).status!==0},async t=>{
  const tempDir=await fs.mkdtemp(path.join(os.tmpdir(),"mont-mix-"));
  t.after(()=>fs.rm(tempDir,{recursive:true,force:true}));
  const src=path.join(tempDir,"tone.wav");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","sine=duration=2:sample_rate=48000",src]);
  const s={tempDir,windowedAudio:true,duration:1,expectedAudioBytes:wavSize(1)};
  const deps={resolveInput:async()=>src,executable:async()=>"ffmpeg",
    probe:async()=>({streams:[{index:0,codec_type:"audio",start_time:0}],duration:2}),
    reserve:async bytes=>assert.equal(bytes,192000)};
  const source={action:"prepare",mediaId:"a",endFrame:48000};
  await assert.rejects(processAudioWindow(s,source,{...deps,reserve:async()=>{throw Error("disk");}}),/disk/);
  assert.equal((await processAudioWindow(s,source,deps)).frames,48000);
  const chunks=[];
  for(const first of [0,24000]){
    const {data}=await processAudioWindow(s,{action:"read",mediaId:"a",first,count:24000});
    chunks.push(Buffer.from(data));
    await processAudioWindow(s,{action:"append",first,data});
    assert.equal(!!s.mixReady,first===24000);
  }
  const wav=await fs.readFile(path.join(tempDir,"audio.wav"));
  assert.equal(wav.length,wavSize(1));
  assert.equal(wav.readUInt32LE(24),48000);
  assert.equal(wav.readUInt16LE(22),2);
  assert.deepEqual(wav.subarray(44),Buffer.concat(chunks));
  assert.ok(wav.subarray(44).some(Boolean));
  assert.deepEqual((await fs.readdir(tempDir)).sort(),["audio.wav","tone.wav"]);
  await assert.rejects(processAudioWindow(s,source,deps),/недоступно/);
});

test("duplicate cancellation waits for the PCM writer before removing the session",async t=>{
  const tempDir=await fs.mkdtemp(path.join(os.tmpdir(),"mont-cancel-test-"));
  t.after(()=>fs.rm(tempDir,{recursive:true,force:true}));
  let release, stops=0;
  const session={sessionId:"qa",tempDir,mixPending:new Promise(resolve=>{release=resolve;}),
    mixJob:{cancel(){stops++;}}};
  const source=await fs.readFile(require.resolve("../electron/main.cjs"),"utf8");
  const code=source.slice(source.indexOf("function cancelExportSession("),source.indexOf("\n}",source.indexOf("async function stopExportSession("))+2);
  const scope={frameSequenceExports:new Map([["qa",session]]),cleanupFrameSequenceSourceStages:async()=>{},
    frameSequenceExportActive:true,fs,console};
  const cancel=require("node:vm").runInNewContext(code+"\ncancelExportSession",scope);
  const pending=cancel(session);
  assert.equal(cancel(session),pending);
  assert.equal(stops,1);
  assert.ok(session.cancelRequested);
  await fs.writeFile(path.join(tempDir,"mix-0.pcm"),"partial");
  release();
  assert.equal((await pending).status,"cancelled");
  assert.equal(scope.frameSequenceExports.size,0);
  assert.equal(scope.frameSequenceExportActive,false);
  await assert.rejects(fs.stat(tempDir),{code:"ENOENT"});
});
