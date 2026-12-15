/** Bounded native context conversions. No DOM, document model or input queue. */
import { scalarText } from './events.js';
export const INPUT_CONTEXT_LIMIT = 3000;
/** @typedef {{revision:bigint,text:string,start:number,end:number,native:ReturnType<typeof nativeContext>}} TextContext */

/** Native textareas normalize CRLF/CR; retain an explicit map back to the
 * editor's ORIGINAL Unicode scalar indices. Known installed selection remains
 * authoritative even when a CRLF interior shares a native position.
 * @param {string} text scalar Unicode @returns {{value:string, offsets:number[], reverse:Map<number,number|null>}} native view */
export function nativeContext(text) {
  const chars=Array.from(text), offsets=[0], reverse=new Map([[0,/** @type {number|null} */ (0)]]);
  let value='', at=0;
  for(let i=0;i<chars.length;i++) {
    const ch=chars[i] ?? '';
    if(ch==='\n' && i>0 && chars[i-1]==='\r') {
      offsets.push(at); reverse.set(at,null); continue;
    }
    const native=ch==='\r'?'\n':ch;
    value+=native; at+=native.length; offsets.push(at); reverse.set(at,i+1);
  }
  return {value,offsets,reverse};
}

/** UTF16 to scalar index, refusing surrogate interiors.
 * @param {string} text scalar Unicode @param {number} position native offset @returns {number|null} scalar index */
export function scalarPosition(text,position) {
  if(!Number.isInteger(position) || position<0 || position>text.length || !scalarText(text)) return null;
  let at=0, count=0;
  for(const char of text) {if(at===position)return count; at+=char.length; count++;}
  return at===position?count:null;
}

/** The unique minimum single contiguous replacement. Independently maximal
 * common prefix/suffix must not overlap: aaa->aaaa has multiple equally minimal
 * positions and is deliberately refused. No word/grapheme offset guessing.
 * @param {string} before bounded native window @param {string} after bounded native result
 * @returns {{start:number,end:number,text:string}|null} scalar range and replacement */
export function uniqueReplacement(before,after) {
  if(before===after || !scalarText(before) || !scalarText(after)) return null;
  const a=Array.from(before), b=Array.from(after);
  let prefix=0,suffix=0;
  while(prefix<Math.min(a.length,b.length) && a[prefix]===b[prefix]) prefix++;
  while(suffix<Math.min(a.length,b.length) && a[a.length-1-suffix]===b[b.length-1-suffix]) suffix++;
  if(prefix+suffix>Math.min(a.length,b.length)) return null;
  return {start:prefix,end:a.length-suffix,text:b.slice(prefix,b.length-suffix).join('')};
}
