/** Desktop exit lifecycle, without launching or closing an actual OS window. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createWindowExit} from '../src/os/window-exit.js';
import {closeWindow} from '../src/os/native.js';
import {createReplWorkerKernel} from '../src/wasm/repl-worker-kernel.js';
import {Machine} from '../src/os/index.js';
import {createRoot} from '../src/fs/root.js';
import {typeLines} from './cog-transcripts.mjs';
import {check,group,report} from './paces-fixtures.mjs';
import {APP_CONFIG} from './app-config.mjs';

group('Tauri window exit');
async function settle(){for(let i=0;i<8;i++)await Promise.resolve();}
await check('desktop close is deferred and requested once; browser exit never closes a tab',async()=>{
  let closes=0;
  const desktop=createWindowExit({desktop:true,close:async()=>{closes++;}});
  desktop(0);desktop(7);assert.equal(closes,0);await settle();assert.equal(closes,1);
  const browser=createWindowExit({desktop:false,close:async()=>{closes++;}});
  browser(0);await settle();assert.equal(closes,1);
});
await check('native close refusal reports once without restarting or retrying a halted VM',async()=>{
  /** @type {string[]} */ const errors=[];let closes=0;
  const exit=createWindowExit({desktop:true,close:async()=>{closes++;throw new Error('denied');},notify:m=>errors.push(m)});
  exit(0);await settle();exit(0);await settle();
  assert.equal(closes,1);assert.deepEqual(errors,['Close window refused: denied']);
});
for(const compiled of [false,true])for(const status of [0,7]){
  await check(`${compiled?'compiled':'reference'} actual exit${status} closes after Host file cleanup`,async()=>{
    const vfs=createRoot();
    /** @type {number[][]} */ const seen=[];let closes=0;
    const exit=createWindowExit({desktop:true,close:async()=>{closes++;}});
    const output=await typeLines([`(begin (open-output-file "/tmp/exit-cleanup.txt") (exit ${status}))`],{
      compiled,vfs,onExit:code=>{seen.push([code,vfs._handles.size]);exit(code);}});
    await settle();assert.doesNotMatch(output,/error:/u);assert.deepEqual(seen,[[status,0]]);assert.equal(closes,1);
  });
}
for(const compiled of [false,true])await check(`${compiled?'compiled':'reference'} errors and reboot never emit explicit exit`,async()=>{
  let exits=0;
  const output=await typeLines(['(car 1)','(reboot)'],{compiled,onExit:()=>{exits++;}});
  assert.match(output,/error:/u);assert.equal(exits,0);
});
await check('compiled worker fault halts for diagnostics but never closes the window; explicit exit does',()=>{
  for(const type of ['fault','reboot','exit']){
    let receive=/** @type {(message:any)=>void} */(()=>{}),exits=0,terminated=0;
    const kernel=createReplWorkerKernel({runtime:new Uint8Array(),compiler:new Uint8Array(),config:APP_CONFIG,
      onExit:()=>{exits++;},spawn:()=>({post(){},terminate(){terminated++;},listen:fn=>{receive=fn;return()=>{};}})});
    const machine=new Machine({terminal:{print(){},clear(){}},kernel});machine.boot();
    receive({type,message:'fixture fault',status:0});
    assert.equal(machine.host.halted,true);assert.equal(exits,type==='exit'?1:0);assert.equal(terminated,1);
    receive({type:'exit',status:0});assert.equal(exits,type==='exit'?1:0);
  }
});
await check('native bridge uses normal current-window close, not destroy or app-wide forced exit',async()=>{
  const globals=/** @type {any} */(globalThis),oldTauri=globals.__TAURI__,oldInternals=globals.__TAURI_INTERNALS__;
  let closes=0;
  try{
    globals.__TAURI_INTERNALS__={};
    globals.__TAURI__={window:{getCurrentWindow:()=>({close:async()=>{closes++;}})}};
    await closeWindow();assert.equal(closes,1);
    delete globals.__TAURI_INTERNALS__;await assert.rejects(closeWindow(),/unavailable/u);
    assert.equal(closes,1);
  }finally{
    if(oldTauri===undefined)delete globals.__TAURI__;else globals.__TAURI__=oldTauri;
    if(oldInternals===undefined)delete globals.__TAURI_INTERNALS__;else globals.__TAURI_INTERNALS__=oldInternals;
  }
});
await check('production page wires both kernels and main-window-only close permission and offline module',()=>{
  const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(app,/createWindowExit\(\{desktop:native\.isTauri\(\),close:\(\)=>native\.closeWindow\(\)/u);
  assert.match(app,/createReplWorkerKernel\(\{ runtime, compiler, config, homeSource, onReplState, onExit \}\)/u);
  assert.match(app,/createCogKernel\(\{ readLib, config, homeSource, onReplState, onExit \}\)/u);
  const caps=JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json',import.meta.url),'utf8'));
  assert.deepEqual(caps.windows,['main']);assert.ok(caps.permissions.includes('core:window:allow-close'));
  assert.ok(!caps.permissions.includes('core:window:allow-destroy'));
  assert.match(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),/\.\/src\/os\/window-exit\.js/u);
});
await report();
