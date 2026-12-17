/** F8: actual Lisp scenes through both real evaluators and native display models. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DisplayManager } from '../src/display/manager.js';
import { TextDisplay } from '../src/display/text.js';
import { PixelDisplay } from '../src/display/pixel.js';
import { TileDisplay } from '../src/display/tile.js';
import { SpriteDisplay } from '../src/display/sprite.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { prepareCapture } from '../src/display/capture.js';
import { atlasFromDescriptor } from '../src/display/font-atlas.js';
import { decodePng } from '../src/os/png.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { Machine } from '../src/os/index.js';
import { createCogKernel, COG_LIBRARY } from '../src/cog/kernel.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, check, group, makeKeyboard, makeCanvas, pageOf, report } from './paces-fixtures.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const atlas={...atlasFromDescriptor(JSON.parse(readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.json'),'utf8')),ATLAS.image),
  pixels:await decodePng(readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.png')))};
/** @param {TextDisplay} text console */
function output(text) {
  return Array.from({length:text.rows},(_,y)=>
    Array.from({length:text.cols},(_,x)=>text.cell(x,y)).join('').trimEnd()).join('\n');
}
/** @param {boolean} compiled actual evaluator */
async function prompt(compiled) {
  const keyboard=makeKeyboard(), manager=new DisplayManager();
  manager.registerType(1,o=>new SolidColorDisplay(o));
  manager.registerType(2,o=>new TextDisplay({...o,atlas,window:keyboard.window}));
  manager.registerType(3,o=>new PixelDisplay(o));
  manager.registerType(4,o=>new TileDisplay({...o,createCanvas:()=>makeCanvas()}));
  manager.registerType(5,o=>new SpriteDisplay({...o,createCanvas:()=>makeCanvas()}));
  const page=pageOf(320,240);
  manager.reset({3:2,7:1});manager.layout(page);
  const text=/** @type {TextDisplay} */(manager.display(3));
  /** @type {any[]} */const posts=[];
  /** @type {ReturnType<typeof spawnNodeWorker>[]} */const ports=[];
  let state='starting';
  const kernel=compiled?createReplWorkerKernel({
    runtime:new Uint8Array(readFileSync(join(ROOT,'assets/wasm/wdos-runtime.wasm'))),
    compiler:new Uint8Array(readFileSync(join(ROOT,'assets/wasm/wdos-compiler.wasm'))),
    config:APP_CONFIG,init:null,onReplState:s=>{state=s;},
    spawn:()=>{const port=spawnNodeWorker();ports.push(port);return {...port,
      listen(handler){port.listen(m=>{posts.push(m);handler(m);});}};},
  }):createCogKernel({config:APP_CONFIG,init:null,readLib:p=>readFileSync(join(ROOT,p),'utf8')});
  const vfs=createRoot({seed:COG_LIBRARY.map(path=>
    /** @type {const} */([`/${path}`,readFileSync(join(ROOT,path),'utf8')]))});
  seedRoot(vfs,['display-demo','display-demo-ui'].map(name=>
    /** @type {const} */([`/usr/examples/${name}.lisp`,readFileSync(join(ROOT,`docs/examples/${name}.lisp`),'utf8')])));
  const machine=new Machine({terminal:text,kernel,vfs,page});machine.boot();
  /** @type {(()=>void)|null} */let observe=null;
  async function settle() {
    let stable=0;
    for(const start=Date.now();Date.now()-start<20000;) {
      observe?.();
      machine.tick();await new Promise(r=>setTimeout(r,2));
      stable=text.inputActive?stable+1:0;
      if(stable>=3)return;
    }
    throw new Error(`readiness timeout (${state})\n${output(text)}`);
  }
  await settle();
  return {machine,manager,text,posts,vfs,keyboard,page,
    get state(){return state;},
    set observe(/** @type {(()=>void)|null} */o){observe=o;},
    async type(/** @type {string} */line,wait=true) {
      text.submitHostLine(line);await Promise.resolve();
      if(wait)await settle();
    },settle,
    stop(){machine.host.closeFiles();text.consoleInput.dispose();for(const p of ports)p.terminate();},
  };
}
/** @param {Awaited<ReturnType<typeof prompt>>} p actual prompt */
async function stages(p) {
  await p.type('(load "/usr/examples/display-demo.lisp")');
  await p.type('(demo-display-begin!)');await p.type('(demo-display-assets!)');
  for(const mode of ['solid-color','tile','text','pixel','sprite'])
    await p.type(`(demo-display-layer! '${mode})`);
  assert.doesNotMatch(output(p.text),/error:|restarts:/u,output(p.text));
}

