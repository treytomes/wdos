/** G5 combined owner transactions. Synthetic ingress is not native browser proof. */
import assert from 'node:assert/strict';
import { ConsoleInput } from '../src/input/console.js';
import { listenForHostKey } from '../src/os/host-key.js';
import { decodeInputEvent, encodeInputEvent, INPUT_MASK } from '../src/input/events.js';
import { check, group, makeKeyboard, report } from './paces-fixtures.mjs';
import { createLedger, copyEvidence, G5_GATES } from './browser/g5-acceptance.js';

function fixture() {
  const keyboard = makeKeyboard(), owner = new ConsoleInput(keyboard.window);
  owner.resize(80,20,647,247); owner.setSubscription(2,INPUT_MASK);
  return {owner,keyboard};
}
/** @param {ConsoleInput} owner one ordered stream */
function drain(owner) {
  const events = [];
  for (;;) {
    const event = owner.readGeneral(0,3072);
    assert.ok(!(event instanceof Promise));
    if (event === null) return events;
    events.push(decodeInputEvent(encodeInputEvent(event)));
  }
}
/** @param {ConsoleInput} owner live input @param {number} x sample */
function move(owner,x) {
  owner.admitDevice({kind:'pointer',id:1,pointerType:1,action:1,x,y:12.5,buttons:0,modifiers:0});
}
/** @param {ConsoleInput} owner live input */
function wheel(owner) {
  owner.admitDevice({kind:'wheel',x:8.5,y:12.5,dx:1.25,dy:-2.5,unit:3,modifiers:2});
}

