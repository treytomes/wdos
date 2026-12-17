/** G4 owner/native state tests. Synthetic DOM is not native IME UX coverage. */
import assert from 'node:assert/strict';
import { ConsoleInput } from '../src/input/console.js';
import { INPUT_MASK, INPUT_U64_MAX, encodeInputEvent, decodeInputEvent } from '../src/input/events.js';
import { nativeContext, scalarPosition, uniqueReplacement } from '../src/input/context.js';
import { TextDisplay } from '../src/display/text.js';
import { createTerminalControl } from '../src/os/terminal-control.js';
import { CONSOLE_CONTROL as OP } from '../src/fs/control.js';
import { STATUS } from '../src/fs/status.js';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

/** A finite native-like textarea. It intentionally does not emulate an IME.
 * @returns {{owner:ConsoleInput, keyboard:ReturnType<typeof makeKeyboard>, doc:{activeElement:EventTarget}, proxy:HTMLTextAreaElement, fire:(type:string, fields?:Record<string,unknown>)=>Event}} fixture */
function native() {
  const keyboard = makeKeyboard();
  const app = {closest:()=>null, isConnected:true, focus() { doc.activeElement = /** @type {EventTarget} */ (/** @type {unknown} */ (app)); }};
  const doc = {
    activeElement:/** @type {EventTarget} */ (/** @type {unknown} */ (app)), hasFocus:()=>true,
    body:{appendChild() {}},
    createElement() {
      const target = new EventTarget();
      return Object.assign(target, {
        value:'', selectionStart:0, selectionEnd:0,
        setSelectionRange(/** @type {number} */ start,/** @type {number} */ end) {Object.assign(target,{selectionStart:start,selectionEnd:end});},
        style:{cssText:'',left:'',top:'',height:'',visibility:''}, ownerDocument:doc, isConnected:true,
        closest:()=>target, setAttribute() {}, focus() {doc.activeElement=target;},
        remove() { if(doc.activeElement===target) doc.activeElement=/** @type {EventTarget} */ (/** @type {unknown} */ (app)); },
      });
    },
  };
  Object.defineProperty(keyboard.window,'document',{value:doc});
  const owner = new ConsoleInput(keyboard.window);
  owner.resize(80,20,640,240); owner.setSubscription(2,INPUT_MASK);
  const proxy = owner.text.proxy;
  assert.ok(proxy);
  const fire = (/** @type {string} */ type, /** @type {Record<string,unknown>} */ fields = {}) => {
    const event = new Event(type,{cancelable:true});
    Object.entries(fields).forEach(([key,value])=>Object.defineProperty(event,key,{value}));
    (owner.text.proxy ?? proxy).dispatchEvent(event);
    return event;
  };
  return {owner,keyboard,doc,proxy,fire};
}
/** @param {ConsoleInput} owner single queue @returns {import('../src/input/events.js').InputEvent[]} drained values */
function drain(owner) {
  const out = [];
  for (;;) {
    const event = owner.readGeneral(0,3072);
    assert.ok(!(event instanceof Promise));
    if (event === null) return out;
    out.push(decodeInputEvent(encodeInputEvent(event)));
  }
}
group('G4 text');
await check('G5 candidate caret adds fractional drawable origin once, never backing scale; zero page stays hidden',()=>{
  const {owner,proxy}=native();
  let origin={left:10.25,top:20.5};
  const surface=Object.assign(new EventTarget(),{
    width:1294,height:494,getBoundingClientRect:()=>origin,
  });
  owner.pointer.bind(/** @type {HTMLCanvasElement} */ (/** @type {unknown} */ (surface)));
  owner.cell={width:8,height:12};
  try {
    owner.resize(80,20,647,247);drain(owner);
    owner.text.setCaret(16,24,16);
    assert.equal(proxy.style.left,'26.25px');
    assert.equal(proxy.style.top,'44.5px');
    origin={left:-3.75,top:7.25};
    owner.text.setCaret(900,900,16);
    assert.equal(proxy.style.left,'642.25px');
    assert.equal(proxy.style.top,'238.25px');
    owner.resize(0,0,0,0);drain(owner);
    assert.equal(proxy.style.visibility,'hidden');
    assert.equal(owner.positionToCell(0,0),null);
    assert.equal(owner.general.length,0);
  } finally {owner.dispose();}
});

