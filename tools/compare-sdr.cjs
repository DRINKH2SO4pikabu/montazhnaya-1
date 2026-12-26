"use strict";
// Compare aligned SDR frames. Only the rendered file is cropped and resized.
// node tools/compare-sdr.cjs reference.mp4 export.mp4 startFrame [width:height:x:y]
const {execFileSync} = require("node:child_process");
const assert = require("node:assert/strict");
const path = require("node:path");

function probe(file, count) {
  const {streams:[v]} = JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0",
    ...(count ? ["-count_frames"] : []),"-show_entries","stream=width,height,avg_frame_rate,nb_read_frames,nb_frames,color_range,color_space,color_transfer,color_primaries,pix_fmt",
    "-of","json",file],{encoding:"utf8"}));
  if(!count && !v?.nb_frames) return probe(file,true);
  if(!count) v.nb_read_frames=v.nb_frames;
  assert.ok(v && Number.isSafeInteger(+v.nb_read_frames) && +v.nb_read_frames > 0,"Missing decoded frames");
  assert.equal(v.pix_fmt,"yuv420p");
  assert.equal(v.color_range,"tv");
  for(const key of ["color_space","color_transfer","color_primaries"]) assert.equal(v[key],"bt709",key);
  assert.match(v.avg_frame_rate,/^[1-9]\d*\/[1-9]\d*$/);
  return v;
}

function compare(source,output,offset=0,crop) {
  assert.ok(source && output && Number.isSafeInteger(+offset) && +offset>=0,
    "Usage: node tools/compare-sdr.cjs source.mp4 export.mp4 startFrame [width:height:x:y]");
  source=path.resolve(source);
  output=path.resolve(output);
  const a=probe(source,false), b=probe(output,true);
  assert.equal(a.avg_frame_rate,b.avg_frame_rate,"Use matching CFR sources");
  const frames=+b.nb_read_frames;
  assert.ok(+offset+frames<=+a.nb_read_frames,"Source ends before comparison");
  if(crop) {
    assert.match(crop,/^\d+:\d+:\d+:\d+$/);
    const [w,h,x,y]=crop.split(":").map(Number);
    assert.ok(w>0 && h>0 && w+x<=b.width && h+y<=b.height,"Invalid active area");
  }
  const clock="setpts=N/("+a.avg_frame_rate+"*TB)";
  const resize=(crop ? "crop="+crop+":exact=1," : "")+"scale="+a.width+":"+a.height+":flags=lanczos";
  const vmaf = process.env.MONT_VMAF==="1";
  const sample = name => "scale=320:170:flags=area,signalstats,metadata@"+name+"=print:key=lavfi.signalstats.YAVG,nullsink";
  const filters=[
    "[0:v]trim=start_frame="+offset+":end_frame="+(+offset+frames)+","+clock+",split="+(vmaf?4:3)+"[a][b][ref]"+(vmaf?"[e]":""),
    "[1:v]"+resize+","+clock+",split="+(vmaf?4:3)+"[c][d][out]"+(vmaf?"[f]":""),
    "[ref]"+sample("ref"),"[out]"+sample("out"),
    "[c][a]ssim=shortest=1[s]","[d][b]psnr=shortest=1[p]"
  ];
  if(vmaf) filters.push("[f][e]libvmaf=shortest=1[v]");
  const {spawnSync}=require("node:child_process");
  const r=spawnSync("ffmpeg",["-nostdin","-hide_banner","-nostats","-xerror","-i",source,"-i",output,
    "-filter_complex",filters.join(";"),"-map","[s]","-map","[p]",...(vmaf?["-map","[v]"]:[]),"-f","null","-"],
    {encoding:"utf8",maxBuffer:Math.max(4*1024*1024, frames*512)});
  if(r.error) throw r.error;
  assert.equal(r.status,0,r.stderr);
  assert.equal(Number(r.stderr.match(/frame=\s*(\d+)\s+fps=/)?.[1]),frames,"Incomplete comparison");
  function score(pattern) {
    const value=r.stderr.match(pattern)?.[1];
    if(value==="inf")return "inf";
    assert.ok(Number.isFinite(Number(value)),"Missing metric "+pattern);
    return Number(value);
  }
  function mean(name) {
    const lines=r.stderr.split("\n").filter(line=>line.includes("metadata@"+name+" ") && line.includes("YAVG="));
    assert.equal(lines.length,frames,"Missing brightness samples");
    return lines.reduce((total,line)=>total+Number(line.split("YAVG=")[1]),0)/frames;
  }
  const referenceY=mean("ref"), outputY=mean("out");
  return {frames,referenceY,outputY,deltaPercent:referenceY>16?100*(outputY-referenceY)/(referenceY-16):null,
    ssim:score(/SSIM Y:.*? All:([\d.]+)/),psnrDb:score(/PSNR y:.*? average:([\d.]+|inf)/),
    vmaf:vmaf?score(/VMAF score:\s*([\d.]+)/):null};
}

if(require.main===module) console.log(JSON.stringify(compare(...process.argv.slice(2))));
