"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const assert = require("node:assert/strict");

// A real short MP4 with its index beyond 4 GiB. Keep mdat at its original
// position so its offsets remain valid. The padding occupies a sparse free box.
function makeLargeVideo(dir) {
  const small=path.join(dir,"small.mp4"), large=path.join(dir,"large.mp4");
  execFileSync("ffmpeg",["-v","error","-nostdin","-f","lavfi","-i","testsrc2=s=128x72:r=25:d=2",
    "-f","lavfi","-i","sine=frequency=480:sample_rate=48000:duration=2",
    "-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac",small],{windowsHide:true});
  const mp4=fs.readFileSync(small);
  let pos=0, foundData=false;
  while(pos+8<=mp4.length) {
    const size=mp4.readUInt32BE(pos), type=mp4.toString("ascii",pos+4,pos+8);
    assert.ok(size>=8 && pos+size<=mp4.length);
    if(type==="mdat") foundData=true;
    if(type==="moov") break;
    pos+=size;
  }
  assert.ok(foundData && pos<mp4.length);
  const bytes=5*1024**3;
  const padding=Buffer.alloc(16);
  padding.writeUInt32BE(1,0);
  padding.write("free",4);
  padding.writeBigUInt64BE(BigInt(bytes-mp4.length),8);
  fs.writeFileSync(large,mp4.subarray(0,pos),{flag:"wx"});
  if(process.platform==="win32") execFileSync("fsutil",["sparse","setflag",large],{windowsHide:true});
  const fd=fs.openSync(large,"r+");
  try {
    assert.equal(fs.writeSync(fd,padding,0,padding.length,pos),16);
    const tail=mp4.subarray(pos);
    assert.equal(fs.writeSync(fd,tail,0,tail.length,bytes-tail.length),tail.length);
  } finally { fs.closeSync(fd); }
  assert.equal(fs.statSync(large).size,bytes);
  return large;
}
module.exports={makeLargeVideo};
