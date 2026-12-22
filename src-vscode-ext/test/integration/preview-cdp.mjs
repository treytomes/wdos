// Test-only Chromium inspection, restricted to the fresh test profile's port.
// Never ships in the VSIX and never attaches to a personal app/browser.
import fs from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runCacheNativeProbe } from './cache-native-probe.mjs';
const [profile, action = 'pixels'] = process.argv.slice(2);
const realProfile = await fs.realpath(profile);
const allowedRoots = await Promise.all(['/tmp/opencode', tmpdir()].map(path => fs.realpath(path).catch(() => resolve(path))));
if (!basename(realProfile).startsWith('wdos-vscode-profile-') || !allowedRoots.includes(dirname(realProfile)))
  throw new Error('CDP helper requires a disposable test profile under an allowed temporary root');
const [portLine, browserPath] = (await fs.readFile(realProfile + '/DevToolsActivePort', 'utf8')).split('\n');
const port = Number(portLine);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Missing isolated test debugging port');
if (!/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(browserPath ?? '')) throw new Error('Missing isolated browser identity');
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
if (version.webSocketDebuggerUrl !== `ws://127.0.0.1:${port}${browserPath}`)
  throw new Error('CDP browser endpoint does not match the disposable profile');
const socket = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let sequence = 0, pauseResolve;
const pending = new Map(), contexts = [];
const scripts = [];
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  if (message.method === 'Runtime.executionContextCreated')
    contexts.push({ context: message.params.context, sessionId: message.sessionId });
  if (message.method === 'Debugger.scriptParsed') scripts.push({ ...message.params, sessionId: message.sessionId });
  if (message.method === 'Debugger.paused') pauseResolve?.(message.params);
  const request = pending.get(message.id);
  if (request) { pending.delete(message.id); clearTimeout(request.timer); message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result); }
};
function call(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => reject(new Error('Isolated CDP request timed out')),
      method === 'Runtime.evaluate' && action === 'cache-admission' ? 60000 : 5000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
}
try {
  const { targetInfos } = await call('Target.getTargets');
  for (const target of targetInfos.filter(target => ['page', 'iframe'].includes(target.type))) {
    const { sessionId } = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    await call('Runtime.enable', {}, sessionId);
  }
  let owner;
  for (const item of contexts) {
    try {
      const response = await call('Runtime.evaluate', { contextId: item.context.id,
        expression: 'Boolean(document.getElementById("screen"))', returnByValue: true }, item.sessionId);
      if (response.result.value) { owner = item; break; }
    } catch { /* an unrelated isolated workbench context */ }
  }
  if (!owner) throw new Error('No isolated wdos webview canvas context');
  if (action === 'cache-admission') {
    // Capture lexical host-owned adapters with debugger instrumentation only in
    // this disposable test profile. Shipping code exposes no test API.
    await call('Debugger.enable', {}, owner.sessionId);
    const script = scripts.find(s => s.sessionId === owner.sessionId && s.url.endsWith('/preview-page.js'));
    if (!script) throw new Error('No native preview script for isolated probe');
    const { scriptSource } = await call('Debugger.getScriptSource', { scriptId: script.scriptId }, owner.sessionId);
    const lineNumber = scriptSource.split('\n').findIndex(line => line.includes('function publish()')) + 1;
    if (lineNumber < 1) throw new Error('No native publication seam');
    const paused = new Promise(resolve => { pauseResolve = resolve; });
    const { breakpointId } = await call('Debugger.setBreakpoint', { location: { scriptId: script.scriptId, lineNumber } }, owner.sessionId);
    let timer;
    try {
      const event = await Promise.race([paused, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Native probe capture timed out')), 5000);
      })]);
      const capture = await call('Debugger.evaluateOnCallFrame', { callFrameId: event.callFrames[0].callFrameId,
        expression: `globalThis.__wdosCacheIpc = {requests:0,requestUtf8Bytes:0,responseResultUtf8Bytes:0,refusals:0};
          globalThis.__wdosCacheProbe = {base:configuration.runtimeBase, request:async body => {
            const metrics=globalThis.__wdosCacheIpc;
            metrics.requests++;
            metrics.requestUtf8Bytes+=new TextEncoder().encode(JSON.stringify(wire.encode({type:"cache",generation,id:nextRequest+1,body,instance}))).length;
            try {const result=await cacheRequest(body);
              metrics.responseResultUtf8Bytes+=new TextEncoder().encode(JSON.stringify(wire.encode(result))).length;
              return result;
            } catch(error) {metrics.refusals++;throw error;}
          }, Client:PreviewCacheClient2, provider:cacheHomeProvider2, directory:"cache"};true`,
        returnByValue: true }, owner.sessionId);
      if (capture.exceptionDetails) throw new Error('Native probe adapter capture failed');
    } finally {
      clearTimeout(timer); pauseResolve = undefined;
      await call('Debugger.removeBreakpoint', { breakpointId }, owner.sessionId);
      await call('Debugger.resume', {}, owner.sessionId).catch(() => {});
    }
    const before = await call('Runtime.getHeapUsage', {}, owner.sessionId);
    const response = await call('Runtime.evaluate', { contextId: owner.context.id, returnByValue: true, awaitPromise: true,
      expression: '(' + runCacheNativeProbe.toString() + `)(globalThis.__wdosCacheProbe)
        .then(value=>({...value,ipcObservation:{...globalThis.__wdosCacheIpc,
          scope:"UTF8 request envelopes and response results at test adapter; excludes reply envelope overhead and engine IPC internals"}}))
        .finally(()=>{delete globalThis.__wdosCacheProbe;delete globalThis.__wdosCacheIpc})` }, owner.sessionId);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    const after = await call('Runtime.getHeapUsage', {}, owner.sessionId);
    console.log(JSON.stringify({ ...response.result.value, heapObservation: { before, after,
      scope: 'same native renderer; no GC forced; not RSS or reservation proof' } }));
  } else if (action === 'synthetic-ctrl-c' || action === 'synthetic-host-c') {
    // Untrusted DOM events exercise the actual input owner without invoking
    // browser/OS Copy or touching the real clipboard.
    const expression = action === 'synthetic-ctrl-c'
      ? `(()=>{const c=document.getElementById("screen");c.focus();for(const type of ["keydown","keyup"])c.dispatchEvent(new KeyboardEvent(type,{bubbles:true,key:"c",code:"KeyC",ctrlKey:true}));})()`
      : `(()=>{const c=document.getElementById("screen");c.focus();for(const [type,key,code] of [["keydown","Control","ControlRight"],["keydown","c","KeyC"],["keyup","Control","ControlRight"],["keyup","c","KeyC"]])c.dispatchEvent(new KeyboardEvent(type,{bubbles:true,key,code,ctrlKey:true}));})()`;
    await call('Runtime.evaluate', { contextId: owner.context.id, expression }, owner.sessionId);
    console.log(JSON.stringify({ syntheticInput: action, osClipboard: false }));
  } else if (action === 'synthetic-audio') {
    await call('Runtime.evaluate', { contextId: owner.context.id, expression: 'document.getElementById("audio").click()' }, owner.sessionId);
    console.log(JSON.stringify({ synthetic: true }));
  } else if (action === 'enable-audio') {
    await call('Runtime.evaluate', { contextId: owner.context.id, expression: 'document.getElementById("audio").focus()' }, owner.sessionId);
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, owner.sessionId);
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }, owner.sessionId);
    console.log(JSON.stringify({ trustedActivation: true }));
  } else if (action.startsWith('key-')) {
    const keys = { 'key-q': ['q', 'KeyQ', 81, 'q'], 'key-tab': ['Tab', 'Tab', 9, ''],
      'key-enter': ['Enter', 'Enter', 13, ''], 'key-escape': ['Escape', 'Escape', 27, ''] };
    const [key, code, windowsVirtualKeyCode, text] = keys[action] || [];
    if (!key) throw new Error('Unsupported isolated test key');
    await call('Runtime.evaluate', { contextId: owner.context.id, expression: 'document.getElementById("screen").focus()' }, owner.sessionId);
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text, windowsVirtualKeyCode }, owner.sessionId);
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode }, owner.sessionId);
    console.log(JSON.stringify({ dispatched: key }));
  } else if (action === 'cache-frame') {
    const response = await call('Runtime.evaluate', { contextId: owner.context.id, returnByValue: true, awaitPromise: true,
      expression: `(async()=>{const c=document.getElementById("screen");const width=c.width,height=c.height,b=c.getBoundingClientRect();const data=c.getContext("2d").getImageData(0,0,width,height).data;const sample=x=>{const at=(Math.floor(20*height/b.height)*width+Math.floor(x*width/b.width))*4;return Array.from(data.subarray(at,at+4))};const pixel=sample(20),alpha=sample(180);const hash=await crypto.subtle.digest("SHA-256",data);return {width,height,pixel,alpha,sha256:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("")}})()` }, owner.sessionId);
    console.log(JSON.stringify(response.result.value));
  } else {
    const response = await call('Runtime.evaluate', { contextId: owner.context.id, returnByValue: true,
      expression: `(()=>{const c=document.getElementById("screen");const b=c.getBoundingClientRect();const p=c.getContext("2d").getImageData(Math.floor(20*c.width/b.width),Math.floor(20*c.height/b.height),1,1).data;return {width:c.width,height:c.height,pixel:Array.from(p)}})()` }, owner.sessionId);
    console.log(JSON.stringify(response.result.value));
  }
} finally { socket.close(); }
