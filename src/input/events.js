/** Version-one general input packets. No DOM or VM state belongs here. */
import { consoleKeyName, encodeConsoleEvent } from './console.js';
export const INPUT_VERSION = 1;
export const INPUT_MAX_BYTES = 3072;
export const INPUT_MASK = 511; // all implemented version-one kinds
export const INPUT_TEXT_LIMIT = 65536;
export const INPUT_DRAFT_LIMIT = 3000;
export const INPUT_EDIT_ACTIONS = Object.freeze([
  'delete-backward', 'delete-forward', 'delete-word-backward', 'delete-word-forward',
  'delete-soft-line-backward', 'delete-soft-line-forward',
  'delete-hard-line-backward', 'delete-hard-line-forward', 'undo', 'redo',
]);
export const INPUT_ORDINARY_LIMIT = 255;
export const INPUT_U64_MAX = (1n << 64n) - 1n;
/** @typedef {{kind: 'key'|'resize'|'pointer'|'wheel'|'recovery'|'text'|'composition'|'edit'|'replacement', epoch: bigint, sequence: bigint, console?: import('./console.js').ConsoleEvent, width: number, height: number, cols: number, rows: number, reason?: number, dropped?: bigint, keys?: readonly number[], text?: string, id?: bigint|number, pointerType?:number, x?:number, y?:number, dx?:number, dy?:number, unit?:number, button?:number, buttons?:number, modifiers?:number, position?:Readonly<{x:number,y:number}>|null, part?: number, final?: boolean, source?: number, action?: number, revision?:bigint, start?:number, end?:number}} InputEvent */

/** Reject lone surrogates before TextEncoder can replace them.
 * @param {string} text native text @returns {boolean} scalar Unicode */
export function scalarText(text) {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);
}

/** @param {InputEvent} event owned boundary value @returns {Uint8Array} packet */
export function encodeInputEvent(event) {
  const data = new TextEncoder().encode(event.text ?? '');
  const bytes = new Uint8Array(event.kind === 'key' ? 64 : ['resize','pointer','wheel'].includes(event.kind) ? 72 :
    event.kind === 'text' ? 56 + data.length : event.kind === 'composition' ? 48 + data.length :
    event.kind === 'edit' ? 48 : event.kind === 'replacement' ? 72 + data.length : 128);
  const v = new DataView(bytes.buffer);
  v.setUint16(0, 1, true); v.setUint16(2, 32, true);
  v.setUint32(4, bytes.length, true);
  v.setUint32(8, event.kind === 'key' ? 1 : event.kind === 'resize' ? 2 : event.kind === 'pointer' ? 3 : event.kind === 'wheel' ? 4 :
    event.kind === 'text' ? 6 : event.kind === 'composition' ? 7 : event.kind === 'edit' ? 8 : event.kind === 'replacement' ? 9 : 5, true);
  v.setBigUint64(16, event.epoch, true); v.setBigUint64(24, event.sequence, true);
  if (event.console !== undefined) encodeConsoleEvent(event.console, bytes.subarray(32, 64));
  if (event.kind === 'pointer' || event.kind === 'wheel') {
    v.setFloat64(32,event.x ?? 0,true); v.setFloat64(40,event.y ?? 0,true);
    if (event.kind === 'pointer') {
      [Number(event.id ?? 1),event.pointerType ?? 1,event.action ?? 1,event.button ?? 0,event.buttons ?? 0]
        .forEach((n,i)=>v.setUint32(48+i*4,n,true));
    } else {
      v.setFloat64(48,event.dx ?? 0,true); v.setFloat64(56,event.dy ?? 0,true);
      v.setUint32(64,event.unit ?? 1,true);
    }
    v.setUint32(68,event.modifiers ?? 0,true);
  } else if (event.kind === 'replacement') {
    v.setBigUint64(32,BigInt(event.id ?? 0n),true); v.setBigUint64(40,event.revision ?? 0n,true);
    v.setUint32(48,event.start ?? 0,true); v.setUint32(52,event.end ?? 0,true);
    v.setUint32(56,event.source ?? 0,true); v.setUint32(60,event.part ?? 0,true);
    v.setUint32(64,event.final ? 1 : 0,true); v.setUint32(68,data.length,true); bytes.set(data,72);
  } else if (event.kind === 'text') {
    v.setBigUint64(32, BigInt(event.id ?? 0n), true); v.setUint32(40, event.part ?? 0, true);
    v.setUint32(44, event.final ? 1 : 0, true); v.setUint32(48, event.source ?? 0, true);
    v.setUint32(52, data.length, true); bytes.set(data, 56);
  } else if (event.kind === 'composition' || event.kind === 'edit') {
    v.setBigUint64(32, BigInt(event.id ?? 0n), true); v.setUint32(40, event.action ?? 0, true);
    if (event.kind === 'composition') { v.setUint32(44, data.length, true); bytes.set(data, 48); }
  } else if (event.kind === 'resize') {
    v.setUint32(64, event.width, true); v.setUint32(68, event.height, true);
  } else if (event.kind === 'recovery') {
    v.setUint32(32, event.reason ?? 0, true); v.setBigUint64(40, event.dropped ?? 0n, true);
    for (const key of event.keys ?? []) {
      const at = 48 + (key >>> 5) * 4;
      v.setUint32(at, v.getUint32(at, true) | (1 << (key & 31)), true);
    }
    v.setUint32(88,event.buttons ?? 0,true); v.setUint32(92,event.position == null ? 0 : 1,true);
    v.setFloat64(96,event.position?.x ?? 0,true); v.setFloat64(104,event.position?.y ?? 0,true);
    [event.width, event.height, event.cols, event.rows].forEach((n, i) => v.setUint32(112 + i * 4, n, true));
  }
  return bytes;
}

