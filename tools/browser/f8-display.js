/** Developer fixture: actual compiled REPL/canvas, memory home, no native bridges. */
import { createDisplaySystem, loadFontAtlas, TextDisplay } from '../../src/display/index.js';
import { createRoot } from '../../src/fs/root.js';
import { COG_LIBRARY } from '../../src/cog/kernel.js';
import { readAppConfig } from '../../src/config.js';
import { createConsole, isInterruptKey } from '../../src/os/console.js';
import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { createPromptCommand } from '../../src/os/prompt-command.js';

/** @param {string} path repository-owned allowlisted resource */
async function resource(path) {
  const r=await fetch(new URL(`../../${path}`,import.meta.url));
  if(!r.ok)throw new Error(`${path}: ${r.status}`);return r;
}
async function main() {
  const status=/** @type {HTMLElement} */(document.getElementById('status'));
  const config=readAppConfig(await(await resource('package.json')).json());
  const atlas=await loadFontAtlas();
  const library=await Promise.all(COG_LIBRARY.map(async path=>
    /** @type {const} */([`/${path}`,await(await resource(path)).text()])));
  const example=await(await resource('docs/examples/display-demo.lisp')).text();
  const uiExample=await(await resource('docs/examples/display-demo-ui.lisp')).text();
  const [runtime,compiler]=await Promise.all(['wdos-runtime','wdos-compiler'].map(async name=>
    new Uint8Array(await(await resource(`assets/wasm/${name}.wasm`)).arrayBuffer())));
  const screen=createDisplaySystem({atlas});
  if(!screen.text)throw new Error('No text plane');
  const text=screen.text;
  text.consoleInput.pointer.bind(screen.page.canvas);
  const vfs=createRoot({seed:[...library,['/usr/examples/display-demo.lisp',example],
    ['/usr/examples/display-demo-ui.lisp',uiExample]]});
  let state='starting',failures=0,disposed=false,frame=0,expiry=0;
  /** @type {Worker[]} */const workers=[];
  const kernel=createReplWorkerKernel({
    runtime:/** @type {Uint8Array<ArrayBuffer>} */(runtime),
    compiler:/** @type {Uint8Array<ArrayBuffer>} */(compiler),
    config,init:null,homeSource:'F8 isolated memory',
    onReplState:next=>{state=next;if(next==='debugger-input'||next==='failed')failures++;},
    spawn:()=>{
      const w=new Worker(new URL('../../src/wasm/repl-worker.js',import.meta.url),{type:'module'});workers.push(w);
      return {post:m=>w.postMessage(m),listen:handler=>{
        w.onmessage=e=>handler(e.data);w.onerror=e=>{e.preventDefault();handler({type:'fault',message:e.message});};
      },terminate:()=>w.terminate()};
    },
  });
  const console=createConsole({text,page:screen.page,kernel,vfs});
  const machine=console.machine;
  const command=createPromptCommand({state:()=>state,status:()=>disposed?'halted':machine.status,
    typing:()=>text.typing,supported:()=>!disposed,failureVersion:()=>failures,
    submit:line=>{text.submitHostLine(line);state='executing';}});
  const interrupt=(/** @type {KeyboardEvent} */e)=>{
    if(isInterruptKey(e)){e.preventDefault();machine.interrupt();}
  };
  window.addEventListener('keydown',interrupt);
  const snapshot=()=>{
    const g=machine.host._graphics;
    const front=screen.manager.display(0);
    const sprite='sprites' in front?front:screen.manager.display(1);
    const output=Array.from({length:Math.min(40,text.rows)},(_,y)=>
      Array.from({length:Math.min(160,text.cols)},(_,x)=>text.cell(x,y)).join('').trimEnd());
    // Native canvas readback is evidence separate from portable CPU capture.
    const canvas=screen.page.canvas,ctx=canvas.getContext('2d');
      const sample=ctx&&canvas.width&&canvas.height?[...ctx.getImageData(
      Math.min(canvas.width-1,100),Math.min(canvas.height-1,180),1,1).data]:[];
    const pngSample=ctx&&canvas.width>14&&canvas.height>102?[...ctx.getImageData(14,102,1,1).data]:[];
    return {state,ready:state==='prompt'&&text.inputActive&&text.typing==='',
      lineOwned:text.inputActive,framePending:machine.host.waitingForFrame,
      engine:navigator.userAgent,isolated:crossOriginIsolated,disposed,failures,
      page:[screen.page.width,screen.page.height],dpr:devicePixelRatio,
      stack:Array.from({length:8},(_,i)=>screen.manager.display(i).mode),
      displays:g.displays.entries.size,images:g.bitmaps.entries.size,
      ownedIds:[...g.displays.entries.keys()],
      sprites:g.sprites.entries.size,tiles:g.tiles.entries.size,bitmapBytes:g.bitmaps.bytes,
      pngDecodes:machine.host.bitmapFiles.decodes,openFiles:vfs.openHandles,
      fontPixels:atlas.pixels?.data.length??0,sample,pngSample,output,
       motion:'sprites' in sprite?/** @type {import('../../src/display/sprite.js').SpriteDisplay} */(sprite).sprites.map(s=>[s.x,s.y,s.rotation]):[],
       consoleScreenActive:text.consoleScreenActive,
       uiText:front instanceof TextDisplay?Array.from({length:Math.min(24,front.rows)},(_,y)=>
         Array.from({length:Math.min(160,front.cols)},(_,x)=>front.cell(x,y)).join('').trimEnd()):[],
      selection:text.consoleInput.selection,
    };
  };
  function dispose() {
    if(disposed)return;disposed=true;cancelAnimationFrame(frame);clearTimeout(expiry);
    for(const w of workers)w.terminate();machine.host.closeFiles();text.consoleInput.dispose();
    screen.dispose();window.removeEventListener('keydown',interrupt);
  }
  function tick(){if(disposed)return;console.tick();status.textContent=`F8 ${state}; fresh memory only`;frame=requestAnimationFrame(tick);}
  Object.assign(globalThis,{f8Display:{snapshot,command,dispose,
    // Semantic VM interruption for browser tools that prohibit clipboard chords.
    interrupt:()=>machine.interrupt(),
    // The finite long command is a real trusted submission; Ctrl+C uses production routing.
    async animate(){return command("(do ((i 0 (+ i 1))) ((= i 120)) (demo-display-step!))");},
    async restart(){await command('(demo-display-finish!)');},
    async debugger(/** @type {'continue'|'abort'} */choice){
      if(state!=='debugger-input'||!text.inputActive)throw new Error('debugger reader not ready');
      text.submitHostLine(choice);state='executing';
    },
  }});
  screen.start();tick();expiry=window.setTimeout(dispose,120000);
  window.addEventListener('pagehide',dispose,{once:true});
}
main().catch(error=>{
  Object.assign(globalThis,{f8DisplayError:String(error)});
  /** @type {HTMLElement} */(document.getElementById('status')).textContent=String(error);
});
