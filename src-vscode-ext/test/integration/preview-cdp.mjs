// Test-only Chromium inspection, restricted to the fresh test profile's port.
// Never ships in the VSIX and never attaches to a personal app/browser.
import fs from 'node:fs/promises';
const [profile, action = 'pixels'] = process.argv.slice(2);
const port = Number((await fs.readFile(profile + '/DevToolsActivePort', 'utf8')).split('\n')[0]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Missing isolated test debugging port');
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const socket = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let sequence = 0;
const pending = new Map(), contexts = [];
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  if (message.method === 'Runtime.executionContextCreated')
    contexts.push({ context: message.params.context, sessionId: message.sessionId });
  const request = pending.get(message.id);
  if (request) { pending.delete(message.id); clearTimeout(request.timer); message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result); }
};
function call(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => reject(new Error('Isolated CDP request timed out')), 5000);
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
  if (action === 'synthetic-ctrl-c' || action === 'synthetic-host-c') {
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
      expression: `(async()=>{const c=document.getElementById("screen");const ctx=c.getContext("2d");const data=ctx.getImageData(0,0,c.width,c.height).data;const hash=await crypto.subtle.digest("SHA-256",data);const b=c.getBoundingClientRect();const pixel=ctx.getImageData(Math.floor(20*c.width/b.width),Math.floor(20*c.height/b.height),1,1).data;return {width:c.width,height:c.height,pixel:Array.from(pixel),sha256:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("")}})()` }, owner.sessionId);
    console.log(JSON.stringify(response.result.value));
  } else {
    const response = await call('Runtime.evaluate', { contextId: owner.context.id, returnByValue: true,
      expression: `(()=>{const c=document.getElementById("screen");const b=c.getBoundingClientRect();const p=c.getContext("2d").getImageData(Math.floor(20*c.width/b.width),Math.floor(20*c.height/b.height),1,1).data;return {width:c.width,height:c.height,pixel:Array.from(p)}})()` }, owner.sessionId);
    console.log(JSON.stringify(response.result.value));
  }
} finally { socket.close(); }
