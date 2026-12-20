/** Isolated actual compiled worker for long-form audio lifecycle checks. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { TextDisplay } from '../src/display/text.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { Machine } from '../src/os/index.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { APP_CONFIG } from './app-config.mjs';
import { ATLAS, makeKeyboard, pageOf } from './paces-fixtures.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';

/** @param {{audio:()=>import('../src/os/audio-backend.js').AudioBackend,
 * now?:()=>number, observe?:(message:any)=>void}} options */
export function audioTestSession({ audio, now, observe }) {
  const keyboard=makeKeyboard(),text=new TextDisplay({atlas:ATLAS,window:keyboard.window});
  text.layout(pageOf(640,720));
  const vfs=createRoot({audio});
  seedRoot(vfs,COG_LIBRARY.map(path=>/** @type {const} */([`/${path}`,readFileSync(new URL(`../${path}`,import.meta.url),'utf8')])));
  seedRoot(vfs,[['/home/longform.lisp',readFileSync(new URL('../docs/examples/audio-longform.lisp',import.meta.url),'utf8')]]);
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */
  const ports=[];
  let lifecycle='';
  const kernel=createReplWorkerKernel({
    runtime:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm',import.meta.url))),
    compiler:new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm',import.meta.url))),
    config:APP_CONFIG,init:null,onReplState:state=>{lifecycle=state;},
    spawn(){
      const port=spawnNodeWorker();ports.push(port);
      return {post:message=>port.post(message),terminate:()=>port.terminate(),
        listen:handler=>port.listen(message=>{observe?.(message);handler(message);})};
    },
  });
  const machine=new Machine({terminal:text,kernel,vfs,now});
  machine.boot();
  const output=()=>{
    const rows=[];
    for(let y=0;y<text.rows;y++){
      let row='';for(let x=0;x<text.cols;x++)row+=text.cell(x,y);
      rows.push(row.trimEnd());
    }
    return rows.join('\n');
  };
  /** @param {()=>boolean} done @param {boolean} [tick] grant frames */
  async function until(done,tick=true){
    for(const start=Date.now();Date.now()-start<15000;){
      if(done())return;
      if(tick && machine.status==='running')machine.tick();
      await new Promise(resolve=>setTimeout(resolve,2));
    }
    assert.fail(`audio session timeout (${lifecycle}): ${output()}`);
  }
  const idle=()=>text.inputActive && lifecycle==='prompt';
  return {machine,text,vfs,output,until,idle,
    /** @param {string} source @param {boolean} [settle] */
    async type(source,settle=true){
      await until(()=>text.inputActive);
      for(const key of source){keyboard.key(key);keyboard.release(key);}
      keyboard.key('Enter');keyboard.release('Enter');
      await Promise.resolve();machine.tick();
      // Observe asynchronous progress, without granting unwanted frames when
      // the caller is inspecting a suspended renderer.
      if(settle)await until(idle);
    },
    key(/** @type {string} */key){keyboard.key(key);keyboard.release(key);},
    close(){
      machine.host.closeFiles();text.consoleInput.dispose();
      for(const port of ports)port.terminate();
    },
  };
}
