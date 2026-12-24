/** Isolated Linux CDP run. Explicit executable, never a personal profile/window. */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startDevServer } from '../dev-server.mjs';

const at=process.argv.indexOf('--browser');
const executable=process.argv[at+1];
if(at<0||!executable)throw new Error('Use --browser /absolute/path/to/actual/browser; no engine is inferred.');
const version=spawnSync(executable,['--version'],{encoding:'utf8'}).stdout.trim();
const root=fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/u,'');
const server=await startDevServer({dir:root,port:0});
const profile=mkdtempSync(join(tmpdir(), 'f8-browser-'));
const child=spawn(executable,['--headless=new','--disable-gpu','--no-first-run',
  '--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
  `--user-data-dir=${profile}`,'about:blank'],{stdio:['ignore','ignore','pipe']});
let stderr='';
/** @type {WebSocket|undefined} */let socket;
const deadline=setTimeout(()=>child.kill('SIGKILL'),120000);
try {
  const endpoint=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error(`No CDP endpoint: ${stderr.slice(-2000)}`)),20000);
    child.on('error',reject);child.on('exit',code=>reject(new Error(`Browser exited ${code}: ${stderr.slice(-2000)}`)));
    child.stderr.on('data',b=>{
      stderr=(stderr+String(b)).slice(-4000);
      const m=/DevTools listening on (ws:\/\/127\.0\.0\.1:[0-9]+\/\S+)/u.exec(stderr);
      if(m){clearTimeout(timer);resolve(m[1]);}
    });
  });
  const port=new URL(String(endpoint)).port;
  const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const connection=new WebSocket(targets.find(/** @param {any} t */t=>t.type==='page').webSocketDebuggerUrl);
  socket=connection;
  await new Promise((resolve,reject)=>{connection.onopen=resolve;connection.onerror=reject;});
  let id=0;
  /** @type {Map<number,{resolve:(v:any)=>void,reject:(e:Error)=>void}>} */const pending=new Map();
  connection.onmessage=e=>{
    const m=JSON.parse(String(e.data)),p=pending.get(m.id);
    if(p){pending.delete(m.id);if(m.error)p.reject(new Error(JSON.stringify(m.error)));else p.resolve(m.result);}
  };
  connection.onclose=()=>{
    for(const p of pending.values())p.reject(new Error('CDP closed before completing the finite protocol'));
    pending.clear();
  };
  /** @param {string} method CDP method @param {object} [params] owned parameters */
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const mine=++id;
    const timer=setTimeout(()=>{pending.delete(mine);reject(new Error(`CDP deadline: ${method}`));},20000);
    pending.set(mine,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
    connection.send(JSON.stringify({id:mine,method,params}));
  });
  /** @param {string} expression fixture API expression */
  const evaluate=async expression=>{
    const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result?.value;
  };
  /** @param {string} expression semantic fixture state */
  const until=async expression=>{
    for(const start=Date.now();Date.now()-start<20000;) {
      if(await evaluate(expression))return;
      const error=await evaluate('globalThis.f8DisplayError');if(error)throw new Error(error);
      await new Promise(r=>setTimeout(r,20));
    }throw new Error(`Fixture timeout: ${JSON.stringify(await evaluate('globalThis.f8Display?.snapshot()'))}`);
  };
  await call('Emulation.setDeviceMetricsOverride',{width:640,height:480,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:`${server.url}/tools/browser/f8-display.html`});
  await until('globalThis.f8Display?.snapshot().ready');
  const evidence={version,executable,protocol:await call('Browser.getVersion'),url:server.url,
    profile:'fresh system temporary f8-browser-*; removed on exit',observations:/** @type {any[]} */([])};
  /** @param {string} source trusted bounded Lisp line */
  const command=async source=>evaluate(`f8Display.command(${JSON.stringify(source)})`);
  await command('(load "/usr/examples/display-demo.lisp")');
  for(const mode of ['text','pixel','sprite','tile','solid-color','all']) {
    await command(`(demo-display '${mode} 1)`);
    const s=await evaluate('f8Display.snapshot()');assert.equal(s.displays,0);
    evidence.observations.push({mode,after:s});
  }
  await command("(demo-display 'pixel 1)");
  await command('(demo-display-begin!)');await command('(demo-display-assets!)');
  for(const mode of ['solid-color','tile','text','pixel','sprite'])await command(`(demo-display-layer! '${mode})`);
  await command('(demo-display-png!)');await command('(demo-display-step!)');
  const before=await evaluate('f8Display.snapshot()');assert.equal(before.pngDecodes,1);assert.ok(before.fontPixels>0);
  await command('(demo-display-step!)');
  const after=await evaluate('f8Display.snapshot()');assert.notDeepEqual(after.motion,before.motion);
  evidence.observations.push({combined:after});
  await command("(guard (e (else 'f8-busy-refused)) (demo-display 'pixel 1))");
  const refused=await evaluate('f8Display.snapshot()');
  assert.equal(refused.displays,after.displays);assert.deepEqual(refused.stack,after.stack);
  evidence.observations.push({busyRefused:refused});
  // Keep execution active during resize; line ownership must not be faked from ">".
  await evaluate('void f8Display.animate().catch(e => {globalThis.f8AnimationError=String(e)})');
  await until("f8Display.snapshot().framePending");
  // Observe the native paint while program presentation is active, not after
  // the prompt's intentional layer suppression. Alpha can reveal console ink.
  await until("f8Display.snapshot().pngSample[0] > 200 && f8Display.snapshot().pngSample[0] > f8Display.snapshot().pngSample[1] + 100");
  evidence.observations.push({nativeVisible:await evaluate('f8Display.snapshot()')});
  await call('Emulation.setDeviceMetricsOverride',{width:420,height:300,deviceScaleFactor:1,mobile:false});
  await until('f8Display.snapshot().page[0]===420');
  evidence.observations.push({resized:await evaluate('f8Display.snapshot()')});
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'c',code:'KeyC',modifiers:2,windowsVirtualKeyCode:67});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key:'c',code:'KeyC',modifiers:2,windowsVirtualKeyCode:67});
  await until("f8Display.snapshot().state==='debugger-input' && f8Display.snapshot().lineOwned");
  const interrupted=await evaluate('f8Display.snapshot()');
  evidence.observations.push({interrupted});
  await evaluate("f8Display.debugger('continue')");
  await until("f8Display.snapshot().framePending");
  const continued=await evaluate('f8Display.snapshot()');
  assert.deepEqual(continued.ownedIds,interrupted.ownedIds,'continue retains the exact owned displays');
  evidence.observations.push({continued});
  await call('Input.dispatchKeyEvent',{type:'keyDown',key:'c',code:'KeyC',modifiers:2,windowsVirtualKeyCode:67});
  await call('Input.dispatchKeyEvent',{type:'keyUp',key:'c',code:'KeyC',modifiers:2,windowsVirtualKeyCode:67});
  await until("f8Display.snapshot().state==='debugger-input' && f8Display.snapshot().lineOwned");
  await evaluate("f8Display.debugger('abort')");
  await until('f8Display.snapshot().ready');
  const cleanup=await evaluate('f8Display.snapshot()');
  assert.equal(cleanup.displays,0);assert.equal(cleanup.images,0);assert.equal(cleanup.sprites,0);assert.equal(cleanup.tiles,0);
  evidence.observations.push({aborted:cleanup});
  await command("(demo-display 'pixel 1)");
  await command('(demo-display-begin!)');await command('(demo-display-assets!)');
  await command("(demo-display-layer! 'pixel)");
  await command("(guard (e (else 'f8-png-repeat-refused)) (demo-display-png!))");
  const repeat=await evaluate('f8Display.snapshot()');
  assert.equal(repeat.displays,0);assert.equal(repeat.images,0);assert.equal(repeat.pngDecodes,1);
  evidence.observations.push({pngRepeatRefused:repeat});
  await evaluate('f8Display.dispose()');
  console.log(JSON.stringify(evidence,null,2));
} finally {
  clearTimeout(deadline);socket?.close();child.kill('SIGKILL');await server.close();
  await new Promise(r=>setTimeout(r,300));
  rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
