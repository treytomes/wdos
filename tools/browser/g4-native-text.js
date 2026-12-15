/** Small controlled Unicode buffer/native ingress fixture, not a production editor. */
import { ConsoleInput } from '../../src/input/console.js';
import { decodeInputEvent, encodeInputEvent } from '../../src/input/events.js';

const owner=new ConsoleInput(window);
const documentView=/** @type {HTMLElement} */ (document.getElementById('document'));
const status=/** @type {HTMLElement} */ (document.getElementById('status'));
const startField=/** @type {HTMLInputElement} */ (document.getElementById('start-offset'));
const endField=/** @type {HTMLInputElement} */ (document.getElementById('end-offset'));
let buffer='', start=0, end=0, revision=0n, generation=0;
/** @type {{revision:bigint,origin:number,text:string}|null} */
let snapshot=null;
/** @type {{id:bigint,revision:bigint,start:number,end:number,epoch:bigint,text:string,part:number}|null} */
let partial=null;
// Toolbar drafts are not the installed selection. Focus recovery may repaint
// the model while the user is still editing either field or clicking Apply.
let selectionDraftDirty=false;
for(const field of [startField,endField]) field.addEventListener('input',()=>{
  selectionDraftDirty=true;
});
const say=(/** @type {string} */ text)=>{status.textContent=text;};
const size=()=>owner.resize(Math.floor(innerWidth/8),Math.floor(Math.max(0,innerHeight-160)/12),
  innerWidth,Math.max(0,innerHeight-160));

function render() {
  const chars=Array.from(buffer);
  const prefix=document.createTextNode(chars.slice(0,start).join(''));
  const caret=document.createElement('span');caret.id='caret';caret.textContent='\u200b';
  const selected=document.createElement('span');selected.className='selection';selected.textContent=chars.slice(start,end).join('');
  documentView.replaceChildren(prefix,caret,selected,document.createTextNode(chars.slice(end).join('')));
  if(!selectionDraftDirty) {
    startField.value=String(start);endField.value=String(end);
  }
  if(owner.selection===2) {
    const rect=caret.getBoundingClientRect();
    owner.text.setCaret(rect.left,rect.top,Math.max(1,rect.height));
  }
}
function refresh() {
  if(owner.selection!==2)return;
  const chars=Array.from(buffer), length=end-start;
  if(length>750)throw new Error('Select at most750 scalars in this fixture.');
  let origin=Math.max(0,start-Math.floor((750-length)/2));
  origin=Math.min(origin,Math.max(0,chars.length-750));
  const text=chars.slice(origin,origin+750).join('');
  if(snapshot!==null)revision++;
  owner.text.setContext(revision,text,start-origin,end-origin);
  snapshot={revision,origin,text};
  render();
}
function stop() {
  generation++;partial=null;
  owner.setMode('line');snapshot=null;revision=0n;say('Stopped. No native proxy or pending reader remains.');
}
async function loop(/** @type {number} */ token) {
  while(token===generation && owner.selection===2) {
    let event;
    try {
      const value=await owner.readGeneral(-1,3072);
      if(token!==generation || value===null)return;
      event=decodeInputEvent(encodeInputEvent(value));
    } catch(error) {if(token===generation)say(String(error));return;}
    if(event.kind==='recovery') {
      partial=null;say(`Recovery ${event.reason}; discard draft/partial commit, preserve document.`);
      refresh();continue;
    }
    if(event.kind==='key') {
      const key=event.console;
      if(!key)throw new Error('Key event without console payload');
      if(key.action===1 && key.key===27) {stop();return;}
      if((key.action===1 || key.action===3) && (key.key===256 || key.key===257)) {
        const next=Math.max(0,Math.min(Array.from(buffer).length,start+(key.key===256?-1:1)));
        start=end=next;refresh();
      }
      if(key.action===1 && key.key===13 && key.modifiers===2)say('Ctrl+Enter application command (no file save in this fixture).');
      continue;
    }
    if(event.kind==='composition') {
      say(`Preedit ${event.action}, transaction ${event.id}: ${event.text} (never document insertion)`);continue;
    }
    if(event.kind==='edit') {say(`Native intention ${event.action}; undo/redo are editor-owned, not implemented in this fixture.`);continue;}
    if(event.kind!=='replacement') {say(`Unexpected contextless ${event.kind}`);continue;}
    if(snapshot===null || event.revision!==snapshot.revision) {
      partial=null;say(`Reject stale revision ${event.revision}; current ${snapshot?.revision}`);continue;
    }
    if(event.part===0)partial={id:/** @type {bigint} */ (event.id),revision:event.revision,
      start:/** @type {number} */ (event.start),end:/** @type {number} */ (event.end),
      epoch:event.epoch,text:'',part:0};
    if(partial===null || partial.id!==event.id || partial.revision!==event.revision ||
        partial.epoch!==event.epoch || partial.part!==event.part || partial.start!==event.start || partial.end!==event.end) {
      partial=null;say('Reject inconsistent replacement chunks.');continue;
    }
    partial.text+=event.text;partial.part++;
    if(new TextEncoder().encode(partial.text).length>65536) {partial=null;say('Partial commit bound exceeded.');continue;}
    if(!event.final)continue;
    const chars=Array.from(buffer), a=snapshot.origin+partial.start,b=snapshot.origin+partial.end;
    const next=chars.slice(0,a).join('')+partial.text+chars.slice(b).join('');
    if(new TextEncoder().encode(next).length>65536) {
      partial=null;say('Sample buffer is limited to64KiB; replacement not applied.');refresh();continue;
    }
    buffer=next;start=end=a+Array.from(partial.text).length;
    selectionDraftDirty=false;
    say(`Applied ${event.source===3?'paste':event.source===2?'composition':'typing'} id ${event.id}, revision ${event.revision}, range [${partial.start},${partial.end}), ${partial.part} part(s).`);
    partial=null;refresh();
  }
}
/** @type {HTMLElement} */ (document.getElementById('start')).addEventListener('click',event=>{
  if(owner.selection!==0)stop();
  /** @type {HTMLElement} */ (event.currentTarget).blur();owner.syncFocus();size();
  owner.setSubscription(2,499);snapshot=null;revision=0n;partial=null;
  refresh();say('Armed. Click the surface; select a range using the scalar fields, then return to the surface.');
  const token=++generation;void loop(token);
});
/** @type {HTMLElement} */ (document.getElementById('stop')).addEventListener('click',stop);
/** @type {HTMLElement} */ (document.getElementById('selection')).addEventListener('click',()=>{
  const a=Number(startField.value),b=Number(endField.value), count=Array.from(buffer).length;
  if(!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<a||b>count||b-a>750) {
    say('Invalid sample selection; previous context remains installed.');return;
  }
  start=a;end=b;selectionDraftDirty=false;
  if(owner.selection===2)refresh();else render();
  say('Selection installed. Click the surface to return focus, then type/compose/paste.');
});
window.addEventListener('resize',()=>{size();if(owner.selection===2)render();});
size();render();
// A read-only diagnostic handle for parent browser validation. No global
// clipboard access, injected keystrokes, producer queue or hidden document model.
Object.assign(window,{g4TextDemo:{
  get buffer(){return buffer;},get selection(){return [start,end];},
  get revision(){return snapshot?.revision;},get owner(){return owner;},
}});