await check('G5 native paste keys retain proxy defaults and key data, only supplied paste inserts',()=>{
  for(const fields of [{key:'v',code:'KeyV',ctrlKey:true},
    {key:'v',code:'KeyV',metaKey:true},{key:'Insert',code:'Insert',shiftKey:true}]) {
    const {owner,fire,proxy}=native();
    const event=Object.assign({target:proxy,prevented:false,
      preventDefault(){this.prevented=true;}},fields);
    owner.key(/** @type {KeyboardEvent} */ (/** @type {unknown} */ (event)),false);
    assert.equal(event.prevented,false);
    const keys=drain(owner);
    assert.equal(keys.length,1);assert.equal(keys[0]?.kind,'key');assert.equal(keys[0]?.console?.char,null);
    const text='A😀e\u0301\r\nB';
    fire('paste',{clipboardData:{getData:()=>text}});
    fire('beforeinput',{inputType:'insertFromPaste',data:text});
    fire('input',{inputType:'insertFromPaste',data:text});
    const commits=drain(owner);
    assert.equal(commits.length,1);assert.equal(commits[0]?.text,text);assert.equal(commits[0]?.source,3);
    owner.dispose();
  }
  const {owner,proxy}=native();
  for(const fields of [{key:'v',ctrlKey:true,shiftKey:true},{key:'v',ctrlKey:true,altKey:true},
    {key:'s',ctrlKey:true},{key:'Enter',ctrlKey:true}]) {
    const event=Object.assign({target:proxy,prevented:false,preventDefault(){this.prevented=true;}},fields);
    owner.key(/** @type {KeyboardEvent} */ (/** @type {unknown} */ (event)),false);
    // AltGr printable native text is an existing, distinct policy.
    assert.equal(event.prevented,!('altKey' in fields));
  }
  owner.dispose();
});
await check('G5 paste default is TEXT-proxy-owned; text-only and context replacement insert once, external/raw remain unchanged',()=>{
  const {owner,proxy,fire,doc}=native();
  owner.setSubscription(2,48);drain(owner);
  let current=owner.text.proxy;assert.ok(current);
  const event={key:'v',ctrlKey:true,target:current,prevented:false,preventDefault(){this.prevented=true;}};
  owner.key(/** @type {KeyboardEvent} */ (/** @type {unknown} */ (event)),false);
  assert.equal(event.prevented,false);assert.deepEqual(drain(owner),[]);
  fire('paste',{clipboardData:{getData:()=>'😀\r\n'}});
  assert.equal(drain(owner)[0]?.text,'😀\r\n');
  owner.setSubscription(2,305);drain(owner);
  owner.text.setContext(7n,'a😀bc',1,3);current=owner.text.proxy;assert.ok(current);
  fire('paste',{clipboardData:{getData:()=>'X😀\r\n'}});
  const replacements=drain(owner);
  assert.equal(replacements.length,1);
  assert.deepEqual([replacements[0]?.kind,replacements[0]?.revision,replacements[0]?.start,
    replacements[0]?.end,replacements[0]?.text],['replacement',7n,1,3,'X😀\r\n']);
  const external=Object.assign(new EventTarget(),{closest(){return this;}});
  doc.activeElement=external;
  const other={key:'v',ctrlKey:true,target:external,prevented:false,preventDefault(){this.prevented=true;}};
  owner.key(/** @type {KeyboardEvent} */ (/** @type {unknown} */ (other)),false);
  assert.equal(other.prevented,false);assert.equal(drain(owner)[0]?.kind,'recovery');
  owner.dispose();
  const keyboard=makeKeyboard(),legacy=new ConsoleInput(keyboard.window);
  legacy.setMode('raw');
  assert.equal(keyboard.key('v',{ctrlKey:true}).defaultPrevented,true);
  legacy.dispose();
});

