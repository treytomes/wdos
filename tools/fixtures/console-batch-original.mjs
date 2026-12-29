/** Independent original console codec; no dispatcher or VM effects. */
import {CONSOLE_CONTROL,isConsoleQuery} from '../../src/fs/control.js';
export const CONSOLE_BATCH_BYTES=3072;
/** @param {any} request */
export function isConsoleMutation(request){
  return Number.isInteger(request)&&request>=0&&request<CONSOLE_CONTROL.batch&&!isConsoleQuery(request);
}
/** @param {any} packet */
export function decodeConsoleDeferred(packet){
  if(packet.length<4||packet.length+4>CONSOLE_BATCH_BYTES)return null;
  const request=new DataView(packet.buffer,packet.byteOffset,packet.byteLength).getUint32(0,true);
  return isConsoleMutation(request)?{request,bytes:packet.slice(4)}:null;
}
/** @param {any} commands */
export function encodeConsoleBatch(commands){
  const size=commands.reduce((/** @type {any} */n,/** @type {any} */c)=>n+8+c.bytes.length,0);
  if(size>CONSOLE_BATCH_BYTES)throw new RangeError('console batch exceeds its byte limit');
  const packet=new Uint8Array(size),view=new DataView(packet.buffer);
  let at=0;
  for(const command of commands){
    view.setUint32(at,command.request,true);view.setUint32(at+4,command.bytes.length,true);
    packet.set(command.bytes,at+8);at+=8+command.bytes.length;
  }
  return packet;
}
/** @param {any} packet */
export function decodeConsoleBatch(packet){
  if(packet.length>CONSOLE_BATCH_BYTES)return null;
  const view=new DataView(packet.buffer,packet.byteOffset,packet.byteLength),commands=[];
  for(let at=0;at<packet.length;){
    if(packet.length-at<8)return null;
    const request=view.getUint32(at,true),length=view.getUint32(at+4,true);
    if(!isConsoleMutation(request)||length>packet.length-at-8)return null;
    commands.push({request,bytes:packet.slice(at+8,at+8+length)});at+=8+length;
  }
  return commands;
}
