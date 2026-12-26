"use strict";
// Run manually with Node and FFmpeg on PATH. Only short synthetic clips.
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {buildPngPipeFfmpegArgs} = require("../electron/frame-sequence.cjs");
const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "matrix-"));
const audioPath = path.join(dir, "pulse.wav");
function run(args, input) {
  return execFileSync("ffmpeg", ["-v","error",...args], {input,maxBuffer:16000000});
}
try {
  run(["-f","lavfi","-i","sine=frequency=480:duration=1", "-ar","48000",audioPath]);
  for (const size of ["1920x1080","3840x2160"]) {
    const png = run(["-f","lavfi","-i","smptebars=size="+size,"-frames:v","1","-c:v","png","-f","image2pipe","-"]);
    for (const fps of [24,25,30,60]) for (const videoCodec of ["h264","vp8","vp9"]) {
      const outputFormat = videoCodec === "h264" ? "mp4" : "webm";
      const outputPath = path.join(dir, "test."+outputFormat);
      const frameCount = Math.ceil(fps / 4);
      const duration = frameCount / fps;
      try {
        run(buildPngPipeFfmpegArgs({outputPath,fps,frameCount,duration,audioPath,audioExpected:true,outputFormat,videoCodec}),
          Buffer.concat(Array(frameCount).fill(png)));
        const probe = JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames","-show_streams","-show_format","-of","json",outputPath]));
        const [v,a] = probe.streams;
        const seconds = run(["-i",outputPath,"-map","0:a","-f","s16le","-"]).length / (48000*4);
        const ok = v.codec_name === videoCodec && a.codec_name === (outputFormat === "mp4" ? "aac":"opus") &&
          v.width+"x"+v.height === size && v.avg_frame_rate === fps+"/1" && +v.nb_read_frames === frameCount &&
          v.color_space === "bt709" && v.color_transfer === "bt709" && v.color_primaries === "bt709" && v.color_range === "tv" &&
          Math.abs(seconds-duration) <= 0.022 && Math.abs(+probe.format.duration-duration) <= 0.022;
        console.log(size,fps,videoCodec,ok ? "PASS":"FAIL",v.nb_read_frames,v.avg_frame_rate,v.color_space,v.color_range,probe.format.duration,seconds);
        if (!ok) process.exitCode = 1;
      } catch(error) {
        console.error(size,fps,videoCodec,error.message);
        process.exitCode = 1;
      }
    }
  }
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