await check('capability and opt-in preserve legacy and default key characters; richer kinds require text', () => {
  const keyboard=makeKeyboard(), owner=new ConsoleInput(keyboard.window);
  owner.setSubscription(2,19); keyboard.key('A',{code:'KeyA',shiftKey:true});
  assert.equal(drain(owner)[0]?.console?.char,65);
  owner.commitText('not selected',1); assert.deepEqual(drain(owner),[]);
  for(const mask of [4,83,147,159,1024]) assert.throws(()=>owner.setSubscription(2,mask),/invalid/);
  assert.equal(owner.mask,19);
  owner.setSubscription(2,51); drain(owner);
  keyboard.key('S',{code:'KeyS',ctrlKey:true,shiftKey:true});
  const key=drain(owner)[0];
  assert.equal(key?.console?.char,null); assert.equal(key?.console?.key,115); assert.equal(key?.console?.modifiers,3);
  owner.setMode('raw'); keyboard.key('A',{code:'KeyA',shiftKey:true});
  const legacy=owner.read(0); assert.ok(legacy && !(legacy instanceof Promise));
  assert.equal(legacy.char,65); owner.dispose();
});

await check('Unicode commits scalar-safe chunk adjacent packets, preserve CRLF/BOM and full u64 identity', () => {
  const {owner}=native();
  owner.textSequence=9007199254740995n;
  const text='\uFEFF😀e\u0301\r\n'.repeat(2000);
  owner.commitText(text,3);
  const events=drain(owner);
  assert.equal(events.map(e=>e.text).join(''),text);
  assert.ok(events.length>1);
  events.forEach((e,i)=>{
    assert.equal(e.id,9007199254740996n); assert.equal(e.part,i);
    assert.equal(e.final,i===events.length-1); assert.equal(e.source,3);
    assert.ok(encodeInputEvent(e).length<=3072);
    assert.equal(e.sequence,BigInt(i+1));
  });
  owner.commitText('😀'.repeat(16384),2);
  assert.equal(drain(owner).map(e=>e.text).join(''),'😀'.repeat(16384));
  owner.dispose();
});

await check('whole commit reservation and payload limit recover without partial delivery, clear composition', async () => {
  const {owner,fire}=native();
  for(let i=0;i<254;i++) owner.commitText('a',1);
  owner.commitText('😀'.repeat(2000),3);
  const recovery=drain(owner);
  assert.equal(recovery.length,1); assert.equal(recovery[0]?.reason,1); assert.equal(recovery[0]?.dropped,257n);
  fire('compositionstart',{data:''}); drain(owner);
  const pending=owner.readGeneral(-1,3072);
  owner.commitText('a'.repeat(65537),3);
  assert.equal((await pending)?.reason,5); assert.equal(owner.text.composing,false);
  fire('compositionend',{data:'stale'}); assert.deepEqual(drain(owner),[]);
  owner.commitText('\uD800',1); assert.equal(drain(owner)[0]?.reason,5);
  owner.dispose();
});

await check('native typing, equal independent transactions, composition and clipboard commit exactly once', () => {
  const {owner,fire}=native();
  fire('beforeinput',{inputType:'insertText',data:'😀'});
  fire('input',{inputType:'insertText',data:'😀'});
  fire('beforeinput',{inputType:'insertText',data:'😀'});
  fire('input',{inputType:'insertText',data:'😀'});
  assert.deepEqual(drain(owner).map(e=>e.text),['😀','😀']);
  fire('compositionstart',{data:''});
  fire('compositionupdate',{data:'漢'});
  fire('beforeinput',{inputType:'insertCompositionText',data:'漢',isComposing:true});
  fire('input',{inputType:'insertCompositionText',data:'漢',isComposing:true});
  fire('compositionend',{data:'漢字'});
  fire('beforeinput',{inputType:'insertFromComposition',data:'漢字'});
  fire('input',{inputType:'insertFromComposition',data:'漢字'});
  const composition=drain(owner);
  assert.deepEqual(composition.map(e=>e.kind),['composition','composition','composition','text']);
  assert.deepEqual(composition.slice(0,3).map(e=>e.action),[1,2,3]);
  assert.equal(composition[0]?.id,composition[2]?.id);
  assert.equal(composition[3]?.source,2);
  const paste=fire('paste',{clipboardData:{getData:()=> 'line1\r\nλ😀'}});
  fire('beforeinput',{inputType:'insertFromPaste',data:null});
  fire('input',{inputType:'insertFromPaste',data:null});
  assert.equal(paste.defaultPrevented,true);
  assert.deepEqual(drain(owner).map(e=>[e.kind,e.source,e.text]),[['text',3,'line1\r\nλ😀']]);
  assert.equal(owner.text.proxy?.value,'');
  owner.dispose();
});

