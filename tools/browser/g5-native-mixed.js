/** Native acceptance fixture. Event inspection only, not a VM or text editor. */
import { ConsoleInput } from '../../src/input/console.js';
import { encodeInputEvent, decodeInputEvent } from '../../src/input/events.js';
import { mountAcceptance, copyEvidence } from './g5-acceptance.js';

const canvas = /** @type {HTMLCanvasElement} */ (document.querySelector('canvas'));
const log = /** @type {HTMLElement} */ (document.getElementById('log'));
const owner = new ConsoleInput(window);
owner.pointer.bind(canvas); owner.cell={width:8,height:12};
/** @type {import('../../src/input/events.js').InputEvent[]} */
const events=[];
let token=0, revision=0n, zero=false;
function layout() {
  // Native CSS geometry is sampled at layout, never during the cell query.
  const rect=canvas.getBoundingClientRect();
  const width=zero?0:rect.width,height=zero?0:rect.height;
  const cols=Math.floor(width/8),rows=Math.floor(height/12);
  if(owner.width!==Math.round(width) || owner.height!==Math.round(height) ||
     owner.cols!==cols || owner.rows!==rows) owner.resize(cols,rows,width,height);
}
function stop() { token++; owner.setMode('line'); }
/** @param {number} generation active owner generation */
async function inspect(generation) {
  const deadline=performance.now()+30000;
  for(let count=0;count<120 && generation===token && performance.now()<deadline;count++) {
    try {
      const value=await owner.readGeneral(1000,3072);
      if(generation!==token)return;
      if(value===null)continue;
      const event=decodeInputEvent(encodeInputEvent(value));
      events.push(event);if(events.length>64)events.shift();
      const cell=(event.kind==='pointer' || event.kind==='wheel')
        ? owner.positionToCell(/** @type {number} */ (event.x),/** @type {number} */ (event.y)):null;
      log.textContent+=JSON.stringify({event,cell},(_,v)=>typeof v==='bigint'?String(v):v)+'\n';
      if(log.textContent.length>16000)log.textContent=log.textContent.slice(-12000);
      if(event.kind==='key' && event.console?.key===27 && event.console.action===1)break;
    } catch(error) {
      if(generation===token)log.textContent+=String(error)+'\n';
      break;
    }
  }
  if(generation===token)stop();
}
/** @param {number} mask explicit subscription */
function arm(mask) {
  stop(); /** @type {HTMLElement|null} */ (document.activeElement)?.blur();
  owner.syncFocus();zero=false;canvas.style.width='';canvas.style.height='';
  layout();owner.setSubscription(2,mask);revision=0n;
  if((mask&32)!==0)owner.text.setCaret(16,24,16);
  void inspect(++token);
}
/** @param {string} id control id @param {() => void} action user gesture */
function button(id,action) {
  /** @type {HTMLElement} */ (document.getElementById(id)).addEventListener('click',action);
}
button('all',()=>arm(511)); button('keys',()=>arm(19)); button('stop',stop);
button('text',()=>arm(32|64|128|256|16));
button('zero',()=>{
  zero=!zero;
  canvas.style.width=zero?'0px':'';
  canvas.style.height=zero?'0px':'';
  layout();
});
button('context',()=>{
  if(owner.selection!==2 || (owner.mask&256)===0)return;
  owner.text.setContext(++revision,'hello',1,4);
  log.textContent+='Installed one-operation context hello[1,4). Observe replacement X, not duplicate text/edit.\n';
});
window.addEventListener('resize',layout);
const observer=new ResizeObserver(layout); observer.observe(canvas);
window.addEventListener('pagehide',()=>{stop();observer.disconnect();owner.dispose();},{once:true});
layout();
const snapshot=()=>{
  const rect=canvas.getBoundingClientRect(), context=owner.text.context;
  return copyEvidence({engine:navigator.userAgent,dpr:devicePixelRatio,
    css:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},
    backing:{width:canvas.width,height:canvas.height},
    geometry:{width:owner.width,height:owner.height,cols:owner.cols,rows:owner.rows,cell:owner.cell},
    selection:owner.selection,mask:owner.mask,queued:owner.general.length,
    pendingReader:owner.pending!==null,capture:owner.pointer.capture,buttons:owner.pointer.buttons,
    proxy:owner.text.proxy!==null,composing:owner.text.composing,
    context:context===null?null:{revision:context.revision,start:context.start,end:context.end,
      scalars:Array.from(context.text,c=>c.codePointAt(0))},
    events:events.map(event=>{
      if(event.text===undefined)return event;
      const scalars=Array.from(event.text);
      return {...event,text:scalars.slice(0,256).join(''),textScalars:scalars.length,
        diagnosticPreviewTruncated:scalars.length>256};
    })});
};
mountAcceptance(/** @type {HTMLElement} */ (document.getElementById('acceptance')),snapshot);
Object.assign(window,{g5Mixed:{owner,events,
  snapshot,
  get dpr(){return devicePixelRatio;},
  get geometry(){return {width:owner.width,height:owner.height,cell:owner.cell};},
}});
