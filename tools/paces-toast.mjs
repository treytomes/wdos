/** System toast service: isolated Lisp policy, native compositor, both user VMs. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ToastDisplay} from '../src/display/toasts.js';
import {ToastProvider} from '../src/fs/providers/toast.js';
import {toastMessage} from '../src/fs/toast.js';
import {createRoot} from '../src/fs/root.js';
import {Host} from '../src/os/host.js';
import {Memory} from '../src/os/memory.js';
import {SYSCALL,CARET_ORIGIN} from '../src/os/abi.js';
import {encodeFiles} from '../src/os/image-files.js';
import {Machine} from '../src/os/index.js';
import {TextDisplay} from '../src/display/text.js';
import {SolidColorDisplay} from '../src/display/solid-color.js';
import {DisplayManager} from '../src/display/manager.js';
import {createDisplaySystem} from '../src/display/index.js';
import {displayMode} from '../src/display/display.js';
import {COG_LIBRARY,createCogKernel} from '../src/cog/kernel.js';
import {createReplWorkerKernel} from '../src/wasm/repl-worker-kernel.js';
import {spawnNodeWorker} from './repl-worker-node.mjs';
import {APP_CONFIG} from './app-config.mjs';
import {ATLAS,pageOf,makeKeyboard,check,group,report,makeContext,makeWindow,makeCanvas,makeDocument} from './paces-fixtures.mjs';
const source=readFileSync(new URL('../lib/system/toast-service.lisp',import.meta.url),'utf8');
const encode=(/** @type {string} */text,level='info',duration=2000)=>new TextEncoder().encode(JSON.stringify([1,text,level,duration])+'\n');
function plane(){
  let now=0,wakes=0;
  const display=new ToastDisplay({source,atlas:ATLAS,now:()=>now,wake:()=>{wakes++;}});
  display.layout(pageOf(640,300));
  return {display,set:(/** @type {number} */n)=>{now=n;},get wakes(){return wakes;}};
}
/** @param {boolean} compiled */
function prompt(compiled){
  const p=plane(),keyboard=makeKeyboard(),text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,240));
  let posts=0;
  const root=createRoot({toasts:()=>{
    const backend=p.display.backend();
    return {clear:backend.clear,post:(/** @type {string} */t,/** @type {number} */l,/** @type {number} */d)=>{
      posts++;return backend.post(t,l,d);
    }};
  },
    seed:[...COG_LIBRARY.map(path=>/** @type {const} */([`/${path}`,readFileSync(new URL(`../${path}`,import.meta.url),'utf8')])),
      ['/usr/examples/system-toasts.lisp',readFileSync(new URL('../docs/examples/system-toasts.lisp',import.meta.url),'utf8')]]});
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */const ports=[];
  const kernel=compiled?createReplWorkerKernel({
    runtime:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm',import.meta.url))),
    compiler:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm',import.meta.url))),
    config:APP_CONFIG,init:null,spawn:()=>{const w=spawnNodeWorker();ports.push(w);return w;},
  }):createCogKernel({config:APP_CONFIG,init:null,readLib:path=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8')});
  const machine=new Machine({terminal:text,kernel,vfs:root});machine.boot();
  const rows=()=>Array.from({length:text.rows},(_,y)=>Array.from({length:text.cols},(_,x)=>text.cell(x,y)).join('').trimEnd()).join('\n');
  const until=async(/** @type {()=>boolean} */done)=>{
    for(const start=Date.now();Date.now()-start<15000;){machine.tick();await new Promise(r=>setTimeout(r,5));if(done())return;}
    assert.fail(rows());
  };
  const press=(/** @type {string} */key)=>{keyboard.key(key);keyboard.release(key);};
  return {...p,text,machine,rows,until,press,
    get posts(){return posts;},
    async type(/** @type {string} */line){
      await until(()=>text.inputActive);for(const c of line)press(c);press('Enter');
      await Promise.resolve();machine.tick();await until(()=>text.inputActive);
    },
    close(){machine.host.closeFiles();text.consoleInput.dispose();p.display.dispose();for(const w of ports)w.terminate();}};
}
group('system toasts');
await check('validation is complete, Unicode-safe and text-only',()=>{
  toastMessage('A🙂\nB',2,4000);
  for(const args of [['',0,2000],['x'.repeat(257),0,2000],['a\0b',0,2000],['\ud800',0,2000],['x',3,2000],['x',0,249],['x',0,10001]])
    assert.throws(()=>toastMessage(.../** @type {[unknown,unknown,unknown]} */(args)));
});
await check('Lisp owns bounded queue/coalescing/expiry/promotion; different owners stay isolated',()=>{
  const p=plane(),a=p.display.backend(),b=p.display.backend();
  assert.equal(a.post('same',0,2000),true);assert.equal(a.post('same',0,3000),true);
  assert.equal(b.post('same',0,2000),true);
  for(let i=0;i<6;i++)assert.equal(a.post(`n${i}`,i%3,2000),true);
  assert.equal(a.post('overflow',0,2000),false);
  p.display.tick();assert.equal(p.display.count,8);
  assert.ok(JSON.parse(p.display.frameKey).length<=12);
  p.set(2000);p.display.tick();assert.ok(p.display.count<8);assert.ok(p.display.nextWakeDelay()>0);
  a.clear();p.display.tick();assert.equal(p.display.count,0,'b expired, a clear drops only a');
  b.post('other',0,1000);a.post('own',0,1000);a.clear();p.display.tick();
  assert.equal(p.display.count,1);assert.match(p.display.frameKey,/other/u);
});
await check('protocol staging/close/invalid suffix are side-effect-free, commit occurs exactly once',()=>{
  const p=plane(),d=new ToastProvider(()=>p.display.backend()),data=encode('one');
  const id=d.open('',2);
  assert.equal(d.write(id,data.subarray(0,3)),3);d.close(id);p.display.tick();assert.equal(p.display.count,0);
  const live=d.open('',2);assert.equal(d.write(live,data),data.length);
  assert.equal(d.write(live,data),-7);d.close(live);p.display.tick();assert.equal(p.display.count,1);
  const bad=d.open('',2);assert.equal(d.write(bad,new TextEncoder().encode('[1,"oops","info",2000]\nextra')),-7);
  d.close(bad);p.display.tick();assert.equal(p.display.count,1);
  assert.ok(d.open('',1)<0);
  for(let i=0;i<8;i++)assert.ok(d.open('',2)>0);
  assert.ok(d.open('',2)<0);d.reset();p.display.tick();assert.equal(p.display.count,0);
});
await check('system plane remains above console input/screen leases and all eight application slots',()=>{
  const p=plane(),keyboard=makeKeyboard();
  assert.throws(()=>p.display.text.consoleInput,/no input owner/u);
  const text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  /** @type {Array<number|string>} */const order=[];
  const manager=new DisplayManager();manager.registerType(displayMode.text,()=>text);
  manager.registerType(displayMode.solidColor,options=>{
    const display=new SolidColorDisplay(options),draw=display.render.bind(display);
    display.render=(ctx,page)=>{order.push(options.index);draw(ctx,page);};return display;
  });
  manager.reset(Object.fromEntries(Array.from({length:8},(_,i)=>[i,i===3?displayMode.text:displayMode.solidColor])));
  const originalText=text.render.bind(text);
  text.render=(ctx,page)=>{order.push(3);originalText(ctx,page);};
  manager.toasts=p.display;manager.layout(pageOf(640,300));
  const before=Array.from({length:8},(_,i)=>manager.display(i));
  text.input();const caret=[text.column,text.row,text.color,text.backgroundColor];
  p.display.backend().post('ABOVE',0,2000);
  manager.tick(pageOf(640,300));const ctx=makeContext();
  let rendered=false;
  const original=p.display.render.bind(p.display);
  p.display.render=(c,page)=>{rendered=true;order.push('toast');original(c,page);};
  manager.render(/** @type {CanvasRenderingContext2D} */(/** @type {unknown} */(ctx)),pageOf(640,300));
  assert.equal(rendered,true);assert.match(p.display.frameKey,/ABOVE/u);
  assert.deepEqual(order,[7,3,'toast'],'REPL suppression never hides the system plane');
  assert.deepEqual([text.column,text.row,text.color,text.backgroundColor],caret);
  assert.deepEqual(Array.from({length:8},(_,i)=>manager.display(i)),before);assert.equal(manager.layerCount,8);
  manager.clearDirty();assert.ok(manager.nextWakeDelay()<=2000);
  text.cancelInput();order.length=0;
  manager.render(/** @type {CanvasRenderingContext2D} */(/** @type {unknown} */(ctx)),pageOf(640,300));
  assert.deepEqual(order,[7,6,5,4,3,2,1,0,'toast'],'system plane is above even application0');
  const saved=text.saveConsoleScreen();order.length=0;
  manager.render(/** @type {CanvasRenderingContext2D} */(/** @type {unknown} */(ctx)),pageOf(640,300));
  assert.deepEqual(order,[7,3,'toast'],'screen lease does not hide toasts');
  text.restoreConsoleScreen(saved);text.consoleInput.dispose();p.display.dispose();
});
await check('tiny/zero/resize surfaces clip without input, and expired rows disappear without ghost state',()=>{
  const p=plane();p.display.backend().post('x'.repeat(256),2,1000);
  for(const [w,h] of /** @type {Array<[number,number]>} */([[0,0],[32,12],[96,48],[640,300]])){
    p.display.layout(pageOf(w,h));p.display.tick();
    assert.ok(JSON.parse(p.display.frameKey).every((/** @type {{x:number,y:number,text:string}} */row)=>
      row.x>=0&&row.y>=0&&row.x+[...row.text].length<=p.display.text.cols&&row.y<p.display.text.rows));
  }
  p.set(1000);p.display.tick();assert.equal(p.display.frameKey,'[]');
});
await check('production display loop wakes for a toast, expires on its timer while idle, and sleeps again',()=>{
  let now=0,next=1;
  /** @type {Map<number,FrameRequestCallback>} */const frames=new Map();
  /** @type {Map<number,{fn:()=>void,delay:number}>} */const timers=new Map();
  const win=Object.assign(makeWindow({width:640,height:300}),{
    requestAnimationFrame(/** @type {FrameRequestCallback} */fn){const id=next++;frames.set(id,fn);return id;},
    cancelAnimationFrame(/** @type {number} */id){frames.delete(id);},
    setTimeout(/** @type {()=>void} */fn,/** @type {number} */delay){const id=next++;timers.set(id,{fn,delay});return id;},
    clearTimeout(/** @type {number} */id){timers.delete(id);},
  });
  const screen=createDisplaySystem({window:win,document:makeDocument(),canvas:makeCanvas(),atlas:ATLAS,
    toastSource:source,now:()=>now,stack:{7:displayMode.solidColor}});
  screen.start();assert.equal(screen.asleep,true);
  const backend=screen.toasts?.backend();assert.ok(backend);backend.post('Idle',0,250);
  assert.equal(frames.size,1);
  for(const [id,fn]of [...frames]){frames.delete(id);fn(now);}
  assert.equal(screen.toasts?.count,1);assert.equal(timers.size,1);assert.equal(frames.size,0);
  const due=[...timers.values()][0];assert.ok(due);assert.equal(due.delay,250);
  now=250;timers.clear();due.fn();
  assert.equal(screen.toasts?.count,0);assert.equal(screen.asleep,true);
  screen.dispose();assert.equal(frames.size+timers.size,0);
});
await check('native REPL notifications share the provider with Lisp and do not create HTML status panels',()=>{
  const p=plane(),keyboard=makeKeyboard(),text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,300));const root=createRoot({toasts:()=>p.display.backend()});
  const host=new Host({memory:new Memory(),terminal:text,vfs:root});
  host.readPromptLine(4096,4096,CARET_ORIGIN,[],undefined,true);
  text.consoleInput.promptClipboard.show('Pasted into REPL',0);p.display.tick();
  assert.match(p.display.frameKey,/Pasted into REPL/u);assert.equal(text.inputActive,true);
  host.closeFiles();p.display.tick();assert.equal(p.display.count,0);text.consoleInput.dispose();
  assert.doesNotMatch(readFileSync(new URL('../src/input/prompt-clipboard.js',import.meta.url),'utf8'),/createElement\('div'\)|role.*status/u);
});
await check('accepted restore clears only its Host notifications and stale descriptors; refusal preserves them',async()=>{
  const p=plane(),root=createRoot({toasts:()=>p.display.backend()}),keyboard=makeKeyboard();
  const text=new TextDisplay({atlas:ATLAS,window:keyboard.window});text.layout(pageOf(640,300));
  const a=new Host({memory:new Memory(),terminal:text,vfs:root});
  const b=new Host({memory:new Memory(),terminal:text,vfs:root});
  a._vfs?.postToast('A',0,2000);b._vfs?.postToast('B',0,2000);
  a.memory.writeBytes(1024,new TextEncoder().encode('/dev/toast\0'));
  const fd=a.syscall(SYSCALL.open,1024,2);assert.ok(fd>0);
  p.display.tick();assert.equal(p.display.count,2);
  assert.equal(await a.imageApply(encodeFiles([{kind:0,path:'/etc/no',data:new Uint8Array()}])),-9);
  assert.equal(await a.imageApply(encodeFiles([{kind:0,path:'/dev/toast',data:encode('FORGED')}])),-9);
  p.display.tick();assert.equal(p.display.count,2);assert.equal(a.fdDeviceIdentity(fd),'toast');
  assert.equal(await a.imageApply(await a.imageFiles()),0);
  assert.equal(a.fdDeviceIdentity(fd),null);
  p.display.tick();assert.equal(p.display.count,1);assert.match(p.display.frameKey,/" B/u);
  b.closeFiles();p.display.tick();assert.equal(p.display.count,0);text.consoleInput.dispose();
});
await check('no-service providers refuse without output or side effects',()=>{
  const d=new ToastProvider(()=>null);assert.ok(d.open('',2)<0);assert.ok(d.post('x',0,2000)<0);
});
for(const compiled of [false,true]){
  const vm=compiled?'compiled':'reference';
  await check(`${vm} quiet import, explicit posting, validation and unchanged last result`,async()=>{
    const p=prompt(compiled);
    try {
      await p.type("(require 'toast)");p.display.tick();assert.equal(p.display.count,0);
      await p.type('42');await p.type('(toast! "Saved." \'info 2000)');p.display.tick();
      assert.equal(p.display.count,1);assert.match(p.display.frameKey,/Saved/u);
      await p.type("(list _ 'LAST_OK)");assert.match(p.rows(),/\(42 LAST_OK\)/u);
      await p.type('(guard (e (#t (display "REFUSED"))) (toast! "bad" \'info 100))');
      assert.match(p.rows(),/REFUSED/u);p.display.tick();assert.equal(p.display.count,1);
    }finally{p.close();}
  });
  await check(`${vm} later input wait does not replay toast acceptance`,async()=>{
    const p=prompt(compiled);
    try{
      await p.type("(require 'toast)");
      await p.type('(begin (toast! "ONCE" \'info 2000) (read-line))');p.display.tick();assert.equal(p.display.count,1);
      assert.equal(p.posts,1);
      const deadline=p.display.next;
      p.set(500);for(const c of 'person')p.press(c);p.press('Enter');
      await p.until(()=>p.text.inputActive);p.display.tick();
      assert.equal(p.display.count,1);assert.equal(p.display.next,deadline);
      assert.equal(p.posts,1,'read wait replays no backend effect');
    }finally{p.close();}
  });
  await check(`${vm} data stays literal and user definitions cannot replace the isolated service`,async()=>{
    const p=prompt(compiled);
    try{
      await p.type("(require 'toast)");
      await p.type('(define (%toast-post . args) (error "USER SERVICE RAN"))');
      await p.type('(toast! "(exit)" \'warning 1000)');p.display.tick();
      assert.match(p.display.frameKey,/\(exit\)/u);assert.doesNotMatch(p.rows(),/error: USER SERVICE RAN/u);
      assert.equal(p.machine.status,'running');
      p.set(1000);p.display.tick();assert.equal(p.display.count,0);
    }finally{p.close();}
  });
  await check(`${vm} guarded system toast example loads quietly and posts only on explicit run-file`,async()=>{
    const p=prompt(compiled);
    try{
      await p.type('(load "/usr/examples/system-toasts.lisp")');p.display.tick();assert.equal(p.display.count,0);
      await p.type('(run-file "/usr/examples/system-toasts.lisp")');p.display.tick();
      assert.equal(p.display.count,3);assert.equal(p.posts,3);
    }finally{p.close();}
  });
}
report();
