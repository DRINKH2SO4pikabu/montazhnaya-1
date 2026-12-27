"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { startManagedProcess } = require("../electron/managed-process.cjs");
const { validateFrameSequenceSettings, validateSourceFrameIndices, buildRawRgbaPipeFfmpegArgs } = require("../electron/frame-sequence.cjs");
const { estimateExportStorage } = require("../electron/disk-space.cjs");
const minute=60000;

function fakeProcess(t,options) {
  t.mock.timers.enable({apis:["setTimeout"]});
  const proc=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
    kill(signal){queueMicrotask(()=>proc.emit("close",null,signal));}
  });
  return startManagedProcess("ffmpeg",[],{stdinMode:"binary",spawnImpl:()=>proc,...options});
}

test("streaming encoder keeps working beyond 30 minutes while frames arrive",async t=>{
  const main=fs.readFileSync(require.resolve("../electron/main.cjs"),"utf8");
  const block=main.slice(main.indexOf("async function handleStartFrameSequenceEncoding"),main.indexOf("async function handleFinishStreamingFrameSequenceExport"));
  assert.match(block,/idleTimeoutMs:/);
  assert.doesNotMatch(block,/\btimeoutMs:/);
  const job=fakeProcess(t,{idleTimeoutMs:30*minute});
  for(let i=0;i<12;i++){
    t.mock.timers.tick(12*minute);
    await job.writeInput(Buffer.of(i));
    assert.equal(job.cancelRequested,false);
  }
  await job.endInput();
  job.child.emit("close",0,null);
  await job.promise;
});

test("repeated FFmpeg heartbeats do not hide stalled output",async t=>{
  const job=fakeProcess(t,{idleTimeoutMs:30*minute});
  const tick=()=>t.mock.timers.tick(16*minute);
  tick();
  job.child.stdout.write("frame=50\nout_time_us=12345\nprogress=continue\n");
  tick();
  assert.equal(job.cancelRequested,false);
  job.child.stdout.write("frame=50\nout_time_us=12345\nprogress=continue\n");
  tick();
  assert.equal(job.cancelRequested,true);
  await assert.rejects(job.promise,{code:"ETIMEDOUT"});
});

test("absolute timeout remains available independently",async t=>{
  const job=fakeProcess(t,{timeoutMs:minute,idleTimeoutMs:5*minute});
  t.mock.timers.tick(minute);
  await assert.rejects(job.promise,{code:"ETIMEDOUT"});
});

test("one hour at 60 fps and late cuts in long sources are valid for streaming only",()=>{
  const request={suggestedName:"qa",streamFrames:true,frameTransport:"rgba",expectedWidth:3840,expectedHeight:2160,
    expectedFps:60,expectedFrameCount:216000,expectedDuration:3600,audioExpected:true,windowedAudio:true,
    expectedAudioBytes:691200044,expectedVideoBitrate:80000000};
  const settings=validateFrameSequenceSettings(request);
  assert.deepEqual(validateSourceFrameIndices([300000,300001]),[300000,300001]);
  assert.throws(()=>validateSourceFrameIndices([Number.MAX_SAFE_INTEGER]));
  assert.throws(()=>validateFrameSequenceSettings({...request,expectedFrameCount:216001,expectedDuration:216001/60,windowedAudio:false,audioExpected:false,expectedAudioBytes:0}));
  const args=buildRawRgbaPipeFfmpegArgs({...settings,outputPath:"qa.mp4",audioPath:"audio.wav"});
  assert.ok(args.includes("216000"));
  const est=estimateExportStorage({...settings,audioBytes:settings.expectedAudioBytes});
  assert.ok(est.mp4ExpectedBytes>=36000000000);
});

const {execFileSync,spawnSync}=require("node:child_process");
const {makeLargeVideo}=require("../tools/large-video-fixture.cjs");
test("5 GiB MP4 with trailing moov supports probe, seek, PNG and audio extraction",{
  skip:["ffmpeg","ffprobe"].some(tool=>spawnSync(tool,["-version"]).status!==0)
},t=>{
  const path=require("node:path");
  const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"mont-large-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=makeLargeVideo(dir);
  const probe=JSON.parse(execFileSync("ffprobe",["-v","error","-show_entries","format=size:stream=codec_type","-of","json",file]));
  assert.equal(+probe.format.size,5368709120);
  assert.deepEqual(probe.streams.map(s=>s.codec_type),["video","audio"]);
  const {buildSourceFrameExtractionFfmpegArgs}=require("../electron/frame-sequence.cjs");
  const args=buildSourceFrameExtractionFfmpegArgs({inputPath:file,outputPattern:path.join(dir,"%06d.png"),
    fps:25,frameIndices:[25,49],seekStartIndex:25});
  execFileSync("ffmpeg",args,{timeout:60000});
  assert.equal(fs.readdirSync(dir).filter(p=>p.endsWith(".png")).length,2);
  const audio=execFileSync("ffmpeg",["-v","error","-xerror","-i",file,"-map","0:a:0","-f","s16le","-"]);
  assert.ok(audio.length>=2*48000*2);
});

test("UHD probe uses the real plan and rejects invalid geometry",()=>{
  const {buildH264EncoderProbeArgs}=require("../electron/h264-encoder.cjs");
  const plan={width:3840,height:2160,fps:60,videoBitrate:50000000};
  for(const name of ["h264_nvenc","h264_amf","h264_qsv"]){
    const args=buildH264EncoderProbeArgs(name,"NUL",plan);
    assert.ok(args.includes("color=c=black:s=3840x2160:r=60"));
    assert.equal(args[args.indexOf("-b:v")+1],"50000000");
    assert.throws(()=>buildH264EncoderProbeArgs(name,"NUL",{...plan,width:10000}));
  }
});

test("even the smallest low-disk retry window retains its requested frame",()=>{
  const {selectSourceFrameWindow}=require("../electron/source-frame-cache.cjs");
  const plan=[0,1,2,3,2000,2001];
  for(const size of [1,2,3,6]) for(const frame of plan){
    const window=selectSourceFrameWindow(plan,frame,size);
    assert.ok(window.includes(frame));
    assert.ok(window.length<=size);
  }
});

test("last frame on a 1/30 time base survives a fractional seek and output doubling",{
  skip:spawnSync("ffmpeg",["-version"]).status!==0
},t=>{
  const path=require("node:path");
  const dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"mont-tail-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"source.avi");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","testsrc2=s=128x72:r=30","-frames:v","27",
    "-threads","1","-c:v","rawvideo","-pix_fmt","yuv420p",file]);
  const {buildSourceFrameExtractionFfmpegArgs:build}=require("../electron/frame-sequence.cjs");
  for(const fps of [30,60]){
    const target=fps===30?26:53;
    for(const start of [0,26*fps/30]){
      const prefix=path.join(dir,fps+"-"+start+"-");
      execFileSync("ffmpeg",build({inputPath:file,outputPattern:prefix+"%06d.png",fps,
        frameIndices:[target],seekStartIndex:start}));
      assert.deepEqual(fs.readFileSync(prefix+"000000.png"),fs.readFileSync(path.join(dir,fps+"-0-000000.png")));
    }
  }
});
