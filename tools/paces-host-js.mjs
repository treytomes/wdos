import * as sleepPolicy from '../src/host/audio-sleep-policy.js';
import * as viewPolicy from '../src/host/view-settings.js';
import { bindViewControls } from '../src/os/view-controls.js';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { hostNamedCallback } from '../src/host/runtime.js';
import { compileHostModule, buildHost } from './host-compile.mjs';
import { CONSOLE_CONTROL, isConsoleQuery } from '../src/fs/control.js';
import * as consoleBatch from '../src/fs/console-batch.js';
import * as generatedConsoleBatch from '../src/host/console-batch.js';
import * as originalConsoleBatch from './fixtures/console-batch-original.mjs';
import { check, group, report } from './paces-fixtures.mjs';
/**
 * Strict synchronous regression test for a callback factory `make`.
 *
 * Asserts that `make(fn, 2, '')` yields a fresh, non-constructible,
 * anonymous callback that forwards exactly two positional inputs
 * (padding missing with `undefined`, ignoring extras) while preserving
 * return-value and thrown-object identity.
 *
 * @param {Function} make Factory: (fn: Function, width: number, name: string) => Function
 * @returns {void}
 */
function checkPair(make) {
  /** @type {() => void} */
  const noop = function () {};

  // 1. Exact metadata and non-constructibility of the produced callback.
  const cb = make(noop, 2, '');
  assert.strictEqual(typeof cb, 'function', 'make must return a function');
  assert.strictEqual(cb.length, 2, 'callback length must be 2');
  assert.strictEqual(cb.name, '', 'callback name must be empty');

  const nameDesc = Object.getOwnPropertyDescriptor(cb, 'name');
  assert.ok(nameDesc, 'callback must own a "name" descriptor');
  assert.strictEqual(nameDesc.enumerable, false, '"name" must be nonenumerable');
  assert.strictEqual(nameDesc.writable, false, '"name" must be nonwritable');
  assert.strictEqual(nameDesc.configurable, true, '"name" must be configurable');

  const lenDesc = Object.getOwnPropertyDescriptor(cb, 'length');
  assert.ok(lenDesc, 'callback must own a "length" descriptor');
  assert.strictEqual(lenDesc.enumerable, false, '"length" must be nonenumerable');
  assert.strictEqual(lenDesc.writable, false, '"length" must be nonwritable');
  assert.strictEqual(lenDesc.configurable, true, '"length" must be configurable');

  // 2. Freshness: distinct callbacks for the same function and descriptor.
  const cbOther = make(noop, 2, '');
  assert.notStrictEqual(cb, cbOther, 'each make call must return a fresh function');
  assert.notStrictEqual(
    Object.getOwnPropertyDescriptor(cb, 'length'),
    Object.getOwnPropertyDescriptor(cbOther, 'length'),
    'fresh callbacks must not share own descriptors'
  );

  // 3. Non-constructibility via `new` (must throw before any body runs).
  /** @type {Function} */
  const nonThrowing = function () { return undefined; };
  const cbCtor = make(nonThrowing, 2, '');
  assert.throws(
    function () { return new (/** @type {any} */ (cbCtor))(); },
    'new on the callback must throw'
  );

  // 4. Non-constructibility via Reflect.construct.
  assert.throws(
    function () { return Reflect.construct(/** @type {any} */ (cbCtor), []); },
    'Reflect.construct on the callback must throw'
  );

  // 5. Exact forwarding: zero, one, two, extra arguments.
  /**
   * @param {any[]} captured
   * @returns {Function}
   */
  function recorder(captured) {
    return function (/** @type {any[]} */ ...args) {
      captured.push(args);
      return captured;
    };
  }

  /** @type {any[][]} */
  const seen = [];
  const cbRec = make(recorder(seen), 2, '');

  cbRec();
  assert.deepStrictEqual(
    seen[0],
    [undefined, undefined],
    'zero args must forward [undefined, undefined]'
  );

  cbRec(1);
  assert.deepStrictEqual(
    seen[1],
    [1, undefined],
    'one arg must forward [1, undefined], not [1]'
  );

  cbRec(1, 2);
  assert.deepStrictEqual(
    seen[2],
    [1, 2],
    'two args must forward [1, 2]'
  );

  cbRec(1, 2, 3, 4);
  assert.deepStrictEqual(
    seen[3],
    [1, 2],
    'extra args must be dropped to exactly two'
  );

  // 6. Return-value identity (including object identity).
  /** @type {{ tag: string }} */
  const sentinelObj = { tag: 'sentinel' };
  const cbRet = make(function () { return sentinelObj; }, 2, '');
  assert.strictEqual(
    cbRet('a', 'b'),
    sentinelObj,
    'return value identity must be preserved'
  );

  // 7. Thrown-object identity.
  /** @type {{ code: number }} */
  const thrownObj = { code: 42 };
  const cbThrow = make(function () { throw thrownObj; }, 2, '');
  try {
    cbThrow();
    assert.fail('callback was expected to throw');
  } catch (err) {
    assert.strictEqual(err, thrownObj, 'thrown object identity must be preserved');
  }
}

