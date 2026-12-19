import { clipboardBytes, unavailableClipboard } from '../fs/clipboard.js';
/** Genuine external action relay. No clipboard access during construction.
 * A VM request only publishes an action, never manufactures user activation.
 * @param {{secure:boolean,clipboard?:{readText:()=>Promise<string>,writeText:(text:string)=>Promise<void>},
 * show:(action:{label:string,run:(event:{isTrusted:boolean})=>void,cancel:()=>void}|null)=>void}} options
 * @returns {import('../fs/clipboard.js').ClipboardBackend} */
export function browserClipboard({secure,clipboard,show}) {
  if (!secure || !clipboard || typeof clipboard.readText!=='function' || typeof clipboard.writeText!=='function') return unavailableClipboard;
  /** @type {{reject:(reason:unknown)=>void}|null} */ let pending=null;
  let issued=false;
  /** @param {'read'|'write'} kind @param {string} [text] @param {AbortSignal} [signal] */
  const request=(kind,text='',signal) => {
    if (pending || issued) return Promise.reject({kind:'busy'});
    if (signal?.aborted) return Promise.reject({kind:'cancelled'});
    if (kind==='write') clipboardBytes(text);
    return new Promise((resolve,reject) => {
      const owner={reject}; pending=owner;
      const cancel=() => {
        if (pending===owner) { pending=null; show(null); reject({kind:'cancelled'}); }
      };
      signal?.addEventListener('abort',cancel,{once:true});
      show({
        label:kind==='read' ? 'Read OS clipboard for application' : `Write OS clipboard (${clipboardBytes(text).length} bytes)`,
        run(event) {
          if (!event.isTrusted || pending!==owner) return;
          pending=null; issued=true; show(null);
          let work;
          // IMPORTANT: invoke directly in the actual click stack, before await
          // or worker messaging. The engine decides permission/activation.
          try { work=kind==='read' ? clipboard.readText() : clipboard.writeText(text); }
          catch (error) { issued=false; reject(error); return; }
          Promise.resolve(work).then(resolve,reject).finally(()=>{issued=false;});
        },
        cancel,
      });
    });
  };
  return {
    available:true,
    read:signal=>/** @type {Promise<string>} */ (request('read','',signal)),
    write:(text,signal)=>/** @type {Promise<void>} */ (request('write',text,signal)),
    cancel() { if (pending) { const old=pending; pending=null; show(null); old.reject({kind:'cancelled'}); } },
  };
}
/** Create external controls, not an input owner or enable toggle.
 * @param {HTMLElement} parent */
export function pageClipboard(parent) {
  const panel=document.createElement('span');
  panel.hidden=true; parent.append(panel);
  /** @type {Clipboard|undefined} */ let api;
  try { api=typeof navigator==='undefined' || !globalThis.isSecureContext ? undefined : navigator.clipboard; }
  catch { api=undefined; }
  return browserClipboard({
    secure:globalThis.isSecureContext===true,clipboard:api,
    show(action) {
      panel.replaceChildren(); panel.hidden=action===null;
      if (!action) return;
      const button=document.createElement('button'); button.textContent=action.label;
      button.addEventListener('click',event=>action.run(event));
      const cancel=document.createElement('button'); cancel.textContent='Cancel clipboard request';
      cancel.addEventListener('click',()=>action.cancel()); panel.append(button,cancel);
    },
  });
}