group('G5 input integration');
await check('G5 human acceptance ledger is bounded, copied, proof-labelled and never auto-certified',()=>{
  const ledger=createLedger(), snapshot={sequence:9n,buttons:[1]};
  const row={gate:'host',result:'pass',proof:'trusted-DOM-tool',
    conditions:'Linux Chromium; page-key tooling only',
    observation:'Download requested; completed download and physical Host pending',snapshot};
  ledger.record(row); snapshot.buttons.push(3);
  const first=ledger.snapshot();
  assert.equal(first.certification,'pending parent review');
  assert.deepEqual(first.records[0].snapshot,{sequence:'9',buttons:[1]});
  assert.equal(first.records[0].reviewed,false);
  first.records.length=0;
  assert.equal(ledger.snapshot().records.length,1);
  assert.equal(G5_GATES.length,8);
  assert.throws(()=>ledger.record({...row,gate:'invented'}),/Unknown/);
  assert.throws(()=>ledger.record({...row,proof:'native-certified'}),/Unknown/);
  assert.throws(()=>ledger.record({...row,observation:''}),/required/);
  assert.throws(()=>copyEvidence({text:'x'.repeat(64001)}),/64KiB/);
  for(let i=1;i<32;i++)ledger.record(row);
  assert.throws(()=>ledger.record(row),/32-record/);
  const large=createLedger();
  for(let i=0;i<32;i++)large.record({...row,snapshot:{data:'x'.repeat(3000)}});
  assert.equal(large.snapshot().records.length,32,'aggregate diagnostics may exceed one-record bound');
});
await check('configured Host+S never enters general/raw/text queues, while ordinary Ctrl+S stays generic data',()=>{
  for(const code of ['ControlRight','Insert']) {
    const keyboard=makeKeyboard();let saves=0;
    const host=listenForHostKey({target:keyboard.window,code,actions:{s:()=>{saves++;}}});
    const owner=new ConsoleInput(keyboard.window);
    owner.resize(80,20,640,240);
    for(const mask of [31,511]) {
      owner.setSubscription(2,mask);drain(owner);
      keyboard.key('Control',{code});
      keyboard.key('s',{code:'KeyS',ctrlKey:true});
      keyboard.key('s',{code:'KeyS',ctrlKey:true,repeat:true});
      keyboard.release('Control',{code});
      keyboard.release('s',{code:'KeyS',ctrlKey:true});
      assert.deepEqual(drain(owner),[]);
      assert.equal(owner.held.size,0);
      keyboard.key('s',{code:'KeyS',ctrlKey:true});keyboard.release('s',{code:'KeyS',ctrlKey:true});
      const keys=drain(owner);assert.equal(keys.length,2);assert.equal(keys[0]?.console?.key,115);
    }
    owner.setMode('raw');
    keyboard.key('Control',{code});keyboard.key('s',{code:'KeyS'});keyboard.release('s',{code:'KeyS'});
    keyboard.release('Control',{code});
    assert.equal(owner.read(0),null);assert.equal(saves,3);
    owner.dispose();host.dispose();
  }
});
await check('Host+C alone interrupts; Ctrl+C and Ctrl+Z remain application keys in general, text and raw scopes',()=>{
  for(const code of ['ControlRight','Insert']) {
    const keyboard=makeKeyboard();let interrupts=0;
    const host=listenForHostKey({target:keyboard.window,code,actions:{c:()=>{interrupts++;}}});
    const owner=new ConsoleInput(keyboard.window);
    owner.resize(80,20,640,240);
    try {
      for(const selection of [1,2]) for(const mask of selection===1 ? [3] : [31,511]) {
        owner.setSubscription(selection,mask);
        if(selection===2) drain(owner);
        for(const key of ['c','z']) {
          keyboard.key(key,{code:`Key${key.toUpperCase()}`,ctrlKey:true});
          keyboard.release(key,{code:`Key${key.toUpperCase()}`,ctrlKey:true});
        }
        const events=selection===1 ? owner.events.splice(0) : drain(owner).map(e=>e.console);
        assert.deepEqual(events.map(e=>[e?.key,e?.action,e?.modifiers]),[[99,1,2],[99,2,2],[122,1,2],[122,2,2]]);
        assert.equal(interrupts,selection===1 ? 0 : mask===31 ? 1 : 2);
        keyboard.key('Control',{code});
        keyboard.key('c',{code:'KeyC',ctrlKey:true});
        keyboard.key('c',{code:'KeyC',ctrlKey:true,repeat:true});
        keyboard.release('Control',{code});
        keyboard.release('c',{code:'KeyC',ctrlKey:true});
        assert.equal(owner.held.size,0);
        assert.deepEqual(selection===1 ? owner.events : drain(owner),[]);
      }
      assert.equal(interrupts,3);
    } finally {owner.dispose();host.dispose();}
  }
});
await check('all nine wire tags share chronology; text and replacement parts are indivisible move barriers', () => {
  const {owner,keyboard} = fixture();
  try {
    owner.sequence = 9007199254740995n;
    keyboard.key('S',{ctrlKey:true,shiftKey:true});
    move(owner,1); move(owner,2); wheel(owner); move(owner,3);
    owner.commitText('😀'.repeat(1600),3); move(owner,4);
    owner.preview(4n,2,'draft'); move(owner,5);
    owner.edit(5n,3); move(owner,6);
    owner.text.setContext(0n,'hello',1,4);
    assert.ok(owner.text.context);
    owner.replaceText(owner.text.context,1,4,'λ'.repeat(2000),2);
    move(owner,7); owner.resize(80,20,648,248);
    const events = drain(owner);
    assert.deepEqual(events.map(e => e.kind),[
      'key','pointer','wheel','pointer','text','text','text','pointer',
      'composition','pointer','edit','pointer','replacement','replacement','pointer','resize',
    ]);
    events.forEach((event,i) => {
      assert.ok(event.sequence > 9007199254740995n);
      if (i > 0) assert.ok(event.sequence > /** @type {bigint} */ (events[i-1]?.sequence));
    });
    assert.equal(events[0]?.console?.char,null);
    assert.equal(events[1]?.x,2);
    assert.equal(events.filter(e=>e.kind==='text').map(e=>e.text).join(''),'😀'.repeat(1600));
    assert.equal(events.filter(e=>e.kind==='replacement').map(e=>e.text).join(''),'λ'.repeat(2000));
    for (const kind of ['text','replacement']) {
      const parts = events.filter(e=>e.kind===kind);
      parts.forEach((e,i)=>{assert.equal(e.part,i);assert.equal(e.final,i===parts.length-1);});
    }
    owner.blur();
    assert.equal(drain(owner)[0]?.kind,'recovery');
    assert.equal(owner.held.size,0);
  } finally { owner.dispose(); }
});