await check('native defaults allow layout/dead-key commits and native word deletion while shortcuts stay separate', () => {
  const {owner,keyboard,proxy,fire}=native();
  assert.equal(keyboard.key('Dead',{code:'Quote',target:proxy}).defaultPrevented,false);
  assert.equal(keyboard.key('A',{code:'KeyA',shiftKey:true,target:proxy}).defaultPrevented,false);
  fire('beforeinput',{inputType:'insertText',data:'À'});
  assert.equal(keyboard.key('S',{code:'KeyS',ctrlKey:true,shiftKey:true,target:proxy}).defaultPrevented,true);
  assert.equal(keyboard.key('Backspace',{ctrlKey:true,target:proxy}).defaultPrevented,false);
  fire('beforeinput',{inputType:'deleteWordBackward'});
  fire('input',{inputType:'deleteWordBackward'});
  const events=drain(owner);
  assert.deepEqual(events.map(e=>e.kind),['key','key','text','key','key','edit']);
  assert.equal(events[1]?.console?.char,null); assert.equal(events[2]?.text,'À');
  assert.equal(events[3]?.console?.modifiers,3); assert.equal(events[5]?.action,3);
  owner.dispose();
});

await check('native final input before compositionend commits once in admission order, including missing beforeinput', () => {
  const {owner,fire}=native();
  for(const inputType of ['insertText','insertFromComposition','input-only']) {
    fire('compositionstart',{data:''}); fire('compositionupdate',{data:'é'});
    if(inputType!=='input-only') fire('beforeinput',{inputType,data:'é',isComposing:false});
    fire('input',{inputType:inputType==='input-only'?'insertText':inputType,data:'é',isComposing:false});
    fire('compositionend',{data:'é'});
    const events=drain(owner);
    assert.deepEqual(events.map(e=>e.kind),['composition','composition','text','composition']);
    assert.equal(events[2]?.source,2); assert.equal(events[2]?.text,'é');
    assert.equal(events[3]?.action,3);
  }
  fire('beforeinput',{inputType:'insertText',data:'é',isComposing:false});
  fire('input',{inputType:'insertText',data:'é',isComposing:false});
  assert.deepEqual(drain(owner).map(e=>[e.source,e.text]),[[1,'é']]);
  owner.dispose();
});

await check('text-scoped composing modifiers mirror physical sides without synthetic key or text events', () => {
  const {owner,keyboard,proxy}=native();
  keyboard.key('Shift',{code:'ShiftLeft',shiftKey:true,isComposing:true,target:proxy});
  keyboard.key('Shift',{code:'ShiftRight',shiftKey:true,isComposing:true,target:proxy});
  keyboard.release('Shift',{code:'ShiftLeft',shiftKey:true,isComposing:true,target:proxy});
  assert.equal(owner.held.has(266),true);assert.deepEqual(drain(owner),[]);
  keyboard.release('Shift',{code:'ShiftRight',isComposing:true,target:proxy});
  assert.equal(owner.held.size,0);assert.deepEqual(drain(owner),[]);
  owner.dispose();
});

await check('text capacity refusal preserves the complete commit and a poll does not create another consumer', () => {
  const {owner}=native();
  owner.commitText('😀'.repeat(800),3);
  assert.throws(()=>owner.readGeneral(0,32),/capacity/);
  assert.equal(owner.general.length,2);
  const events=drain(owner);
  assert.equal(events.map(e=>e.text).join(''),'😀'.repeat(800));
  assert.equal(events[1]?.final,true); assert.equal(owner.readGeneral(0,3072),null);
  owner.dispose();
});

