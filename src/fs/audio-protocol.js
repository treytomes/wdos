/** Version 1 sound-local namespace. These are CONTROL requests, not syscalls. */
/** App-wide digital master default; applied before the existing output clamp. */
export const AUDIO_DEFAULT_MASTER_GAIN = 2;
export const AUDIO_CONTROL = Object.freeze({
  capabilities: 20, state: 21, lastResult: 22, begin: 23, abort: 24,
  commit: 25, start: 26, voiceState: 27, stop: 28, setGain: 29, stopAll: 30,
  masterGain:31,setMasterGain:32,
  streamOpen:33,streamState:34,streamWrite:35,streamFinish:36,streamStart:37,
});
export const AUDIO_STATE = Object.freeze({ unavailable: 0, blocked: 1, suspended: 2, ready: 3 });
export const AUDIO_REASON = Object.freeze({
  ok: 0, unavailable: 1, blocked: 2, suspended: 3, full: 4, mediaLimit: 5,
  handleLimit: 6, malformed: 7, unsupported: 8, stale: 9, transportBusy: 10,
});
// A finite clip must fit peak PCM(2) + decoded/native(8) + scratch(4)
// accounting plus the mixer curve in the existing 16 MiB Host media budget.
// There is no independent duration ceiling; duration follows count / rate.
const media = 16777216, mixer = 65537 * 4;
const frames = Math.floor((media - mixer) / 14);
export const AUDIO_LIMIT = Object.freeze({
  owners: 8, readers: 8, voices: 8, completions: 64, media, mixer,
  write: 3840, frames, bytes: frames * 2, minimumRate: 8000, maximumRate: 48000,
  streamCapacity: 48000, streamChunk: 1912,
});
/** @param {number} length size @returns {Uint8Array} zero-initialized request */
export function audioPacket(length) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 1, true);
  view.setUint16(2, length, true);
  return bytes;
}
/** @param {number} rate rate @param {number} count samples @returns {Uint8Array} BEGIN */
export function audioEnvelope(rate, count) {
  const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
  bytes.set([87, 68, 65, 49]);
  view.setUint16(4, 1, true); view.setUint16(6, 32, true);
  view.setUint32(8, rate, true); view.setUint16(12, 1, true); view.setUint16(14, 1, true);
  view.setUint32(16, count, true); view.setUint32(20, count * 2, true);
  return bytes;
}
/** @param {Uint8Array} bytes request @returns {{rate:number,count:number,bytes:number} | null} metadata */
export function parseAudioEnvelope(bytes) {
  if (bytes.length !== 32 || bytes[0] !== 87 || bytes[1] !== 68 || bytes[2] !== 65 || bytes[3] !== 49) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = v.getUint32(8, true), count = v.getUint32(16, true), size = v.getUint32(20, true);
  if (v.getUint16(4, true) !== 1 || v.getUint16(6, true) !== 32 || v.getUint16(12, true) !== 1 ||
      v.getUint16(14, true) !== 1 || v.getUint32(24, true) !== 0 || v.getUint32(28, true) !== 0 ||
      rate < AUDIO_LIMIT.minimumRate || rate > AUDIO_LIMIT.maximumRate ||
      count < 1 || count > AUDIO_LIMIT.frames || size !== count * 2) return null;
  return { rate, count, bytes: size };
}
/** @param {Uint8Array} bytes PCM @returns {Float32Array} exact signed16 decode */
export function decodeAudioPCM(bytes) {
  const result = new Float32Array(bytes.length / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < result.length; i++) result[i] = view.getInt16(i * 2, true) / 32768;
  return result;
}
