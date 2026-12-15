/** Version-one general input packets. No DOM or VM state belongs here. */
import { consoleKeyName, encodeConsoleEvent } from './console.js';
export const INPUT_VERSION = 1;
export const INPUT_MAX_BYTES = 3072;
export const INPUT_MASK = 19; // key, resize, mandatory recovery
export const INPUT_ORDINARY_LIMIT = 255;
export const INPUT_U64_MAX = (1n << 64n) - 1n;
/** @typedef {{kind: 'key'|'resize'|'recovery', epoch: bigint, sequence: bigint, console?: import('./console.js').ConsoleEvent, width: number, height: number, cols: number, rows: number, reason?: number, dropped?: bigint, keys?: readonly number[]}} InputEvent */

/** @param {InputEvent} event owned boundary value @returns {Uint8Array} packet */
export function encodeInputEvent(event) {
  const bytes = new Uint8Array(event.kind === 'key' ? 64 : event.kind === 'resize' ? 72 : 128);
  const v = new DataView(bytes.buffer);
  v.setUint16(0, 1, true); v.setUint16(2, 32, true);
  v.setUint32(4, bytes.length, true);
  v.setUint32(8, event.kind === 'key' ? 1 : event.kind === 'resize' ? 2 : 5, true);
  v.setBigUint64(16, event.epoch, true); v.setBigUint64(24, event.sequence, true);
  if (event.console !== undefined) encodeConsoleEvent(event.console, bytes.subarray(32, 64));
  if (event.kind === 'resize') {
    v.setUint32(64, event.width, true); v.setUint32(68, event.height, true);
  } else if (event.kind === 'recovery') {
    v.setUint32(32, event.reason ?? 0, true); v.setBigUint64(40, event.dropped ?? 0n, true);
    for (const key of event.keys ?? []) {
      const at = 48 + (key >>> 5) * 4;
      v.setUint32(at, v.getUint32(at, true) | (1 << (key & 31)), true);
    }
    [event.width, event.height, event.cols, event.rows].forEach((n, i) => v.setUint32(112 + i * 4, n, true));
  }
  return bytes;
}

/** Strict G2 decoder: unsupported kinds are never guessed.
 * @param {Uint8Array} bytes owned packet @returns {InputEvent} validated values
 */
export function decodeInputEvent(bytes) {
  const fail = () => { throw new TypeError('input-read-event: invalid event envelope'); };
  if (bytes.length < 32 || bytes.length > INPUT_MAX_BYTES) return fail();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = v.getUint32(8, true);
  if (v.getUint16(0, true) !== 1 || v.getUint16(2, true) !== 32 ||
      v.getUint32(4, true) !== bytes.length || v.getUint32(12, true) !== 0 ||
      bytes.length !== (tag === 1 ? 64 : tag === 2 ? 72 : tag === 5 ? 128 : -1)) return fail();
  const epoch = v.getBigUint64(16, true), sequence = v.getBigUint64(24, true);
  if (tag === 5) {
    const reason = v.getUint32(32, true);
    if (reason < 1 || reason > 4 || v.getUint32(36, true) !== 0 || bytes.subarray(88, 112).some(n => n !== 0)) return fail();
    const keys = [];
    for (let key = 0; key < 320; key++) {
      if ((v.getUint32(48 + (key >>> 5) * 4, true) & (1 << (key & 31))) !== 0) {
        if (consoleKeyName(key) === null) return fail();
        keys.push(key);
      }
    }
    return Object.freeze({kind:'recovery', epoch, sequence, reason, dropped:v.getBigUint64(40, true),
      keys:Object.freeze(keys), width:v.getUint32(112,true), height:v.getUint32(116,true),
      cols:v.getUint32(120,true), rows:v.getUint32(124,true)});
  }
  const kind = tag === 1 ? 'key' : 'resize';
  const key = v.getUint32(36,true), action = v.getUint32(40,true), char = v.getUint32(44,true);
  const modifiers = v.getUint32(48,true), cols = v.getUint32(52,true), rows = v.getUint32(56,true);
  if (v.getUint32(32,true) !== tag || v.getUint32(60,true) !== 0 ||
      (tag === 1 ? consoleKeyName(key) === null || action < 1 || action > 3 || modifiers > 15 || cols !== 0 || rows !== 0 ||
        (char !== 0xffffffff && (char > 0x10ffff || (char >= 0xd800 && char <= 0xdfff))) :
        key !== 0 || action !== 0 || char !== 0xffffffff || modifiers !== 0)) return fail();
  return Object.freeze({kind, epoch, sequence,
    console:Object.freeze({kind, key, action, char:char === 0xffffffff ? null : char, modifiers, cols, rows}),
    cols, rows, width:tag === 2 ? v.getUint32(64,true) : 0, height:tag === 2 ? v.getUint32(68,true) : 0});
}