await check('text-only compositions produce commits without previews; edits preserve native granularity and equal operations', () => {
  const {owner,fire}=native();
  owner.setSubscription(2,48); drain(owner);
  const proxy=owner.text.proxy;
  assert.ok(proxy);
  const send=(/** @type {string} */ type, /** @type {Record<string,unknown>} */ fields)=>{
    const e=new Event(type,{cancelable:true}); Object.entries(fields).forEach(([k,v])=>Object.defineProperty(e,k,{value:v}));
    proxy.dispatchEvent(e);
  };
  send('compositionstart',{data:''}); send('compositionupdate',{data:'é'}); send('compositionend',{data:'é'});
  assert.deepEqual(drain(owner).map(e=>e.kind),['text']);
  owner.setSubscription(2,INPUT_MASK); drain(owner);
  // Old detached proxy listeners are removed.
  const stale=new Event('beforeinput',{cancelable:true});
  Object.defineProperty(stale,'inputType',{value:'insertText'}); Object.defineProperty(stale,'data',{value:'stale'});
  proxy.dispatchEvent(stale); assert.deepEqual(drain(owner),[]);
  for(const inputType of ['deleteWordBackward','deleteWordBackward','deleteContentForward','historyUndo','historyRedo']) {
    const e=new Event('beforeinput',{cancelable:true});
    Object.defineProperty(e,'inputType',{value:inputType}); owner.text.proxy?.dispatchEvent(e);
  }
  const edits=drain(owner);
  assert.deepEqual(edits.map(e=>e.action),[3,3,2,9,10]);
  assert.equal(new Set(edits.map(e=>e.id)).size,5);
  owner.dispose();
});

await check('draft bounds unsupported replacement toolbar blur and changed selection cancel stale native input', async () => {
  const {owner,doc,fire,proxy}=native();
  fire('compositionstart',{data:''}); drain(owner);
  fire('compositionupdate',{data:'a'.repeat(3001)});
  assert.equal(drain(owner)[0]?.reason,5);
  fire('compositionend',{data:'discard'}); assert.deepEqual(drain(owner),[]);
  fire('beforeinput',{inputType:'insertReplacementText',data:'autocorrect'});
  assert.equal(drain(owner)[0]?.reason,4);
  fire('compositionstart',{data:''}); drain(owner);
  const toolbar=/** @type {EventTarget} */ (/** @type {unknown} */ ({closest:()=>({})}));
  doc.activeElement=toolbar;
  owner.focusIn(/** @type {FocusEvent} */ (/** @type {unknown} */ ({target:toolbar})));
  assert.equal(drain(owner)[0]?.reason,2);
  fire('compositionend',{data:'late'}); fire('paste',{clipboardData:{getData:()=> 'not ours'}});
  assert.deepEqual(drain(owner),[]);
  owner.setMode('line');
  assert.equal(doc.activeElement,toolbar); assert.equal(owner.text.proxy,null);
  proxy.dispatchEvent(new Event('input')); assert.equal(owner.general.length,0);
  owner.dispose();
});

await check('caret setter clamps proxy only against live CSS geometry and strictly validates terminal packets', () => {
  const {owner,proxy}=native();
  owner.text.setCaret(-5,999,18.5);
  assert.equal(proxy.style.left,'0px'); assert.equal(proxy.style.top,'221.5px');
  owner.resize(80,20,321,111); drain(owner);
  assert.equal(proxy.style.top,'92.5px');
  owner.resize(1,1,0,0); drain(owner); assert.equal(proxy.style.visibility,'hidden');
  for(const values of [[NaN,0,1],[0,Infinity,1],[0,0,0],[0,0,-1]]) {
    assert.throws(()=>owner.text.setCaret(values[0] ?? 0,values[1] ?? 0,values[2] ?? 0));
  }
  const keyboard=makeKeyboard(), text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,240)); text.consoleInput.setSubscription(2,51);
  const control=createTerminalControl(text), packet=new Uint8Array(32), v=new DataView(packet.buffer);
  v.setFloat64(0,1.5,true); v.setFloat64(8,-2,true); v.setFloat64(16,12,true);
  assert.equal(control(OP.setInputTextCaret,packet),0);
  packet[31]=1; assert.equal(control(OP.setInputTextCaret,packet),STATUS.invalid);
  packet[31]=0; text.consoleInput.setMode('line'); assert.equal(control(OP.setInputTextCaret,packet),STATUS.busy);
  text.consoleInput.dispose(); owner.dispose();
});

