"use strict";
// Synthetic PNG/RGBA pipe load test. No input files or network required.
const {execFileSync,spawn} = require("node:child_process");
const {pipeline} = require("node:stream/promises");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const {validateFrameSequenceSettings,buildRawRgbaPipeFfmpegArgs,buildPngPipeFfmpegArgs} = require("../electron/frame-sequence.cjs");
const {checkHardware,monitorVram} = require("./probe-video-hardware.cjs");
const {commitExport} = require("../electron/commit-export.cjs");
async function run(width,height,fps,duration,audioExpected) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"mont-long-"));
  const outputPath = path.join(dir,"encoded.mp4"), audioPath = path.join(dir,"tone.wav");
  const frameCount = fps*duration;
  const frameTransport = width >= 1920 ? "rgba" : "png";
  const settings = {frameTransport,suggestedName:"stress.mp4",expectedWidth:width,expectedHeight:height,expectedFps:fps,expectedDuration:duration,
    expectedFrameCount:frameCount,audioExpected,expectedAudioBytes:audioExpected?44+duration*192000:0,streamFrames:true};
  const ff = args=>execFileSync("ffmpeg",["-v","error","-xerror",...args],{maxBuffer:33554432});
  try {
    validateFrameSequenceSettings(settings);
    if(audioExpected) ff(["-f","lavfi","-i","sine=frequency=480:sample_rate=48000:duration="+duration,"-ac","2","-bitexact",audioPath]);
    if(audioExpected) assert.equal(fs.statSync(audioPath).size,settings.expectedAudioBytes);
    const pipeFormat = frameTransport==="rgba" ? ["-pix_fmt","rgba","-f","rawvideo"] : ["-c:v","png","-f","image2pipe"];
    const images = ["blue","yellow","red","green"].map(c=>ff(["-f","lavfi","-i","color="+c+":s="+width+"x"+height,"-frames:v","1",...pipeFormat,"-"]));
    const build = frameTransport==="rgba" ? buildRawRgbaPipeFfmpegArgs : buildPngPipeFfmpegArgs;
    const videoEncoder=frameTransport==="rgba" && process.argv.includes("--auto") ? await checkHardware() : "libx264";
    const args = build({videoEncoder,width,height,outputPath,fps,frameCount,duration,audioPath,audioExpected});
    const stopMonitor=monitorVram();
    const start=performance.now();
    const child=spawn("ffmpeg",args,{stdio:["pipe","ignore","inherit"]});
    const done=new Promise((resolve,reject)=>{
      child.once("error",reject);
      child.once("close",code=>code===0?resolve():reject(new Error("FFmpeg exit "+code)));
    });
    let peakKiB=0;
    const timer=setInterval(()=>{
      if(process.platform!=="linux") return;
      try {
        const match=fs.readFileSync("/proc/"+child.pid+"/status","utf8").match(/VmHWM:\s+(\d+)/);
        if(match) peakKiB=Math.max(peakKiB,Number(match[1]));
      } catch {}
    },500);
    async function* frames() {
      for(let i=0;i<frameCount;i++) {
        if(i%(fps*60)===0) console.log("source second",i/fps,"FFmpeg peak KiB",peakKiB);
        yield images[Math.floor(i/fps)%images.length];
      }
    }
    try { await Promise.all([done,pipeline(frames(),child.stdin)]); }
    catch(error) {child.kill(); await done.catch(()=>{}); throw error;}
    finally {clearInterval(timer);await stopMonitor();}
    const encodeSeconds=(performance.now()-start)/1000;
    const {streams:[v,a],format}=JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames","-show_streams","-show_format","-of","json",outputPath]));
    console.log(JSON.stringify({videoEncoder,frameTransport,width,height,fps,duration,encodeSeconds,peakKiB,frames:v.nb_read_frames,video:v.duration,audio:a?.duration,bytes:format.size}));
    assert.equal(+v.nb_read_frames,frameCount);
    assert.equal(v.avg_frame_rate,fps+"/1");
    assert.equal(v.width,width);
    assert.equal(v.height,height);
    assert.equal(v.color_space,"bt709");
    assert.equal(v.color_range,"tv");
    assert.ok(Math.abs(+v.duration-duration)<0.001);
    assert.equal(!!a,audioExpected);
    if(a) {
      assert.equal(a.codec_name,"aac");
      assert.ok(Math.abs(+a.duration-duration)<=0.022);
    }
    ff(["-i",outputPath,"-f","null",os.devNull]);
    await commitExport({outputPath:path.join(dir,"result.mp4")},outputPath,+format.size);
    console.log("PASS");
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
const cases={long:[320,180,25,2700,true],hd:[1920,1080,30,180,true],hour:[320,180,25,3600,false],uhd:[3840,2160,24,30,true],uhd60:[3840,2160,60,8,true]};
const which=process.argv[2]||"long";
if(!Object.hasOwn(cases,which)) throw new Error("Use long, hd, hour, uhd or uhd60");
run(...cases[which]).catch(e=>{console.error(e);process.exitCode=1;});
