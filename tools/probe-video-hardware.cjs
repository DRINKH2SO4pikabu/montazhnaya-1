"use strict";
const {spawnSync,spawn} = require("node:child_process");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const {HARDWARE_H264_ENCODERS, buildH264EncoderProbeArgs, selectH264Encoder} = require("../electron/h264-encoder.cjs");
const {buildNvdecProbeArgs,selectSourceDecoder} = require("../electron/video-decode.cjs");

function probe(args) {
  const result=spawnSync("ffmpeg",args,{timeout:30000,encoding:"utf8",windowsHide:true});
  if (result.error) throw result.error;
  if (result.status!==0) throw new Error(result.stderr.trim().slice(0,600)||"FFmpeg failed");
}
async function checkHardware() {
  const results={};
  for (const encoder of HARDWARE_H264_ENCODERS) {
    try {
      probe(buildH264EncoderProbeArgs(encoder,os.devNull));
      results[encoder]=true;
      console.log(encoder,"PASS");
    } catch (e) {
      console.log(encoder,"unavailable",e.message);
      results[encoder]=false;
    }
  }
  const encoder=await selectH264Encoder({h264Nvenc:true,h264Amf:true,h264Qsv:true},async name=>results[name]);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"mont-probe-"));
  try {
    const inputPath=path.join(dir,"sample.mp4");
    probe(["-v","error","-f","lavfi","-i","testsrc2=size=1280x720:rate=25:duration=1","-c:v","libx264","-pix_fmt","yuv420p",inputPath]);
    const decoder=await selectSourceDecoder({sourcePixelFormat:"yuv420p",
      probeNvdec:async downloadPixelFormat=>probe(buildNvdecProbeArgs({inputPath,downloadPixelFormat,nullOutputPath:os.devNull}))});
    if (decoder.mode==="software") probe(["-v","error","-xerror","-i",inputPath,"-f","null",os.devNull]);
    console.log("Selected",JSON.stringify({encoder,decoder}));
    return encoder.encoder;
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}

// Board-wide samples include other applications. Never infer VRAM from RSS.
function monitorVram() {
  const boards=new Map();
  const child=spawn("nvidia-smi",["--query-gpu=index,name,memory.used,memory.total","--format=csv,noheader,nounits","-lms","500"],{windowsHide:true,stdio:["ignore","pipe","ignore"]});
  let pending="";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data",chunk=>{
    const lines=(pending+chunk).split(/\r?\n/);
    pending=lines.pop();
    for(const line of lines) {
      const [id,name,used,total]=line.split(",").map(s=>s.trim());
      if(!used||!total||!Number.isFinite(+used)||!(+total>0)) continue;
      const stats=boards.get(id)||{id,name,totalMiB:+total,firstMiB:+used,peakMiB:0,samples:0};
      stats.peakMiB=Math.max(stats.peakMiB,+used);
      stats.samples++;
      boards.set(id,stats);
    }
  });
  const closed=new Promise(resolve=>{
    child.once("error",resolve);
    child.once("close",resolve);
  });
  return async()=>{
    if(child.pid && child.exitCode===null) child.kill();
    await closed;
    console.log("Board VRAM",boards.size?JSON.stringify([...boards.values()]):"unavailable");
  };
}
module.exports={checkHardware,monitorVram};
if(require.main===module) checkHardware().catch(error=>{console.error(error);process.exitCode=1;});