await check('strict decoders reject invalid UTF8 source flags lengths and private packets own strings', () => {
  const {owner}=native(); owner.commitText('😀e\u0301',1);
  const value=drain(owner)[0]; assert.ok(value);
  const packet=encodeInputEvent(value);
  for(const offset of [0,2,4,8,12,44,48,52,56]) {
    const bad=packet.slice(); bad[offset]=255;
    assert.throws(()=>decodeInputEvent(bad),/invalid/);
  }
  const decoded=decodeInputEvent(packet); packet.fill(0);
  assert.equal(decoded.text,'😀e\u0301'); assert.equal(Object.isFrozen(decoded),true);
  owner.textSequence=INPUT_U64_MAX;
  assert.throws(()=>owner.commitText('x',1),/exhausted/);
  assert.equal(owner.selection,0); assert.equal(owner.text.proxy,null);
  owner.dispose();
});

await check('context scalar/UTF16 conversion, CRLF native normalization and unique replacement reject repeated ambiguity', () => {
  assert.deepEqual(nativeContext('a😀e\u0301').offsets,[0,1,3,4,5]);
  assert.equal(scalarPosition('a😀e\u0301',2),null);
  assert.equal(scalarPosition('a😀e\u0301',3),2);
  assert.equal(nativeContext('\r\nx').value,'\nx');
  assert.deepEqual(nativeContext('\r\nx').offsets,[0,1,1,2]);
  assert.equal(nativeContext('\r\nx').reverse.get(1),null);
  assert.deepEqual(uniqueReplacement('teh','the'),{start:1,end:3,text:'he'});
  assert.equal(uniqueReplacement('aaa','aaaa'),null);
  assert.equal(uniqueReplacement('aaa','aa'),null);
});

await check('context revision0 and exact reinstall are noops; stale invalid or oversize setters preserve native transaction', () => {
  const {owner,fire}=native();
  owner.text.setContext(0n,'a😀e\u0301',1,2);
  const context=owner.text.context, proxy=owner.text.proxy;
  assert.ok(proxy);
  assert.equal(proxy.selectionStart,1);assert.equal(proxy.selectionEnd,3);
  fire('compositionstart',{data:''});
  const epoch=owner.epoch;
  owner.text.setContext(0n,'a😀e\u0301',1,2);
  assert.equal(owner.text.context,context);assert.equal(owner.text.proxy,proxy);assert.equal(owner.text.composing,true);
  for(const args of [
    [0n,'changed',0,0],[-1n,'',0,0],[INPUT_U64_MAX+1n,'',0,0],
    [1n,'😀'.repeat(751),0,0],[1n,'\uD800',0,0],[1n,'😀',0,2],[1n,'x',0.5,1],
  ]) assert.throws(()=>owner.text.setContext(/** @type {bigint} */ (args[0]),/** @type {string} */ (args[1]),
    /** @type {number} */ (args[2]),/** @type {number} */ (args[3])));
  assert.equal(owner.text.context,context);assert.equal(owner.text.proxy,proxy);assert.equal(owner.epoch,epoch);
  owner.text.setContext(INPUT_U64_MAX,'',0,0);
  assert.equal(owner.text.context?.revision,INPUT_U64_MAX);assert.equal(owner.text.composing,false);
  owner.text.setContext(INPUT_U64_MAX,'',0,0);
  assert.throws(()=>owner.text.setContext(1n,'',0,0),/stale/);
  owner.dispose();assert.equal(owner.text.context,null);
});

await check('context replacement, paste and IME preserve scalar ranges/revisions without text or edit duplicates', () => {
  const {owner,fire}=native();
  owner.text.setContext(9007199254740997n,'a😀e\u0301z',1,4);
  fire('beforeinput',{inputType:'insertText',data:'漢'});
  fire('input',{inputType:'insertText',data:'漢'});
  let events=drain(owner);
  assert.deepEqual(events.map(e=>[e.kind,e.revision,e.start,e.end,e.text]),[['replacement',9007199254740997n,1,4,'漢']]);
  owner.text.setContext(9007199254740998n,'a漢z',1,2);
  fire('paste',{clipboardData:{getData:()=>'\uFEFFone\r\n😀'}});
  fire('beforeinput',{inputType:'insertFromPaste',data:null});fire('input',{inputType:'insertFromPaste',data:null});
  events=drain(owner);
  assert.deepEqual(events.map(e=>[e.kind,e.source,e.text]),[['replacement',3,'\uFEFFone\r\n😀']]);
  owner.text.setContext(9007199254740999n,'a😀z',1,2);
  fire('compositionstart',{data:''});fire('compositionupdate',{data:'é'});
  fire('beforeinput',{inputType:'insertText',data:'é',isComposing:false});
  fire('input',{inputType:'insertText',data:'é',isComposing:false});
  fire('compositionend',{data:'é'});
  events=drain(owner);
  assert.deepEqual(events.map(e=>e.kind),['composition','composition','replacement','composition']);
  assert.deepEqual([events[2]?.start,events[2]?.end,events[2]?.source,events[2]?.text],[1,2,2,'é']);
  owner.dispose();
});

