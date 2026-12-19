/** Small data-only protocol; never interpret a message as executable source. */
export const TOAST_PACKET = 2048;
/** @typedef {{post:(text:string,level:number,duration:number)=>boolean,clear:()=>void}} ToastBackend */
/** @param {unknown} text @param {unknown} level @param {unknown} duration */
export function toastMessage(text,level,duration) {
  if (typeof text!=='string' || text.length>512 || [...text].length<1 || [...text].length>256 ||
      !Number.isInteger(level) || Number(level)<0 || Number(level)>2 ||
      !Number.isInteger(duration) || Number(duration)<250 || Number(duration)>10000)
    throw new Error('invalid toast');
  for(const c of text) {
    const n=c.codePointAt(0)??0;
    if ((n<32 && n!==9 && n!==10) || n===127 || (n>=0xd800&&n<=0xdfff)) throw new Error('invalid toast text');
  }
  return {text,level:Number(level),duration:Number(duration)};
}
