"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { buildPcmWavNormalizeArgs, selectAudioStream, describeAudioStream } = require("./audio-media.cjs");
const { startManagedProcess } = require("./managed-process.cjs");

const RATE = 48000;
const FRAME = 4;
const MAX_READ = RATE * 48;
const MAX_WRITE = RATE * 8;
const MIX_LIMIT = 1024 * 1024 * 1024;

function wavSize(duration) {
  const size = 44 + FRAME * Math.ceil(duration * RATE);
  if (!Number.isSafeInteger(size) || size <= 44 || size > MIX_LIMIT) {
    throw new Error("Превышен дисковый лимит потокового сведения WAV (1 ГиБ).");
  }
  return size;
}

function header(bytes) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(bytes - 8, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * FRAME, 28);
  h.writeUInt16LE(FRAME, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(bytes - 44, 40);
  return h;
}

function checkActive(session) {
  if (session.cancelRequested) throw Object.assign(new Error("Экспорт отменён."), {code:"PROCESS_CANCELLED"});
}

// Neither source filenames nor output filenames are supplied by the renderer.
async function prepare(session, request, deps) {
  const { mediaId, endFrame } = request;
  const sources = session.mixSources;
  if (typeof mediaId !== "string" || !mediaId || mediaId.length > 200 || sources.has(mediaId) ||
      !Number.isSafeInteger(endFrame) || endFrame < 1 || endFrame > RATE * 86400 || session.mixFrames) {
    throw new Error("Некорректный источник звука.");
  }
  const input = await deps.resolveInput();
  const probe = await deps.probe(input);
  const stream = selectAudioStream(probe.streams);
  if (!stream) throw new Error("В исходнике нет звуковой дорожки.");
  const info = describeAudioStream(stream, probe.duration);
  const video = probe.streams.find(s => s.codec_type === "video");
  const offset = request.alignToVideo ? info.startTime - (Number(video?.start_time) || 0) : 0;
  const target = path.join(session.tempDir, "mix-" + sources.size + ".pcm");
  const executable = await deps.executable();
  if (!executable) throw new Error("FFmpeg не найден.");
  await deps.reserve(endFrame * FRAME);
  checkActive(session);
  const args = buildPcmWavNormalizeArgs(input, target, {streamIndex:info.streamIndex, startOffsetSeconds:offset});
  args.splice(-3, 3, "-t", (endFrame / RATE).toFixed(9), "-f", "s16le", target);
  const job = startManagedProcess(executable, args, {timeoutMs: 30 * 60 * 1000});
  session.mixJob = job;
  try { await job.promise; } finally { session.mixJob = null; }
  checkActive(session);
  const {size} = await fs.stat(target);
  if (!size || size % FRAME || size > (endFrame + 1) * FRAME) throw new Error("Неверная длина подготовленного PCM.");
  sources.set(mediaId, {target, frames:size / FRAME});
  return {status:"success", frames:size / FRAME};
}

async function read(session, {mediaId, first, count}) {
  const source = session.mixSources.get(mediaId);
  if (!source || !Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(count) ||
      count < 1 || count > MAX_READ || first + count > source.frames) {
    throw new Error("Запрошен неверный диапазон PCM.");
  }
  const handle = await fs.open(source.target, "r");
  try {
    const data = new ArrayBuffer(count * FRAME);
    let offset = 0;
    while (offset < data.byteLength) {
      const result = await handle.read(new Uint8Array(data), offset, data.byteLength - offset, first * FRAME + offset);
      if (!result.bytesRead) throw new Error("Неполное чтение PCM.");
      offset += result.bytesRead;
    }
    return {status:"success", data};
  } finally { await handle.close(); }
}

async function append(session, {first, data}) {
  const size = session.expectedAudioBytes;
  const n = data instanceof ArrayBuffer ? data.byteLength / FRAME : 0;
  if (!session.mixSources.size || first !== (session.mixFrames || 0) || !Number.isInteger(n) ||
      n < 1 || n > MAX_WRITE || 44 + (first + n) * FRAME > size) throw new Error("Неверный порядок или размер блока WAV.");
  const target = path.join(session.tempDir, "audio.wav");
  if (!first) await fs.writeFile(target, header(size), {flag:"wx"});
  await fs.appendFile(target, Buffer.from(data));
  session.mixFrames = first + n;
  if (44 + session.mixFrames * FRAME === size) {
    for (const {target:pcm} of session.mixSources.values()) await fs.unlink(pcm);
    session.mixSources.clear();
    session.mixReady = true;
  }
  return {status:"success", frames:session.mixFrames};
}

async function processAudioWindow(session, request, deps) {
  checkActive(session);
  if (!session.windowedAudio || session.streamingStarted || session.finalizing || session.mixReady ||
      session.mixPending || session.expectedAudioBytes !== wavSize(session.duration)) {
    throw new Error("Потоковое сведение недоступно для этой сессии.");
  }
  session.mixSources ??= new Map();
  const operation = request.action === "prepare" ? prepare : request.action === "read" ? read :
    request.action === "append" ? append : null;
  if (!operation) throw new Error("Неизвестная операция сведения.");
  session.mixPending = operation(session, request, deps);
  try { return await session.mixPending; } finally { session.mixPending = null; }
}

module.exports = {wavSize, processAudioWindow};
