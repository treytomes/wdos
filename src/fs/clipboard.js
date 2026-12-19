/** Plain-text clipboard wire contract. No browser or OS access here. */
export const CLIPBOARD_LIMIT = 65536;
export const CLIPBOARD_PACKET = 3072;
export const CLIPBOARD_CONTROL = Object.freeze({
  available: 0, snapshot: 1, begin: 2, chunk: 3, commit: 4, pull: 5, cancel: 6,
});
export const CLIPBOARD_STATUS = Object.freeze({
  ok: 0, unavailable: 1, 'permission-required': 2, refused: 3,
  busy: 4, limit: 5, invalid: 6, cancelled: 7,
});
/** Cancellation belongs to this request, never another Host sharing a backend.
 * Native backends without an abort API may ignore the signal; their job stays charged.
 * @typedef {{available:boolean,read:(signal?:AbortSignal)=>Promise<string|null>,write:(text:string,signal?:AbortSignal)=>Promise<void>,cancel?:()=>void}} ClipboardBackend */
/** Validate the complete value, before encoding or any OS effect.
 * NUL is refused: native NUL-terminated text formats cannot preserve it.
 * @param {string} text */
export function clipboardBytes(text) {
  if (typeof text !== 'string') throw Object.assign(new Error('clipboard: invalid'), {kind:'invalid'});
  if (text.length > CLIPBOARD_LIMIT) throw Object.assign(new Error('clipboard: limit'), {kind:'limit'});
  for (let i=0; i<text.length; i++) {
    const c=text.charCodeAt(i);
    if (c===0 || (c>=0xdc00 && c<=0xdfff)) throw Object.assign(new Error('clipboard: invalid Unicode or NUL'), {kind:'invalid'});
    if (c>=0xd800 && c<=0xdbff) {
      const next=text.charCodeAt(++i);
      if (!(next>=0xdc00 && next<=0xdfff)) throw Object.assign(new Error('clipboard: invalid Unicode'), {kind:'invalid'});
    }
  }
  const bytes=new TextEncoder().encode(text);
  if (bytes.length>CLIPBOARD_LIMIT) throw Object.assign(new Error('clipboard: limit'), {kind:'limit'});
  return bytes;
}
/** @param {unknown} error */
export function clipboardFailure(error) {
  const kind=/** @type {{kind?:string,name?:string}|null} */ (error)?.kind;
  if (kind && Object.hasOwn(CLIPBOARD_STATUS,kind)) return CLIPBOARD_STATUS[/** @type {keyof typeof CLIPBOARD_STATUS} */ (kind)];
  return /** @type {{name?:string}|null} */ (error)?.name==='NotAllowedError' ? CLIPBOARD_STATUS['permission-required'] : CLIPBOARD_STATUS.refused;
}
export const unavailableClipboard = Object.freeze({
  available:false,
  read:async () => { throw {kind:'unavailable'}; },
  write:async (/** @type {string} */ _text) => { throw {kind:'unavailable'}; },
});
