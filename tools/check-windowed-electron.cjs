"use strict";
// Run with Electron on an isolated test machine. Use the editor's actual
// sandboxed preload, session handlers and encoder, with a temporary save path.
const {app, dialog} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {execFileSync} = require("node:child_process");
const assert = require("node:assert/strict");
const dir = fs.mkdtempSync(path.join(os.tmpdir(),"mont-window-qa-"));
const filePath = path.join(dir,"check.mp4");
app.setPath("userData",fs.mkdtempSync(path.join(os.tmpdir(),"mont-window-profile-")));
dialog.showSaveDialog = async()=>({canceled:false,filePath});
dialog.showMessageBox = async(_owner,opts)=>{throw new Error(opts.message);};
const html = fs.readFileSync(path.join(__dirname,"../src/renderer/index.html"),"utf8");
function part(start,end) {
  const i=html.indexOf(start), j=html.indexOf(end,i+1);
  assert.ok(i>=0 && j>i,start);
  return html.slice(i,j);
}
async function run() {
  const api=window.montazhnaya;
  const select=document.querySelector("#exportBitrate");
  const res=document.querySelector("#exportResolution");
  const fpsSelect=document.querySelector("#exportFps");
  const change=(el,value)=>{el.value=value;el.dispatchEvent(new Event("change"));};
  if(select.value!=="5")throw Error("Default bitrate changed");
  res.add(new Option("UHD","3840x2160"));
  change(res,"3840x2160");
  change(fpsSelect,"60");
  change(select,"balanced");
  if(!select.selectedOptions[0]?.textContent.includes("50"))throw Error("Missing UHD60 profile");
  change(fpsSelect,"30");
  if(!select.selectedOptions[0]?.textContent.includes("35"))throw Error("Missing UHD30 profile");
  change(select,"5");
  const seconds=17, fps=25, width=128, height=72;
  const check=(r,status="success")=>{
    if(r?.status!==status)throw new Error(r?.message || JSON.stringify(r));
    return r;
  };
  const {sessionId}=check(await api.beginFrameSequenceExport({
    suggestedName:"audio-qa",expectedWidth:width,expectedHeight:height,expectedFps:fps,
    expectedSourceVideoCount:1,expectedFrameCount:fps*seconds,expectedDuration:seconds,audioExpected:true,streamFrames:true,
    expectedAudioBytes:44+seconds*192000,windowedAudio:true,frameTransport:"rgba"
  }),"ready");
  try {
    const sourceFile=document.getElementById("largeVideoTest").files[0];
    if(sourceFile.size!==5368709120) throw Error("Large file size mismatch");
    const video=document.createElement("video");
    video.preload="metadata";
    const url=URL.createObjectURL(sourceFile);
    try {
      await new Promise((resolve,reject)=>{
        video.onloadedmetadata=resolve;
        video.onerror=()=>reject(Error("Metadata error "+video.error?.message));
        video.src=url;
      });
      if(video.videoWidth!==128 || Math.abs(video.duration-2)>0.1) throw Error("Large video duration or size mismatch");
    } finally {
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    }
    const mediaId="large";
    check(await api.prepareFrameSequenceSourceFrames({sessionId,mediaId,sourceFile,sourceName:sourceFile.name,
      expectedFps:fps,frameIndices:[25,49]}));
    for(const sourceFrameIndex of [25,49]) {
      const frame=check(await api.readFrameSequenceSourceFrame({sessionId,mediaId,sourceFrameIndex}));
      if(!frame.pngData?.byteLength) throw Error("Missing frame from 5 GiB fixture");
    }
    const bytes=Uint8Array.from(atob(fixture),c=>c.charCodeAt(0));
    const media={id:"sample",kind:"audio",file:new File([bytes],"source.wav",{type:"audio/wav"})};
    const clip={id:"clip",mediaId:"sample",trackId:"a",timelineStart:0,duration:seconds,sourceIn:0,sourceOut:seconds,
      speed:1,fadeIn:0.1,fadeOut:0.1,volume:0.7};
    const track={id:"a",kind:"audio",clips:[clip],volume:1};
    const mixer={...methods,dom:{status:{},progress:{style:{}}},state:{
      frameSequenceSessionId:sessionId,framePlan:{outputDuration:seconds,fps},rangeStart:0,rangeEnd:seconds,
      offlineAudioSources:[{media,track,clip}]}};
    await mixer.streamOfflineAudio(sessionId);
    check(await api.startFrameSequenceEncoding({sessionId}),"ready");
    const canvas=document.createElement("canvas");
    canvas.width=width;
    canvas.height=height;
    const ctx=canvas.getContext("2d",{alpha:false,colorSpace:"srgb"});
    [0,64,128,255].forEach((v,i)=>{
      ctx.fillStyle="rgb("+v+","+v+","+v+")";
      ctx.fillRect(i*32,0,32,height);
    });
    const rgbaData=ctx.getImageData(0,0,width,height).data.buffer;
    for(let index=0;index<fps*seconds;index++){
      check(await api.writeFrameSequenceFrame({sessionId,index,rgbaData}));
    }
    const result=check(await api.finishFrameSequenceExport({sessionId}));
    return [result.verification.frameCount,result.verification.hasAudio];
  } catch(e) {
    await api.cancelFrameSequenceExport({sessionId});
    throw e;
  }
}
async function test(win) {
  // Only in this isolated QA entry point. Set a real disk-backed File on a
  // separate test control, without exposing any path API to the application.
  const large=require("./large-video-fixture.cjs").makeLargeVideo(dir);
  const wc=win.webContents;
  await wc.executeJavaScript(`{
    const el=document.createElement("input");
    el.type="file"; el.id="largeVideoTest"; el.hidden=true; document.body.appendChild(el);
    true;
  }`);
  wc.debugger.attach("1.3");
  try {
    const {root}=await wc.debugger.sendCommand("DOM.getDocument");
    const {nodeId}=await wc.debugger.sendCommand("DOM.querySelector",{nodeId:root.nodeId,selector:"#largeVideoTest"});
    await wc.debugger.sendCommand("DOM.setFileInputFiles",{nodeId,files:[large]});
  } finally { wc.debugger.detach(); }
  const source=path.join(dir,"source.wav");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","sine=frequency=480:sample_rate=48000:duration=17",
    source]);
  const fixture=fs.readFileSync(source).toString("base64");
  const script=`(async()=>{
    const fixture="${fixture}";
    const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
    const uiT=k=>k, getTrack=()=>({kind:"audio"});
    ${part("function getClipSpeed(","function getClipSourceDuration(")}
    ${part("function audioCrossfadeFactorForClip(","function crossfadeAudioFactorForOutgoingClip(")}
    const methods={${part("  async streamOfflineAudio(","  recordFrameCaptureSample(")}};
    return (${run.toString()})();
  })()`;
  const result=await win.webContents.executeJavaScript(script);
  assert.deepEqual(result,[425,true]);
  console.log("PASS 5 GiB MP4 metadata, IPC and source frames");
  const yuv=execFileSync("ffmpeg",["-v","error","-i",filePath,"-frames:v","1","-pix_fmt","yuv420p","-f","rawvideo","-"]);
  [16,71,126,235].forEach((value,i)=>assert.ok(Math.abs(yuv[32*128+i*32+16]-value)<=3,"Wrong Y level "+i));
  console.log("PASS Canvas to H.264 SDR levels");
  const pcm=execFileSync("ffmpeg",["-v","error","-i",filePath,"-map","0:a","-ac","1","-ar","48000","-f","s16le","-"],{maxBuffer:2000000});
  assert.ok(Math.abs(pcm.length/96000-17)<0.023);
  for (const time of [1,8,16,16.9]) {
    const middle=Math.round(time*48000);
    let sum=0;
    for(let i=middle-480;i<middle+480;i++) sum+=pcm.readInt16LE(i*2)**2;
    assert.ok(Math.sqrt(sum/960)>500,"Unexpected silence at "+time);
  }
  console.log("PASS Electron IPC, 425 frames, AAC present across both window boundaries");
}
app.once("browser-window-created",(_e,win)=>{
  win.webContents.once("did-finish-load",()=>{
    test(win).then(()=>app.exit(0),err=>{console.error(err);app.exit(1);});
  });
});
app.on("quit",()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
require("../electron/main.cjs");
