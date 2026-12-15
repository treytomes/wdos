/** G3 mouse-only owner/codec tests. Synthetic capture is not browser validation. */
import assert from 'node:assert/strict';
import { ConsoleInput } from '../src/input/console.js';
import { encodeInputEvent, decodeInputEvent, INPUT_U64_MAX } from '../src/input/events.js';
import { TextDisplay } from '../src/display/text.js';
import { createTerminalControl } from '../src/os/terminal-control.js';
import { CONSOLE_CONTROL as OP } from '../src/fs/control.js';
import { STATUS } from '../src/fs/status.js';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

function fixture(mask=31) {
  const keyboard=makeKeyboard(), owner=new ConsoleInput(keyboard.window);
  const captures=new Set();
  const surface=Object.assign(new EventTarget(),{
    getBoundingClientRect:()=>({left:10.25,top:20.5}),closest:()=>null,
    setPointerCapture(/** @type {number} */ id){captures.add(id);},
    hasPointerCapture(/** @type {number} */ id){return captures.has(id);},
    releasePointerCapture(/** @type {number} */ id){captures.delete(id);},
  });
  owner.pointer.bind(/** @type {HTMLCanvasElement} */ (/** @type {unknown} */ (surface)));
  owner.cell={width:8,height:12}; owner.resize(80,20,647,247); owner.setSubscription(2,mask);
  const fire=(/** @type {string} */ type, /** @type {Record<string,unknown>} */ fields={})=>{
    const e=new Event(type,{cancelable:true});
    Object.entries({pointerType:'mouse',pointerId:9,clientX:18.75,clientY:33,buttons:0,button:-1,
      deltaX:0,deltaY:0,deltaMode:0,...fields}).forEach(([k,v])=>Object.defineProperty(e,k,{value:v}));
    surface.dispatchEvent(e); return e;
  };
  return {keyboard,owner,surface,captures,fire};
}
/** @param {ConsoleInput} owner queue */
function drain(owner) {
  const out=[];
  for (;;) {
    const e=owner.readGeneral(0,3072);
    assert.ok(!(e instanceof Promise));
    if(e===null) return out;
    out.push(decodeInputEvent(encodeInputEvent(e)));
  }
}
group('G3 pointer');
await check('CSS fractional origin, adjacent motion sampling and cross-device barriers',()=>{
  const {owner,fire,keyboard}=fixture();
  fire('pointermove');fire('pointermove',{clientX:19.25});
  keyboard.key('a');
  fire('pointermove',{clientX:20.25});
  fire('wheel',{deltaX:-2.5,deltaY:3.25,deltaMode:1,ctrlKey:true});
  fire('pointermove',{clientX:21.25});
  const events=drain(owner);
  assert.deepEqual(events.map(e=>e.kind),['pointer','key','pointer','wheel','pointer']);
  assert.equal(events[0]?.x,9);assert.equal(events[0]?.y,12.5);assert.equal(events[0]?.sequence,2n);
  assert.deepEqual([events[3]?.dx,events[3]?.dy,events[3]?.unit,events[3]?.modifiers],[-2.5,3.25,2,2]);
  owner.dispose();
});
await check('capture outside, multiple mouse buttons, no fake keys, release and native cancel',()=>{
  const {owner,fire,captures}=fixture();
  assert.equal(fire('pointerdown',{buttons:1,button:0}).defaultPrevented,true);
  assert.equal(captures.has(9),true);
  fire('pointermove',{buttons:3,button:2,clientX:-10});
  fire('pointermove',{buttons:2,button:0,clientX:900});
  fire('pointerup',{buttons:0,button:2,clientX:900});
  assert.equal(captures.size,0);assert.equal(owner.pointer.buttons,0);assert.equal(owner.held.size,0);
  const events=drain(owner);
  assert.deepEqual(events.map(e=>[e.action,e.button,e.buttons]),[[2,1,1],[2,3,5],[3,1,4],[3,3,0]]);
  assert.equal(events[1]?.x,-20.25);assert.equal(events[2]?.x,889.75);
  fire('pointerdown',{buttons:4,button:1});fire('pointercancel');
  const cancelled=drain(owner);
  assert.deepEqual(cancelled.map(e=>[e.action,e.button,e.buttons]),[[2,2,2],[4,0,0]]);
  fire('pointerup',{buttons:0,button:1});assert.deepEqual(drain(owner),[]);
  owner.dispose();
});
await check('blur/scope/zero page boundaries release capture and freeze recovery snapshots',()=>{
  const {owner,fire,keyboard}=fixture();
  fire('pointerdown',{buttons:1,button:0});
  for(let i=0;i<255;i++) fire('wheel',{deltaY:1});
  assert.equal(owner.recovery?.dropped,256n);
  assert.equal(owner.recovery?.buttons,1);
  const snapshot=owner.recovery;
  fire('pointerup',{button:0});assert.equal(snapshot?.buttons,1);
  assert.equal(owner.pointer.buttons,0);
  owner.blur();
  assert.equal(owner.recovery?.reason,2);assert.equal(owner.recovery?.buttons,0);
  owner.focus();drain(owner);
  fire('pointerdown',{buttons:1,button:0});
  const epoch=owner.epoch;owner.setSubscription(2,31);
  assert.equal(owner.epoch,epoch);assert.equal(owner.pointer.capture,9);
  owner.setSubscription(2,19);assert.equal(owner.pointer.capture,null);assert.equal(owner.pointer.buttons,0);
  owner.setSubscription(2,31);drain(owner);
  fire('pointerdown',{buttons:1,button:0});drain(owner);
  owner.resize(1,1,0,0);
  assert.deepEqual(drain(owner).map(e=>e.kind),['pointer','resize']);
  assert.equal(owner.pointer.capture,null);
  assert.equal(fire('wheel',{deltaY:2}).defaultPrevented,false);
  owner.dispose();
});
await check('legacy/unselected/nonmouse/outside ingress cannot flood queue or suppress defaults',()=>{
  const {owner,fire,captures}=fixture();
  for(const fields of [{pointerType:'touch'}, {pointerType:'pen'}, {clientX:0},{clientY:999},{clientX:NaN}])
    assert.equal(fire('pointerdown',{buttons:1,button:0,...fields}).defaultPrevented,false);
  assert.deepEqual(drain(owner),[]);assert.equal(captures.size,0);
  for(const unit of [0,1,2]) {
    assert.equal(fire('wheel',{deltaX:1,deltaY:-1,deltaMode:unit}).defaultPrevented,true);
    assert.equal(drain(owner)[0]?.unit,unit+1);
  }
  assert.equal(captures.size,0);
  for(const fields of [{deltaMode:3},{deltaMode:0.5},{deltaX:Infinity}])
    assert.equal(fire('wheel',fields).defaultPrevented,false);
  owner.setMode('raw');
  for(let i=0;i<1000;i++) {fire('pointermove');fire('wheel',{deltaY:1});}
  assert.equal(owner.events.length,0);assert.equal(owner.general.length,0);
  owner.setSubscription(2,19);drain(owner);
  assert.equal(fire('wheel',{deltaY:1}).defaultPrevented,false);assert.deepEqual(drain(owner),[]);
  assert.equal(fire('pointerdown',{button:0,buttons:1}).defaultPrevented,false);
  assert.equal(owner.pointer.buttons,1);
  assert.equal(fire('pointerup',{button:0,buttons:0,clientX:999}).defaultPrevented,false);
  assert.equal(owner.pointer.buttons,0);assert.equal(captures.size,0);assert.deepEqual(drain(owner),[]);
  owner.dispose();
});
await check('move coalescing cannot cross modifiers/buttons/recovery or a delivered sample',async()=>{
  const {owner,fire}=fixture();
  fire('pointermove');fire('pointermove',{shiftKey:true});fire('pointermove',{shiftKey:true});
  assert.equal(drain(owner).length,2);
  const pending=owner.readGeneral(-1,3072);
  fire('pointermove');fire('pointermove',{clientX:100});
  const first=await pending;
  assert.equal(first?.x,8.5);assert.equal(drain(owner)[0]?.x,89.75);
  owner.sequence=INPUT_U64_MAX;
  assert.throws(()=>owner.admitDevice({kind:'pointer',x:0,y:0,id:1,pointerType:1,action:1,buttons:0,modifiers:0}),/exhausted/);
  assert.equal(owner.selection,0);owner.dispose();
});
await check('terminal31 uses actual live cell/page geometry; margins/zero/DPR and strict packets',()=>{
  const keyboard=makeKeyboard(), text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(647,247,3));
  const control=createTerminalControl(text);
  const query=(/** @type {number} */ x,/** @type {number} */ y)=>{
    const b=new Uint8Array(24),v=new DataView(b.buffer);
    v.setFloat64(0,x,true);v.setFloat64(8,y,true);
    assert.equal(control(OP.positionToConsoleCell,b),24);
    return [v.getUint32(0,true),v.getUint32(4,true),v.getUint32(8,true)];
  };
  assert.deepEqual(query(8.5,12.5),[1,1,1]);
  assert.deepEqual(query(644,240),[0,0,0]);
  assert.deepEqual(query(-0.1,0),[0,0,0]);
  text.layout(pageOf(647,247,1));assert.deepEqual(query(8.5,12.5),[1,1,1]);
  text.layout(pageOf(0,0,2));assert.deepEqual(query(0,0),[0,0,0]);
  assert.equal(control(OP.positionToConsoleCell,new Uint8Array(23)),STATUS.invalid);
  const bad=new Uint8Array(24);bad[16]=1;
  assert.equal(control(OP.positionToConsoleCell,bad),STATUS.invalid);
  bad.fill(0);new DataView(bad.buffer).setFloat64(0,NaN,true);
  assert.equal(control(OP.positionToConsoleCell,bad),STATUS.invalid);
  text.consoleInput.dispose();
});
await check('strict pointer/wheel/recovery codec validates finite numbers masks IDs and reserved state',()=>{
  const base={epoch:1n,sequence:2n,width:0,height:0,cols:0,rows:0};
  const pointer=encodeInputEvent({...base,kind:'pointer',x:-0.25,y:1.5,id:1,pointerType:1,action:2,button:1,buttons:1,modifiers:15});
  assert.equal(pointer.length,72);assert.equal(decodeInputEvent(pointer).x,-0.25);
  for(const [at,value] of [[48,2],[52,2],[56,5],[60,6],[64,32],[68,16]]) {
    const b=pointer.slice();new DataView(b.buffer).setUint32(at ?? 0,value ?? 0,true);
    assert.throws(()=>decodeInputEvent(b));
  }
  const b=pointer.slice();new DataView(b.buffer).setFloat64(32,Infinity,true);assert.throws(()=>decodeInputEvent(b));
  const recovery=encodeInputEvent({...base,kind:'recovery',reason:1,buttons:5,position:{x:-5,y:8}});
  const event=decodeInputEvent(recovery);assert.equal(event.buttons,5);assert.deepEqual(event.position,{x:-5,y:8});
  recovery[92]=2;assert.throws(()=>decodeInputEvent(recovery));
});
await check('capture loss cancels once, stale surface and old-scope releases cannot enter new ownership',()=>{
  const {owner,fire,captures,surface}=fixture();
  fire('pointerdown',{buttons:1,button:0,shiftKey:true});drain(owner);
  captures.delete(9);fire('lostpointercapture');fire('lostpointercapture');
  const cancelled=drain(owner);
  assert.equal(cancelled.length,1);assert.equal(cancelled[0]?.action,4);
  assert.equal(cancelled[0]?.modifiers,1);
  owner.setSubscription(2,19);owner.setSubscription(2,31);drain(owner);
  fire('pointerup',{buttons:0,button:0});fire('pointercancel');assert.deepEqual(drain(owner),[]);
  owner.pointer.bind(null);
  fire('pointerdown',{buttons:1,button:0});
  assert.deepEqual(drain(owner),[]);assert.equal(captures.size,0);
  assert.ok(surface);owner.dispose();
});
await check('text proxy keyboard focus is accepted only for the actual canvas; toolbar/editables remain excluded',()=>{
  const {owner,fire}=fixture(511);
  const app={closest:()=>null},toolbar={closest:()=>toolbar};
  const doc={
    activeElement:/** @type {unknown} */ (app),hasFocus:()=>true,
    body:{appendChild(){}},
    createElement(){
      const proxy=Object.assign(new EventTarget(),{
        value:'',style:{cssText:'',left:'',top:'',height:'',visibility:''},
        isConnected:true,ownerDocument:doc,closest:()=>proxy,setAttribute(){},
        focus(){doc.activeElement=proxy;},remove(){if(doc.activeElement===proxy)doc.activeElement=app;},
      });
      return proxy;
    },
  };
  Object.defineProperty(owner.target,'document',{value:doc});
  owner.text.open();assert.ok(owner.text.proxy);assert.equal(doc.activeElement,owner.text.proxy);
  assert.equal(fire('pointerdown',{buttons:1,button:0}).defaultPrevented,true);
  fire('pointerup',{button:0});assert.equal(drain(owner).filter(e=>e.kind==='pointer').length,2);
  doc.activeElement=toolbar;
  assert.equal(fire('wheel',{deltaY:1}).defaultPrevented,false);
  assert.equal(owner.appFocused,false);assert.equal(drain(owner)[0]?.reason,2);
  doc.activeElement=app;owner.syncFocus();drain(owner);
  assert.equal(fire('wheel',{deltaY:1}).defaultPrevented,true);
  owner.dispose();
});
await check('G5 secondary contextmenu is gesture-scoped, after-up bounded and never a keyboard menu',()=>{
  const {owner,fire}=fixture();
  assert.equal(fire('contextmenu',{button:2}).defaultPrevented,false);
  fire('pointerdown',{buttons:2,button:2});
  assert.equal(fire('contextmenu',{button:0}).defaultPrevented,false,'keyboard menu not swallowed');
  assert.equal(fire('contextmenu',{button:2}).defaultPrevented,true);
  assert.equal(fire('contextmenu',{button:2}).defaultPrevented,false,'one bounded token');
  fire('pointerup',{button:2});
  assert.deepEqual(drain(owner).map(e=>[e.button,e.buttons]),[[3,4],[3,0]]);
  fire('pointerdown',{buttons:2,button:2});
  fire('pointerup',{button:2,clientX:900});
  assert.equal(fire('contextmenu',{button:2,clientX:900}).defaultPrevented,true,'after outside up on captured surface');
  assert.equal(owner.pointer.buttons,0);
  fire('pointerdown',{buttons:2,button:2});
  fire('pointerup',{button:2});
  fire('pointerdown',{buttons:1,button:0});
  assert.equal(fire('contextmenu',{button:2}).defaultPrevented,false,'new gesture invalidates token');
  owner.pointer.clear(false);
  fire('pointerdown',{buttons:2,button:2});
  assert.equal(fire('contextmenu',{button:2,timeStamp:performance.now()+10000}).defaultPrevented,false,'stale token');
  owner.pointer.clear(false);
  fire('pointerdown',{buttons:1,button:0});
  fire('pointermove',{buttons:3,button:2});
  assert.equal(fire('contextmenu',{button:2}).defaultPrevented,true,'secondary native chord edge');
  fire('pointermove',{buttons:1,button:2});
  fire('pointerup',{button:0});
  assert.equal(owner.pointer.buttons,0);
  fire('pointerdown',{buttons:2,button:2});
  assert.equal(fire('contextmenu',{button:2,cancelable:false}).defaultPrevented,false,'noncancelable native menu is not falsely prevented');
  fire('pointerup',{button:2});
  owner.dispose();
});
await check('G5 secondary menus respect mask/line/legacy/focus/cancel/scope/detach boundaries',()=>{
  for (const boundary of ['blur','cancel','mask','legacy','line','detach']) {
    const {owner,fire}=fixture();
    fire('pointerdown',{buttons:2,button:2});
    if(boundary==='blur')owner.blur();
    if(boundary==='cancel')fire('pointercancel');
    if(boundary==='mask')owner.setSubscription(2,19);
    if(boundary==='legacy')owner.setMode('raw');
    if(boundary==='line')owner.setMode('line');
    if(boundary==='detach')owner.pointer.bind(null);
    assert.equal(fire('contextmenu',{button:2}).defaultPrevented,false,boundary);
    assert.equal(owner.pointer.buttons,0,boundary);
    owner.dispose();
  }
  const {owner,fire}=fixture(19);
  fire('pointerdown',{buttons:2,button:2});
  assert.equal(fire('contextmenu',{button:2}).defaultPrevented,false);
  fire('pointerup',{button:2});
  assert.deepEqual(drain(owner),[]);
  owner.dispose();
});
report();