await check('exact native target ranges validate Unicode boundaries; native deletion and unique autocorrect observe actual mutation', () => {
  const {owner,fire}=native();
  owner.text.setContext(1n,'a😀bc',3,3);
  let proxy=owner.text.proxy;assert.ok(proxy);
  fire('beforeinput',{inputType:'insertReplacementText',data:'漢',getTargetRanges:()=>[
    {startContainer:proxy,endContainer:proxy,startOffset:1,endOffset:3},
  ]});
  let events=drain(owner);
  assert.deepEqual(events.map(e=>[e.start,e.end,e.text]),[[1,2,'漢']]);
  owner.text.setContext(2n,'teh',3,3);
  fire('beforeinput',{inputType:'insertReplacementText',data:'the'});
  proxy=owner.text.proxy;assert.ok(proxy);proxy.value='the';
  fire('input',{inputType:'insertReplacementText',data:'the'});
  events=drain(owner);
  assert.deepEqual(events.map(e=>[e.kind,e.start,e.end,e.text]),[['replacement',1,3,'he']]);
  owner.text.setContext(3n,'aaa',3,3);
  fire('beforeinput',{inputType:'deleteContentBackward',data:null});
  proxy=owner.text.proxy;assert.ok(proxy);proxy.value='aa';
  fire('input',{inputType:'deleteContentBackward',data:null});
  events=drain(owner);
  assert.deepEqual(events.map(e=>[e.kind,e.start,e.end,e.text]),[['replacement',2,3,'']]);
  owner.text.setContext(4n,'hello world',11,11);
  fire('beforeinput',{inputType:'deleteWordBackward',data:null});
  proxy=owner.text.proxy;assert.ok(proxy);proxy.value='hello ';
  fire('input',{inputType:'deleteWordBackward',data:null});
  assert.deepEqual(drain(owner).map(e=>[e.start,e.end,e.text]),[[6,11,'']]);
  owner.text.setContext(5n,'hello world',0,0);
  fire('beforeinput',{inputType:'deleteWordForward',data:null});
  proxy=owner.text.proxy;assert.ok(proxy);proxy.value=' world';
  fire('input',{inputType:'deleteWordForward',data:null});
  assert.deepEqual(drain(owner).map(e=>[e.start,e.end,e.text]),[[0,5,'']]);
  owner.text.setContext(6n,'a😀b',1,2);
  fire('beforeinput',{inputType:'deleteContentForward',data:null});
  fire('input',{inputType:'deleteContentForward',data:null});
  assert.deepEqual(drain(owner).map(e=>[e.kind,e.start,e.end,e.text]),[['replacement',1,2,'']]);
  owner.dispose();
});

await check('ambiguous autocorrect out-of-window/surrogate ranges and unexpected native selection drift recover explicitly', () => {
  const {owner,fire,keyboard}=native();
  owner.text.setContext(1n,'aaa',3,3);
  fire('beforeinput',{inputType:'insertReplacementText',data:'a'});
  let proxy=owner.text.proxy;assert.ok(proxy);proxy.value='aaaa';
  fire('input',{inputType:'insertReplacementText',data:'a'});
  assert.deepEqual(drain(owner).map(e=>[e.kind,e.reason]),[['recovery',4]]);
  owner.text.setContext(2n,'a😀b',0,0);
  for(const [start,end] of [[2,3],[0,99]]) {
    proxy=owner.text.proxy;assert.ok(proxy);
    fire('beforeinput',{inputType:'insertReplacementText',data:'x',getTargetRanges:()=>[
      {startContainer:proxy,endContainer:proxy,startOffset:start,endOffset:end},
    ]});
    assert.equal(drain(owner)[0]?.reason,4);
  }
  proxy=owner.text.proxy;assert.ok(proxy);
  assert.equal(keyboard.key('ArrowRight',{target:proxy}).defaultPrevented,true);
  drain(owner);proxy.setSelectionRange(1,1);fire('select');
  assert.equal(drain(owner)[0]?.reason,4);
  owner.text.setContext(3n,'teh',3,3);
  fire('beforeinput',{inputType:'insertReplacementText',data:'the'});
  fire('beforeinput',{inputType:'insertReplacementText',data:'the'});
  assert.deepEqual(drain(owner).map(e=>[e.kind,e.reason]),[['recovery',4]]);
  fire('paste',{clipboardData:{types:['image/png'],getData:()=>''}});
  assert.deepEqual(drain(owner).map(e=>[e.kind,e.reason]),[['recovery',4]]);
  owner.dispose();
});

