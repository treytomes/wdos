/** REPL clipboard tests use supplied fake events only, never the OS clipboard. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { promptText } from '../src/input/prompt-clipboard.js';
import { TextDisplay } from '../src/display/text.js';
import { createRoot } from '../src/fs/root.js';
import { Host } from '../src/os/host.js';
import { Memory } from '../src/os/memory.js';
import { CARET_ORIGIN, SYSCALL } from '../src/os/abi.js';
import { Machine } from '../src/os/index.js';
import { createCogKernel } from '../src/cog/kernel.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

function surface() {
  const keyboard = makeKeyboard();
  const app = {closest:()=>null,isConnected:true,focus(){doc.activeElement=/** @type {EventTarget} */(/** @type {unknown} */(app));}};
  const doc = {
    activeElement:/** @type {EventTarget} */(/** @type {unknown} */(app)),hasFocus:()=>true,
    body:{appendChild(){}},
    createElement() {
      const node = new EventTarget();
      return Object.assign(node,{value:'',style:{cssText:''},hidden:true,textContent:'',
        ownerDocument:doc,isConnected:true,closest:()=>node,setAttribute(){},
        focus(){doc.activeElement=node;},
        remove(){if(doc.activeElement===node)app.focus();}});
    },
  };
  Object.defineProperty(keyboard.window,'document',{value:doc});
  const text = new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,120));
  const press = (/** @type {string} */ key,/** @type {Partial<KeyboardEvent>} */ mods={})=>{
    keyboard.key(key,mods);keyboard.release(key,mods);
  };
  const fire = (/** @type {EventTarget} */ target,/** @type {string} */ type,fields={})=>{
    const e=new Event(type,{cancelable:true});
    Object.entries(fields).forEach(([key,value])=>Object.defineProperty(e,key,{value}));
    target.dispatchEvent(e);return e;
  };
  return {keyboard,text,doc,app,press,fire};
}
/** @param {boolean} compiled */
function prompt(compiled) {
  const p=surface();
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports=[];
  const kernel=compiled ? createReplWorkerKernel({
    runtime:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm',import.meta.url))),
    compiler:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm',import.meta.url))),
    config:APP_CONFIG,init:null,spawn:()=>{const port=spawnNodeWorker();ports.push(port);return port;},
  }) : createCogKernel({config:APP_CONFIG,init:null,readLib:path=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8')});
  const machine=new Machine({terminal:p.text,kernel,vfs:createRoot()});machine.boot();
  const rows=()=>Array.from({length:p.text.rows},(_,y)=>
    Array.from({length:p.text.cols},(_,x)=>p.text.cell(x,y)).join('').trimEnd()).join('\n');
  const until=async (/** @type {()=>boolean} */ done)=>{
    for(const start=Date.now();Date.now()-start<15000;){machine.tick();await new Promise(r=>setTimeout(r,5));if(done())return;}
    assert.fail(`timed out:\n${rows()}`);
  };
  const ready=()=>until(()=>p.text.inputActive&&p.text.consoleInput.promptClipboard.proxy!==null);
  const paste=(/** @type {string} */ source)=>{
    const proxy=p.text.consoleInput.promptClipboard.proxy;assert.ok(proxy);
    return p.fire(proxy,'paste',{clipboardData:{types:['text/plain'],getData:()=>source}});
  };
  return {...p,machine,rows,until,ready,paste,
    async enter(){p.press('Enter');await Promise.resolve();machine.tick();},
    close(){machine.host.closeFiles();p.text.consoleInput.dispose();for(const port of ports)port.terminate();}};
}

group('REPL clipboard supplied events');
await check('complete Unicode/CRLF preflight refuses controls and oversized input without truncation',()=>{
  assert.equal(promptText('é🙂é\r\nx\ry'),'é🙂é\nx\ny');
  assert.equal(promptText('x'.repeat(4096)).length,4096);
  for(const value of ['\0','a\u0001b','\ud800','\udc00','x'.repeat(4097),'🙂'.repeat(1025)])
    assert.throws(()=>promptText(value),/refused/u);
});
await check('native proxy stages once; explicit Enter/Shift+Enter/Escape, copy and atomic limits',async()=>{
  const p=surface();const result=p.text.input({clipboard:true,byteLimit:4096});
  const proxy=p.text.consoleInput.promptClipboard.proxy;assert.ok(proxy);
  assert.throws(()=>p.text.consoleInput.setMode('raw'),/line is active/u);
  assert.equal(p.text.consoleInput.promptClipboard.proxy,proxy,'refused scope change preserves the current paste owner');
  const source='(+ 1\r\n 2)';
  assert.equal(p.fire(proxy,'paste',{clipboardData:{types:['text/plain'],getData:()=>source}}).defaultPrevented,true);
  p.fire(proxy,'beforeinput',{inputType:'insertFromPaste',data:source});
  proxy.value=source;p.fire(proxy,'input',{inputType:'insertFromPaste',data:source});
  assert.equal(p.text.typing,'(+ 1\n 2)');
  assert.equal(p.text.inputActive,true);
  let copied='';
  p.fire(proxy,'copy',{clipboardData:{setData:(/** @type {string} */ _type,/** @type {string} */ value)=>{copied=value;}}});
  assert.equal(copied,'(+ 1\n 2)');
  assert.throws(()=>p.text.pastePromptText('\0'),/refused/u);assert.equal(p.text.typing,copied);
  p.press('Enter',{shiftKey:true});assert.equal(p.text.typing,copied+'\n');
  p.press('Enter');assert.equal(await result,copied+'\n');
  assert.equal(p.text.consoleInput.promptClipboard.proxy,null);
  p.text.input({clipboard:true,byteLimit:4096});
  p.text.pastePromptText('x'.repeat(4096));
  const cells=p.text._input?.view;assert.ok(cells&&cells>0,'long input has a viewport, not truncation');
  assert.throws(()=>p.text.pastePromptText('y'),/refused/u);
  assert.equal(p.text.typing?.length,4096);
  p.press('Home');assert.equal(p.text._input?.view,0);
  p.press('End');assert.ok((p.text._input?.view??0)>0);
  p.press('Escape');p.text.consoleInput.dispose();
});
await check('external/stale/masked/application input never receives REPL clipboard text',async()=>{
  const p=surface();
  const pending=p.text.input({clipboard:true,byteLimit:4096});
  const proxy=p.text.consoleInput.promptClipboard.proxy;assert.ok(proxy);
  p.doc.activeElement=Object.assign(new EventTarget(),{closest(){return this;}});
  assert.equal(p.fire(proxy,'paste',{clipboardData:{getData:()=>'(exit)'}}).defaultPrevented,false);
  assert.equal(p.text.typing,'');
  p.app.focus();p.text.consoleInput.focus();
  p.press('Escape');assert.equal(await pending,null);
  p.text.input();
  assert.equal(p.fire(proxy,'paste',{clipboardData:{getData:()=>'(exit)'}}).defaultPrevented,false);
  assert.equal(p.text.typing,'');
  assert.throws(()=>p.text.pastePromptText('bad'),/trusted/u);
  p.press('Escape');
  p.text.input({clipboard:true,byteLimit:4096,mask:'*'});
  assert.equal(p.text.consoleInput.promptClipboard.proxy,null);
  p.press('Escape');p.text.consoleInput.dispose();
});
await check('trusted Host input uses complete UTF-8, ordinary read_line retains its byte contract',async()=>{
  const p=surface(),memory=new Memory(),host=new Host({memory,terminal:p.text});
  assert.equal(host.readPromptLine(4096,4096,CARET_ORIGIN,[],undefined,true),0);
  p.text.pastePromptText('"é🙂"');p.press('Enter');await Promise.resolve();
  const n=host.readPromptLine(4096,4096,CARET_ORIGIN,[],undefined,true);
  assert.equal(new TextDecoder().decode(memory.readBytes(4096,n)),'"é🙂"');
  host.syscall(SYSCALL.read_line,4096,4096,CARET_ORIGIN);
  assert.equal(p.text.consoleInput.promptClipboard.proxy,null);
  p.press('é');p.press('Enter');await Promise.resolve();
  assert.equal(host.syscall(SYSCALL.read_line,4096,4096,CARET_ORIGIN),1);
  assert.equal(memory.readU8(4096),233);
  host.closeFiles();p.text.consoleInput.dispose();
});
await check('visual limits refuse atomically, blank Copy never sets clipboard data, blur preserves the staged draft',()=>{
  const p=surface();p.text.input({clipboard:true,byteLimit:4096});
  const proxy=p.text.consoleInput.promptClipboard.proxy;assert.ok(proxy);
  let writes=0;
  p.fire(proxy,'copy',{clipboardData:{setData:()=>{writes++;}}});assert.equal(writes,0);
  p.text.pastePromptText('(list 1 2)');
  assert.throws(()=>p.text.pastePromptText('\n'.repeat(1000)),/refused/u);
  assert.equal(p.text.typing,'(list 1 2)');
  p.keyboard.blur();assert.equal(p.text.typing,'(list 1 2)');
  p.app.focus();p.text.consoleInput.focus();assert.equal(p.text.typing,'(list 1 2)');
  p.press('Escape');p.text.consoleInput.dispose();
});
await check('a one-cell viewport keeps complete source and a valid caret through submission',async()=>{
  const p=surface();p.text.layout(pageOf(32,12));p.text.column=3;
  const pending=p.text.input({clipboard:true,byteLimit:4096});
  p.text.pastePromptText('abcdef');
  assert.equal(p.text.typing,'abcdef');
  assert.ok((p.text._input?.view??0)<=6);
  p.press('Home');assert.equal(p.text._input?.view,0);
  p.press('End');p.press('Enter');assert.equal(await pending,'abcdef');
  assert.ok(p.text.row>=0);p.text.consoleInput.dispose();
});

for(const compiled of [false,true]) {
  const vm=compiled?'compiled':'reference';
  await check(`${vm} multiline paste waits for Enter, evaluates each datum once and recalls one history block`,async()=>{
    const p=prompt(compiled);
    try {
      await p.ready();
      const source='(define paste-count 0)\r\n; preserved comment\r\n(set! paste-count (+ paste-count 1))\r\n(display "PASTE_ONCE")\r\n(+ 2 3)\r\n';
      assert.equal(p.paste(source).defaultPrevented,true);
      assert.equal(p.text.typing,source.replace(/\r\n/gu,'\n'));
      assert.doesNotMatch(p.rows(),/PASTE_ONCE5/u);
      await p.enter();await p.ready();
      assert.match(p.rows(),/PASTE_ONCE5/u);
      p.press('ArrowUp');assert.equal(p.text.typing,source.replace(/\r\n/gu,'\n'));
      p.press('Escape');await p.ready();
      p.paste('(list paste-count _)');await p.enter();await p.ready();
      assert.match(p.rows(),/\(1 5\)/u);
    } finally {p.close();}
  });
  await check(`${vm} Unicode strings, embedded newlines and incomplete forms preserve reader semantics`,async()=>{
    const p=prompt(compiled);
    try {
      await p.ready();
      p.paste('(map char->integer (string->list "é🙂é"))');await p.enter();await p.ready();
      assert.match(p.rows(),/\(233 128578 101 769\)/u);
      p.paste('(string-length "a\r\nb")');await p.enter();await p.ready();
      assert.match(p.rows(),/\n3\b/u);
      p.paste('(+ 4\n');await p.enter();await p.ready();
      p.paste('99)');p.press('Escape');await p.ready();
      p.paste('5)');await p.enter();await p.ready();
      assert.match(p.rows(),/\n9\b/u);
    } finally {p.close();}
  });
  await check(`${vm} pasted tail never supplies a program read; cancellation and halt release the proxy`,async()=>{
    const p=prompt(compiled);
    try {
      await p.ready();
      const old=p.text.consoleInput.promptClipboard.proxy;assert.ok(old);
      p.paste('(read-line)\n(display "TAIL_AFTER_READ")');await p.enter();
      await p.until(()=>p.text.inputActive&&p.text.consoleInput.promptClipboard.proxy===null);
      p.fire(old,'paste',{clipboardData:{getData:()=>'(exit)'}});
      assert.equal(p.text.typing,'');
      for(const key of 'person')p.press(key);
      await p.enter();await p.ready();
      assert.match(p.rows(),/"person"/u);assert.match(p.rows(),/TAIL_AFTER_READ/u);
      p.paste('(exit)');p.press('Escape');await p.ready();
      assert.equal(p.machine.status,'running');
      p.machine.host.syscall(SYSCALL.exit,0);
      assert.equal(p.text.consoleInput.promptClipboard.proxy,null);
    } finally {p.close();}
  });
  await check(`${vm} exact UTF-8 reply limit evaluates without prefix truncation`,async()=>{
    const p=prompt(compiled);
    try {
      await p.ready();
      const prefix='(string-length "',suffix='")',n=4096-prefix.length-suffix.length;
      const source=prefix+'x'.repeat(n)+suffix;
      p.paste(source);assert.equal(p.text.typing,source);
      assert.throws(()=>p.text.pastePromptText(' '),/refused/u);
      await p.enter();await p.ready();
      assert.match(p.rows(),new RegExp(`\\n${n}\\b`,'u'));
    } finally {p.close();}
  });
}
await check('compiled debugger input has UTF-8 transport but no paste proxy or stale staged authority',async()=>{
  const p=prompt(true);
  try {
    await p.ready();const old=p.text.consoleInput.promptClipboard.proxy;assert.ok(old);
    p.paste('(car 5)');await p.enter();
    await p.until(()=>p.text.inputActive&&p.rows().includes('error:')&&p.text.consoleInput.promptClipboard.proxy===null);
    assert.equal(p.fire(old,'paste',{clipboardData:{getData:()=>'(exit)'}}).defaultPrevented,false);
    assert.equal(p.text.typing,'');
    for(const key of 'abort')p.press(key);
    await p.enter();await p.ready();assert.equal(p.machine.status,'running');
  } finally {p.close();}
});
report();