/** Strict decoder: unsupported kinds are never guessed.
 * @param {Uint8Array} bytes owned packet @returns {InputEvent} validated values
 */
export function decodeInputEvent(bytes) {
  const fail = () => { throw new TypeError('input-read-event: invalid event envelope'); };
  if (bytes.length < 32 || bytes.length > INPUT_MAX_BYTES) return fail();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = v.getUint32(8, true);
  if (v.getUint16(0, true) !== 1 || v.getUint16(2, true) !== 32 ||
      v.getUint32(4, true) !== bytes.length || v.getUint32(12, true) !== 0 ||
      (tag === 9 ? bytes.length < 72 : tag === 6 ? bytes.length < 56 : tag === 7 ? bytes.length < 48 :
        bytes.length !== (tag === 1 ? 64 : [2,3,4].includes(tag) ? 72 : tag === 5 ? 128 : tag === 8 ? 48 : -1))) return fail();
  const epoch = v.getBigUint64(16, true), sequence = v.getBigUint64(24, true);
  if (tag === 3 || tag === 4) {
    const x=v.getFloat64(32,true),y=v.getFloat64(40,true),modifiers=v.getUint32(68,true);
    if (![x,y].every(Number.isFinite) || modifiers>15) return fail();
    const base={epoch,sequence,x,y,modifiers,width:0,height:0,cols:0,rows:0};
    if (tag===4) {
      const dx=v.getFloat64(48,true),dy=v.getFloat64(56,true),unit=v.getUint32(64,true);
      if (![dx,dy].every(Number.isFinite) || unit<1 || unit>3) return fail();
      return Object.freeze({...base,kind:'wheel',dx,dy,unit});
    }
    const id=v.getUint32(48,true),pointerType=v.getUint32(52,true),action=v.getUint32(56,true),
      button=v.getUint32(60,true),buttons=v.getUint32(64,true);
    if (id!==1 || pointerType!==1 || action<1 || action>4 || buttons>31 ||
        ((action===1 || action===4) ? button!==0 : button<1 || button>5) ||
        (action===2 && (buttons&(1<<(button-1)))===0) ||
        (action===3 && (buttons&(1<<(button-1)))!==0) ||
        (action===4 && buttons!==0)) return fail();
    return Object.freeze({...base,kind:'pointer',id,pointerType,action,button,buttons});
  }
  if (tag >= 6) {
    const id = v.getBigUint64(32, true), action = v.getUint32(40, true);
    const base = {epoch, sequence, id, width:0, height:0, cols:0, rows:0};
    if (tag === 9) {
      const start=v.getUint32(48,true), end=v.getUint32(52,true), source=v.getUint32(56,true);
      if (start>end || end>3000 || source<1 || source>3 || v.getUint32(64,true)>1 ||
          bytes.length!==72+v.getUint32(68,true)) return fail();
      let text;
      try {text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(72));}
      catch {return fail();}
      return Object.freeze({...base,kind:'replacement',revision:v.getBigUint64(40,true),start,end,source,
        part:v.getUint32(60,true),final:v.getUint32(64,true)===1,text});
    }
    if (tag === 8) {
      if (action < 1 || action > INPUT_EDIT_ACTIONS.length || v.getUint32(44,true) !== 0) return fail();
      return Object.freeze({...base, kind:'edit', action});
    }
    const at = tag === 6 ? 56 : 48, length = v.getUint32(at - 4,true);
    if (bytes.length !== at + length || (tag === 7 && (length > INPUT_DRAFT_LIMIT || action < 1 || action > 4)) ||
        (tag === 6 && (v.getUint32(44,true) > 1 || v.getUint32(48,true) < 1 || v.getUint32(48,true) > 3))) return fail();
    let text;
    try { text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes.subarray(at)); }
    catch { return fail(); }
    return Object.freeze(tag === 6 ? {...base, kind:'text', text, part:action,
      final:v.getUint32(44,true) === 1, source:v.getUint32(48,true)} : {...base, kind:'composition', text, action});
  }
  if (tag === 5) {
    const reason = v.getUint32(32, true);
    const buttons=v.getUint32(88,true),present=v.getUint32(92,true),x=v.getFloat64(96,true),y=v.getFloat64(104,true);
    if (reason < 1 || reason > 5 || v.getUint32(36, true) !== 0 || buttons>31 || present>1 ||
        ![x,y].every(Number.isFinite) || (present===0 && bytes.subarray(96,112).some(n=>n!==0))) return fail();
    const keys = [];
    for (let key = 0; key < 320; key++) {
      if ((v.getUint32(48 + (key >>> 5) * 4, true) & (1 << (key & 31))) !== 0) {
        if (consoleKeyName(key) === null) return fail();
        keys.push(key);
      }
    }
    return Object.freeze({kind:'recovery', epoch, sequence, reason, dropped:v.getBigUint64(40, true),
      keys:Object.freeze(keys), buttons,position:present===1?Object.freeze({x,y}):null,
      width:v.getUint32(112,true), height:v.getUint32(116,true),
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