await check('recontextualization preserves queued replacement snapshots, pending reads and rejects removed proxy input', async () => {
  const {owner,fire}=native();
  owner.text.setContext(1n,'abc',1,2);
  const oldProxy=owner.text.proxy;assert.ok(oldProxy);
  fire('beforeinput',{inputType:'insertText',data:'X'});
  const queued=owner.general[0];assert.ok(queued);
  owner.text.setContext(2n,'aXc',2,2);
  assert.equal(owner.general[0],queued);assert.equal(queued.revision,1n);assert.equal(queued.text,'X');
  drain(owner);
  const pending=owner.readGeneral(-1,3072), identity=owner.pending;
  owner.text.setContext(3n,'aXc',1,1);
  assert.equal(owner.pending,identity);
  const late=new Event('beforeinput',{cancelable:true});
  Object.defineProperty(late,'inputType',{value:'insertText'});Object.defineProperty(late,'data',{value:'STALE'});
  oldProxy.dispatchEvent(late);assert.equal(owner.pending,identity);
  fire('beforeinput',{inputType:'insertText',data:'😀'});
  const next=await pending;
  assert.equal(next?.revision,3n);assert.equal(next?.start,1);assert.equal(next?.text,'😀');
  owner.dispose();
});

await check('replacement64KiB chunks reserve atomically, share u64 range/revision, overlimit and empty windows are bounded', () => {
  const {owner,fire}=native();
  owner.text.setContext(INPUT_U64_MAX,'',0,0);
  fire('paste',{clipboardData:{getData:()=> '😀'.repeat(16384)}});
  let events=drain(owner);
  assert.equal(events.length,22);assert.equal(events.map(e=>e.text).join(''),'😀'.repeat(16384));
  events.forEach((e,i)=> {
    assert.equal(e.revision,INPUT_U64_MAX);assert.equal(e.start,0);assert.equal(e.end,0);
    assert.equal(e.id,events[0]?.id);assert.equal(e.part,i);assert.equal(e.final,i===21);
    assert.ok(encodeInputEvent(e).length<=3072);
  });
  fire('paste',{clipboardData:{getData:()=> 'a'.repeat(65537)}});
  assert.deepEqual(drain(owner).map(e=>[e.kind,e.reason]),[['recovery',5]]);
  for(let i=0;i<254;i++) owner.commitText('a',1);
  fire('paste',{clipboardData:{getData:()=> '😀'.repeat(800)}});
  events=drain(owner);assert.equal(events.length,1);assert.equal(events[0]?.reason,1);
  owner.dispose();
});

await check('context terminal packets strictly validate before effects and retain read-only authority', () => {
  const keyboard=makeKeyboard(), text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,240));text.consoleInput.setSubscription(2,499);
  const control=createTerminalControl(text), data=new TextEncoder().encode('😀');
  const packet=new Uint8Array(24+data.length),v=new DataView(packet.buffer);
  v.setBigUint64(0,INPUT_U64_MAX,true);v.setUint32(8,0,true);v.setUint32(12,1,true);
  v.setUint32(16,data.length,true);packet.set(data,24);
  assert.equal(control(OP.setInputTextContext,packet),0);
  const original=text.consoleInput.text.context;
  for(const offset of [12,16,20,24]) {
    const bad=packet.slice();bad[offset]=255;
    assert.equal(control(OP.setInputTextContext,bad),STATUS.invalid);
    assert.equal(text.consoleInput.text.context,original);
  }
  assert.equal(control(OP.setInputTextContext,packet),0);
  text.consoleInput.dispose();
});
report();
