/** Reproducible owned PNG fixture and Node-only fixture authoring. */
import { deflateSync, inflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodePng, pngChunk } from '../src/os/png.js';

export const CHECKER = { width:2,height:2,data:new Uint8ClampedArray([
  255,0,0,255, 0,255,0,128, 7,8,9,0, 0,0,255,255,
]) };
export const CHECKER_PNG = encodePng(CHECKER);
/** @param {Uint8Array} bytes compressed bytes @param {number} expected exact raw size */
export function nodePngInflate(bytes, expected) {
  const raw = inflateSync(bytes, { maxOutputLength:expected });
  if (raw.length !== expected) throw new Error('PNG inflation size mismatch');
  return raw;
}
/** @param {number} type PNG color type @param {number} width width @param {number} height height
 * @param {number[]} raw filtered rows @param {number[]} [palette] palette @param {number[]} [alpha] tRNS */
export function fixturePng(type, width, height, raw, palette, alpha) {
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0,width);view.setUint32(4,height);header[8]=8;header[9]=type;
  const chunks=[new Uint8Array([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header)];
  if(palette)chunks.push(pngChunk('PLTE',new Uint8Array(palette)));
  if(alpha)chunks.push(pngChunk('tRNS',new Uint8Array(alpha)));
  chunks.push(pngChunk('IDAT',deflateSync(new Uint8Array(raw))),pngChunk('IEND',new Uint8Array()));
  const bytes=new Uint8Array(chunks.reduce((n,p)=>n+p.length,0));let at=0;
  for(const p of chunks){bytes.set(p,at);at+=p.length;}
  return bytes;
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const directory=new URL('./fixtures/images/',import.meta.url);
  mkdirSync(directory,{recursive:true});
  writeFileSync(new URL('checker.png',directory),CHECKER_PNG);
  console.log(`checker.png: ${CHECKER_PNG.length} bytes; Lisp fixture: ${[...CHECKER_PNG].join(' ')}`);
}