group('F8 display demo');
for(const compiled of [false,true]) {
  await check(`${compiled?'compiled':'reference'}: console UI painters target text layers without console mutation or a screen lease`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(require 'console-ui)");
      await p.type("(define overlay (make-display 'text))");
      await p.type('(resize-display! overlay 80 48)');
      await p.type('(install-display! overlay 0)');
      const consoleCell=p.text.cell(0,0);
      await p.type('(ui-draw-to-display! overlay (ui-rectangle 0 0 10 4) (lambda () (ui-write! (ui-rectangle 0 0 10 4) 1 1 "Overlay" color:white color:blue)))');
      const overlay=/** @type {TextDisplay} */(p.manager.display(0));
      assert.equal(overlay.cell(1,1),'O',output(p.text));assert.equal(p.text.cell(0,0),consoleCell);
      assert.equal(p.text.consoleScreenActive,false);
      await p.type("(guard (e (else 'paint-refused)) (ui-draw-to-display! overlay (ui-rectangle 0 0 10 4) (lambda () (ui-cell! (ui-rectangle 0 0 10 4) 1 1 88 color:white color:red) (error \"paint failed\"))))");
      assert.equal(overlay.cell(1,1),'O',output(p.text));
      await p.type('(uninstall-display! overlay)');await p.type('(release-display! overlay)');
      await p.type('(load "/usr/examples/display-demo-ui.lisp")');
      assert.doesNotMatch(output(p.text),/error:|restarts:/u,output(p.text));
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
    } finally {p.stop();}
  });
}
await check('compiled: interactive console UI stays above the scene, changes modes, pauses and exits cleanly',async()=>{
  const p=await prompt(true);
  const g=p.machine.host._graphics;
  const until=async (/** @type {()=>boolean} */ ready)=>{
    const start=Date.now();
    while(!ready()){
      if(Date.now()-start>20000)throw new Error(`UI timeout (${p.state})\n${output(p.text)}`);
      p.machine.tick();await new Promise(r=>setTimeout(r,2));
    }
  };
  const panel=()=>output(/** @type {TextDisplay} */(p.manager.display(0)));
  const press=(/** @type {string} */ key)=>{p.keyboard.key(key);p.keyboard.release(key);};
  try {
    await p.type('(load "/usr/examples/display-demo-ui.lisp")');
    assert.doesNotMatch(output(p.text),/error:|restarts:/u,output(p.text));
    await p.type('42');
    p.text.setCell(0,0,75);
    await p.type('(demo-display-ui)',false);
    await until(()=>p.manager.display(0).mode===2&&p.manager.display(1).mode===5&&
      p.text.consoleInput.selection===2&&panel().includes('Display demos'));
    assert.equal(p.text.consoleScreenActive,false);
    assert.equal(p.text.cell(0,0),'K');
    press('p');await until(()=>panel().includes('Paused'));
    const sprite=/** @type {SpriteDisplay} */(p.manager.display(1));
    const paused=sprite.sprites.map(s=>[s.x,s.y,s.rotation]);
    for(let n=0;n<10;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
    assert.deepEqual(sprite.sprites.map(s=>[s.x,s.y,s.rotation]),paused);
    press('p');await until(()=>panel().includes('Running')&&
      JSON.stringify(sprite.sprites.map(s=>[s.x,s.y,s.rotation]))!==JSON.stringify(paused));
    const columns=Math.max(1,Math.min(8,Math.floor((p.text.cols-4)/13)));
    const left=Math.floor((p.text.cols-Math.min(p.text.cols,columns*13+3))/2);
    const point=[left+3+(6%columns)*13,4+Math.floor(6/columns)*2];
    const pointer=(/** @type {number} */ action,/** @type {number[]} */ at,/** @type {number} */ buttons)=>
      p.text.consoleInput.admitDevice({kind:'pointer',x:(at[0]??0)*8+4,y:(at[1]??0)*12+6,
        id:1,pointerType:1,action,button:action===1?0:1,buttons,modifiers:0});
    pointer(2,point,1);pointer(3,point,0);await until(()=>panel().includes('Paused'));
    pointer(2,point,1);pointer(1,[39,19],1);pointer(3,[39,19],0);
    await until(()=>p.text.consoleInput.general.length===0);
    assert.ok(panel().includes('Paused'),'drag-out release must not activate Play');
    pointer(2,point,1);pointer(3,point,0);await until(()=>panel().includes('Running'));
    p.text.consoleInput.recover(3);press('p');
    await until(()=>panel().includes('Paused'));
    press('p');await until(()=>panel().includes('Running'));
    for(const [key,slot,mode,label] of /** @type {[string,number,number,string][]} */([
      ['t',4,2,'text'],['x',2,3,'pixel'],['s',1,5,'sprite'],
      ['l',5,4,'tile'],['c',6,1,'solid-color'],['a',1,5,'all'],
    ])){
      press(key);await until(()=>p.manager.display(slot).mode===mode&&panel().includes(label+' |'));
      assert.equal(p.manager.display(0).mode,2);
      assert.equal(p.text.consoleScreenActive,false);
    }
    const beforeResize=[...g.displays.entries.keys()];
    Object.assign(p.page,{width:420,height:300});p.manager.layout(p.page);
    await until(()=>panel().includes('all |')&&
      [...g.displays.entries.keys()].some(id=>!beforeResize.includes(id)));
    assert.equal(p.text.consoleInput.selection,2);
    assert.equal(p.text.consoleScreenActive,false);
    p.keyboard.blur();await until(()=>panel().includes('Paused')&&
      p.text.consoleInput.recovery===null&&p.machine.host.waitingForFrame);
    // The refocusing batch is intentionally cancelled. Establish focus with a
    // harmless modifier before sending the separate Escape action.
    press('Shift');await until(()=>p.text.consoleInput.recovery===null&&
      p.text.consoleInput.general.length===0&&p.machine.host.waitingForFrame);
    press('Escape');await p.settle();
    assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
    assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
    assert.equal(p.text.consoleInput.selection,0);
    assert.equal(p.text.consoleScreenActive,false);
    for(const n of [0,1,2,4,5,6])assert.equal(p.manager.display(n).mode,0);
    await p.type('_');assert.match(output(p.text),/\n42\n/u);
    await p.type("(demo-display-ui 'pixel)",false);
    await until(()=>p.text.consoleInput.selection===2&&p.manager.display(2).mode===3);
    Object.assign(p.page,{width:40,height:24});p.manager.layout(p.page);
    await until(()=>p.text.consoleInput.general.length===0&&p.machine.host.waitingForFrame);
    press('q');await p.settle();
    assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
    Object.assign(p.page,{width:420,height:300});p.manager.layout(p.page);await p.settle();
    await p.type("(define caller-displays (map (lambda (n) (make-display 'off)) (iota 15)))");
    const ids=[...g.displays.entries.keys()];
    await p.type("(guard (e (else 'ui-quota-refused)) (demo-display-ui))");
    assert.match(output(p.text),/ui-quota-refused/u);
    assert.deepEqual([...g.displays.entries.keys()],ids);
    assert.equal(g.bitmaps.bytes,0);assert.equal(p.text.consoleInput.selection,0);
    await p.type('(for-each release-display! caller-displays)');
    assert.equal(g.displays.entries.size,0);
  } finally {p.stop();}
});
await check('compiled: interactive console UI continues with the same graphics and abort releases its input/scene',async()=>{
  const p=await prompt(true);
  const g=p.machine.host._graphics;
  const until=async (/** @type {()=>boolean} */ ready)=>{
    const start=Date.now();
    while(!ready()){
      if(Date.now()-start>20000)throw new Error(`UI interruption timeout (${p.state})\n${output(p.text)}`);
      p.machine.tick();await new Promise(r=>setTimeout(r,2));
    }
  };
  try {
    await p.type('(load "/usr/examples/display-demo-ui.lisp")');
    await p.type('(demo-display-ui)',false);
    await until(()=>p.text.consoleInput.selection===2&&g.displays.entries.size===7&&p.machine.host.waitingForFrame);
    const ids=[...g.displays.entries.keys()];
    assert.equal(p.machine.interrupt(),true);await p.settle();
    assert.equal(p.state,'debugger-input');assert.deepEqual([...g.displays.entries.keys()],ids);
    await p.type('continue',false);
    await until(()=>p.text.consoleInput.selection===2&&p.machine.host.waitingForFrame);
    assert.deepEqual([...g.displays.entries.keys()],ids);
    assert.equal(p.machine.interrupt(),true);await p.settle();await p.type('abort');
    assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
    assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
    assert.equal(p.text.consoleInput.selection,0);
    await p.type('(demo-display-begin!)');await p.type('(demo-display-finish!)');
    assert.doesNotMatch(output(p.text),/already active/u);
  } finally {p.stop();}
});
for(const compiled of [false,true]) {
  const label=compiled?'compiled':'reference';
  for(const mode of ['text','pixel','sprite','tile','solid-color','all']) {
    await check(`${label}: F8 ${mode} actual scene, finite frame, owned cleanup and repeat`,async()=>{
      const p=await prompt(compiled);
      try {
        await p.type('(load "/usr/examples/display-demo.lisp")');
        assert.doesNotMatch(output(p.text),/error:|restarts:/u);
        const backdrop=p.manager.display(7),console=p.manager.display(3);
        /** @type {number[][]} */const stacks=[];
        /** @type {any[]} */const samples=[];
        p.observe=()=>{
          const modes=Array.from({length:8},(_,i)=>p.manager.display(i).mode);
          if(modes[0]!==0) {
            stacks.push(modes);
            const d=p.manager.display(0);
            if(mode==='pixel')samples.push(/** @type {PixelDisplay} */(d).pixel(20,20));
            if(mode==='text')samples.push(/** @type {TextDisplay} */(d).cell(0,0));
            if(mode==='sprite'||mode==='all') {
              const s=/** @type {SpriteDisplay} */(d);
              if(s.sprites.length===3)samples.push(s.sprites.map(v=>[v.x,v.y,v.rotation]));
            }
            if(mode==='tile') {
              const t=/** @type {TileDisplay} */(d);if(t.cell(0,0))samples.push(t.cell(0,0));
            }
          }
        };
        const run=async()=>{
          if(mode==='all'&&!compiled) {
            await p.type('(demo-display-begin!)');
            await p.type('(demo-display-assets!)');
            for(const layer of ['solid-color','tile','text','pixel','sprite'])
              await p.type(`(demo-display-layer! '${layer})`);
            await p.type('(demo-display-step!)');
            await p.type('(demo-display-finish!)');
          } else await p.type(`(demo-display '${mode} 1)`);
        };
        await run();
        assert.doesNotMatch(output(p.text),/error:|restarts:/u,output(p.text));
        assert.ok(stacks.length,'scene installed across actual frame');
        if(mode==='all')assert.ok(stacks.some(s=>s[0]===5&&s[1]===3&&s[2]===2&&s[4]===4&&s[6]===1));
        if(mode==='text')assert.ok(samples.includes('w'));
        if(mode==='pixel'||mode==='sprite'||mode==='tile'||mode==='all')assert.ok(samples.length,'native scene data observed');
        assert.equal(p.manager.display(3),console);assert.equal(p.manager.display(7),backdrop);
        for(const n of [0,1,2,4,6])assert.equal(p.manager.display(n).mode,0);
        const g=p.machine.host._graphics;
        assert.equal(g.displays.entries.size,0,'owned displays released');
        assert.equal(g.bitmaps.entries.size,0,'images including retained dependencies released');
        assert.equal(g.sprites.entries.size,0,'sprites released');
        assert.equal(g.tiles.entries.size,0,'tile sets released');
        await run();
        assert.doesNotMatch(output(p.text),/error:|restarts:/u,output(p.text));
        assert.equal(g.displays.entries.size,0);
      } finally {p.stop();}
    });
  }
}
for(const compiled of [false,true]) {
  const label=compiled?'compiled':'reference';
  await check(`${label}: F8 large desktop pages run every scene and retain real graphics limits`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type('(load "/usr/examples/display-demo.lisp")');
      const console=p.manager.display(3),backdrop=p.manager.display(7);
      for(const [width,height] of [[1366,900],[1920,1080]]) {
        Object.assign(p.page,{width,height});p.manager.layout(p.page);
        await p.settle(); // Real console resize cancels and reopens its line reader.
        for(const mode of ['text','pixel','sprite','tile','solid-color','all']) {
          if(mode==='all'&&!compiled) {
            await p.type('(demo-display-begin!)');await p.type('(demo-display-assets!)');
            for(const layer of ['solid-color','tile','text','pixel','sprite'])
              await p.type(`(demo-display-layer! '${layer})`);
            await p.type('(demo-display-step!)');await p.type('(demo-display-finish!)');
          } else await p.type(`(demo-display '${mode} 1)`);
          assert.doesNotMatch(output(p.text),/error:|restarts:/u,`${mode} ${width}x${height}: ${output(p.text)}`);
          const g=p.machine.host._graphics;
          assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
          assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
          assert.equal(p.manager.display(3),console);assert.equal(p.manager.display(7),backdrop);
          for(const n of [0,1,2,4,6])assert.equal(p.manager.display(n).mode,0);
        }
      }
      for(const [width,height] of [[4097,480],[4096,1025]]) {
        Object.assign(p.page,{width,height});
        for(const form of ["(demo-display 'all 1)",'(demo-display-begin!)']) {
          await p.type(`(guard (e (else 'graphics-limit-refused)) ${form})`);
          assert.match(output(p.text),/graphics-limit-refused/u);
          assert.equal(p.machine.host._graphics.displays.entries.size,0);
        }
      }
    } finally {p.stop();}
  });
  await check(`${label}: F8 staged PNG, actual font/CPU captures, stable motion, resize/zero and safe image roots`,async()=>{
    const p=await prompt(compiled);
    try {
      await stages(p);
      const g=p.machine.host._graphics;
      const ids=[...g.displays.entries.keys()];
      const text=p.manager.display(2),sprite=/** @type {SpriteDisplay} */(p.manager.display(0));
      const textPlane=prepareCapture(text,320,240)();
      assert.ok(textPlane.data.some((n,i)=>i%4===3&&n>0),'actual CP437 ink captured');
      const tilePlane=prepareCapture(p.manager.display(4),320,240)();
      assert.ok(tilePlane.data.some((n,i)=>i%4===3&&n===255),'floor rendered from procedural sheet');
      const before=sprite.sprites.map(s=>[s.x,s.y,s.rotation]);
      await p.type('(demo-display-png!)');
      assert.doesNotMatch(output(p.text),/error:|restarts:/u,output(p.text));
      assert.equal(p.machine.host.bitmapFiles.decodes,1,'restricted VFS PNG decoded once across pending replay');
      assert.equal(p.machine.host.bitmapFiles.active,null);
      await p.type('(demo-display-step!)');await p.type('(demo-display-step!)');
      assert.notDeepEqual(sprite.sprites.map(s=>[s.x,s.y,s.rotation]),before,'actual native model moved');
      assert.deepEqual([...g.displays.entries.keys()],ids,'frame replay did not allocate again');
      // Keep the recorder's prompt grid usable while resizing the actual owned
      // surfaces. The separate browser fixture resizes the entire native page.
      Object.assign(p.page,{width:180,height:120});
      for(const slot of [0,1,2,4,6])p.manager.display(slot).layout(p.page);
      await p.type('(demo-display-step!)');
      for(const s of sprite.sprites)assert.ok(s.x<=180&&s.y<=120,output(p.text)+JSON.stringify(sprite.sprites.map(s=>[s.x,s.y])));
      Object.assign(p.page,{width:0,height:0});
      for(const slot of [0,1,2,4,6])p.manager.display(slot).layout(p.page);
      await p.type('(demo-display-step!)');
      for(const s of sprite.sprites)assert.ok(s.x===0&&s.y===0);
      Object.assign(p.page,{width:320,height:240});
      for(const slot of [0,1,2,4,6])p.manager.display(slot).layout(p.page);
      await p.type('(demo-display-finish!)');
      assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
      if(compiled) {
        await p.type('(save "/tmp/f8-clean.image")');
        assert.match(output(p.text),/saved \/tmp\/f8-clean.image/u,'private transient root cleared');
      }
    } finally {p.stop();}
  });
  await check(`${label}: F8 busy active/hidden-reserve guard, invalid size and last-result preservation`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type('(load "/usr/examples/display-demo.lisp")');await p.type('42');
      p.manager.setMode(0,3);
      const caller=/** @type {PixelDisplay} */(p.manager.display(0));
      caller.setPixel(0,0,{r:7,g:8,b:9,a:255});
      p.manager.setMode(0,0);
      await p.type("(guard (e (else (if #f #f))) (demo-display 'pixel 1))");
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
      p.manager.setMode(0,3);assert.deepEqual(caller.pixel(0,0),{r:7,g:8,b:9,a:255});
      assert.equal(p.manager.display(0),caller);
      await p.type('_');assert.match(output(p.text),/\n42\n/u);
      Object.assign(p.page,{width:0,height:0});
      await p.type("(guard (e (else (if #f #f))) (demo-display 'all 1))");
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
    } finally {p.stop();}
  });
  await check(`${label}: F8 staged partial allocation failure unwinds every dependency and refuses PNG repeat`,async()=>{
    const p=await prompt(compiled);
    try {
      await stages(p);await p.type('(demo-display-png!)');await p.type('(demo-display-finish!)');
      await stages(p);
      await p.type("(guard (e (else 'f8-repeat-refused)) (demo-display-png!))");
      assert.match(output(p.text),/f8-repeat-refused/u);
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
      assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      assert.equal(p.machine.host.bitmapFiles.decodes,1,'repeat never overwrites or loads output');
      await p.type('(demo-display-begin!)');await p.type('(demo-display-assets!)');
      await p.type("(guard (e (else 'f8-invalid-layer)) (demo-display-layer! 'bogus))");
      assert.match(output(p.text),/f8-invalid-layer/u);
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
      assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    } finally {p.stop();}
  });
  await check(`${label}: F8 quiet require/finite run-file guard and partial owned-display quota preserve caller`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type('(require "/usr/examples/display-demo.lisp")');
      assert.equal(p.machine.host._graphics.displays.entries.size,0,'require does not run the guard');
      await p.type('(run-file "/usr/examples/display-demo.lisp")');
      assert.doesNotMatch(output(p.text),/error:|restarts:/u);
      assert.equal(p.machine.host._graphics.displays.entries.size,0,'finite guarded text cleans up');
      await p.type("(define caller-displays (map (lambda (n) (make-display 'off)) (iota 15)))");
      const g=p.machine.host._graphics,ids=[...g.displays.entries.keys()];
      assert.equal(ids.length,15);
      await p.type("(guard (e (else 'f8-quota-refused)) (demo-display 'sprite 1))");
      assert.match(output(p.text),/f8-quota-refused/u);
      assert.deepEqual([...g.displays.entries.keys()],ids,'partially accepted source cleaned, caller retained');
      assert.equal(g.bitmaps.bytes,0);
      await p.type('(for-each release-display! caller-displays)');
      await p.type('(set! caller-displays #f)');
      assert.equal(g.displays.entries.size,0);
    } finally {p.stop();}
  });
  await check(`${label}: F8 staged interruption cleans on reference unwind/compiled abort and continue retains IDs`,async()=>{
    const p=await prompt(compiled);
    try {
      await stages(p);
      await p.type("(%f8-stage (lambda () (with-input-events '(key) (lambda () (let loop () (let ((e (input-read-event))) (if (eq? (input-event-kind e) 'recovery) (loop) e)))))))",false);
      for(let i=0;i<1000&&p.text.consoleInput.pending===null;i++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
      assert.ok(p.text.consoleInput.pending);
      const g=p.machine.host._graphics,ids=[...g.displays.entries.keys()];
      assert.equal(p.machine.interrupt(),true);await p.settle();
      if(compiled) {
        assert.equal(p.state,'debugger-input');
        assert.deepEqual([...g.displays.entries.keys()],ids);
        await p.type('continue',false);
        for(let i=0;i<1000&&(p.text.consoleInput.selection!==2||p.text.consoleInput.pending===null);i++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
        assert.deepEqual([...g.displays.entries.keys()],ids);
        assert.equal(p.machine.interrupt(),true);await p.settle();await p.type('abort');
      }
      assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
      assert.equal(p.text.consoleInput.selection,0);
    } finally {p.stop();}
  });
}
report();