import { validSleepSnapshot } from '../src/os/audio-sleep.js';

/**
 * @param {(value: unknown) => boolean} valid
 * @returns {void}
 */
function checkSleepAdmission(valid) {
  const statuses = ["initializing", "ready", "ack-timeout", "unavailable", "unsupported"];
  const base = { generation: 1, sleeping: false, status: "ready" };
  /** @type {Array<[string, unknown, boolean]>} */
  const cases = [
    ["zero awake", { generation: 0, sleeping: false, status: "ready" }, true],
    ["max safe", { generation: Number.MAX_SAFE_INTEGER, sleeping: true, status: "ready" }, true],
    ["positive sleeping", { generation: 1, sleeping: true, status: "unavailable" }, true],
    ["negative", { generation: -1, sleeping: false, status: "ready" }, false],
    ["unsafe", { generation: Number.MAX_SAFE_INTEGER + 1, sleeping: false, status: "ready" }, false],
    ["fractional", { generation: 1.5, sleeping: false, status: "ready" }, false],
    ["string generation", { generation: "1", sleeping: false, status: "ready" }, false],
    ["NaN", { generation: NaN, sleeping: false, status: "ready" }, false],
    ["sleeping zero", { generation: 0, sleeping: true, status: "ready" }, false],
    ["wrong status", { ...base, status: "done" }, false],
    ["nonboolean sleeping", { ...base, sleeping: "false" }, false],
    ["null", null, false],
    ["array", [{ generation: 1, sleeping: false, status: "ready" }], false],
    ["missing field", { generation: 1, sleeping: true }, false],
    ["extra field", { ...base, extra: 1 }, false],
  ];
  for (const status of statuses) {
    cases.push([`status ${status}`, { ...base, status }, true]);
  }
  for (const [name, value, expected] of cases) {
    assert.equal(valid(value), expected, name);
  }
}