await check('mixed queue overflow reserves complete replacement; repeated loss owns frozen boundary bytes', () => {
  const {owner,keyboard} = fixture();
  try {
    keyboard.key('a');
    owner.pointer.buttons = 1; owner.pointer.position = {x:-0.5,y:1.25};
    for(let i=0;i<253;i++) {
      if(i%3===0) move(owner,i); else if(i%3===1) wheel(owner); else owner.preview(BigInt(i+1),2,'draft');
    }
    assert.equal(owner.general.length,254);
    owner.text.setContext(0n,'hello',1,4);
    assert.ok(owner.text.context);
    owner.replaceText(owner.text.context,1,4,'😀'.repeat(1000),3);
    const boundary = owner.recovery;
    assert.equal(boundary?.dropped,256n);
    assert.deepEqual(boundary?.position,{x:-0.5,y:1.25});
    const packet = encodeInputEvent(/** @type {import('../src/input/events.js').InputEvent} */ (boundary));
    keyboard.release('a'); owner.pointer.buttons=0; owner.pointer.position={x:99,y:99};
    wheel(owner); owner.commitText('later',1);
    assert.deepEqual(encodeInputEvent(/** @type {import('../src/input/events.js').InputEvent} */ (boundary)),packet);
    owner.recover(1,1n);
    assert.equal(owner.recovery?.dropped,260n);
    assert.equal(owner.recovery?.buttons,0);
    const events = drain(owner);
    assert.equal(events.length,1);
    assert.equal(events[0]?.dropped,260n);
    assert.deepEqual(events[0]?.keys,[]);
    assert.deepEqual(events[0]?.position,{x:99,y:99});
  } finally { owner.dispose(); }
});

await check('mixed capacity refusal never dequeues; pending delivery and immutable historical context retain bytes', async () => {
  const {owner} = fixture();
  try {
    const pending = owner.readGeneral(-1,32);
    owner.commitText('😀',1);
    await assert.rejects(Promise.resolve(pending),/capacity/);
    assert.throws(()=>owner.readGeneral(0,32),/capacity/);
    assert.equal(owner.general.length,1);
    assert.equal(drain(owner)[0]?.text,'😀');
    owner.text.setContext(0n,'hello',1,4);
    assert.ok(owner.text.context);
    owner.replaceText(owner.text.context,1,4,'X',1); wheel(owner);
    const old = encodeInputEvent(/** @type {import('../src/input/events.js').InputEvent} */ (owner.general[0]));
    owner.text.setContext(1n,'hXo',2,2);
    const events = drain(owner);
    assert.equal(events[0]?.revision,0n); assert.equal(events[0]?.text,'X');
    assert.deepEqual(encodeInputEvent(/** @type {import('../src/input/events.js').InputEvent} */ (events[0])),old);
    assert.equal(events[1]?.kind,'wheel');
  } finally { owner.dispose(); }
});

await check('mask ingress retains held keys without restarting deadlines; scope return cancels old transactions', async () => {
  const {owner,keyboard} = fixture();
  try {
    owner.setSubscription(2,16); drain(owner);
    const pending = owner.readGeneral(10,3072);
    const timer = owner.pending?.timer;
    keyboard.key('a'); move(owner,1); wheel(owner); owner.commitText('omitted',1);
    assert.equal(owner.pending?.timer,timer);
    assert.equal(owner.held.has(97),true); assert.equal(owner.general.length,0);
    assert.equal(await pending,null);
    owner.setSubscription(2,INPUT_MASK); drain(owner);
    owner.preview(1n,2,'draft'); owner.text.setContext(0n,'hello',1,4);
    const wait = owner.readGeneral(-1,3072); // consumes queued preview, then actual wait
    assert.equal((await wait)?.kind,'composition');
    const cancelled = owner.readGeneral(-1,3072);
    owner.setMode('line');
    await assert.rejects(Promise.resolve(cancelled),/cancelled/);
    assert.equal(owner.text.context,null);
    owner.setSubscription(2,INPUT_MASK);
    const recovery=drain(owner);
    assert.equal(recovery[0]?.reason,4);
    assert.equal(owner.text.context,null);
    assert.equal(owner.pointer.capture,null);
  } finally { owner.dispose(); }
});
report();