const temporary = await mkdtemp(join(tmpdir(), 'wdos-host-js-'));
try {
const runtimeURL = new URL('../src/host/runtime.js', import.meta.url).href;
// Only synthetic host operations; no browser/device/OS backend exists here.
const fixtureRuntime = `
export * from ${JSON.stringify(runtimeURL)};
export const hostZero = value => value === 0n;
export const hostDec = value => value - 1n;
export const hostInc = value => value + 1n;
export const hostEqual = (a,b) => a === b;
export const hostUse = (fn,value) => fn(value);
export const hostAsync = () => Promise.resolve(4);
`;
await writeFile(join(temporary,'runtime.mjs'),fixtureRuntime);
/** Cache only immutable source for this test process. Each import stays fresh.
 * @param {typeof compileHostModule} compile */
function codecSources(compile) {
  /** @type {Map<string,string>} */
  const sources = new Map();
  return (/** @type {'generic'|'hoisted'} */ variant) => {
    if (variant !== 'generic' && variant !== 'hoisted') throw new TypeError('unknown codec variant');
    const cached = sources.get(variant);
    if (cached !== undefined) return cached;
    const options = variant === 'generic' ? { optimize: false } : { hoistDataMethods: true };
    const { code } = compile('console-batch', { ...options, runtime: './runtime.mjs' });
    if (typeof code !== 'string') throw new TypeError('expected codec source');
    sources.set(variant, code);
    return code;
  };
}
const sourceFor = codecSources(compileHostModule);
/** Public codecs retain native controls/query inputs. */
async function consoleBatchModules(){
  const modules=/** @type {[string,any][]} */([['original',originalConsoleBatch],['public',consoleBatch]]);
  for(const [name,api] of /** @type {[string,any][]} */([
    ['generated',generatedConsoleBatch],
    ['generic',await generatedOutput(sourceFor('generic'))],
    ['hoisted',await generatedOutput(sourceFor('hoisted'))],
  ]))modules.push([name,{
    CONSOLE_BATCH_BYTES:api.CONSOLE_BATCH_BYTES,encodeConsoleBatch:api.encodeConsoleBatch,
    isConsoleMutation:(/** @type {any} */value)=>api.isConsoleMutation(value,CONSOLE_CONTROL,isConsoleQuery),
    decodeConsoleDeferred:(/** @type {any} */packet)=>api.decodeConsoleDeferred(packet,CONSOLE_CONTROL,isConsoleQuery),
    decodeConsoleBatch:(/** @type {any} */packet)=>api.decodeConsoleBatch(packet,CONSOLE_CONTROL,isConsoleQuery),
  }]);
  return modules;
}
/** @param {any} api @param {number} [fault] */
function consoleBatchTrace(api,fault=-1){
  const events=/** @type {any[]} */([]),refused={refused:true},bytes=Uint8Array.of(0,127,255);
  /** @param {any[]} args */
  function record(...args){events.push(args);if(events.length===fault)throw refused;}
  const command={get request(){record('request');return 19;},get bytes(){record('bytes');return new Proxy({},{
    get(target,key){record('byte field',key);if(key==='length')return bytes.length;
      if(typeof key==='string'&&/^\d+$/u.test(key))return bytes[Number(key)];
    },
  });}},
    commands={get reduce(){record('reduce get');return /** @this {any} */function(/** @type {Function} */fn,/** @type {any} */seed){
      assert.equal(this,commands);record('reduce call',fn.length,fn.name,seed);return fn(seed,command,0,commands);
    };},*[Symbol.iterator](){record('iterate');try{yield command;record('end');}finally{record('iterator close');}}};
  let result,error;
  try{result=[...api.encodeConsoleBatch(commands)];}catch(value){error=value===refused?'refused':{
    type:/** @type {Error} */(value).constructor.name,message:/** @type {Error} */(value).message};}
  return {events,result,error};
}
let next = 0;
/** @param {string} output */
async function generatedOutput(output) {
  const path = join(temporary,`module-${next++}.mjs`);
  await writeFile(path,output);
  return /** @type {Record<string,any>} */(await import(pathToFileURL(path).href));
}
group('Lisp to host JavaScript');
/** @typedef {{generation:number,sleeping:boolean,status:string}} SleepSnapshot */
/** @param {unknown} value native payload @returns {value is SleepSnapshot} */
function originalSleepSnapshot(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = /** @type {SleepSnapshot} */ (value);
  return Object.keys(v).sort().join(',') === 'generation,sleeping,status'
    && Number.isSafeInteger(v.generation) && v.generation >= 0
    && typeof v.sleeping === 'boolean'
    && ['initializing', 'ready', 'ack-timeout', 'unavailable', 'unsupported'].includes(v.status)
    && (!v.sleeping || v.generation > 0);
}

/** @param {(value: unknown) => boolean} valid @param {number} [fault] */
function snapshotTrace(valid, fault = 0) {
  /** @type {string[]} */
  const events = [];
  const refusal = {};
  /** @param {string} event */
  const log = event => { if (events.push(event) === fault) throw refusal; };
  const snapshot = new Proxy({ generation: 2, sleeping: true, status: 'ready' }, {
    ownKeys(t) { log('keys'); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, key) {
      log(`own:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
    get(t, key, receiver) { log(`get:${String(key)}`); return Reflect.get(t, key, receiver); },
  });
  try { return { events, result: valid(snapshot) }; }
  catch (error) {
    if (error !== refusal) throw error;
    return { events, result: 'refused' };
  }
}

/** Compile independent variants, never replacing the committed default module.
 * @param {string} name @param {Record<string,any>} shipped */
async function policyVariants(name, shipped) {
  const variants = [shipped];
  for (const options of [{ optimize: false }, { fuseDataMethods: false }, { hoistDataMethods: true }]) {
    const artifact = compileHostModule(name, { ...options, runtime: './runtime.mjs' });
    variants.push(await generatedOutput(artifact.code));
  }
  return variants;
}

await check('sleep policy preserves access order, every refusal and ACK bounds across compiler modes', async () => {
  const trace = snapshotTrace(originalSleepSnapshot);
  assert.equal(trace.result, true);
  assert.equal(trace.events.length, 10);
  for (const api of await policyVariants('audio-sleep-policy', sleepPolicy)) {
    checkSleepAdmission(api.validSleepSnapshot);
    assert.deepEqual(snapshotTrace(api.validSleepSnapshot), trace);
    for (let fault = 1; fault <= trace.events.length; fault++) {
      const expected = snapshotTrace(originalSleepSnapshot, fault);
      assert.equal(expected.result, 'refused');
      assert.deepEqual(snapshotTrace(api.validSleepSnapshot, fault), expected);
    }
    for (const n of [-1, -0, 1, 2, 1.25, Number.MAX_SAFE_INTEGER, 2 ** 53, Infinity, NaN, '1', null, 1n, Symbol()]) {
      assert.equal(api.validAckGeneration(n), Number.isSafeInteger(n) && Number(n) > 0);
    }
  }
});

await check('view policy preserves zoom bounds, save reentry and warning ownership across compiler modes', async () => {
  for (const api of await policyVariants('view-settings', viewPolicy)) {
    assert.equal(api.ZOOM_KEY, 'wdos.view.zoom');
    assert.equal(api.FULLSCREEN_KEY, 'wdos.view.fullscreen');
    for (const value of [null, '', '0', '01', '1', '9', '10', '16', '17', ' 2', '2\n']) {
      /** @type {number[]} */ const calls = [];
      api.restoreZoom({ setZoom(/** @type {number} */ n) { calls.push(n); } }, value);
      assert.deepEqual(calls, value !== null && /^(?:[1-9]|1[0-6])$/u.test(value) ? [Number(value)] : []);
    }
    for (const v of [true, false, 'true', 'false', 'TRUE', '', null]) {
      assert.equal(api.fullscreenSetting(v), v === 'true' ? true : v === 'false' ? false : null);
    }
    let enabled = false;
    /** @type {string[]} */ const events = [];
    const denied = {}, warning = 'View settings could not be saved in this host';
    const storage = { setItem(/** @type {string} */ k, /** @type {string} */ v) {
      events.push(this === storage ? `${k}:${v}` : 'wrong receiver'); throw denied;
    } };
    const save = api.createSaver(storage, () => enabled, (/** @type {string} */ message) => {
      events.push(message);
      if (events.length === 2) save('nested', '2');
    });
    save('disabled', '0');
    assert.deepEqual(events, []);
    enabled = true;
    save('first', '1'); save('last', '3');
    assert.deepEqual(events, ['first:1', warning, 'nested:2', 'last:3']);
    const signal = {};
    const other = api.createSaver(storage, () => true, () => { throw signal; });
    assert.throws(() => other('throw', '4'), error => error === signal);
    other('again', '5');
    assert.deepEqual(events.slice(4), ['throw:4', 'again:5']);
  }
});

  await check('view zoom preserves native storage read and coercion order without prototype probes', async () => {
    /** @type {string[]} */
    const events = [];
    const zoom = new Proxy({ [Symbol.toPrimitive](/** @type {string} */ hint) { events.push(hint); return '3'; } }, {
      getPrototypeOf() { events.push('prototype'); throw new Error('unexpected prototype inspection'); },
    });
    const storage = {
      getItem(/** @type {string} */ key) {
        events.push(key);
        return key === 'wdos.view.zoom' ? /** @type {any} */ (zoom) : null;
      },
      setItem() { assert.fail('restore must not save'); },
    };
    const page = { zoom: 1, setZoom(/** @type {number} */ value) { events.push(`zoom:${value}`); } };
    const doc = { documentElement: {}, getElementById: () => null, addEventListener() {}, removeEventListener() {} };
    const control = bindViewControls({ page: /** @type {any} */ (page), document: /** @type {any} */ (doc), storage });
    try {
      await control.ready;
      assert.deepEqual(events, ['wdos.view.zoom', 'string', 'number', 'zoom:3', 'wdos.view.fullscreen']);
    } finally { control.dispose(); }
  });

  await check('sleep snapshot admission keeps the original host contract', () => checkSleepAdmission(validSleepSnapshot));
  await check('Lisp console batch retains Number mutation admission, query exclusions and public byte limit',async()=>{
    for(const [name,api] of await consoleBatchModules()){
      assert.equal(api.CONSOLE_BATCH_BYTES,3072);
      for(const value of [...Array.from({length:50},(_,i)=>i-5),null,undefined,false,true,'19',19n,NaN,Infinity,-0,1.5,{},Symbol('request')])
        assert.equal(api.isConsoleMutation(value),originalConsoleBatch.isConsoleMutation(value),name);
      for(const method of ['isConsoleMutation','encodeConsoleBatch','decodeConsoleDeferred','decodeConsoleBatch'])
        assert.equal(api[method].length,1,name);
    }
    assert.equal(consoleBatch.encodeConsoleBatch,generatedConsoleBatch.encodeConsoleBatch);
  });
  await check('Lisp console batch encodes exact little-endian envelopes and copied payloads across packet boundaries',async()=>{
    for(const [name,api] of await consoleBatchModules())for(const count of [0,1,2,100,384]){
      const commands=Array.from({length:count},(_,i)=>({request:19,bytes:count===384?new Uint8Array():Uint8Array.of(i&255,127,255)})),
        expected=originalConsoleBatch.encodeConsoleBatch(commands),packet=api.encodeConsoleBatch(commands);
      assert.deepEqual(packet,expected,name);assert.deepEqual(api.decodeConsoleBatch(packet),originalConsoleBatch.decodeConsoleBatch(expected),name);
      if(count&&count!==384){assert.ok(commands[0]);commands[0].bytes[0]=42;assert.equal(packet[8],0);}
    }
    const packet=consoleBatch.encodeConsoleBatch([{request:19,bytes:Uint8Array.of(1,2)}]);
    assert.deepEqual([...packet],[19,0,0,0,2,0,0,0,1,2]);
  });
  await check('Lisp console batch reduce/getter/iterator chronology and every encode stage refusal match original',async()=>{
    const expected=consoleBatchTrace(originalConsoleBatch);
    for(const [name,api] of await consoleBatchModules()){
      assert.deepEqual(consoleBatchTrace(api),expected,name);
      for(let fault=1;fault<=expected.events.length;fault++)
        assert.deepEqual(consoleBatchTrace(api,fault),consoleBatchTrace(originalConsoleBatch,fault),`${name} fault${fault}`);
    }
  });
  await check('Lisp console batch deferred decoding retains views, byte offsets, copies and 3068-byte admission',async()=>{
    for(const [name,api] of await consoleBatchModules()){
      for(const size of [0,1,3,4,5,100,3068,3069,3072]){
        const backing=new Uint8Array(size+8),packet=backing.subarray(4,4+size);if(size>=4)new DataView(packet.buffer,packet.byteOffset).setUint32(0,19,true);
        assert.deepEqual(api.decodeConsoleDeferred(packet),originalConsoleBatch.decodeConsoleDeferred(packet),name);
      }
      const packet=Uint8Array.of(19,0,0,0,1,2,3),result=api.decodeConsoleDeferred(packet);
      assert.deepEqual(result,{request:19,bytes:Uint8Array.of(1,2,3)});packet[4]=99;assert.equal(result.bytes[0],1);
      for(const request of [1,20,23,0xffffffff]){
        const packet=new Uint8Array(4);new DataView(packet.buffer).setUint32(0,request,true);
        assert.equal(api.decodeConsoleDeferred(packet),null);
      }
    }
  });
  await check('Lisp console batch rejects truncated/poisoned suffixes atomically and preserves bounded whole-envelope behavior',async()=>{
    for(const [name,api] of await consoleBatchModules()){
      const packet=api.encodeConsoleBatch([{request:19,bytes:Uint8Array.of(1,2,3)},{request:0,bytes:Uint8Array.of(4,5)}]);
      for(let length=0;length<=packet.length;length++){
        const partial=packet.slice(0,length);assert.deepEqual(api.decodeConsoleBatch(partial),originalConsoleBatch.decodeConsoleBatch(partial),name);
      }
      for(const [at,value] of /** @type {[number,number][]} */([[11,20],[15,0xffffffff]])){
        const poisoned=packet.slice();new DataView(poisoned.buffer).setUint32(at,value,true);
        assert.equal(api.decodeConsoleBatch(poisoned),null,name);
      }
      assert.equal(api.decodeConsoleBatch(new Uint8Array(3073)),null);
      assert.throws(()=>api.encodeConsoleBatch([{request:0,bytes:new Uint8Array(3065)}]),{name:'RangeError',message:'console batch exceeds its byte limit'});
    }
  });
  await check('Lisp console batch packet getter/slice chronology and decode-stage faults retain native diagnostics',async()=>{
    /** @param {any} api @param {string} method @param {number} fault */
    function run(api,method,fault=-1){
      const events=/** @type {any[]} */([]),refused={refused:true},
        bytes=method==='decodeConsoleBatch'?originalConsoleBatch.encodeConsoleBatch([{request:19,bytes:Uint8Array.of(7)}]):Uint8Array.of(19,0,0,0,7);
      /** @param {any[]} args */
      function record(...args){events.push(args);if(events.length===fault)throw refused;}
      const packet={get length(){record('length');return bytes.length;},get buffer(){record('buffer');return bytes.buffer;},
        get byteOffset(){record('offset');return bytes.byteOffset;},get byteLength(){record('byteLength');return bytes.byteLength;},
        get slice(){record('slice get');return /** @this {any} */function(/** @type {number} */start,/** @type {number|undefined} */end){
          assert.equal(this,packet);record('slice',start,end);return bytes.slice(start,end);
        };}};
      let result,error;try{result=api[method](packet);}catch(value){error=value===refused?'refused':/** @type {Error} */(value).constructor.name;}
      return {events,result,error};
    }
    for(const method of ['decodeConsoleBatch','decodeConsoleDeferred']){
      const expected=run(originalConsoleBatch,method);
      for(const [name,api] of await consoleBatchModules()){
        assert.deepEqual(run(api,method),expected,name);
        for(let fault=1;fault<=expected.events.length;fault++)assert.deepEqual(run(api,method,fault),run(originalConsoleBatch,method,fault),name);
      }
    }
  });
  await check('Lisp console batch native malformed inputs, reduce receipts and DataView bounds retain refusal classes',async()=>{
    /** @param {any} api @param {string} method @param {any} value */
    function run(api,method,value){try{return {result:api[method](value)};}catch(error){return {error:/** @type {Error} */(error).constructor.name};}}
    for(const [name,api] of await consoleBatchModules()){
      for(const value of [null,undefined,{},[null],[{request:19}],{reduce(){return 0;},*[Symbol.iterator](){}},
        [{request:0xffffffff,bytes:new Uint8Array()}],[{request:19,bytes:{length:1,0:7}}]])
        assert.deepEqual(run(api,'encodeConsoleBatch',value),run(originalConsoleBatch,'encodeConsoleBatch',value),name);
      for(const method of ['decodeConsoleBatch','decodeConsoleDeferred'])for(const value of [
        null,undefined,{},new Uint8Array(),{length:4,buffer:new ArrayBuffer(1),byteOffset:0,byteLength:1},
        {length:8,buffer:new ArrayBuffer(8),byteOffset:9,byteLength:8}])
        assert.deepEqual(run(api,method,value),run(originalConsoleBatch,method,value),name);
    }
  });
  await check('Lisp console batch sequential reentry leaves packets and decode state invocation-local',async()=>{
    /** @param {any} api */
    function run(api){
      let nested=false;const bytes=Uint8Array.of(1),command={request:19,get bytes(){
        if(!nested){nested=true;assert.deepEqual(api.decodeConsoleBatch(api.encodeConsoleBatch([{request:0,bytes:Uint8Array.of(9)}])),
          [{request:0,bytes:Uint8Array.of(9)}]);}
        return bytes;
      }};
      const first=api.encodeConsoleBatch([command]),second=api.encodeConsoleBatch([{request:0,bytes:Uint8Array.of(2)}]);
      return {first,second,decoded:api.decodeConsoleBatch(first),nested};
    }
    const expected=run(originalConsoleBatch);
    for(const [name,api] of await consoleBatchModules())assert.deepEqual(run(api),expected,name);
  });
  await check('Lisp console batch artifacts/maps import quietly with protocol inputs and no dispatcher/input/VM ownership',async()=>{
    const artifact=compileHostModule('console-batch');assert.equal(artifact.code,compileHostModule('console-batch').code);
    assert.deepEqual(JSON.parse(readFileSync(new URL('../src/host/console-batch.js.map',import.meta.url),'utf8')),artifact.map);
    assert.equal(artifact.map.sourcesContent[0],readFileSync(new URL('../host/console-batch.lisp',import.meta.url),'utf8'));
    await writeFile(join(temporary,'console-batch-no-effects.mjs'),`export * from ${JSON.stringify(runtimeURL)};
      export function hostDataView(){throw new Error("explicit codec only");}`);
    const api=await generatedOutput(compileHostModule('console-batch',{runtime:'./console-batch-no-effects.mjs'}).code);
    assert.equal(api.CONSOLE_BATCH_BYTES,3072);assert.throws(()=>api.encodeConsoleBatch([]),/explicit codec only/u);
    const source=readFileSync(new URL('../src/fs/console-batch.js',import.meta.url),'utf8');
    assert.match(source,/codec\.decodeConsoleBatch\(packet, CONSOLE_CONTROL, isConsoleQuery\)/u);
    assert.doesNotMatch(artifact.code,/hostJob|hostAwait|postMessage|readInput|ConsoleInput|Worker|navigator/u);
    assert.match(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),/\.\/src\/host\/console-batch\.js\.map/u);
  });
  await check('Lisp console batch complete codec callers preserve checksums without transport/hot-loop qualification',async()=>{
    const times=[];
    for(const [name,api] of await consoleBatchModules()){
      const start=performance.now();let sum=0;
      for(let i=0;i<1000;i++){const packet=api.encodeConsoleBatch([{request:19,bytes:Uint8Array.of(1,2,3)}]);
        sum+=api.decodeConsoleBatch(packet)[0].bytes.length;}
      assert.equal(sum,3000);times.push(`${name} ${(performance.now()-start).toFixed(2)}ms`);
    }
    console.log(`       1000 complete console codecs: ${times.join('; ')} (no VM transport/input/native rendering or performance qualification)`);
  });
  await check('anonymous two-argument callback preserves reflection and forwarding', () => checkPair(hostNamedCallback));
  await check('committed host code and maps match Lisp sources', () => { buildHost({check:true}); });
} finally {
  await rm(temporary, {recursive:true, force:true});
}
await report();
