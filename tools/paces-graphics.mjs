import { bitmapLimitChecks } from './bitmap-limits-checks.mjs';
/** F2: borrowed layers, program text, protected console and evaluator parity. */
import assert from 'node:assert/strict';
import { waitForGraphics } from './graphics-wait.mjs';
/** @typedef {import('./graphics-wait.mjs').GraphicsPhase} GraphicsPhase */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DisplayManager } from '../src/display/manager.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { TextDisplay } from '../src/display/text.js';
import { PixelDisplay } from '../src/display/pixel.js';
import { Sprite, SpriteDisplay } from '../src/display/sprite.js';
import { TileDisplay } from '../src/display/tile.js';
import { prepareCapture } from '../src/display/capture.js';
import { atlasFromDescriptor, loadFontAtlas } from '../src/display/font-atlas.js';
import { Graphics } from '../src/os/graphics.js';
import { Bitmaps } from '../src/os/bitmap.js';
import { Sprites, SPRITE } from '../src/os/sprites.js';
import { rgba, color as palette } from '../src/display/color.js';
import { createDisplaySystem, DEFAULT_STACK } from '../src/display/index.js';
import { Host, Machine, Memory, SYSCALL, ABI_VERSION } from '../src/os/index.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { ConsoleAliasProvider } from '../src/fs/providers/console-alias.js';
import { environmentSource } from '../src/os/user-config.js';
import { createRoot } from '../src/fs/root.js';
import { seedRoot } from '../src/fs/seed.js';
import { encodeFiles, FILE_KIND } from '../src/os/image-files.js';
import { createCogKernel } from '../src/cog/kernel.js';
import { createReplWorkerKernel } from '../src/wasm/repl-worker-kernel.js';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { APP_CONFIG } from './app-config.mjs';
import { CHECKER, CHECKER_PNG, nodePngInflate, fixturePng } from './images-fixtures.mjs';
import { createPngCodec, decodePng, encodePng, inspectPng, pngChunk, PNG_LIMITS } from '../src/os/png.js';
import { decodePng as glyphDecodePng } from './glyph-sheet.mjs';
import { ATLAS, check, group, makeKeyboard, makeContext, makeCanvas, makeWindow, makeDocument, pageOf, report } from './paces-fixtures.mjs';
import { COG_IMAGES, imagePath } from '../src/cog/images.js';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { COG_SOUNDS, soundPath } from '../src/cog/sounds.js';
import { RecordingAudioBackend } from '../src/os/audio-backend.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** @param {import('../src/fs/vfs.js').Vfs} vfs trusted test tree @param {string} path path @param {Uint8Array} bytes fixture */
async function putPng(vfs, path, bytes) {
  seedRoot(vfs, [[path, '']]);
  const fd = await vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(fd >= 0, path); assert.equal(await vfs.write(fd, bytes), bytes.length); assert.equal(await vfs.close(fd), 0);
}
/** @param {import('../src/fs/vfs.js').Vfs} vfs tree @param {string} path path */
async function pngBytes(vfs, path) {
  const fd = await vfs.open(path, OPEN.read); assert.ok(fd >= 0, path);
  const data = new Uint8Array(PNG_LIMITS.encoded + 1); let at = 0;
  try { for (;;) { const n = await vfs.read(fd, data.subarray(at)); assert.ok(n >= 0); if (!n) break; at += n; } }
  finally { assert.equal(await vfs.close(fd), 0); }
  return data.slice(0, at);
}
/** @returns {{ manager: DisplayManager, text: TextDisplay, keyboard: ReturnType<typeof makeKeyboard> }} stack */
function stack() {
  const keyboard = makeKeyboard();
  const manager = new DisplayManager();
  manager.registerType(1, (options) => new SolidColorDisplay(options));
  manager.registerType(2, (options) => new TextDisplay({ ...options, atlas: ATLAS, window: keyboard.window }));
  manager.registerType(3, (options) => new PixelDisplay(options));
  manager.registerType(5, (options) => new SpriteDisplay({ ...options, createCanvas: ()=>makeCanvas() }));
  manager.registerType(4, (options) => new TileDisplay({ ...options, createCanvas: ()=>makeCanvas() }));
  manager.reset({ 3: 2, 7: 1 });
  manager.layout(pageOf(640, 480));
  return { manager, text: /** @type {TextDisplay} */ (manager.display(3)), keyboard };
}
/** @param {Host} host host @param {number} op operation @param {number} target slot/ID @param {number} [value] value @returns {{ status: number, packet: Uint8Array, view: DataView }} reply */
function request(host, op, target, value = 0) {
  const packet = new Uint8Array(16);
  const view = new DataView(packet.buffer);
  view.setUint32(0, target, true);
  view.setUint32(4, value, true);
  view.setFloat64(8, value, true);
  host.memory.writeBytes(256, packet);
  const status = host.syscall(SYSCALL.graphics, op, 256, 16);
  packet.set(host.memory.readBytes(256, 16));
  return { status, packet, view };
}
group('graphics layers');
await bitmapLimitChecks();

await check('graphics deadline: cold entry may become ready after 15 seconds', async () => {
  let ms = 0;
  await waitForGraphics(() => ms >= 20000, async () => { ms += 1000; }, 'cold-start', () => ms);
  assert.equal(ms, 20000);
  await waitForGraphics(() => false, async () => true);
});
await check('graphics deadline: ordinary transitions still expire at 15 seconds', async () => {
  let ms = 0;
  await assert.rejects(waitForGraphics(() => ms >= 16000, async () => { ms += 1000; }, undefined, () => ms),
    /transition state did not arrive within 15000ms/u);
  assert.equal(ms, 15000);
});
await check('graphics deadline: missing cold readiness expires at 60 seconds', async () => {
  let ms = 0;
  await assert.rejects(waitForGraphics(() => false, async () => { ms += 1000; }, 'cold-start', () => ms),
    /cold-start state did not arrive within 60000ms/u);
  assert.equal(ms, 60000);
});
await check('graphics deadline: predicate and tick errors propagate unchanged', async () => {
  const failure = new Error('fixture failure');
  await assert.rejects(waitForGraphics(() => { throw failure; }, async () => {}), e => e === failure);
  await assert.rejects(waitForGraphics(() => false, async () => { throw failure; }), e => e === failure);
});
await check('sprite conversion retention: frame/tint changes including off-screen actors preserve hot surfaces', () => {
  const bitmaps = new Bitmaps(), controller = new Sprites(bitmaps);
  const images = Array.from({length:15}, () => bitmaps.add({
    width:64,height:96,data:new Uint8ClampedArray(64*96*4).fill(255),
  }));
  let uploads=0,clears=0;
  const plane=new SpriteDisplay({createCanvas:()=>{uploads++;return makeCanvas();}});
  plane.layout(pageOf(640,480));
  const clear=plane.clearAssets.bind(plane);
  plane.clearAssets=()=>{clears++;clear();};
  /** @type {number[]} */ const actors=[];
  try {
    for(let i=0;i<7;i++){
      const packet=new Uint8Array(8),v=new DataView(packet.buffer);
      const imageId=images[i<3?i:3+(i-3)*3];assert.ok(imageId);
      v.setUint32(0,imageId,true);
      controller.prepare(1,SPRITE.make,packet)();
      const id=v.getUint32(4,true),entry=controller.entries.get(id);assert.ok(entry);
      const sprite=entry.sprite;
      sprite.x=i<4?70+i*130:2000;sprite.y=180;plane.add(sprite);actors.push(id);
    }
    for(let frame=0;frame<30;frame++){
      for(let npc=0;npc<4;npc++){
        const packet=new Uint8Array(4);
        const imageId=images[3+npc*3+frame%3],actor=actors[npc+3];assert.ok(imageId);assert.ok(actor);
        new DataView(packet.buffer).setUint32(0,imageId,true);
        controller.prepare(actor,SPRITE.image,packet)();
      }
      plane.render(makeContext(),pageOf(640,480));
    }
    assert.equal(uploads,6);assert.equal(clears,0);
    assert.equal(plane.drawn,4);assert.equal(plane.culled,3);
    const packet=new Uint8Array([1,0,0,0,255,0,0,255]);
    const actor=actors[3];assert.ok(actor);controller.prepare(actor,SPRITE.tint,packet)();
    plane.render(makeContext(),pageOf(640,480));
    assert.equal(clears,0);assert.equal(uploads,7,'one new tint, not a whole layer upload');
    assert.equal(bitmaps.entries.size,15);
  } finally {plane.clear();controller.reset();bitmaps.reset();}
});
await check('tile origin: fractional native drawing/culling and portable capture share translation',()=>{
  const display=new TileDisplay({tileSize:1,cellSize:2,createCanvas:()=>makeCanvas(),
    image:{width:2,height:1,data:new Uint8ClampedArray([255,0,0,255,0,0,255,255])}});
  display.layout(pageOf(4,2));display.setCell(0,0,0);display.setCell(1,0,1);
  display.setOrigin(-0.5,0.25);
  const context=makeContext();
  /** @type {number[][]} */const rectangles=[];
  /** @param {unknown[]} args native draw arguments */
  const draw=(...args)=>{rectangles.push(args.slice(5).map(Number));};
  context.drawImage=draw;
  display.render(context,pageOf(4,2));
  assert.deepEqual(rectangles,[[-0.5,0.25,2,2],[1.5,0.25,2,2]]);
  const capture=prepareCapture(display,4,2);
  display.setOrigin(3,0);
  const expected=[255,0,0,255,0,0,255,255,0,0,255,255,0,0,0,0];
  assert.deepEqual([...capture().data],[...expected,...expected],'prepared capture retains the translated snapshot');
  display.render(makeContext(),pageOf(4,2));
  assert.equal(display.drawn,1);assert.equal(display.culled,1);
  assert.throws(()=>display.setOrigin(NaN,0));assert.throws(()=>display.setOrigin(0,1048577));
  assert.equal(display.originX,3);assert.equal(display.originY,0);
});
await check('tile origin: malformed packets and poisoned batch suffixes refuse before effects',()=>{
  const {manager,text}=stack(),g=new Graphics(manager,text);
  manager.setMode(0,4);
  const h=new Uint8Array(16),hv=new DataView(h.buffer);
  assert.equal(g.call(0,h),16);const id=hv.getUint32(4,true);
  /** @param {number} op operation @param {number} x origin @param {number} y origin */
  const packet=(op,x,y)=>{
    const bytes=new Uint8Array(24),v=new DataView(bytes.buffer);
    v.setUint32(0,id,true);v.setUint32(4,op,true);v.setFloat64(8,x,true);v.setFloat64(16,y,true);return bytes;
  };
  const d=/** @type {TileDisplay} */(manager.display(0));d.setCell(0,0,3);
  assert.equal(g.call(12,packet(431,-1.25,0.5)),0);
  const query=packet(430,0,0);assert.equal(g.call(12,query),24);
  assert.equal(new DataView(query.buffer).getFloat64(8,true),-1.25);
  const batch=new Uint8Array(56),v=new DataView(batch.buffer);
  v.setUint32(0,24,true);batch.set(packet(431,8,9),4);
  v.setUint32(28,24,true);batch.set(packet(431,Infinity,0),32);
  assert.equal(g.call(14,batch),STATUS.invalid);
  assert.equal(d.originX,-1.25);assert.equal(d.originY,0.5);assert.equal(d.cell(0,0),3);
  assert.equal(g.call(12,packet(431,0,0).subarray(0,23)),STATUS.invalid);
});
await check('F4 PNG codec: real Node PNG fixtures, deterministic writer, supported transparency and bounded malformed input', async () => {
  assert.deepEqual(readFileSync(join(ROOT,'tools/fixtures/images/checker.png')), Buffer.from(CHECKER_PNG));
  assert.deepEqual(await decodePng(CHECKER_PNG,nodePngInflate), CHECKER);
  assert.deepEqual(new Uint8ClampedArray(glyphDecodePng(CHECKER_PNG).rgba), CHECKER.data, 'independent existing glyph reader');
  assert.deepEqual(encodePng(CHECKER), CHECKER_PNG);
  /** @type {Array<[Uint8Array,number[]]>} */ const fixtures = [
    [fixturePng(0,1,1,[0,9]), [9,9,9,255]],
    [fixturePng(0,1,1,[0,9],undefined,[0,9]), [9,9,9,0]],
    [fixturePng(2,1,1,[0,7,8,9]), [7,8,9,255]],
    [fixturePng(2,1,1,[0,7,8,9],undefined,[0,7,0,8,0,9]), [7,8,9,0]],
    [fixturePng(3,1,1,[0,1],[255,0,0,7,8,9],[255,128]), [7,8,9,128]],
    [fixturePng(4,1,1,[0,9,128]), [9,9,9,128]],
    [fixturePng(6,1,1,[0,7,8,9,0]), [7,8,9,0]],
  ];
  for (const [png, rgba] of fixtures) {
    assert.deepEqual([...(await decodePng(png,nodePngInflate)).data],rgba);
    assert.deepEqual([...(await decodePng(png)).data],rgba,'bounded portable DEFLATE matches Node fixture');
  }
  const dynamicRows=[];
  for(let y=0;y<128;y++){dynamicRows.push(0);for(let x=0;x<128;x++)dynamicRows.push(x%13,y%17,9,255);}
  const dynamic=fixturePng(6,128,128,dynamicRows);
  assert.deepEqual((await decodePng(dynamic)).data,(await decodePng(dynamic,nodePngInflate)).data,'dynamic Huffman/LZ decode matches Node');
  const originals=Uint8Array.from({length:8*6*4},(_,i)=>(i*37+19)%256),stride=32;
  for(let filter=0;filter<5;filter++){
    const rows=[];
    for(let y=0;y<6;y++){
      rows.push(filter);
      for(let x=0;x<stride;x++){
        const at=y*stride+x,left=x>=4?originals[at-4]??0:0,up=y?originals[at-stride]??0:0,corner=y&&x>=4?originals[at-stride-4]??0:0;
        const p=left+up-corner,a=Math.abs(p-left),b=Math.abs(p-up),c=Math.abs(p-corner);
        const predictor=filter===0?0:filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):a<=b&&a<=c?left:b<=c?up:corner;
        rows.push(((originals[at]??0)-predictor)&255);
      }
    }
    const png=fixturePng(6,8,6,rows);
    assert.deepEqual((await decodePng(png)).data,new Uint8ClampedArray(originals),'filter '+filter);
    assert.deepEqual(glyphDecodePng(png).rgba,Buffer.from(originals),'independent filter '+filter);
  }
  /** @param {Uint8Array[]} parts extra chunks */const extra=(parts)=>{
    const chunks=[CHECKER_PNG.subarray(0,33),...parts,CHECKER_PNG.subarray(33)];
    const bytes=new Uint8Array(chunks.reduce((n,p)=>n+p.length,0));let at=0;for(const p of chunks){bytes.set(p,at);at+=p.length;}return bytes;
  };
  await assert.rejects(decodePng(extra([pngChunk('iCCP',new Uint8Array(1000))])),'compressed auxiliary payload refuses');
  await assert.rejects(decodePng(extra(Array.from({length:257},()=>pngChunk('gAMA',new Uint8Array([0,0,177,143]))))),'chunk count refuses');
  const crc = CHECKER_PNG.slice(); crc[40] = (crc[40] ?? 0) ^ 1;
  const header = new Uint8Array(13); const view = new DataView(header.buffer);
  view.setUint32(0,4097); view.setUint32(4,1); header[8]=8;header[9]=6;
  const bombHeader = CHECKER_PNG.slice(); bombHeader.set(pngChunk('IHDR',header),8);
  const unsupported = CHECKER_PNG.slice(); header[8]=16;view.setUint32(0,2);view.setUint32(4,2);unsupported.set(pngChunk('IHDR',header),8);
  for (const bad of [new Uint8Array(50),CHECKER_PNG.slice(0,-1),crc,bombHeader,unsupported,new Uint8Array(PNG_LIMITS.encoded+1)]) {
    await assert.rejects(decodePng(bad,nodePngInflate));
  }
  await assert.rejects(decodePng(fixturePng(6,1,1,new Array(100000).fill(0)),nodePngInflate), 'inflation bomb');
  await assert.rejects(decodePng(fixturePng(3,1,1,[0,2],[1,2,3]),nodePngInflate), 'bad palette index');
  await assert.rejects(decodePng(fixturePng(6,1,1,[5,1,2,3,4]),nodePngInflate), 'bad filter');
});
await check('bitmap-limit: pending PNG and RGBA share the 256th slot and release it once',async()=>{
  const vfs=createRoot(); await putPng(vfs,'/home/Ship.png',CHECKER_PNG);
  const host = new Host({memory:new Memory(),terminal:{print(){},clear(){}},vfs});
  const b=host._graphics.bitmaps;
  host.bitmapFiles.codec=createPngCodec({bitmap:null,inflate:nodePngInflate});
  const path=new TextEncoder().encode('/home/Ship.png');
  const packet=new Uint8Array(16+path.length), view=new DataView(packet.buffer);
  view.setUint32(0,256,true);view.setUint32(4,1,true);view.setUint32(8,207,true);packet.set(path,16);
  const load=()=>{host.memory.writeBytes(256,packet);return host.syscall(31,15,256,packet.length);};
  try {
    for(let i=0;i<255;i++)b.add({width:1,height:1,data:new Uint8ClampedArray(4)},256);
    assert.equal(load(),STATUS.pending);assert.equal(b.reservedEntries,1);
    assert.throws(()=>b.begin(1,1,256),/quota/u);
    assert.throws(()=>b.room(1,1,1),/quota/u);
    let status=load();
    for(let i=0;i<1000&&status===STATUS.pending;i++){await new Promise(r=>setTimeout(r,1));status=load();}
    assert.equal(status,packet.length);assert.equal(b.entries.size,256);assert.equal(b.reservedEntries,0);
    const reply=host.memory.readBytes(256,packet.length).slice(), result=new DataView(reply.buffer);
    assert.equal(result.getUint32(0,true),256);b.release(result.getUint32(12,true));
    const id=b.begin(1,1,256);b.open(id).filled=4;
    assert.throws(()=>b.room(1,1,1),/quota/u);b.finish(id,true);assert.equal(b.entries.size,256);
    b.release(id);assert.equal(load(),STATUS.pending);assert.ok(host.cancelBitmapFiles());
    assert.equal(b.reservedEntries,0);assert.equal(b.reservedBytes,0);
  } finally {host.closeFiles();}
  assert.equal(b.bytes,0);assert.equal(b.references.size,0);
});
await check('F4 PNG raw Host: refused private close quarantines one FD and recovery retries without publishing images',async()=>{
  const vfs=createRoot(),provider=new MemoryProvider();vfs.remount('/home',provider);
  await putPng(vfs,'/home/Ship.png',CHECKER_PNG);
  const close=provider.close.bind(provider);let fail=true,attempts=0;
  provider.close=fd=>{attempts++;return fail?STATUS.invalid:close(fd);};
  const host=new Host({memory:new Memory(),terminal:{print(){},clear(){}},vfs});
  const path=new TextEncoder().encode('/home/Ship.png'),packet=new Uint8Array(path.length+12),view=new DataView(packet.buffer);
  view.setUint32(0,1,true);view.setUint32(4,207,true);packet.set(path,12);
  const call=()=>{host.memory.writeBytes(256,packet);return host.syscall(31,12,256,packet.length);};
  /** @type {number} */let status=call();
  for(let i=0;i<1000&&status===STATUS.pending;i++){await new Promise(resolve=>setTimeout(resolve,1));status=call();}
  assert.equal(status,STATUS.invalid);assert.equal(attempts,1);
  assert.equal(vfs.openHandles,1);assert.ok(host.bitmapFiles.blockedClose);
  assert.equal(call(),STATUS.invalid,'no additional FD opens while one refused close is quarantined');
  assert.equal(vfs.openHandles,1);assert.equal(host._graphics.bitmaps.entries.size,0);
  assert.equal(host._graphics.bitmaps.reservedEntries,0);
  fail=false;host.closeFiles();
  for(let i=0;i<1000&&host.bitmapFiles.blockedClose;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(vfs.openHandles,0);assert.equal(attempts,2,'one explicit recovery retry');
});
await check('F4 PNG native cancellation: replacement Hosts cannot accumulate abandoned decode jobs',async()=>{
  const vfs=createRoot();await putPng(vfs,'/home/Ship.png',CHECKER_PNG);
  /** @type {()=>void} */let release=()=>{};const gate=new Promise(resolve=>{release=()=>resolve(undefined);});
  let decodes=0,closes=0,canvases=0;
  const codec=createPngCodec({bitmap:/** @type {any} */(async()=>{decodes++;await gate;return {width:2,height:2,close(){closes++;}};}),
    canvas:/** @type {any} */(()=>{canvases++;return {width:2,height:2,getContext(){return {drawImage(){},getImageData(){return {data:CHECKER.data.slice()};}};}};} )});
  const hosts=Array.from({length:5},()=>new Host({memory:new Memory(),terminal:{print(){},clear(){}},vfs}));
  const path=new TextEncoder().encode('/home/Ship.png'),packet=new Uint8Array(path.length+12),view=new DataView(packet.buffer);
  view.setUint32(0,1,true);view.setUint32(4,207,true);packet.set(path,12);
  /** @param {Host} host owner */const call=host=>{host.memory.writeBytes(256,packet);return host.syscall(31,12,256,packet.length);};
  try {
    for(const host of hosts.slice(0,4)){host.bitmapFiles.codec=codec;assert.equal(call(host),STATUS.pending);}
    for(let i=0;i<1000&&decodes<4;i++)await new Promise(resolve=>setTimeout(resolve,1));
    assert.equal(decodes,4);
    for(const host of hosts.slice(0,4))host.closeFiles();
    const replacement=/** @type {Host} */(hosts[4]);
    assert.equal(call(replacement),STATUS.invalid,'cancelled native promises still occupy their bounded slots');
    assert.equal(replacement.bitmapFiles.opens,0);
    release();
    for(let i=0;i<1000&&hosts.some(h=>h.bitmapFiles.active);i++)await new Promise(resolve=>setTimeout(resolve,1));
    assert.equal(closes,4);
    assert.equal(canvases,0,'late cancelled bitmaps close without allocating a readback surface');
    for(const host of hosts.slice(0,4))assert.equal(host._graphics.bitmaps.entries.size,0,'late native planes cannot resurrect old owners');
    /** @type {number} */let status=call(replacement);
    for(let i=0;i<1000&&status===STATUS.pending;i++){await new Promise(resolve=>setTimeout(resolve,1));status=call(replacement);}
    assert.equal(status,packet.length,'completed cancellation releases capacity for a new owner');
    assert.equal(vfs.openHandles,0);
  } finally {release();for(const host of hosts)host.closeFiles();}
});
await check('F4 PNG raw Host: owned async requests, retry delivery, encoding preflight, quotas and late cancellation', async () => {
  const vfs=createRoot(),terminal={print(){},clear(){}};
  await putPng(vfs,'/home/Ship.png',CHECKER_PNG);
  await putPng(vfs,'/home/keep.png',new Uint8Array([1,2,3]));
  const host=new Host({memory:new Memory(),terminal,vfs});
  const codec=createPngCodec({bitmap:null,inflate:nodePngInflate});
  /** @param {number} op operation @param {number} target ID @param {string} path path */
  const packet=(op,target,path)=>{
    const encoded=new TextEncoder().encode(path),bytes=new Uint8Array(12+encoded.length),view=new DataView(bytes.buffer);
    view.setUint32(0,target,true);view.setUint32(4,op,true);bytes.set(encoded,12);return bytes;
  };
  /** @param {Uint8Array} bytes request @param {number} [address] reply address */
  const call=(bytes,address=256)=>{
    host.memory.writeBytes(address,bytes);return host.syscall(31,12,address,bytes.length);
  };
  /** @param {Uint8Array} bytes request */
  const finish=async(bytes)=>{
    for(let i=0;i<1000;i++){
      const status=call(bytes);
      if(status!==STATUS.pending)return status;
      await new Promise(resolve=>setTimeout(resolve,1));
    }
    throw new Error('PNG join did not finish');
  };
  /** @type {()=>void} */ let resume=()=>{};
  const gate=new Promise(resolve=>{resume=()=>resolve(undefined);});
  host.bitmapFiles.codec={...codec,async decode(bytes){const image=await codec.decode(bytes);await gate;return image;}};
  const request=packet(207,1,'~/Ship.png');
  assert.equal(call(request),STATUS.pending);
  for(let i=0;i<1000&&host.bitmapFiles.decodes===0;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(host.bitmapFiles.decodes,1);
  assert.equal(host._graphics.bitmaps.reservedEntries,1);
  const reservedIds=[];
  for(let i=0;i<63;i++)reservedIds.push(host._graphics.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)}));
  assert.throws(()=>host._graphics.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)}));
  for(const reserved of reservedIds)host._graphics.bitmaps.release(reserved);
  assert.equal(vfs.openHandles,0,'input closes before decoder wait');
  assert.equal(await host.imageApply(encodeFiles([{path:'/etc/refused-png',kind:FILE_KIND.file,data:new Uint8Array([1])}])),STATUS.readOnly);
  assert.ok(host.bitmapFiles.active,'refused restore preserves provisional decoding');
  await putPng(vfs,'/home/Ship.png',encodePng({width:1,height:1,data:new Uint8ClampedArray([9,8,7,255])}));
  host.memory.writeBytes(256,new Uint8Array(2000).fill(99));
  assert.equal(call(request),STATUS.pending,'retry joins owned original bytes');
  resume();
  assert.equal(await finish(request),request.length);
  const reply=host.memory.readBytes(256,request.length).slice(),id=new DataView(reply.buffer).getUint32(8,true);
  assert.deepEqual(host._graphics.bitmaps.get(id).data,CHECKER.data,'file changes cannot change the accepted snapshot');
  assert.equal(host.bitmapFiles.opens,1);assert.equal(host.bitmapFiles.decodes,1);
  assert.equal(host.bitmapFiles.active,null);
  host.bitmapFiles.codec={...codec,encode(){throw new Error('injected encoder error');}};
  const opens=host.bitmapFiles.opens;
  assert.equal(await finish(packet(208,id,'/home/keep.png')),STATUS.invalid);
  assert.deepEqual(await pngBytes(vfs,'/home/keep.png'),new Uint8Array([1,2,3]));
  assert.equal(host.bitmapFiles.opens,opens,'encoder failure never opens/truncates output');
  host.bitmapFiles.codec={...codec,encode(){return CHECKER_PNG.slice(0,-1);}};
  assert.equal(await finish(packet(208,id,'/home/keep.png')),STATUS.invalid);
  assert.deepEqual(await pngBytes(vfs,'/home/keep.png'),new Uint8Array([1,2,3]));
  host.bitmapFiles.codec=codec;
  vfs.mount('/home/stdio-alias',new ConsoleAliasProvider(OPEN.read,{read:()=>0}));
  const beforeAlias=host.bitmapFiles.opens;
  assert.equal(call(packet(207,1,'/home/stdio-alias')),STATUS.invalid);
  assert.equal(host.bitmapFiles.opens,beforeAlias,'trusted provider identity refuses aliases before an input owner/FD is acquired');
  await putPng(vfs,'/home/TooBig.png',new Uint8Array(PNG_LIMITS.encoded+1));
  const decodedBefore=host.bitmapFiles.decodes;
  assert.equal(await finish(packet(207,1,'/home/TooBig.png')),STATUS.invalid);
  assert.equal(host.bitmapFiles.decodes,decodedBefore,'encoded limit refuses before decode');
  assert.equal(host._graphics.bitmaps.reservedBytes,0);
  assert.equal(await finish(packet(208,id,'/tmp/saved.png')),packet(208,id,'/tmp/saved.png').length);
  assert.deepEqual(await pngBytes(vfs,'/tmp/saved.png'),CHECKER_PNG);
  const large=host._graphics.bitmaps.add({width:4096,height:1024,data:new Uint8ClampedArray(16777216)});
  assert.equal(call(packet(208,large,'/home/keep.png')),STATUS.invalid,'PNG export size refuses before any encoder allocation');
  assert.deepEqual(await pngBytes(vfs,'/home/keep.png'),new Uint8Array([1,2,3]));
  host._graphics.bitmaps.release(large);
  /** @type {()=>void} */ let cancelResume=()=>{};
  const cancelGate=new Promise(resolve=>{cancelResume=()=>resolve(undefined);});
  host.bitmapFiles.codec={...codec,async decode(bytes){await cancelGate;return codec.decode(bytes);}};
  const late=packet(207,1,'/home/Ship.png');
  assert.equal(call(late),STATUS.pending);
  const ownedCount=host._graphics.bitmaps.entries.size;
  assert.equal(host.cancelBitmapFiles(),true);
  cancelResume();
  for(let i=0;i<1000&&host.bitmapFiles.active;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(host._graphics.bitmaps.entries.size,ownedCount,'cancelled decode cannot publish an ID');
  assert.equal(host._graphics.bitmaps.reservedEntries,0);assert.equal(host._graphics.bitmaps.reservedBytes,0);
  host.bitmapFiles.codec=codec;
  const quotaIds=[];
  for(let i=host._graphics.bitmaps.entries.size;i<64;i++)quotaIds.push(host._graphics.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)}));
  assert.equal(call(packet(207,1,'/home/Ship.png')),STATUS.invalid);
  assert.equal(host.bitmapFiles.active,null);
  for(const q of quotaIds)host._graphics.bitmaps.release(q);
  host.closeFiles();assert.equal(host._graphics.bitmaps.bytes,0);assert.equal(vfs.openHandles,0);
});
await check('F4 PNG raw Host: late private opens/reads/writes and pending encoder snapshot have bounded exactly-once cleanup',async()=>{
  for(const kind of ['open','read','write','encode']) {
    const vfs=createRoot(),provider=new MemoryProvider();vfs.remount('/home',provider);
    await putPng(vfs,'/home/Ship.png',CHECKER_PNG);await putPng(vfs,'/home/keep.png',new Uint8Array([1,2,3]));
    const nativeOpen=provider.open.bind(provider),nativeRead=provider.read.bind(provider),nativeWrite=provider.write.bind(provider),nativeClose=provider.close.bind(provider);
    /** @type {()=>void} */let release=()=>{};const gate=new Promise(resolve=>{release=()=>resolve(undefined);});
    let triggered=false,closes=0,writes=0;
    provider.close=(fd)=>{closes++;return nativeClose(fd);};
    if(kind==='open')provider.open=/** @type {any} */(
      /** @param {string} path @param {number} flags */async(path,flags)=>{if(!triggered){triggered=true;await gate;}return nativeOpen(path,flags);});
    if(kind==='read')provider.read=/** @type {any} */(
      /** @param {number} fd @param {Uint8Array} bytes */async(fd,bytes)=>{const n=nativeRead(fd,bytes);if(!triggered){triggered=true;await gate;}return n;});
    if(kind==='write')provider.write=/** @type {any} */(
      /** @param {number} fd @param {Uint8Array} bytes */async(fd,bytes)=>{writes++;const n=nativeWrite(fd,bytes);if(!triggered){triggered=true;await gate;}return n;});
    const host=new Host({memory:new Memory(),terminal:{print(){},clear(){}},vfs});
    const codec=createPngCodec({bitmap:null,inflate:nodePngInflate});host.bitmapFiles.codec=codec;
    const source={width:kind==='write'?128:1,height:kind==='write'?128:1,data:new Uint8ClampedArray(kind==='write'?65536:4)};
    source.data.set([11,22,33,255]);const id=host._graphics.bitmaps.add(source);
    if(kind==='encode')host.bitmapFiles.codec={...codec,async encode(image){triggered=true;await gate;return encodePng(image);}};
    const op=kind==='open'||kind==='read'?207:208,path=op===207?'/home/Ship.png':'/home/keep.png';
    const text=new TextEncoder().encode(path),packet=new Uint8Array(text.length+12),view=new DataView(packet.buffer);
    view.setUint32(0,op===207?1:id,true);view.setUint32(4,op,true);packet.set(text,12);
    const call=()=>{host.memory.writeBytes(256,packet);return host.syscall(31,12,256,packet.length);};
    assert.equal(call(),STATUS.pending);
    for(let i=0;i<1000&&!triggered;i++)await new Promise(resolve=>setTimeout(resolve,1));
    assert.ok(triggered,kind);
    if(kind==='encode') {
      source.data[0]=99;host._graphics.bitmaps.release(id);release();
      /** @type {number} */let status=STATUS.pending;
      for(let i=0;i<1000&&status===STATUS.pending;i++){await new Promise(resolve=>setTimeout(resolve,1));status=call();}
      assert.equal(status,packet.length);
      assert.deepEqual([...(await decodePng(await pngBytes(vfs,path))).data],[11,22,33,255],'encoder keeps an owned source snapshot');
    } else {
      if(kind==='read')assert.equal(await host.imageApply(encodeFiles([])),0);
      else host.closeFiles();
      release();
      for(let i=0;i<1000&&host.bitmapFiles.active;i++)await new Promise(resolve=>setTimeout(resolve,1));
      assert.equal(host._graphics.bitmaps.entries.size,0,kind);
      assert.equal(host._graphics.bitmaps.reservedEntries,0);
      assert.equal(vfs.openHandles,0,kind);
      assert.equal(closes,1,'private fd closes once, including an open arriving after halt');
      if(kind==='write') {
        assert.equal(writes,1,'no late suffix writes after cancellation');
        assert.equal((await pngBytes(vfs,path)).length,65536,'ordinary provider may retain its accepted prefix');
      }
    }
    host.closeFiles();
  }
});
await check('F4 PNG codec: native injection is preflighted, owns readback and closes bitmap/canvas on success or failure',async()=>{
  let creates=0,closes=0;/** @type {ImageBitmapOptions|undefined} */ let options;
  const surface={width:2,height:2,getContext(){return {drawImage(){},getImageData(){return {data:CHECKER.data.slice()};}};}};
  const codec=createPngCodec({inflate:nodePngInflate,
    bitmap:/** @type {typeof createImageBitmap} */(/** @type {unknown} */(
      /** @param {Blob} _blob @param {ImageBitmapOptions} opt */ async(_blob,opt)=>{creates++;options=opt;return {width:2,height:2,close(){closes++;}};})),
    canvas:/** @type {any} */(()=>surface)});
  assert.deepEqual((await codec.decode(CHECKER_PNG)).data,CHECKER.data);
  assert.deepEqual(options,{premultiplyAlpha:'none',colorSpaceConversion:'none'});
  assert.equal(closes,1);assert.equal(surface.width,0);assert.equal(surface.height,0);
  await assert.rejects(codec.decode(fixturePng(6,1,1,new Array(100000).fill(0))));
  assert.equal(creates,1,'inflation bomb refuses BEFORE native decoder');
  const failed=createPngCodec({inflate:nodePngInflate,
    bitmap:/** @type {any} */(async()=>({width:2,height:2,close(){closes++;}})),
    canvas:()=>{throw new Error('readback failure');}});
  await assert.rejects(failed.decode(CHECKER_PNG));assert.equal(closes,2,'native resource closes on failed readback');
  const readback=CHECKER.data.slice();readback.set([0,0,0,0],8);readback[5]=254;
  const rounded=createPngCodec({inflate:nodePngInflate,
    bitmap:/** @type {any} */(async()=>({width:2,height:2,close(){closes++;}})),
    canvas:/** @type {any} */(()=>({width:2,height:2,getContext(){return {drawImage(){},getImageData(){return {data:readback.slice()};}};}}))});
  const actual=await rounded.decode(CHECKER_PNG);
  assert.deepEqual([...actual.data.subarray(8,12)],[0,0,0,0],'native alpha0 hidden RGB loss is an accepted readback policy');
  assert.ok(Math.abs((actual.data[5]??0)-(CHECKER.data[5]??0))<=2,'modeled alpha128 premultiply/unpremultiply quantization tolerance');
  assert.equal(actual.data[7],128);assert.equal(CHECKER.data[10],9,'native policy does not normalize pure source data');
});
await check('F4 PNG actual headless CLI runs the finite load/crop/save example without graphics or REPL',()=>{
  const result=spawnSync(process.execPath,['bin/wdos.mjs','docs/examples/bitmap-png.lisp'],{cwd:ROOT,encoding:'utf8',timeout:30000});
  assert.ifError(result.error);assert.equal(result.status,0,result.stdout+result.stderr);
  assert.equal(result.stdout,'(2 2 #t)\n');assert.equal(result.stderr,'');
});
await check('F4 raw Host: headless bitmap quotas, owned snapshots, foreign IDs and teardown', async () => {
  const terminal = { print() {}, clear() {} };
  const host = new Host({ memory: new Memory(), terminal, vfs: createRoot() });
  /** @param {number} target ID @param {number} op operation @param {number[]} words words @param {number} [request] request */
  const call = (target, op, words, request = 12) => {
    const packet = new Uint8Array(8 + words.length * 4);
    const view = new DataView(packet.buffer);
    view.setUint32(0, target, true); view.setUint32(4, op, true);
    words.forEach((word, i) => view.setUint32(8 + i * 4, word, true));
    host.memory.writeBytes(256, packet);
    const status = host.syscall(31, request, 256, packet.length);
    packet.set(host.memory.readBytes(256, packet.length));
    return { status, packet, view };
  };
  const made = call(1, 200, [2, 2, 0x00895631, 0]);
  assert.equal(made.status, 24);
  const id = made.view.getUint32(20, true);
  assert.deepEqual([...call(id, 202, [0, 0, 0, 0]).packet.subarray(20)], [49, 86, 137, 0]);
  assert.equal(call(id, 200, [1, 1, 0, 0]).status, STATUS.invalid, 'creation sentinel is exact');
  const before = host._graphics.bitmaps.bytes;
  for (const words of [[0, 1, 0, 0], [4097, 1, 0, 0], [4096, 4096, 0, 0], [1, 1, 0, 1]]) {
    assert.equal(call(1, 200, words).status, STATUS.invalid);
    assert.equal(host._graphics.bitmaps.bytes, before);
  }
  const region = call(id, 203, [-1, -1, 3, 3, 0]);
  assert.equal(region.status, 28);
  const crop = region.view.getUint32(24, true);
  assert.deepEqual([...call(crop, 202, [0, 0, 0, 0]).packet.subarray(20)], [0, 0, 0, 0]);
  assert.deepEqual([...call(crop, 202, [1, 1, 0, 0]).packet.subarray(20)], [49, 86, 137, 0]);
  assert.equal(call(id, 205, [0]).status, 12);
  assert.equal(call(id, 205, [0]).status, STATUS.invalid);
  assert.equal(call(id, 201, [0, 0]).status, STATUS.invalid);
  assert.equal(call(crop, 201, [0, 0]).status, 16, 'region has independent ownership');
  const other = new Host({ memory: new Memory(), terminal, vfs: createRoot() });
  other.memory.writeBytes(256, made.packet.slice().fill(0, 20));
  // New Host acquisitions cannot reuse the original Host's numerical authority.
  assert.equal(other.syscall(31, 12, 256, 24), 24);
  const otherId = new DataView(other.memory.readBytes(256, 24).slice().buffer).getUint32(20, true);
  assert.notEqual(otherId, id);
  assert.notEqual(otherId, crop);
  other.memory.writeBytes(256, call(crop, 201, [0, 0]).packet);
  assert.equal(other.syscall(31, 12, 256, 16), STATUS.invalid);
  const denied = encodeFiles([{ path: '/etc/no-f4', kind: FILE_KIND.file, data: new Uint8Array([1]) }]);
  assert.equal(await host.imageApply(denied), STATUS.readOnly);
  assert.equal(call(crop, 201, [0, 0]).status, 16);
  assert.equal(await host.imageApply(encodeFiles([])), 0);
  assert.equal(call(crop, 201, [0, 0]).status, STATUS.invalid);
  assert.equal(host._graphics.bitmaps.bytes, 0);
  const ids = [];
  for (let i = 0; i < 64; i++) ids.push(call(1, 200, [1, 1, 0, 0]).view.getUint32(20, true));
  assert.equal(call(1, 200, [1, 1, 0, 0]).status, STATUS.invalid);
  assert.equal(host._graphics.bitmaps.entries.size, 64);
  assert.equal(host._fds.size, 0);
  for (const owned of ids) assert.equal(call(owned, 205, [0]).status, 12);
  for (let i = 0; i < 2; i++) assert.equal(call(1, 200, [4096, 1024, 0, 0]).status, 24);
  assert.equal(call(1, 200, [1, 1, 0, 0]).status, STATUS.invalid, '32 MiB backing quota');
  host.closeFiles(); other.closeFiles();
  assert.equal(host._graphics.bitmaps.bytes, 0);
});
await check('F3 raw host: owned bytes, whole-envelope preflight, pen sequencing, queries and lifecycle', async () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  request(host, 2, 0, 3);
  const layer = /** @type {PixelDisplay} */ (manager.display(0));
  const id = request(host, 0, 0).view.getUint32(4, true);
  const descriptors = host._fds.size;
  /** @param {number} op operation @param {Uint8Array} bytes payload @param {number} [target] ID */
  const packet = (op, bytes, target = id) => {
    const out = new Uint8Array(8 + bytes.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, target, true); view.setUint32(4, op, true); out.set(bytes, 8);
    return out;
  };
  /** @param {Uint8Array} bytes packet @param {number} [op] request */
  const call = (bytes, op = 12) => {
    host.memory.writeBytes(256, bytes);
    const status = host.syscall(31, op, 256, bytes.length);
    bytes.set(host.memory.readBytes(256, bytes.length));
    return status;
  };
  const pen = packet(103, new Uint8Array([10, 20, 30, 128]));
  const point = packet(105, new Uint8Array(16));
  assert.equal(call(pen, 13), 0);
  assert.equal(call(point, 13), 0);
  host.memory.writeBytes(256, new Uint8Array(100));
  const query = packet(104, new Uint8Array(16));
  assert.equal(call(query), 24);
  assert.deepEqual(layer.pixel(0, 0), rgba(10, 20, 30, 128), 'pen and point preserve execution order in one batch');
  assert.equal(query[16], 1);
  assert.deepEqual([...query.subarray(20)], [10, 20, 30, 128]);
  layer.setPixel(0, 0, palette.white);
  assert.deepEqual([...query.subarray(20)], [10, 20, 30, 128], 'query bytes are an owned snapshot');
  /** @param {Uint8Array[]} commands commands @returns {Uint8Array} envelope */
  const envelope = (commands) => {
    const out = new Uint8Array(commands.reduce((n, c) => n + c.length + 4, 0));
    const view = new DataView(out.buffer);
    let at = 0;
    for (const command of commands) { view.setUint32(at, command.length, true); out.set(command, at + 4); at += command.length + 4; }
    return out;
  };
  const badColor = packet(105, new Uint8Array(16));
  badColor[16] = 2;
  const badLine = packet(106, new Uint8Array(24));
  new DataView(badLine.buffer).setInt32(16, 65537, true);
  const badPoly = packet(109, new Uint8Array(12));
  new DataView(badPoly.buffer).setUint32(8, 128, true);
  for (const bad of [badColor, badLine, badPoly, point.slice(0, -1), packet(105, new Uint8Array(16), 0xffffffff),
    packet(105, new Uint8Array(16), request(host, 0, 7).view.getUint32(4, true)), packet(1, new Uint8Array(8))]) {
    const batch = envelope([pen, point, bad]);
    layer.penColor = palette.green;
    assert.equal(call(batch, 14), STATUS.invalid);
    assert.deepEqual(layer.penColor, palette.green);
    assert.deepEqual(layer.pixel(0, 0), palette.white, 'invalid suffix cannot blend valid prefix');
    assert.equal(call(batch.slice(0, -1), 14), STATUS.invalid);
  }
  const absent = new Graphics(null);
  assert.equal(absent.call(12, point), STATUS.invalid);
  const unavailable = stack();
  unavailable.manager.layout(pageOf(4097, 10));
  const unavailableHost = new Host({ memory: new Memory(), terminal: unavailable.text });
  const old = unavailable.manager.display(0);
  assert.equal(request(unavailableHost, 2, 0, 3).status, STATUS.invalid);
  assert.equal(unavailable.manager.display(0), old, 'over-limit mode selection does not detach existing layer');
  unavailableHost.closeFiles();
  const original = layer._data.slice();
  layer.setPixel(10, 10, palette.blue);
  for (const [w, h] of /** @type {Array<[number, number]>} */ ([[0, 0], [17, 13], [640, 480]])) {
    manager.layout(pageOf(w, h, 3));
    const size = packet(101, new Uint8Array(8));
    assert.equal(call(size), 16);
    assert.deepEqual([new DataView(size.buffer).getUint32(8, true), new DataView(size.buffer).getUint32(12, true)], [Math.max(1, w), Math.max(1, h)]);
    assert.deepEqual(layer.pixel(0, 0), palette.white);
  }
  assert.deepEqual(layer._data.subarray(0, 4), original.subarray(0, 4));
  assert.deepEqual(layer.pixel(10, 10), palette.clear, 'cropped pixels are lost, unlike F2 clipped text backing');
  manager.layout(pageOf(17.6, 13.4, 4));
  const fractional = packet(101, new Uint8Array(8));
  assert.equal(call(fractional), 16);
  assert.deepEqual([new DataView(fractional.buffer).getUint32(8, true), new DataView(fractional.buffer).getUint32(12, true)], [18, 13], 'logical pixels round actual CSS geometry, never DPR or text cells');
  manager.layout(pageOf(640, 480));
  const dimensions = [layer.width, layer.height, layer._data];
  assert.throws(() => layer.layout(pageOf(4097, 10)), RangeError);
  assert.throws(() => layer.layout(pageOf(4096, 4096)), RangeError);
  assert.deepEqual([layer.width, layer.height, layer._data], dimensions);
  assert.equal(host._fds.size, descriptors, 'no incidental console descriptor');
  assert.equal(request(host, 2, 7, 3).status, 0);
  const backdropId = request(host, 0, 7).view.getUint32(4, true);
  assert.equal(request(host, 4, backdropId, 0.25).status, 0);
  const pixelBackdrop = packet(101, new Uint8Array(8), backdropId);
  const denied = encodeFiles([{ path: '/etc/pixel-no', kind: FILE_KIND.file, data: new Uint8Array([1]) }]);
  assert.equal(await host.imageApply(denied), STATUS.readOnly);
  assert.equal(call(query), 24, 'refused restore keeps handle valid');
  assert.equal(call(pixelBackdrop), 16, 'refused restore retains pixel backdrop');
  assert.equal(manager.display(7).alpha, 0.25);
  assert.equal(await host.imageApply(encodeFiles([])), 0);
  assert.equal(call(query), STATUS.invalid);
  assert.equal(call(pixelBackdrop), STATUS.invalid);
  assert.equal(manager.display(7).mode, 1);
  assert.deepEqual(/** @type {SolidColorDisplay} */ (manager.display(7)).color, palette.black);
  assert.equal(manager.display(7).alpha, 1, 'pixel backdrop resets, unlike current-solid restore preservation');
  assert.equal(manager.display(0).mode, 0);
  assert.equal(manager.display(3), text);
  host.closeFiles();
});
await check('text transport: literal cells, style, tabs, clipping, scrolling, resize and atomic batches', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  request(host, 2, 0, 2);
  const layer = /** @type {TextDisplay} */ (manager.display(0));
  const id = request(host, 0, 0).view.getUint32(4, true);
  const state = [text.column, text.row, text.color, text.selectedBackgroundColor, text.inverse, text.history, text.consoleInput.mode];
  /** @param {number} op drawing operation @param {Uint8Array} bytes payload @param {number} [target] ID @returns {Uint8Array} packet */
  const packet = (op, bytes, target = id) => {
    const out = new Uint8Array(8 + bytes.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, target, true); view.setUint32(4, op, true); out.set(bytes, 8);
    return out;
  };
  /** @param {Uint8Array} bytes packet @param {number} [op] syscall op @returns {number} status */
  const call = (bytes, op = 12) => {
    host.memory.writeBytes(256, bytes);
    const status = host.syscall(31, op, 256, bytes.length);
    bytes.set(host.memory.readBytes(256, bytes.length));
    return status;
  };
  const selected = packet(5, new Uint8Array([10, 20, 30, 255, 40, 50, 60, 0]));
  assert.equal(call(selected, 13), 0);
  const inverse = packet(7, new Uint8Array([1, 0, 0, 0]));
  assert.equal(call(inverse, 13), 0);
  const raw = new Uint8Array(24);
  new DataView(raw.buffer).setUint32(8, 9, true);
  assert.equal(call(packet(19, raw), 13), 0);
  assert.equal(layer.cell(0, 0), ' ');
  const query = packet(18, new Uint8Array(16));
  assert.equal(call(query), 24);
  assert.equal(query[12], 9);
  assert.deepEqual(layer.getCellColor(0, 0), { fg: rgba(10, 20, 30), bg: rgba(40, 50, 60, 0) });
  const run = new Uint8Array(23);
  new DataView(run.buffer).setInt32(4, 1, true);
  run.set([65, 9, 66], 20);
  assert.equal(call(packet(17, run), 13), 0);
  assert.equal(host.syscall(31, 10, 0, 0), 0);
  assert.equal(layer.cell(0, 1), 'A');
  assert.equal(layer.cell(8, 1), 'B');
  assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: rgba(10, 20, 30) });
  raw[8] = 88;
  const good = packet(19, raw);
  const bad = packet(19, raw, 0xffffffff);
  const batch = new Uint8Array(good.length + bad.length + 8);
  const view = new DataView(batch.buffer);
  view.setUint32(0, good.length, true); batch.set(good, 4);
  view.setUint32(4 + good.length, bad.length, true); batch.set(bad, 8 + good.length);
  assert.equal(call(batch, 14), STATUS.invalid);
  assert.equal(layer.cell(0, 0), '\t');
  assert.equal(call(batch.slice(0, good.length + 6), 14), STATUS.invalid);
  assert.equal(layer.cell(0, 0), '\t', 'a truncated envelope refuses its valid prefix');
  const slot = /** @type {import('../src/display/manager.js').Slot} */ (manager._slots[0]);
  slot.display = text;
  assert.equal(call(packet(0, new Uint8Array(0))), STATUS.invalid, 'aliases to the console object are protected');
  assert.equal(request(host, 0, 0).status, STATUS.invalid);
  slot.display = layer;
  run[22] = 10;
  assert.equal(call(packet(17, run)), STATUS.invalid);
  assert.equal(layer.cell(8, 1), 'B');
  assert.equal(call(packet(16, new Uint8Array([1, 0, 0, 0]))), 0);
  assert.equal(layer.cell(8, 0), 'B');
  const region = new Uint8Array(16);
  const rv = new DataView(region.buffer);
  rv.setInt32(0, -2147483648, true); rv.setUint32(8, 2147483647, true); rv.setUint32(12, 2147483647, true);
  assert.equal(call(packet(15, region)), 0);
  assert.equal(layer.cell(8, 0), 'B', 'fully offscreen huge region is bounded');
  for (const [width, height] of [[0, 0], [16, 12], [640, 480]]) {
    manager.layout(pageOf(/** @type {number} */ (width), /** @type {number} */ (height)));
    const size = packet(1, new Uint8Array(8));
    assert.equal(call(size), 16);
    assert.equal(new DataView(size.buffer).getUint32(8, true), layer.cols);
    assert.equal(new DataView(size.buffer).getUint32(12, true), layer.rows);
  }
  assert.equal(layer.consoleInput.target, null);
  assert.deepEqual([text.column, text.row, text.color, text.selectedBackgroundColor, text.inverse, text.history, text.consoleInput.mode], state);
  manager.setMode(0, 0); manager.setMode(0, 2);
  assert.equal(call(packet(0, new Uint8Array(0))), STATUS.invalid);
  assert.equal(call(packet(0, new Uint8Array(0), request(host, 0, 7).view.getUint32(4, true))), STATUS.invalid);
  assert.equal(call(packet(19, raw), 13), 0);
  assert.equal(host.syscall(31, 10, 0, 0), STATUS.invalid);
  assert.equal(host.syscall(31, 10, 0, 0), 0, 'first refused deferred text batch is consumed once');
  host.closeFiles();
});
await check('ABI 26, raw console protection, bounds and non-reused attachment IDs', () => {
  assert.equal(ABI_VERSION, 26);
  assert.equal(SYSCALL.graphics, 31);
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  const console = manager.display(3);
  assert.equal(request(host, 1, 3).view.getUint32(4, true), 2);
  for (const op of [0, 2, 3, 4, 5, 6, -1, 7]) assert.equal(request(host, op, 3, 1).status, STATUS.invalid);
  assert.equal(manager.display(3), console);
  assert.equal(console.alpha, 1);
  for (const index of [8, 0xffffffff]) assert.equal(request(host, 0, index).status, STATUS.invalid);
  assert.equal(request(host, 2, 0, 1).status, 0);
  const original = manager.display(0);
  const id = request(host, 0, 0).view.getUint32(4, true);
  assert.equal(request(host, 0, 0).view.getUint32(4, true), id);
  manager.setMode(0, 0);
  manager.setMode(0, 1);
  assert.equal(manager.display(0), original, 'same reserved JS object is reactivated');
  assert.equal(request(host, 3, id).status, STATUS.invalid);
  assert.ok(request(host, 0, 0).view.getUint32(4, true) > id);
  for (const [address, length] of [[-1, 16], [0.5, 16], [0, 15], [host.memory.byteLength - 15, 16]]) {
    assert.equal(host.syscall(31, 0, address, length), STATUS.invalid);
  }
  host.closeFiles();
});
await check('whole-batch validation refuses stale, wrong-kind and invalid-alpha envelopes without a prefix', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  request(host, 2, 0, 1);
  const id = request(host, 0, 0).view.getUint32(4, true);
  const batch = new Uint8Array(40);
  const view = new DataView(batch.buffer);
  for (const at of [0, 20]) { view.setUint32(at, 4, true); view.setUint32(at + 4, id, true); }
  view.setFloat64(12, 0.25, true);
  for (const bad of [NaN, Infinity, -1, 1.1]) {
    view.setFloat64(32, bad, true);
    host.memory.writeBytes(256, batch);
    assert.equal(host.syscall(31, 9, 256, 40), STATUS.invalid);
    assert.equal(manager.display(0).alpha, 1);
  }
  view.setFloat64(32, 0.5, true);
  host.memory.writeBytes(256, batch);
  assert.equal(host.syscall(31, 9, 256, 40), 0);
  assert.equal(manager.display(0).alpha, 0.5);
  assert.equal(request(host, 5, request(host, 0, 1).view.getUint32(4, true)).status, STATUS.invalid);
  host.closeFiles();
});
await check('line readability suppresses only front-layer presentation, preserving alpha/content through raw mode', async () => {
  const { manager, text } = stack();
  manager.setMode(0, 1).alpha = 0.375;
  const front = /** @type {SolidColorDisplay} */ (manager.display(0));
  const selected = front.color;
  let draws = 0;
  front.render = () => { draws += 1; };
  const input = text.input();
  const context = makeContext();
  manager.render(context, pageOf(640, 480));
  assert.equal(draws, 0, 'front solid layer is suppressed');
  assert.equal(front.alpha, 0.375);
  assert.equal(front.color, selected);
  text.cancelInput();
  await input;
  text.consoleInput.setMode('raw');
  const normal = makeContext();
  manager.render(normal, pageOf(640, 480));
  assert.equal(draws, 1);
  assert.equal(front.alpha, 0.375);
  assert.equal(front.color, selected);
  text.consoleInput.reset();
});
await check('deferred packets own bytes, preserve first errors and flush before a future frame', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  request(host, 2, 0, 1);
  const id = request(host, 0, 0).view.getUint32(4, true);
  const packet = new Uint8Array(20);
  const view = new DataView(packet.buffer);
  view.setUint32(0, 4, true);
  view.setUint32(4, id, true);
  view.setFloat64(12, 0.25, true);
  host.memory.writeBytes(256, packet);
  assert.equal(host.syscall(31, 8, 256, 20), 0);
  host.memory.writeBytes(256, new Uint8Array(20));
  assert.equal(manager.display(0).alpha, 1);
  assert.equal(host.syscall(SYSCALL.wait_frame), STATUS.pending);
  assert.equal(manager.display(0).alpha, 0.25);
  view.setFloat64(12, NaN, true);
  host.memory.writeBytes(256, packet);
  assert.equal(host.syscall(31, 8, 256, 20), 0);
  assert.equal(host.syscall(31, 10, 0, 0), STATUS.invalid);
  assert.equal(host.syscall(31, 10, 0, 0), 0);
  host.closeFiles();
});
await check('successful image application discards program reserves, refused application preserves handles and console', async () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  request(host, 2, 0, 1);
  const id = request(host, 0, 0).view.getUint32(4, true);
  const old = manager.display(0);
  old.alpha = 0.25;
  text.print('console survives');
  const denied = encodeFiles([{ path: '/etc/forbidden', kind: FILE_KIND.file, data: new Uint8Array([1]) }]);
  assert.equal(await host.imageApply(denied), STATUS.readOnly);
  assert.equal(request(host, 3, id).status, 16);
  assert.equal(manager.display(0), old);
  assert.equal(await host.imageApply(encodeFiles([])), STATUS.ok);
  assert.equal(manager.display(3), text);
  assert.equal(text.cell(0, 0), 'c');
  assert.equal(request(host, 3, id).status, STATUS.invalid);
  request(host, 2, 0, 1);
  assert.notEqual(manager.display(0), old);
  assert.equal(manager.display(0).alpha, 1);
  assert.ok(request(host, 0, 0).view.getUint32(4, true) > id);
  host.closeFiles();
});
await check('backdrop exists in the normal stack, and reboot resets it without editing console layer 3', () => {
  assert.deepEqual(DEFAULT_STACK, { 3: 2, 7: 1 });
  const system = createDisplaySystem({ atlas: ATLAS, canvas: makeCanvas(), window: makeWindow(), document: makeDocument() });
  try {
    const text = /** @type {TextDisplay} */ (system.manager.display(3));
    const backdrop = /** @type {SolidColorDisplay} */ (system.manager.display(7));
    assert.equal(backdrop.mode, 1);
    backdrop.color = rgba(200, 220, 240);
    backdrop.alpha = 0.5;
    const host = new Host({ memory: new Memory(), terminal: text });
    host.syscall(SYSCALL.reboot);
    assert.equal(system.manager.display(3), text);
    const fresh = /** @type {SolidColorDisplay} */ (system.manager.display(7));
    assert.deepEqual(fresh.color, palette.black);
    assert.equal(fresh.alpha, 1);
    const next = new Host({ memory: new Memory(), terminal: text });
    assert.deepEqual([...request(next, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
    next.closeFiles();
  } finally { system.dispose(); }
});
await check('backdrop restore preserves current solid color/alpha, invalidates handles and resets non-solid mode', async () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text, vfs: createRoot() });
  const backdrop = /** @type {SolidColorDisplay} */ (manager.display(7));
  backdrop.color = rgba(200, 160, 120, 128);
  backdrop.alpha = 0.25;
  const id = request(host, 0, 7).view.getUint32(4, true);
  const color = backdrop.color;
  const denied = encodeFiles([{ path: '/etc/no', kind: FILE_KIND.file, data: new Uint8Array([1]) }]);
  assert.equal(await host.imageApply(denied), STATUS.readOnly);
  assert.equal(request(host, 3, id).status, 16);
  assert.equal(manager.display(7), backdrop);
  assert.equal(await host.imageApply(encodeFiles([])), 0);
  let fresh = /** @type {SolidColorDisplay} */ (manager.display(7));
  assert.deepEqual(fresh.color, color);
  assert.equal(fresh.alpha, 0.25);
  assert.notEqual(fresh, backdrop);
  assert.equal(request(host, 3, id).status, STATUS.invalid);
  assert.ok(request(host, 0, 7).view.getUint32(4, true) > id);
  manager.setMode(7, 2).alpha = 0.5;
  assert.equal(host.syscall(31, 11, 0, 0), 0);
  fresh = /** @type {SolidColorDisplay} */ (manager.display(7));
  assert.equal(fresh.mode, 1);
  assert.deepEqual(fresh.color, palette.black);
  assert.equal(fresh.alpha, 1);
  assert.equal(manager.display(3), text);
  host.closeFiles();
});
await check('backdrop contrast queries are cached, alpha-composited and allocate no handles', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  const backdrop = /** @type {SolidColorDisplay} */ (manager.display(7));
  backdrop.color = rgba(200, 160, 120, 128);
  backdrop.alpha = 0.5;
  const cached = manager.focusedBackdropColor();
  assert.equal(manager.focusedBackdropColor(), cached);
  for (let i = 0; i < 3; i += 1) {
    const reply = request(host, 7, 0);
    assert.equal(reply.status, 16);
    assert.deepEqual([...reply.packet.subarray(8, 12)], [50, 40, 30, 255]);
  }
  assert.equal(request(host, 0, 7).view.getUint32(4, true), 1, 'contrast does not allocate a graphics ID');
  assert.equal(request(host, 7, 3).status, STATUS.invalid);
  backdrop.alpha = 0;
  assert.deepEqual([...request(host, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  manager.setMode(7, 0);
  assert.deepEqual([...request(host, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  manager.setMode(7, 2);
  assert.deepEqual([...request(host, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  const missing = new DisplayManager({ layerCount: 4 });
  missing.registerType(2, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  missing.setMode(3, 2);
  const small = new Host({ memory: new Memory(), terminal: /** @type {TextDisplay} */ (missing.display(3)) });
  assert.deepEqual([...request(small, 7, 0).packet.subarray(8, 12)], [0, 0, 0, 255]);
  const absent = new Host({ memory: new Memory(), terminal: { print() {}, clear() {} } });
  assert.equal(request(absent, 7, 0).status, STATUS.invalid, 'missing bridge capability is not invented');
  host.closeFiles(); small.closeFiles(); absent.closeFiles();
});
await check('backdrop focus suppresses other program layers over fresh black without changing content/style/history', async () => {
  const { manager, text } = stack();
  /** @type {number[]} */ const drawn = [];
  for (const index of [0, 1, 2, 4, 5, 6, 7]) {
    const layer = manager.setMode(index, 1);
    layer.alpha = 0.5;
    layer.render = () => { drawn.push(index); };
  }
  text.color = rgba(10, 20, 30);
  text.backgroundColor = rgba(80, 90, 100, 128);
  text.inverse = true;
  const input = text.input();
  const state = [text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history];
  const context = makeContext();
  context.globalAlpha = 0.1;
  context.globalCompositeOperation = 'copy';
  manager.render(context, pageOf(640, 480, 2));
  assert.deepEqual(drawn, [7]);
  assert.deepEqual(context.fills[0], ['#000000', 0, 0, 640, 480]);
  assert.deepEqual(context.transforms[0], [2, 0, 0, 2, 0, 0]);
  assert.deepEqual([text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history], state);
  for (const index of [0, 1, 2, 4, 5, 6, 7]) assert.equal(manager.display(index).alpha, 0.5);
  const nonSolid = manager.setMode(7, 2);
  nonSolid.render = () => { drawn.push(7); };
  drawn.length = 0;
  const fallback = makeContext();
  manager.render(fallback, pageOf(640, 480));
  assert.deepEqual(drawn, []);
  assert.deepEqual(fallback.fills[0], ['#000000', 0, 0, 640, 480]);
  text.cancelInput(); await input;
  text.consoleInput.setMode('raw');
  manager.render(makeContext(), pageOf(640, 480));
  assert.deepEqual(drawn, [7, 6, 5, 4, 2, 1, 0]);
  text.consoleInput.reset();
});
await check('backdrop setters affect transparent cells, not opaque cells or selected console state', () => {
  const { manager, text } = stack();
  const host = new Host({ memory: new Memory(), terminal: text });
  const backdrop = /** @type {SolidColorDisplay} */ (manager.display(7));
  text.setCell(0, 0, 32);
  text.setCell(1, 0, 32);
  text.setCellColor(0, 0, palette.white, palette.clear);
  text.setCellColor(1, 0, palette.white, rgba(70, 80, 90));
  text.color = rgba(12, 34, 56);
  text.backgroundColor = rgba(100, 110, 120);
  text.inverse = true;
  const selected = [text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history];
  const cells = [text.getCellColor(0, 0), text.getCellColor(1, 0)];
  /** @returns {number[][]} two points away from glyph/cursor ink, composited by actual fillRect calls */
  const sample = () => {
    const ctx = makeContext();
    const points = [[1, 1], [9, 1]];
    const pixels = [[0, 0, 0], [0, 0, 0]];
    ctx.fillRect = (x, y, width, height) => {
      const css = String(ctx.fillStyle);
      const channels = css === '#000000' ? [0, 0, 0, 1] : css.match(/[0-9.]+/gu)?.map(Number);
      assert.ok(channels && channels.length === 4);
      const alpha = /** @type {number} */ (channels[3]) * ctx.globalAlpha;
      points.forEach(([px, py], index) => {
        if (/** @type {number} */ (px) < x || /** @type {number} */ (px) >= x + width ||
            /** @type {number} */ (py) < y || /** @type {number} */ (py) >= y + height) return;
        pixels[index] = /** @type {number[]} */ (pixels[index]).map((prior, i) => prior * (1 - alpha) + /** @type {number} */ (channels[i]) * alpha);
      });
    };
    manager.render(ctx, pageOf(640, 480));
    return pixels.map((pixel) => pixel.map(Math.round));
  };
  backdrop.color = rgba(20, 30, 40);
  assert.deepEqual(sample(), [[20, 30, 40], [70, 80, 90]]);
  const id = request(host, 0, 7).view.getUint32(4, true);
  const packet = new Uint8Array(16);
  new DataView(packet.buffer).setUint32(0, id, true);
  packet.set([200, 210, 220, 255], 8);
  host.memory.writeBytes(256, packet);
  assert.equal(host.syscall(31, 6, 256, 16), 0);
  assert.deepEqual(sample(), [[200, 210, 220], [70, 80, 90]]);
  assert.deepEqual([text.getCellColor(0, 0), text.getCellColor(1, 0)], cells);
  assert.deepEqual([text.color, text.selectedBackgroundColor, text.inverse, text.column, text.row, text.history], selected);
  assert.equal(text.cell(0, 0), ' ');
  assert.equal(text.cell(1, 0), ' ');
  host.closeFiles();
});

/** @param {boolean} compiled evaluator
 * @param {{ homeSource?: string, homeInit?: string, audio?: () => import('../src/os/audio-backend.js').AudioBackend }} [options] actual boot integration
  * @returns {Promise<{ vfs: import('../src/fs/vfs.js').Vfs, manager: DisplayManager, text: TextDisplay, machine: Machine, posts: any[], type: (line: string, settle?: boolean, phase?: GraphicsPhase) => Promise<void>, wait: (phase?: GraphicsPhase) => Promise<void>, key: (key: string, options?: Partial<KeyboardEvent>) => void, down: (key: string) => void, up: (key: string) => void, stop: () => void }>} prompt */
async function prompt(compiled, options = {}) {
  const { manager, text, keyboard } = stack();
  /** @type {any[]} */ const posts = [];
  /** @type {import('../src/wasm/repl-worker-kernel.js').WorkerPort[]} */ const ports = [];
  const kernel = compiled ? createReplWorkerKernel({
    config: APP_CONFIG, init: options.homeInit === undefined ? null : '/etc/init.lisp', homeSource: options.homeSource,
    runtime: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-runtime.wasm'))),
    compiler: new Uint8Array(readFileSync(join(ROOT, 'assets/wasm/wdos-compiler.wasm'))),
    spawn: () => {
      const port = spawnNodeWorker();
      ports.push(port);
      return { ...port, listen(handler) { port.listen((message) => { posts.push(message); handler(message); }); } };
    },
  }) : createCogKernel({ config: APP_CONFIG, init: options.homeInit === undefined ? null : '/etc/init.lisp', homeSource: options.homeSource,
    readLib: (path) => readFileSync(join(ROOT, path), 'utf8') });
  const vfs = createRoot({...(options.audio ? {audio:options.audio} : {})});
  seedRoot(vfs, [
    ['/usr/examples/console-backdrop-init.lisp', readFileSync(join(ROOT, 'docs/examples/console-backdrop-init.lisp'), 'utf8')],
    ['/lib/documentation.lisp', readFileSync(join(ROOT, 'lib/documentation.lisp'), 'utf8')],
    // The compiled VM requires libraries from the disk; the reference kernel reads them itself.
    ['/lib/raster.lisp', readFileSync(join(ROOT, 'lib/raster.lisp'), 'utf8')],
    ['/lib/xml.lisp', readFileSync(join(ROOT, 'lib/xml.lisp'), 'utf8')],
    ['/lib/svg.lisp', readFileSync(join(ROOT, 'lib/svg.lisp'), 'utf8')],
    ['/lib/tiled.lisp', readFileSync(join(ROOT, 'lib/tiled.lisp'), 'utf8')],
    ...COG_IMAGES.map((path) => /** @type {[string, string]} */ ([imagePath(path), readFileSync(join(ROOT, path), 'utf8')])),
    ...COG_LIBRARY.filter(path=>['lib/pretty.lisp','lib/sfx.lisp','lib/audio-synth.lisp','lib/random.lisp','lib/console-ui.lisp'].includes(path)||path.startsWith('lib/console-ui/'))
      .map(path=>/** @type {[string,string]} */([`/${path}`,readFileSync(join(ROOT,path),'utf8')])),
    ...COG_SOUNDS.map(path=>/** @type {[string,string]} */([soundPath(path),readFileSync(join(ROOT,path),'utf8')])),
  ]);
  if (options.homeInit !== undefined) seedRoot(vfs, [
    ['/home/init.lisp', options.homeInit],
    ['/etc/environment.lisp', environmentSource({ 'tab-width': 8 })],
  ]);
  const machine = new Machine({ terminal: text, kernel, vfs });
  machine.boot();
  /** @param {GraphicsPhase} [phase] */
  const wait = async (phase = 'transition') => {
    await waitForGraphics(() => machine.status !== 'running', async () => {
      machine.tick();
      await new Promise((resolve) => setTimeout(resolve, 2));
      return text.consoleInput.line !== null;
    }, phase);
  };
  await wait();
  return { vfs, manager, text, machine, posts, wait, key(key, options) { keyboard.key(key, options); keyboard.release(key, options); },
    down(key) {keyboard.key(key);}, up(key) {keyboard.release(key);},
    stop() { for (const port of ports) port.terminate(); if (!machine.host.halted) machine.host.syscall(SYSCALL.exit, 0); }, async type(line, settle = true, phase = 'transition') {
    for (const key of line) { keyboard.key(key); keyboard.release(key); }
    keyboard.key('Enter'); keyboard.release('Enter');
    await Promise.resolve();
    if (settle) { try { await wait(phase); } catch(error) { throw new Error(`${line}: ${error}\n${output(text)}`); } }
  } };
}
/** @param {Machine} machine machine @param {() => boolean} predicate state @param {GraphicsPhase} [phase] @returns {Promise<void>} */
async function until(machine, predicate, phase = 'transition') {
  await waitForGraphics(predicate, async () => {
    machine.tick();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }, phase);
}
/** @param {TextDisplay} text console @returns {string} printed text */
function output(text) {
  return Array.from({ length: text.rows }, (_, row) => Array.from({ length: text.cols }, (_, col) => text.cell(col, row)).join('').trimEnd()).join('\n');
}
const VIEW_RED='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect width="16" height="16" fill="#ff0000"/></svg>';
for (const compiled of [false,true]) await check(`bitmap-limit: ${compiled?'compiled':'reference'} retention, implicit capture, composition and SVG`,async()=>{
  const p=await prompt(compiled), store=p.machine.host._graphics.bitmaps;
  try {
    await p.type("(hash-table-set! *env* 'bitmap-limit 1)");
    await p.type('(define plane (make-image 1 1))');
    await p.type('(define actor (make-sprite plane))');
    await p.type('(define tiles (make-tile-set plane 1 1))');
    await p.type('(release-image! plane)');
    assert.equal(store.retained.size,1);assert.equal(store.bytes,4);
    await p.type("(define canvas (make-display 'pixel))");await p.type('(resize-display! canvas 2 2)');
    await p.type("(guard (e (else 'implicit-refused)) (make-sprite canvas))");
    assert.match(output(p.text),/implicit-refused\n/u);assert.equal(store.entries.size,0);
    await p.type('(release-sprite! actor)');assert.equal(store.retained.size,1);
    await p.type('(release-tile-set! tiles)');assert.equal(store.bytes,0);
    await p.type('(define snap (image-region canvas 0 0 1 1))');assert.equal(store.bytes,4);
    await p.type("(guard (e (else 'crop-refused)) (image-region snap 0 0 1 1))");
    assert.match(output(p.text),/crop-refused\n/u);assert.equal(store.entries.size,1);
    await p.type("(guard (e (else 'compose-refused)) (compose-image 1 1 '()))");
    assert.match(output(p.text),/compose-refused\n/u);assert.equal(store.entries.size,1);
    await p.type("(hash-table-set! *env* 'bitmap-limit 2)");
    await p.type("(define combined (compose-image 1 1 '()))");assert.equal(store.entries.size,2);
    await p.type('(release-image! combined)');await p.type('(release-image! snap)');
    await p.type('(release-display! canvas)');assert.equal(store.bytes,0);
    await p.type("(require 'svg)",true,'cold-start');
    await p.type(`(define art (svg->image (string->svg ${JSON.stringify(VIEW_RED)}) 2 2))`);
    assert.equal(store.bytes,16,output(p.text));await p.type('(release-image! art)');
    assert.equal(store.bytes,0);assert.equal(store.references.size,0);
  } finally {p.stop();}
});
/** @param {Awaited<ReturnType<typeof prompt>>} p */
function seedView(p){
  seedRoot(p.vfs,[
    ...['lib/console-view.lisp','lib/view-svg.lisp'].map(path=>/** @type {[string,string]} */([`/${path}`,readFileSync(join(ROOT,path),'utf8')])),
    ['/usr/examples/view-svg.lisp',readFileSync(join(ROOT,'docs/examples/view-svg.lisp'),'utf8')],
    ['/home/red.svg',VIEW_RED],['/home/blue.svg',VIEW_RED.replace('#ff0000','#0000ff')],
    ['/home/bad.svg','<svg xmlns="http://www.w3.org/2000/svg"><linearGradient/></svg>'],
  ]);
}
for(const compiled of [false,true])await check(`SVG view ${compiled?'compiled':'reference'}: pure sizing, pan and path preflight`,async()=>{
  const p=await prompt(compiled);
  try{
    seedView(p);await p.type("(require 'view-svg)", true, 'cold-start');
    await p.type(`(define d (string->svg ${JSON.stringify(VIEW_RED)}))`);
    await p.type("(list (%view-svg-plan d 'fit '(640 480)) (%view-svg-plan d 1 '(640 480)) (%view-svg-plan d 2 '(640 480)))");
    assert.match(output(p.text),/\(\(608 360\) \(16 16\) \(32 32\)\)/u);
    await p.type("(%view-svg-pan '(640 480) '(1000 800) -999 -999)");
    assert.match(output(p.text),/\(-392 -440\)/u);
    await p.type('(guard (e (#t \'refused)) (%view-svg-path "/home/../dev/console.svg"))');
    assert.match(output(p.text),/refused/u);assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
  }finally{p.stop();}
});
await check('SVG view compiled: actual view preview, scale, Open refusal/replace, console preservation and repeat cleanup',async()=>{
  const p=await prompt(true);
  let stage='initial';
  const overlay=()=>/** @type {TextDisplay} */(p.manager.display(0));
  const ready=()=>p.manager.display(0) instanceof TextDisplay&&p.manager.display(1) instanceof PixelDisplay&&
    p.machine.host._graphics.bitmaps.entries.size===1&&output(overlay()).includes('Source preserved');
  try{
    seedView(p);await p.type('(load "/bin/view.lisp")');
    await p.type('(load "/usr/examples/view-svg.lisp")');assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
    await p.type('(view "/home/red.svg")',false);
    await until(p.machine,()=>ready()||p.text.consoleInput.line!==null, 'cold-start');
    assert.equal(ready(),true,output(p.text)+'\n'+(p.manager.display(0) instanceof TextDisplay?output(overlay()):''));
    let before=output(p.text);
    assert.deepEqual(/** @type {PixelDisplay} */(p.manager.display(1)).pixel(320,276),rgba(255,0,0,255));
    stage='100 percent';p.key('1');await until(p.machine,()=>[...p.machine.host._graphics.bitmaps.entries.values()][0]?.width===16);
    assert.match(output(overlay()),/100%/u);
    stage='200 percent';p.key('2');await until(p.machine,()=>[...p.machine.host._graphics.bitmaps.entries.values()][0]?.width===32);
    assert.match(output(overlay()),/200%/u);assert.equal(output(p.text),before);
    stage='recovery';
    p.text.consoleInput.blur();p.text.consoleInput.focus();
    await until(p.machine,()=>p.text.consoleInput.recovery===null&&p.text.consoleInput.general.length===0);
    assert.equal(p.machine.host._graphics.bitmaps.entries.size,1);assert.equal(output(p.text),before);
    stage='resize';
    const oldId=[...p.machine.host._graphics.bitmaps.entries.keys()][0];
    p.manager.layout(pageOf(800,600));
    await until(p.machine,()=>overlay().cols===100&&[...p.machine.host._graphics.bitmaps.entries.keys()][0]!==oldId&&
      /** @type {PixelDisplay} */(p.manager.display(1)).pixel(400,336)?.r===255);
    assert.deepEqual(/** @type {PixelDisplay} */(p.manager.display(1)).pixel(400,336),rgba(255,0,0,255));
    before=output(p.text);
    stage='open bad dialog';p.key('F2');await until(p.machine,()=>output(overlay()).includes('Open SVG'));
    p.key('Home');for(let i=0;i<5;i++)p.key('Delete');for(const c of 'bad.svg')p.key(c);p.key('Enter');
    stage='bad source refusal';await until(p.machine,()=>output(overlay()).includes('SVG refused:'));
    assert.equal([...p.machine.host._graphics.bitmaps.entries.values()][0]?.width,32);
    assert.match(output(overlay()),/red\.svg/u);assert.equal(output(p.text),before);
    stage='open blue dialog';p.key('F2');await until(p.machine,()=>output(overlay()).includes('Open SVG'));
    p.key('Home');for(let i=0;i<5;i++)p.key('Delete');for(const c of 'blue.svg')p.key(c);p.key('Enter');
    stage='blue source replace';await until(p.machine,()=>output(overlay()).includes('SVG loaded'));
    assert.deepEqual(/** @type {PixelDisplay} */(p.manager.display(1)).pixel(400,336),rgba(0,0,255,255));
    assert.equal(output(p.text),before);
    stage='quit';p.key('Escape');await p.wait();
    assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
    await p.type('(list (display-slot-unused? 0) (display-slot-unused? 1))');assert.match(output(p.text),/\(#t #t\)/u);
    stage='repeat';await p.type('(demo-view-svg "/home/red.svg")',false);await until(p.machine,()=>ready()||p.text.consoleInput.line!==null);
    assert.equal(ready(),true,output(p.text));p.key('Escape');await p.wait();
    assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
  }catch(error){throw new Error(`${stage}: ${String(error)}\n${output(p.text)}\n${p.manager.display(0) instanceof TextDisplay?output(overlay()):''}`);}
  finally{p.stop();}
});
await check('SVG view compiled: nested more, caller reserves and malformed SVG refuse without graphics ownership',async()=>{
  const p=await prompt(true);
  try{
    seedView(p);await p.type('(load "/bin/view.lisp") (load "/bin/more.lisp")');
    await p.type('(guard (e (#t \'SVG_REFUSED)) (view "/home/bad.svg"))', true, 'cold-start');
    assert.match(output(p.text),/SVG_REFUSED/u);assert.equal(p.manager.display(0).mode,0);
    await p.type('(guard (e (#t \'PAGER_REFUSED)) (more (view "/home/red.svg")))');
    assert.match(output(p.text),/PAGER_REFUSED/u);assert.equal(p.manager.display(0).mode,0);
    p.manager.setMode(0,1);const caller=p.manager.display(0);
    await p.type('(guard (e (#t \'BUSY_REFUSED)) (view "/home/red.svg"))');
    assert.match(output(p.text),/BUSY_REFUSED/u);assert.equal(p.manager.display(0),caller);
    p.manager.setMode(0,0);
    // Hidden reserves intentionally remain busy; do not discard caller state.
    await p.type('(guard (e (#t \'RESERVE_REFUSED)) (view "/home/red.svg"))');
    assert.match(output(p.text),/RESERVE_REFUSED/u);
    assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
  }finally{p.stop();}
});
await check('SVG view compiled: actual bitmap quota refusal keeps the previous preview and caller images',async()=>{
  const p=await prompt(true),bitmaps=p.machine.host._graphics.bitmaps;
  /** @type {number[]} */const caller=[];
  try{
    seedView(p);await p.type('(load "/bin/view.lisp")');await p.type('(view "/home/red.svg")',false);
    await until(p.machine,()=>bitmaps.entries.size===1&&p.manager.display(0) instanceof TextDisplay&&
      output(/** @type {TextDisplay} */(p.manager.display(0))).includes('Source preserved'), 'cold-start');
    const original=[...bitmaps.entries.entries()][0];assert.ok(original);
    for(let i=0;i<63;i++)caller.push(bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)}));
    let attempts=0;const room=bitmaps.room.bind(bitmaps);
    bitmaps.room=(w,h)=>{if(w===16&&h===16)attempts++;return room(w,h);};
    p.key('1');
    await until(p.machine,()=>output(/** @type {TextDisplay} */(p.manager.display(0))).includes('SVG render refused:'));
    assert.ok(attempts>0,'the bitmap boundary, not a generic error, refused');
    assert.equal(bitmaps.entries.get(original[0]),original[1]);assert.equal(bitmaps.entries.size,64);
    assert.match(output(/** @type {TextDisplay} */(p.manager.display(0))),/\| Fit \|/u);
    p.key('Escape');await p.wait();assert.equal(bitmaps.entries.size,63);
  }finally{for(const id of caller)if(bitmaps.entries.has(id))bitmaps.release(id);p.stop();}
});
await check('SVG view compiled: debugger continue keeps the preview; abort releases all owned resources',async()=>{
  const p=await prompt(true);
  try{
    seedView(p);await p.type('(load "/bin/view.lisp")');await p.type('(view "/home/red.svg")',false);
    await until(p.machine,()=>p.machine.host._graphics.bitmaps.entries.size===1&&p.text.consoleInput.selection===2, 'cold-start');
    assert.equal(p.machine.interrupt(),true);await p.wait();
    await p.type('continue',false);
    await until(p.machine,()=>p.text.consoleInput.selection===2);
    assert.equal(p.machine.host._graphics.bitmaps.entries.size,1);
    assert.equal(p.machine.interrupt(),true);await p.wait();await p.type('abort');
    assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
    await p.type('(list (display-slot-unused? 0) (display-slot-unused? 1))');
    assert.match(output(p.text),/\(#t #t\)/u);
  }finally{p.stop();}
});
for (const compiled of [false, true]) {
  await check(`world tile patches ${compiled ? 'compiled' : 'reference'}: atomic off-screen updates and unchanged visible-cell bounds`, async () => {
    const p=await prompt(compiled);
    try {
      await p.type("(define world-plane (make-display 'tile))");
      await p.type('(install-display! world-plane 0)');
      await p.type('(set-cell-size! world-plane 64 64)');
      await p.type('(set-tile-map! world-plane (make-vector 32 (make-vector 32 0)))');
      await p.type("(set-tile-cells! world-plane '((31 31 2) (0 0 #f)))");
      const plane=/** @type {TileDisplay} */(p.manager.display(0));
      assert.equal(plane.cell(31,31),2);assert.equal(plane.cell(0,0),null);
      await p.type("(guard (e (else 'visible-bounds)) (set-tile! world-plane 31 31 3))");
      assert.match(output(p.text),/visible-bounds/u);
      for(const invalid of [
        "'((0 0 3) (32 0 1))", "'((1 1 2) (1 1 3))", "'((1 1))",
        "'((-1 0 1))", "'((0.0 0 1))", "'((0 0 2147483648))",
        "(map (lambda (i) (list (modulo i 32) (quotient i 32) 2)) (iota 241))",
      ]){
        await p.type(`(guard (e (else 'patch-refused)) (set-tile-cells! world-plane ${invalid}))`);
        assert.match(output(p.text),/patch-refused/u);
        assert.equal(plane.cell(0,0),null,'poisoned suffix cannot apply a prefix');
        assert.equal(plane.cell(31,31),2);
      }
      await p.type('(set-tile-cells! world-plane (map (lambda (i) (list (modulo i 32) (quotient i 32) 3)) (iota 240)))');
      assert.equal(plane.cell(0,0),3);assert.equal(plane.cell(15,7),3);
      await p.type('(clear! world-plane)');
      await p.type("(guard (e (else 'extent-cleared)) (set-tile-cells! world-plane '((0 0 1))))");
      assert.match(output(p.text),/extent-cleared/u);assert.equal(plane._cells.size,0);
      await p.type('(uninstall-display! world-plane)');
      await p.type('(release-display! world-plane)');
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
    } finally {p.stop();}
  });
  await check(`F4 PNG ${compiled ? 'compiled' : 'reference'}: restricted paths, relative load, save roundtrip and pending replay`, async () => {
    const p = await prompt(compiled);
    try {
      p.machine.host.bitmapFiles.codec = createPngCodec({bitmap:null,inflate:nodePngInflate});
      p.vfs.mount('/mnt/data',new MemoryProvider());p.vfs.mount('/mnt/host',new MemoryProvider());p.vfs.mount('/app',new MemoryProvider());
      for(const path of ['/home/Ship.png','/tmp/Ship.png','/mnt/data/Ship.png','/mnt/host/Ship.png','/app/Ship.png','/usr/Ship.png','/home/nested/Ship.png'])
        await putPng(p.vfs,path,CHECKER_PNG);
      for(const path of ['~/Ship.png','/tmp/Ship.png','/mnt/data/Ship.png','/mnt/host/Ship.png','/app/Ship.png','/usr/Ship.png']) {
        await p.type(`(let ((i (load-image "${path}"))) (let ((good (and (= (image-width i) 2) (color=? (image-pixel i 0 1) (color 7 8 9 0))))) (release-image! i) good))`);
        assert.match(output(p.text),/(?:^|\n)#t\n/u,path+': '+output(p.text));
      }
      for(const bytes of [fixturePng(2,1,1,[0,7,8,9]),fixturePng(3,1,1,[0,0],[7,8,9],[255]),fixturePng(4,1,1,[0,7,255])]) {
        await putPng(p.vfs,'/home/type.png',bytes);
        await p.type('(let ((i (load-image "/home/type.png"))) (let ((good (and (= (image-width i) 1) (= (color-red (image-pixel i 0 0)) 7)))) (release-image! i) good))');
        assert.match(output(p.text),/(?:^|\n)#t\n/u);
      }
      seedRoot(p.vfs,[['/home/nested/init.lisp','(define file-image (load-image "Ship.png")) (save-image file-image "Saved.png") (release-image! file-image)']]);
      await p.type('(load "/home/nested/init.lisp")');
      assert.deepEqual((await decodePng(await pngBytes(p.vfs,'/home/nested/Saved.png'),nodePngInflate)).data,CHECKER.data);
      await p.type('(define i (load-image "~/Ship.png"))');
      const loadCount=p.machine.host.bitmapFiles.decodes;
      await p.type('(let ((local (load-image "~/Ship.png"))) (wait-frame) (release-image! local))');
      assert.equal(p.machine.host.bitmapFiles.decodes,loadCount+1,'pending-frame replay loads exactly once');
      const encodeCount=p.machine.host.bitmapFiles.encodes;
      await p.type('(let ((n (save-image i "/tmp/roundtrip.png"))) (wait-frame) (= n 86))');
      assert.match(output(p.text),/(?:^|\n)#t\n/u);
      assert.equal(p.machine.host.bitmapFiles.encodes,encodeCount+1,'pending-frame replay encodes/writes exactly once');
      assert.deepEqual(await pngBytes(p.vfs,'/tmp/roundtrip.png'),CHECKER_PNG);
      await p.type('(save-image i "/mnt/host/roundtrip.png")');
      for(const path of ['/app/no.png','/usr/no.png','/mnt/data/no.png','/etc/no.png','/dev/console']) {
        await p.type(`(guard (e (else 'png-refused)) (save-image i "${path}") 'png-failed)`);
        assert.match(output(p.text),/(?:^|\n)png-refused\n/u,path);
      }
      for(const path of ['~/ship.png','/home/missing.png']) {
        await p.type(`(guard (e (else (error-object-message e))) (load-image "${path}"))`);
        assert.ok(output(p.text).includes(path),'refusal names path');
      }
      await p.type('(release-image! i)');
      assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
      assert.equal(p.machine.host.bitmapFiles.active,null);
      assert.equal(p.machine.host._graphics.bitmaps.reservedBytes,0);
    } finally {p.stop();}
  });
  await check(`F4 PNG ${compiled ? 'compiled' : 'reference'}: malformed files and encoder failures preserve files and resources`,async()=>{
    const p=await prompt(compiled);
    try {
      const codec=createPngCodec({bitmap:null,inflate:nodePngInflate});
      p.machine.host.bitmapFiles.codec=codec;
      const bad=CHECKER_PNG.slice();bad[40]=(bad[40]??0)^1;
      for(const bytes of [new Uint8Array([1,2,3]),bad,CHECKER_PNG.slice(0,-1),fixturePng(6,1,1,new Array(100000).fill(0))]) {
        await putPng(p.vfs,'/home/Bad.png',bytes);
        await p.type('(guard (e (else (error-object-message e))) (load-image "/home/Bad.png"))');
        assert.match(output(p.text),/load-image:.*Bad.png/u);
        assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
        assert.equal(p.machine.host._graphics.bitmaps.reservedBytes,0);
        assert.equal(p.machine.host.bitmapFiles.active,null);
      }
      await putPng(p.vfs,'/home/keep.png',new Uint8Array([1,2,3]));
      await p.type('(define i (make-image 1 1 color:red))');
      const opens=p.machine.host.bitmapFiles.opens;
      p.machine.host.bitmapFiles.codec={...codec,encode(){throw new Error('encoder failure');}};
      await p.type('(guard (e (else \'png-encoder-refused)) (save-image i "/home/keep.png"))');
      assert.match(output(p.text),/(?:^|\n)png-encoder-refused\n/u);
      assert.deepEqual(await pngBytes(p.vfs,'/home/keep.png'),new Uint8Array([1,2,3]));
      assert.equal(p.machine.host.bitmapFiles.opens,opens);
      p.machine.host.bitmapFiles.codec=codec;
      await p.type('(release-image! i)');
      await p.type('(guard (e (else \'png-stale-refused)) (save-image i "/home/keep.png"))');
      assert.match(output(p.text),/(?:^|\n)png-stale-refused\n/u);
      assert.deepEqual(await pngBytes(p.vfs,'/home/keep.png'),new Uint8Array([1,2,3]));
      for(const form of ['(load-image #f)','(load-image "/home/Bad.png" 1)','(save-image #f "/home/keep.png")',
        '(save-image (make-image 1 1) #f)','(%bitmap-file-call 4294967503 1 "/home/Bad.png")',
        '(%bitmap-file-call 207 4294967297 "/home/Bad.png")']) {
        await p.type(`(guard (e (else 'png-type-refused)) ${form})`);assert.match(output(p.text),/(?:^|\n)png-type-refused\n/u);
      }
      const count=p.machine.host.bitmapFiles.opens;
      await p.type('(guard (e (else \'png-private-refused)) (%graphics-text-call 1 207 #()))');
      assert.match(output(p.text),/(?:^|\n)png-private-refused\n/u);
      assert.equal(p.machine.host.bitmapFiles.opens,count,'private text bridge cannot bypass file replay reservations');
    } finally {p.stop();}
  });
  if(!compiled)await check('F4 PNG reference: replay capacity refuses high-level file effects before opening',async()=>{
    const p=await prompt(false);
    try {
      await putPng(p.vfs,'/home/Ship.png',CHECKER_PNG);
      await p.type('(guard (e (else \'png-budget-refused)) (do ((n 0 (+ n 1))) ((= n 300)) (display-color (display-layer 7))) (load-image "/home/Ship.png"))');
      assert.match(output(p.text),/(?:^|\n)png-budget-refused\n/u);
      assert.equal(p.machine.host.bitmapFiles.opens,0);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
    } finally {p.stop();}
  });
  await check(`F4 PNG ${compiled ? 'compiled' : 'reference'}: large PNG stays out of the unchanged VM replay journal`,async()=>{
    const p=await prompt(compiled);
    try {
      const image={width:1024,height:512,data:new Uint8ClampedArray(1024*512*4)};
      image.data.set([17,18,19,255]);
      const bytes=encodePng(image);assert.ok(bytes.length>1048576);
      await putPng(p.vfs,'/home/large.png',bytes);
      const before=p.posts.length;
      await p.type('(let ((i (load-image "/home/large.png"))) (let ((n (save-image i "/tmp/large.png"))) (wait-frame) (release-image! i) (> n 1048576)))');
      assert.match(output(p.text),/(?:^|\n)#t\n/u);
      assert.equal(p.machine.host.bitmapFiles.decodes,1);assert.equal(p.machine.host.bitmapFiles.encodes,1);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
      assert.deepEqual(await pngBytes(p.vfs,'/tmp/large.png'),bytes);
      if(compiled) {
        const calls=p.posts.slice(before).filter(m=>m.type==='call'&&m.number===31&&[12,15].includes(m.args[0])&&
          m.payload instanceof Uint8Array&&m.payload.length>=(m.args[0]===15?16:12)&&
          [207,208].includes(new DataView(m.payload.buffer,m.payload.byteOffset).getUint32(m.args[0]===15?8:4,true)));
        assert.deepEqual(calls.map(m=>m.args[0]),[15,12],'one quota-aware load and one legacy save, no repeated effect');
        assert.equal(new DataView(calls[0].payload.buffer,calls[0].payload.byteOffset).getUint32(0,true),64);
        assert.ok(calls.every(m=>m.payload.length-(m.args[0]===15?4:0)<=1012),'no encoded PNG payload crosses VM boundary');
      }
    } finally {p.stop();}
  });
  await check(`F4 PNG ${compiled ? 'compiled' : 'reference'}: pending decode interruption, continue/abort and reset cleanup`,async()=>{
    const p=await prompt(compiled);
    try {
      await putPng(p.vfs,'/home/Ship.png',CHECKER_PNG);
      const codec=createPngCodec({bitmap:null,inflate:nodePngInflate});
      /** @type {()=>void} */ let release=()=>{};
      let gate=new Promise(resolve=>{release=()=>resolve(undefined);});
      p.machine.host.bitmapFiles.codec={...codec,async decode(bytes){const result=await codec.decode(bytes);await gate;return result;}};
      await p.type('(let ((i (load-image "/home/Ship.png"))) (release-image! i) \'png-resumed)',false);
      await until(p.machine,()=>p.machine.host.bitmapFiles.decodes===1);
      assert.equal(p.machine.interrupt(),true);await p.wait();
      if(compiled) {
        assert.match(output(p.text),/1>/u);
        assert.ok(p.machine.host.bitmapFiles.active,'debugger suspension keeps the joined decoder');
        await p.type('continue',false);release();await p.wait();
        assert.match(output(p.text),/(?:^|\n)png-resumed\n/u);
      } else {release();await until(p.machine,()=>p.machine.host.bitmapFiles.active===null);}
      assert.equal(p.machine.host.bitmapFiles.decodes,1);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
      assert.equal(p.machine.host._graphics.bitmaps.reservedEntries,0);
      if(compiled) {
        gate=new Promise(resolve=>{release=()=>resolve(undefined);});
        await p.type('(load-image "/home/Ship.png")',false);
        await until(p.machine,()=>p.machine.host.bitmapFiles.decodes===2);
        assert.equal(p.machine.interrupt(),true);await p.wait();
        await p.type('abort');release();
        await until(p.machine,()=>p.machine.host.bitmapFiles.active===null);
        assert.equal(p.machine.host._graphics.bitmaps.entries.size,0,'abort cancels unpublished image');
      }
      p.machine.host.bitmapFiles.codec=codec;
      await p.type('(define kept (load-image "/home/Ship.png"))');
      const rejected=encodeFiles([{path:'/etc/no-png',kind:FILE_KIND.file,data:new Uint8Array([1])}]);
      assert.equal(await p.machine.host.imageApply(rejected),STATUS.readOnly);
      await p.type('(color=? (image-pixel kept 0 0) color:red)');
      // Fixture red is255, not the CGA color:red170.
      await p.type('(= (image-width kept) 2)');assert.match(output(p.text),/(?:^|\n)#t\n/u);
      assert.equal(await p.machine.host.imageApply(encodeFiles([])),0);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
      await p.type('(guard (e (else \'png-stale)) (image-width kept))');
      assert.match(output(p.text),/(?:^|\n)png-stale\n/u);
      assert.equal(p.machine.host.bitmapFiles.active,null);
    } finally {p.stop();}
  });
  await check(`F4 PNG ${compiled ? 'compiled' : 'reference'}: finite guarded PNG examples load quietly, draw/save snapshots and refuse old output`,async()=>{
    const p=await prompt(compiled);
    try {
      p.machine.host.bitmapFiles.codec=createPngCodec({bitmap:null,inflate:nodePngInflate});
      for(const name of ['bitmap-png','bitmap-png-draw'])seedRoot(p.vfs,[[`/usr/examples/${name}.lisp`,readFileSync(join(ROOT,`docs/examples/${name}.lisp`),'utf8')]]);
      await p.type('(load "/usr/examples/bitmap-png-draw.lisp")');
      assert.equal(p.machine.host.bitmapFiles.opens,0);assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
      await p.type('(run-file "/usr/examples/bitmap-png.lisp")');
      assert.match(output(p.text),/\(2 2 #t\)/u);
      assert.deepEqual((await decodePng(await pngBytes(p.vfs,'/tmp/bitmap-png-example/source.png'))).data,CHECKER.data);
      await p.type('(run-file "/usr/examples/bitmap-png-draw.lisp")');
      assert.match(output(p.text),/\(2 2 #t\)/u);
      const snapshot=await decodePng(await pngBytes(p.vfs,'/tmp/bitmap-png-draw-example/pixels.png'));
      assert.deepEqual([snapshot.width,snapshot.height],[32,16]);
      assert.deepEqual([...snapshot.data.subarray(0,4)],[255,0,0,255]);
      assert.equal(p.manager.display(0).mode,0);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size,0);
      const before=await pngBytes(p.vfs,'/tmp/bitmap-png-draw-example/pixels.png');
      await p.type('(guard (e (else \'png-repeat-refused)) (run-file "/usr/examples/bitmap-png-draw.lisp"))');
      assert.match(output(p.text),/(?:^|\n)png-repeat-refused\n/u);
      assert.deepEqual(await pngBytes(p.vfs,'/tmp/bitmap-png-draw-example/pixels.png'),before);
    } finally {p.stop();}
  });
  await check(`F4 ${compiled ? 'compiled' : 'reference'}: immutable bitmap API, native draw, crop and explicit release`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(define image (make-image 2 3 (color 31 57 89 128)))');
      await p.type('(list (image? image) (image-width image) (image-height image) (color=? (image-pixel image 0 0) (color 31 57 89 128)) (image-pixel image -1 0))');
      assert.match(output(p.text), /\(#t 2 3 #t #f\)/u);
      const expected = new PixelDisplay(); expected.layout(pageOf(640, 480));
      const source = { width: 2, height: 3, data: new Uint8ClampedArray(24) };
      for (let at = 0; at < 24; at += 4) source.data.set([31, 57, 89, 128], at);
      await p.type('(draw-image (display-layer 0) image -2 3 8 9 0 0 2 3)');
      expected.drawImage(source, -2, 3, 8, 9, 0, 0, 2, 3);
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      assert.deepEqual(layer._data, expected._data);
      await p.type('(draw-image (display-layer 0) image 10 10)');
      expected.drawImage(source, 10, 10);
      await p.type('(draw-image (display-layer 0) image 20 20 4 6)');
      expected.drawImage(source, 20, 20, 4, 6);
      await p.type('(draw-image (display-layer 0) image 30 30 4 6 1 1 4 6)');
      expected.drawImage(source, 30, 30, 4, 6, 1, 1, 4, 6);
      assert.deepEqual(layer._data, expected._data, 'all draw signatures, scaling and outside-source skip');
      await p.type('(define cropped (image-region (display-layer 0) -1 2 4 4))');
      await p.type('(clear! (display-layer 0) color:red)');
      await p.type('(list (image-width cropped) (image-height cropped) (color=? (image-pixel cropped 0 0) color:transparent) (color=? (image-pixel cropped 1 1) (color 31 57 89 128)))');
      assert.match(output(p.text), /\(4 4 #t #t\)/u);
      await p.type('(define padded (image-region image -1 -1 4 5))');
      await p.type('(release-image! image)');
      await p.type('(list (image? image) (guard (e (else #t)) (image-width image) #f) (color=? (image-pixel padded 1 1) (color 31 57 89 128)))');
      assert.match(output(p.text), /\(#t #t #t\)/u);
      await p.type('(release-image! padded)');
      await p.type('(release-image! cropped)');
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0);
      assert.equal(p.machine.host._graphics.bitmaps.bytes, 0);
      await p.type("(every (lambda (name) (string? (documentation name))) '(make-image image? image-width image-height image-pixel image-region draw-image release-image!))");
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
    } finally { p.stop(); }
  });
  await check(`I5 ${compiled ? 'compiled' : 'reference'}: rgba->image uploads computed pixels in staged chunks, published only on commit`, async () => {
    const p = await prompt(compiled);
    try {
      const bitmaps = p.machine.host._graphics.bitmaps;
      await p.type("(set-display-mode! 0 'pixel)");
      // 64x48 is 12288 bytes: five chunks of at most 2984.
      await p.type('(define bytes (let ((b (make-bytevector (* 64 48 4) 0))) (do ((k 0 (+ k 1))) ((= k (bytevector-length b)) b) (bytevector-u8-set! b k (modulo (+ (* k 7) 3) 256)))))');
      await p.type('(define tile (rgba->image 64 48 bytes))');
      await p.type('(list (image? tile) (image-width tile) (image-height tile) (let ((c (image-pixel tile 63 47))) (list (color-red c) (color-green c) (color-blue c) (color-alpha c))))');
      const last = (64 * 48 - 1) * 4;
      const byte = (/** @type {number} */ k) => (k * 7 + 3) % 256;
      assert.match(output(p.text), new RegExp(`\\(#t 64 48 \\(${byte(last)} ${byte(last + 1)} ${byte(last + 2)} ${byte(last + 3)}\\)\\)`, 'u'), output(p.text));
      assert.equal(bitmaps.entries.size, 1);
      const image = [...bitmaps.entries.values()][0];
      assert.ok(image);
      assert.deepEqual([...image.data], Array.from({ length: 64 * 48 * 4 }, (_, k) => byte(k)), 'every byte, in order, straight alpha');
      assert.equal(bitmaps.upload, null); assert.equal(bitmaps.reservedEntries, 0); assert.equal(bitmaps.reservedBytes, 0);
      // It draws as any image does.
      await p.type('(begin (draw-image (display-layer 0) tile 3 5) (console-flush))');
      const expected = new PixelDisplay(); expected.layout(pageOf(640, 480));
      expected.drawImage({ width: 64, height: 48, data: Uint8ClampedArray.from(image.data) }, 3, 5);
      assert.deepEqual(/** @type {PixelDisplay} */ (p.manager.display(0))._data, expected._data, 'it draws as any image does');
      await p.type('(release-image! tile)');
      // A failure between begin and commit unwinds into cancel: nothing published, nothing reserved.
      const open = bitmaps.open.bind(bitmaps);
      let calls = 0;
      bitmaps.open = (/** @type {number} */ id) => { calls += 1; if (calls === 3) throw new Error('injected'); return open(id); };
      try {
        await p.type("(guard (e (#t 'unwound)) (rgba->image 64 48 bytes) 'made)");
      } finally { bitmaps.open = open; }
      assert.match(output(p.text), /(?:^|\n)unwound\n/u, output(p.text));
      assert.ok(calls >= 4, 'the third chunk failed and cancel ran');
      assert.equal(bitmaps.upload, null); assert.equal(bitmaps.entries.size, 0);
      assert.equal(bitmaps.reservedEntries, 0); assert.equal(bitmaps.reservedBytes, 0);
      assert.equal(bitmaps.entries.size, 0); assert.equal(bitmaps.bytes, 0);
      // Refusals before anything is staged.
      for (const bad of ['(rgba->image 2 2 (make-vector 16 0))', '(rgba->image 2 2 (make-bytevector 15 0))',
        '(rgba->image 0 1 (make-bytevector 0 0))', '(rgba->image 4097 1 (make-bytevector 16388 0))', '(rgba->image 2.0 2 (make-bytevector 16 0))',
        '(rgba->image 2 2)']) {
        await p.type(`(guard (e (#t 'refused)) ${bad} 'drawn)`);
        assert.match(output(p.text), /(?:^|\n)refused\n/u, bad);
      }
      assert.equal(bitmaps.entries.size, 0); assert.equal(bitmaps.upload, null); assert.equal(bitmaps.reservedEntries, 0);
      // The quota counts uploads as make-image's: the 65th image is refused and leaves nothing open.
      // Sixteen a line: each upload is three journaled calls in the reference evaluator.
      await p.type('(define (sixteen) (let loop ((k 0) (out (quote ()))) (if (= k 16) out (loop (+ k 1) (cons (rgba->image 1 1 (make-bytevector 4 255)) out)))))');
      await p.type('(define many (sixteen))');
      for (let k = 0; k < 3; k += 1) await p.type('(set! many (append (sixteen) many))');
      await p.type("(guard (e (#t 'quota)) (rgba->image 1 1 (make-bytevector 4 0)) 'made)");
      assert.match(output(p.text), /(?:^|\n)quota\n/u, output(p.text));
      assert.equal(bitmaps.entries.size, 64); assert.equal(bitmaps.upload, null); assert.equal(bitmaps.reservedEntries, 0);
      await p.type('(for-each release-image! many)');
      assert.equal(bitmaps.entries.size, 0);
      // An upload left open is refused by the next begin, and cancel ends it unpublished.
      await p.type('(define open (%display-u32 (%graphics-text-call 1 209 (vector-append (%display-i32 1) (%display-i32 1) (make-vector 4 0))) 8))');
      assert.ok(bitmaps.upload !== null);
      await p.type("(guard (e (#t 'busy)) (rgba->image 1 1 (make-bytevector 4 0)) 'made)");
      assert.match(output(p.text), /(?:^|\n)busy\n/u);
      await p.type("(guard (e (#t 'early)) (%graphics-text-call 1 211 (%display-i32 open)) 'committed)");
      assert.match(output(p.text), /(?:^|\n)early\n/u, 'an incomplete upload does not commit');
      await p.type('(%graphics-text-call 1 212 (%display-i32 open))');
      assert.equal(bitmaps.upload, null); assert.equal(bitmaps.entries.size, 0); assert.equal(bitmaps.reservedEntries, 0);
      await p.type("(guard (e (#t 'stale)) (%graphics-text-call 1 210 (vector-append (%display-i32 open) (%display-i32 0) (make-vector 4 0))) 'appended)");
      assert.match(output(p.text), /(?:^|\n)stale\n/u);
      await p.type("(every (lambda (name) (string? (documentation name))) '(rgba->image))");
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
    } finally { p.stop(); }
  });
  await check(`I5 ${compiled ? 'compiled' : 'reference'}: large uploads, and the reference evaluator's replay limit`, async () => {
    const p = await prompt(compiled);
    try {
      const bitmaps = p.machine.host._graphics.bitmaps;
      if (compiled) {
        await p.type('(define big (rgba->image 256 256 (make-bytevector (* 256 256 4) 200)))');
        await p.type('(list (image-width big) (color-alpha (image-pixel big 255 255)))');
        assert.match(output(p.text), /\(256 200\)/u, output(p.text));
        await p.type('(release-image! big)');
      } else {
        // 512x512 is a megabyte: more than one datum's replay journal holds.
        await p.type("(guard (e (#t (error-object-message e))) (rgba->image 512 512 (make-bytevector (* 512 512 4) 0)))");
        assert.match(output(p.text), /rgba->image: reference replay capacity exhausted/u, output(p.text));
        // The manual's figures: 240x240 fits one fresh line, 256x256 does not.
        await p.type("(guard (e (#t (error-object-message e))) (rgba->image 256 256 (make-bytevector (* 256 256 4) 0)))");
        assert.match(output(p.text).split('256 256 4) 0)))').at(-1) ?? '', /rgba->image: reference replay capacity exhausted/u, output(p.text));
        await p.type('(define fits (rgba->image 240 240 (make-bytevector (* 240 240 4) 9)))');
        await p.type('(image-width fits)');
        assert.match(output(p.text), /(?:^|\n)240\n/u, output(p.text));
        await p.type('(release-image! fits)');
      }
      assert.equal(bitmaps.entries.size, 0); assert.equal(bitmaps.upload, null); assert.equal(bitmaps.reservedEntries, 0);
    } finally { p.stop(); }
  });
  await check(`F4 ${compiled ? 'compiled' : 'reference'}: strict public validation and atomic stale-image suffix`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(define image (make-image 1 1 color:blue))');
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      const invalid = [
        '(make-image 0 1)', '(make-image 1.0 1)', '(make-image 4097 1)', '(make-image 4096 4096)',
        '(make-image 1 1 #f)', '(make-image 1 1 color:red color:blue)', '(make-image 1)',
        '(image-width #f)', '(image-height (display-layer 0))', '(image-pixel image 0.0 0)',
        '(image-pixel image 4294967296 0)', '(image-region image 0 0 0 1)',
        '(image-region (display-layer 7) 0 0 1 1)', '(draw-image (display-layer 0) image 0 0 1)',
        '(draw-image (display-layer 0) image 0 0 0 1)', '(draw-image (display-layer 0) image 0 0 1 1 -1 0 1 1)',
        '(draw-image (display-layer 0) #f 0 0)', '(release-image! (display-layer 0))',
        '(%graphics-text-call 4294967297 201 #(0 0 0 0 0 0 0 0))',
        '(%graphics-text-call 1 4294967496 #(1 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0))',
      ];
      for (const source of invalid) {
        const count = p.machine.host._graphics.bitmaps.entries.size;
        await p.type(`(guard (e (else 'f4-refused)) ${source} 'f4-failed)`);
        assert.match(output(p.text), /(?:^|\n)f4-refused\n/u, source);
        assert.equal(p.machine.host._graphics.bitmaps.entries.size, count);
      }
      await p.type('(release-image! image)');
      const before = layer._data.slice();
      await p.type('(guard (e (else #t)) (let ((d (display-layer 0))) (set-pixel! d 0 0 color:red) (draw-image d image 0 0 1 1 0 0 1 1) (console-flush)) #f)');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      assert.deepEqual(layer._data, before, 'stale source rejects the complete queued envelope, no point prefix');
      await p.type('(define-record-type <bitmap-image> (fake-image id) fake-image? (id fake-id))');
      await p.type('(image? (fake-image 1))');
      assert.match(output(p.text), /(?:^|\n)#f\n/u);
      await p.type('(image-width (%make-bitmap 4294967297))');
      assert.match(output(p.text), /invalid bitmap image ID/u);
    } finally { p.stop(); }
  });
  await check(`F4 ${compiled ? 'compiled' : 'reference'}: drawing posts and pending-frame replay retain exact ownership`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(define image (make-image 1 1 (color 1 2 3 128)))');
      const posts = p.posts.length;
      await p.type('(let ((d (display-layer 0))) (do ((i 0 (+ i 1))) ((= i 60)) (draw-image d image i 0 1 1 0 0 1 1)))');
      if (compiled) {
        const batches = p.posts.slice(posts).filter((m) => m.type === 'graphics-text-batch');
        assert.deepEqual(batches.map((m) => m.bytes.length), [2880], '60 actual calls, one post, no per-pixel transfer');
      }
      await p.type('(let ((i (make-image 1 1 color:red))) (draw-image (display-layer 0) i 0 1 1 1 0 0 1 1) (wait-frame) (release-image! i))');
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 1, 'replay neither reallocates nor repeats release');
      assert.deepEqual(/** @type {PixelDisplay} */ (p.manager.display(0)).pixel(0, 1), palette.red);
      await p.type('(let ((i (image-region image 0 0 1 1))) (wait-frame) (release-image! i))');
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 1);
      await p.type('(draw-image (display-layer 0) image 0 2 1 1 0 0 1 1)');
      await p.type('(release-image! image)');
      assert.deepEqual(/** @type {PixelDisplay} */ (p.manager.display(0)).pixel(0, 2), rgba(1, 2, 3, 128), 'release drains prior draw');
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0);
    } finally { p.stop(); }
  });
  await check(`F4 ${compiled ? 'compiled' : 'reference'}: finite bitmap example loads quietly and cleans own resources`, async () => {
    const p = await prompt(compiled);
    try {
      seedRoot(p.vfs, [['/usr/examples/bitmap-images.lisp', readFileSync(join(ROOT, 'docs/examples/bitmap-images.lisp'), 'utf8')]]);
      await p.type('(load "/usr/examples/bitmap-images.lisp")');
      assert.equal(p.manager.display(0).mode, 0);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0);
      await p.type('(run-file "/usr/examples/bitmap-images.lisp")');
      assert.equal(p.manager.display(0).mode, 0);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0);
      assert.equal(p.machine.host._graphics.bitmaps.bytes, 0);
      assert.equal(p.machine.status, 'running');
      assert.doesNotMatch(output(p.text), /error:/u);
    } finally { p.stop(); }
  });
  await check(`F4 ${compiled ? 'compiled' : 'reference'}: interruption keeps suspended images and unwind releases once`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      const program = '(let ((i (make-image 1 1 (color 7 8 9 128)))) (dynamic-wind (lambda () #f) (lambda () (with-console-input-mode \'raw (lambda () (draw-image (display-layer 0) i 0 0 1 1 0 0 1 1) (console-flush) (console-read-event)))) (lambda () (release-image! i))))';
      await p.type(program, false);
      await until(p.machine, () => p.text.consoleInput.pending !== null);
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 1);
      assert.equal(p.machine.interrupt(), true);
      await p.wait();
      if (compiled) {
        assert.equal(p.machine.host._graphics.bitmaps.entries.size, 1, 'debugger suspension retains ownership');
        await p.type('continue', false);
        await until(p.machine, () => p.text.consoleInput.mode === 'raw' && p.text.consoleInput.pending !== null);
        p.key('ArrowRight'); await p.wait();
      }
      assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0);
      assert.deepEqual(/** @type {PixelDisplay} */ (p.manager.display(0)).pixel(0, 0), rgba(7, 8, 9, 128), 'no repeated blend');
      if (compiled) {
        await p.type(program, false);
        await until(p.machine, () => p.text.consoleInput.pending !== null);
        assert.equal(p.machine.interrupt(), true); await p.wait();
        await p.type('abort');
        assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0, 'abort executes release cleanup');
      }
      await p.type('(define retained (make-image 1 1))');
      await p.type('(exit)');
      assert.equal(p.machine.host._graphics.bitmaps.bytes, 0, 'halt owns final cleanup');
      assert.equal(p.text.consoleInput.mode, 'line');
    } finally { p.stop(); }
  });
  await check(`F3 ${compiled ? 'compiled' : 'reference'}: native shapes, alpha, pen isolation and canonical query barriers`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      const expected = new PixelDisplay();
      expected.layout(pageOf(640, 480));
      await p.type("(every (lambda (name) (and (string? (documentation name)) (string=? (documentation-category name) \"The system\"))) '(pixel-dimensions pen-color set-pen-color! pixel set-pixel! draw-line draw-rect fill-rect draw-poly fill-poly draw-ellipse fill-ellipse clear! scroll-x! scroll-y!))");
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      await p.type('(color=? (pen-color (display-layer 0)) color:white)');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      const ink = rgba(31, 57, 89, 128);
      const operations = [
        ['(clear! d (color 4 5 6 0))', () => expected.clear(rgba(4, 5, 6, 0))],
        ['(set-pixel! d 3 4)', () => expected.setPixel(3, 4, ink)],
        ['(draw-line d -5 6 12 7)', () => expected.drawLine(-5, 6, 12, 7, ink)],
        ['(draw-rect d -2 -1 8 9)', () => expected.drawRect(-2, -1, 8, 9, ink)],
        ['(fill-rect d 14 12 10 10 color:red)', () => expected.fillRect(14, 12, 10, 10, palette.red)],
        ["(draw-poly d '((-4 -5) (7 1) (9 9)))", () => expected.drawPoly([[-4, -5], [7, 1], [9, 9]], ink)],
        ['(fill-poly d #(#(20 20) #(28 20) #(24 29)) color:blue)', () => expected.fillPoly([[20, 20], [28, 20], [24, 29]], palette.blue)],
        ['(draw-ellipse d -3 -2 15 14)', () => expected.drawEllipse(-3, -2, 15, 14, ink)],
        ['(fill-ellipse d 40 40 32 30 color:green)', () => expected.fillEllipse(40, 40, 32, 30, palette.green)],
        ['(scroll-x! d 2)', () => expected.scrollX(2)],
        ['(scroll-y! d -1)', () => expected.scrollY(-1)],
        ['(scroll-x! d 0)', () => expected.scrollX(0)],
        ['(scroll-y! d 2147483647)', () => expected.scrollY(2147483647)],
        ['(scroll-x! d -2147483648)', () => expected.scrollX(-2147483648)],
      ];
      await p.type('(set-pen-color! (display-layer 0) (color 31 57 89 128))');
      const state = [p.text.color, p.text.selectedBackgroundColor, p.text.inverse, p.text.consoleInput.mode];
      for (const [source, effect] of operations) {
        const history = p.text.history.slice();
        const line = `(let ((d (display-layer 0)) (position (console-position))) ${source} (list (color? (pixel d 0 0)) (color=? (pen-color d) (color 31 57 89 128)) (pixel d -1 0) (pixel-dimensions d) (equal? position (console-position))))`;
        await p.type(line);
        /** @type {() => void} */ (effect)();
        assert.deepEqual(layer._data, expected._data, String(source));
        assert.match(output(p.text), /(?:^|\n)\(#t #t #f \(640 480\) #t\)\n/u);
        assert.deepEqual(p.text.history, [...history, line]);
        assert.deepEqual([p.text.color, p.text.selectedBackgroundColor, p.text.inverse, p.text.consoleInput.mode], state);
      }
      await p.type('(let ((d (display-layer 0))) (clear! d) (set-pixel! d 0 0 color:red) (color=? (pixel d 0 0) color:red))');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      assert.deepEqual(layer.pixel(1, 0), palette.clear, 'clear defaults to transparent replacement, not pen');
      await p.type("(let ((d (display-layer 0))) (draw-poly d '()) (fill-poly d '#(#(1 1))) (console-flush))");
      assert.deepEqual(layer.pixel(1, 1), ink);
      let renders = 0;
      layer.render = () => { renders += 1; };
      const snapshot = layer._data.slice();
      p.manager.render(makeContext(), pageOf(640, 480, 2));
      assert.equal(renders, 0, 'line input suppresses pixels without erasing');
      p.text.cancelInput();
      p.text.consoleInput.setMode('raw');
      p.manager.render(makeContext(), pageOf(640, 480, 2));
      assert.equal(renders, 1);
      assert.deepEqual(layer._data, snapshot);
      p.text.consoleInput.reset();
    } finally { p.stop(); }
  });
  await check(`F3 ${compiled ? 'compiled' : 'reference'}: strict arities, whole vertices/colors and atomic stale suffixes`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(define pd (display-layer 0))');
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      layer.setPixel(0, 0, palette.green);
      const bad = [
        '(pixel)', '(pixel pd 0)', '(pixel pd 0 0 0)', '(pixel-dimensions)', '(pixel-dimensions pd 0)',
        '(pen-color)', '(pen-color pd 0)', '(set-pen-color! pd)', '(set-pen-color! pd color:red 0)',
        '(clear!)', '(clear! pd color:red color:blue)', '(clear! pd #f)',
        '(set-pixel! pd 0)', '(set-pixel! pd 0 0 color:red color:blue)',
        '(set-pixel! pd 0.0 0)', '(set-pixel! pd 0 1/2)', '(set-pixel! pd 2147483648 0)',
        '(set-pixel! pd 0 -2147483649)', '(set-pixel! pd -1 -1 "red")',
        '(draw-line pd 0 0 1)', '(draw-line pd 0 0 1 1 #f)', '(draw-line pd 0 0 65537 0)',
        '(draw-rect pd 0 0 1 1 0)', '(fill-rect pd 0 0 1.0 1)',
        '(draw-ellipse pd 0 0 #f 0)', '(fill-ellipse pd 0 0 1 1 color:red color:blue)',
        "(draw-poly pd '((0 0) (-100 -100) (0 0 0)))",
        "(fill-poly pd '((0 0) (1 1) (2147483648 0)))",
        "(fill-poly pd '((0 0) (1 1) (2 2.0)))",
        "(draw-poly pd '(0 1))", "(draw-poly pd '((0 0) . 1))",
        '(draw-poly pd (make-vector 129 #(0 0)))', '(fill-poly pd #() #f)',
        '(scroll-x! pd)', '(scroll-x! pd 1 2)', '(scroll-y! pd 1.0)',
        '(pixel #f 0 0)', '(pixel (display-layer 7) 0 0)',
        '(set-pixel! (%make-display 4294967297) 0 0 color:red)',
        '(set-pixel! (%make-display 1.0) 0 0 color:red)',
        '(set-pixel! (%make-display "1") 0 0 color:red)',
        '(clear! (%make-display 0))', '(pen-color (%make-display -1))',
        '(%graphics-text-call 4294967297 105 #(0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))',
        '(%graphics-text-call (%display-id pd) 4294967401 #(0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))',
        '(%graphics-text-call (%display-id pd) 105.0 #(0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))',
        '(%graphics-text-call (%display-id pd) 105 #(0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 256))',
        '(pixel (display-layer 1) 0 0)', '(pixel (display-layer 3) 0 0)',
        '(pixel (let () (define-record-type <display> (fake id) fake? (id fake-id)) (fake 1)) 0 0)',
        '(display-dimensions pd)', '(display-clear! pd)',
      ];
      for (let i = 0; i < bad.length; i += 6) {
        const guards = bad.slice(i, i + 6).map((call) => `(guard (e (#t #t)) ${call} (console-flush) #f)`).join(' ');
        await p.type(`(if (and ${guards}) 'pixel-validated 'failed)`);
        assert.match(output(p.text), /(?:^|\n)pixel-validated\n/u);
        assert.deepEqual(layer.pixel(0, 0), palette.green);
      }
      await p.type("(let ((old pd)) (set-display-mode! 0 'off) (set-display-mode! 0 'pixel) (guard (e (#t 'pixel-atomic)) (set-pixel! (display-layer 0) 0 0 color:red) (set-pixel! old 0 0 color:blue) (console-flush)))");
      assert.match(output(p.text), /(?:^|\n)pixel-atomic\n/u);
      assert.deepEqual(layer.pixel(0, 0), palette.green, 'bad suffix refuses whole envelope');
      await p.type("(begin (console-flush) 'pixel-consumed)");
      assert.match(output(p.text), /(?:^|\n)pixel-consumed\n/u);
      await p.type('(let ((d (display-layer 0))) (set-pixel! d -2147483648 2147483647) (draw-rect d 2147483646 2147483646 2147483647 2147483647) (fill-rect d -2147483648 -2147483648 2147483647 2147483647 (color 0 0 0 0)) (draw-ellipse d -2147483648 -2147483648 -2147483647 -2147483647) (draw-line d 2147483646 2147483646 2147483647 2147483647) (console-flush))');
      assert.deepEqual(layer.pixel(0, 0), palette.green, 'extreme offscreen commands are bounded no-ops');
      assert.doesNotMatch(output(p.text), /(?:^|\n)error:/u);
    } finally { p.stop(); }
  });
  await check(`F3 ${compiled ? 'compiled' : 'reference'}: 100 real point calls one post, exhaustion, output/frame replay and last result`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      await p.type("'pixel-last-result");
      const descriptors = p.machine.host._fds.size;
      const start = p.posts.length;
      await p.type('(let ((d (display-layer 0))) (do ((i 0 (+ i 1))) ((= i 100)) (set-pixel! d i 0 color:red)) (console-flush))');
      for (let i = 0; i < 100; i += 1) assert.deepEqual(layer.pixel(i, 0), palette.red);
      if (compiled) {
        const messages = p.posts.slice(start);
        assert.deepEqual(messages.filter((m) => m.type === 'graphics-text-batch').map((m) => m.bytes.length), [2800]);
        assert.equal(messages.filter((m) => m.type === 'call' && m.number === 31 && m.args[0] === 13).length, 0, 'no per-point blocking calls');
      }
      const emptyWrites = p.posts.length;
      await p.type('(let ((d (display-layer 0))) (do ((i 0 (+ i 1))) ((= i 100)) (display "") (set-pixel! d i 3 color:green)) (console-flush))');
      if (compiled) assert.deepEqual(p.posts.slice(emptyWrites).filter((m) => m.type === 'graphics-text-batch').map((m) => m.bytes.length), [2800], '100 empty writes do not split the point batch');
      const exhausted = p.posts.length;
      await p.type('(let ((d (display-layer 0))) (do ((i 0 (+ i 1))) ((= i 220)) (set-pixel! d i 1 color:blue)) (console-flush))');
      if (compiled) assert.deepEqual(p.posts.slice(exhausted).filter((m) => m.type === 'graphics-text-batch').map((m) => m.bytes.length), [2996, 2996, 168]);
      for (let i = 0; i < 220; i += 1) assert.deepEqual(layer.pixel(i, 1), palette.blue);
      let writes = 0;
      const native = layer.setPixel.bind(layer);
      layer.setPixel = (...args) => { writes += 1; return native(...args); };
      await p.type('(let ((d (display-layer 0))) (set-pixel! d 0 2 (color 1 2 3 128)) (display "pixel-once") (hash-table-set! *env* \'tab-width 4) (wait-frame) (color=? (pixel d 0 2) (color 1 2 3 128)))');
      assert.equal(writes, 1, 'pending frame does not repeat translucent plotting');
      assert.match(output(p.text), /pixel-once#t\n/u);
      assert.equal(output(p.text).split('pixel-once#t').length - 1, 1);
      await p.type("'pixel-last-result");
      await p.type('(guard (e (#t (if #f #f))) (set-pixel! (display-layer 7) 0 0) (console-flush))');
      await p.type('_');
      assert.match(output(p.text), /(?:^|\n)pixel-last-result\n/u);
      assert.equal(p.text.tabWidth, 4);
      await p.type('(let ((d (display-layer 0))) (call-with-output-file "/tmp/pixel-output" (lambda (port) (display "P" port) (set-pixel! d 0 4 color:cyan) (wait-frame) (display "Q" port))) (list (color=? (pixel d 0 4) color:cyan) (call-with-input-file "/tmp/pixel-output" (lambda (port) (read-string 2 port)))))');
      assert.match(output(p.text), /(?:^|\n)\(#t "PQ"\)\n/u, 'redirected ports and pending drawing preserve bytes');
      assert.equal(p.machine.host._fds.size, descriptors, 'graphics does not create additional terminal ports');
    } finally { p.stop(); }
  });
  await check(`I2 ${compiled ? 'compiled' : 'reference'}: circles, arcs, curves and thick lines send each pixel once and keep their shape across edges`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      const ink = rgba(31, 57, 89, 128);
      const once = new PixelDisplay();
      once.layout(pageOf(640, 480));
      once.setPixel(0, 0, ink);
      const single = once.pixel(0, 0);
      /** @returns {Set<string>} every touched pixel, each blended exactly once */
      const touched = () => {
        const set = new Set();
        for (let y = 0; y < 480; y += 1) for (let x = 0; x < 640; x += 1) {
          const pixel = layer.pixel(x, y);
          if (pixel === null || pixel.a === 0) continue;
          assert.deepEqual(pixel, single, `pixel ${x},${y} blended once`);
          set.add(`${x},${y}`);
        }
        return set;
      };
      /** @param {string} source drawing, with d bound @returns {Promise<Set<string>>} its pixels */
      const draw = async (source) => {
        await p.type(`(let ((d (display-layer 0))) (clear! d) ${source} (console-flush) 'drawn)`);
        const tail = output(p.text).split('\n').filter((line) => line !== '').slice(-2).join('\n') + '\n';
        assert.match(tail, /(?:^|\n)drawn\n/u, `${source}\n${tail}`);
        return touched();
      };
      /** @param {Set<string>} set pixels @param {number} dx shift @param {number} dy shift @returns {Set<string>} clipped shift */
      const shift = (set, dx, dy) => new Set([...set].map((k) => {
        const [x = 0, y = 0] = k.split(',').map(Number);
        return [x + dx, y + dy];
      }).filter(([x = -1, y = -1]) => x >= 0 && y >= 0 && x < 640 && y < 480).map(([x, y]) => `${x},${y}`));
      const color = '(color 31 57 89 128)';
      await p.type("(every (lambda (name) (and (string? (documentation name)) (string=? (documentation-category name) \"The system\"))) '(draw-circle fill-circle draw-arc draw-bezier draw-thick-line))");
      assert.match(output(p.text), /(?:^|\n)#t\n/u);

      // Circles: symmetric about the centre, within half a pixel of the radius, and
      // the same set when the circle crosses the buffer's edge.
      assert.deepEqual([...(await draw(`(draw-circle d 5 5 0 ${color})`))], ['5,5']);
      const circle = await draw(`(draw-circle d 40 40 10 ${color})`);
      for (const key of circle) {
        const [x, y] = key.split(',').map(Number);
        const dx = /** @type {number} */ (x) - 40, dy = /** @type {number} */ (y) - 40;
        for (const [sx, sy] of [[dx, dy], [dy, dx], [-dx, dy], [dx, -dy]]) assert.ok(circle.has(`${40 + /** @type {number} */ (sx)},${40 + /** @type {number} */ (sy)}`), `symmetric ${key}`);
        assert.ok(Math.abs(Math.hypot(dx, dy) - 10) <= 0.5 + 1e-9, `on the circle ${key}`);
      }
      for (const key of ['50,40', '30,40', '40,50', '40,30']) assert.ok(circle.has(key), key);
      assert.deepEqual(await draw(`(draw-circle d 2 3 10 ${color})`), shift(circle, -38, -37), 'edge keeps the outline');
      const disc = await draw(`(fill-circle d 40 40 10 ${color})`);
      for (const key of circle) assert.ok(disc.has(key), `fill covers outline ${key}`);
      for (const key of disc) {
        const [x, y] = key.split(',').map(Number);
        assert.ok(Math.hypot(/** @type {number} */ (x) - 40, /** @type {number} */ (y) - 40) <= 10.5, `inside ${key}`);
      }
      assert.ok(disc.has('40,40') && disc.has('33,45'));
      assert.deepEqual(await draw(`(fill-circle d -3 470 10 ${color})`), shift(disc, -43, 430), 'edge keeps the disc');

      // Arcs: clockwise from +x in a y-down buffer, so 0 to 90 runs right then down.
      const arc = await draw(`(draw-arc d 40 40 10 0 90 ${color})`);
      assert.ok(arc.has('50,40') && arc.has('40,50'), 'quarter arc ends');
      for (const key of arc) {
        const [x, y] = key.split(',').map(Number);
        assert.ok(/** @type {number} */ (x) >= 40 && /** @type {number} */ (y) >= 40, `lower right ${key}`);
        assert.ok(Math.abs(Math.hypot(/** @type {number} */ (x) - 40, /** @type {number} */ (y) - 40) - 10) <= 1, `near the circle ${key}`);
      }
      assert.deepEqual(await draw(`(draw-arc d 40 40 10 350 10 ${color})`), await draw(`(draw-arc d 40 40 10 -10 10 ${color})`), 'end before start wraps once');
      const whole = await draw(`(draw-arc d 40 40 10 0 720 ${color})`);
      assert.ok(whole.has('30,40') && whole.has('40,30') && whole.size > 40, 'a sweep of 360 or more is the whole circle');

      // Curves: the ends, 8-connected pixels and closeness to the true curve.
      /** @param {Set<string>} set pixels @param {(t: number) => number[]} at curve */
      const nearCurve = (set, at) => {
        for (const key of set) {
          const [x, y] = key.split(',').map(Number);
          let best = Infinity;
          for (let i = 0; i <= 2000; i += 1) {
            const [cx, cy] = at(i / 2000);
            best = Math.min(best, Math.hypot(/** @type {number} */ (x) - /** @type {number} */ (cx), /** @type {number} */ (y) - /** @type {number} */ (cy)));
          }
          assert.ok(best <= 1.25, `${key} within ${best}`);
        }
      };
      const quadratic = await draw(`(draw-bezier d 10 100 60 20 110 100 ${color})`);
      assert.ok(quadratic.has('10,100') && quadratic.has('110,100'));
      nearCurve(quadratic, (t) => [(1 - t) ** 2 * 10 + 2 * (1 - t) * t * 60 + t * t * 110, (1 - t) ** 2 * 100 + 2 * (1 - t) * t * 20 + t * t * 100]);
      const cubic = await draw(`(draw-bezier d 10 10 200 10 -100 150 150 150 ${color})`);
      for (const key of cubic) {
        const [x, y] = key.split(',').map(Number);
        const neighbours = [-1, 0, 1].flatMap((a) => [-1, 0, 1].map((b) => `${/** @type {number} */ (x) + a},${/** @type {number} */ (y) + b}`)).filter((k) => k !== key && cubic.has(k));
        assert.ok(neighbours.length >= 1, `connected ${key}`);
      }
      nearCurve(cubic, (t) => {
        const u = 1 - t;
        return [u ** 3 * 10 + 3 * u * u * t * 200 + 3 * u * t * t * -100 + t ** 3 * 150, u ** 3 * 10 + 3 * u * u * t * 10 + 3 * u * t * t * 150 + t ** 3 * 150];
      });

      // Thick lines: square ends between pixel centres; width 1 is draw-line.
      const band = await draw(`(draw-thick-line d -5 5 10 5 3 ${color})`);
      const expected = new Set();
      for (let y = 4; y <= 6; y += 1) for (let x = 0; x <= 10; x += 1) expected.add(`${x},${y}`);
      assert.deepEqual(band, expected);
      const square = await draw(`(draw-thick-line d 20 20 20 20 4 ${color})`);
      assert.equal(square.size, 16, 'a zero-length line is a width-sided square');
      const thin = await draw(`(draw-thick-line d 3 4 30 17 1 ${color})`);
      assert.deepEqual(thin, await draw(`(draw-line d 3 4 30 17 ${color})`));
      const diagonal = await draw(`(draw-thick-line d 100 100 140 130 5 ${color})`);
      assert.ok(diagonal.has('100,100') && diagonal.has('140,130') && diagonal.has('120,115'));

      // Batching: a long curve's pixels go in bounded posts, never one call a pixel.
      const start = p.posts.length;
      const big = await draw(`(draw-circle d 300 240 200 ${color})`);
      if (compiled) {
        const messages = p.posts.slice(start);
        const batches = messages.filter((m) => m.type === 'graphics-text-batch').length;
        assert.ok(batches <= Math.ceil(big.size / 100) + 2, `${batches} posts for ${big.size} pixels`);
        assert.equal(messages.filter((m) => m.type === 'call' && m.number === 31 && m.args[0] === 13).length, 0, 'no per-pixel blocking calls');
      }
    } finally { p.stop(); }
  });
  await check(`I2 ${compiled ? 'compiled' : 'reference'}: helper arities, types and bounds refuse before drawing`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(define pd (display-layer 0))');
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      layer.setPixel(0, 0, palette.green);
      const bad = [
        '(draw-circle pd 0 0)', '(draw-circle pd 0 0 -1)', '(draw-circle pd 0 0 1.5)', '(draw-circle pd 0 0 65537)',
        '(draw-circle pd 0 0 2 color:red color:blue)', '(fill-circle pd 0.0 0 2)', '(fill-circle pd 0 0 2 #f)',
        '(draw-arc pd 0 0 2 0)', '(draw-arc pd 0 0 2 0 +inf.0)', '(draw-arc pd 0 0 2 "0" 90)',
        '(draw-bezier pd 0 0 1 1 2)', '(draw-bezier pd 0 0 1 1 2 2 3)', '(draw-bezier pd 0 0 1 1 2 2.5)',
        '(draw-bezier pd 0 0 70000 0 2 2)', '(draw-bezier pd 0 0 1 1 2 2 3 3 color:red color:blue)',
        '(draw-thick-line pd 0 0 1 1)', '(draw-thick-line pd 0 0 1 1 0)', '(draw-thick-line pd 0 0 1 1 65537)',
        '(draw-thick-line pd 0 0 70000 0 2)', '(draw-thick-line pd 0 0 1 1 2.0)',
        '(draw-circle (display-layer 7) 0 0 1)', '(draw-circle #f 0 0 1)',
      ];
      for (let i = 0; i < bad.length; i += 6) {
        const guards = bad.slice(i, i + 6).map((call) => `(guard (e (#t #t)) ${call} (console-flush) #f)`).join(' ');
        await p.type(`(if (and ${guards}) 'helpers-validated 'failed)`);
        assert.match(output(p.text), /(?:^|\n)helpers-validated\n/u);
        assert.deepEqual(layer.pixel(0, 0), palette.green);
      }
      await p.type('(let ((d (display-layer 0))) (draw-circle d -2147483648 -2147483648 65536) (fill-circle d 2147483647 2147483647 65536) (draw-arc d -2147483648 0 65536 0 360) (draw-thick-line d -2147483648 0 -2147418112 0 65536) (console-flush) (color=? (pixel d 0 0) color:green))');
      assert.match(output(p.text), /(?:^|\n)#t\n/u, output(p.text));
    } finally { p.stop(); }
  });
  await check(`F3 ${compiled ? 'compiled' : 'reference'}: finite guarded examples run quiet, detach only their layer and refuse busy slots`, async () => {
    const p = await prompt(compiled);
    try {
      for (const name of ['pixel-shapes', 'pixel-points', 'pixel-curves', 'rgba-image']) {
        seedRoot(p.vfs, [[`/usr/examples/${name}.lisp`, readFileSync(join(ROOT, `docs/examples/${name}.lisp`), 'utf8')]]);
        await p.type(`(load "/usr/examples/${name}.lisp")`);
        assert.equal(p.manager.display(0).mode, 0, 'load is quiet and does not select pixel mode');
        const console = p.manager.display(3), backdrop = p.manager.display(7);
        const start = p.posts.length, from = output(p.text).length;
        await p.type(`(run-file "/usr/examples/${name}.lisp")`);
        const own = output(p.text).slice(from);
        assert.equal(p.manager.display(0).mode, 0);
        assert.equal(p.manager.display(3), console);
        assert.equal(p.manager.display(7), backdrop);
        if (!compiled && name === 'pixel-curves') {
          // Each reference pixel call is logged for replay; a datum that waits a
          // frame may make 256, so the example's frames are refused there.
          assert.match(own, /wait-frame: reference datum replay budget exhausted/u, own);
        } else assert.doesNotMatch(own, /error:|break>|1>/u, own);
        if (compiled && name === 'pixel-points') {
          assert.deepEqual(p.posts.slice(start).filter((m) => m.type === 'graphics-text-batch' && m.bytes.length === 2800).map((m) => m.bytes.length), [2800, 2800]);
        }
        await p.type("(set-display-mode! 0 'solid-color)");
        const busy = p.manager.display(0);
        await p.type(`(guard (e (#t 'pixel-busy)) (run-file "/usr/examples/${name}.lisp"))`);
        assert.match(output(p.text), /(?:^|\n)pixel-busy\n/u);
        assert.equal(p.manager.display(0), busy);
        await p.type("(set-display-mode! 0 'off)");
      }
    } finally { p.stop(); }
  });
  await check(`F3 ${compiled ? 'compiled' : 'reference'}: raw interruption/debugger and console-screen/header presentation preserve pixels`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
      let renders = 0;
      layer.render = () => { renders += 1; };
      await p.type("'pixel-interrupt-result");
      await p.type('(with-console-input-mode \'raw (lambda () (set-pixel! (display-layer 0) 0 0 (color 12 34 56 128)) (console-flush) (console-read-event) (set-pixel! (display-layer 0) 1 0 color:red)))', false);
      await until(p.machine, () => p.text.consoleInput.pending !== null);
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, 1);
      assert.deepEqual(layer.pixel(0, 0), rgba(12, 34, 56, 128));
      assert.equal(p.machine.interrupt(), true);
      await p.wait();
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, 1, 'debugger/prompt line input suppresses pixels');
      if (compiled) {
        assert.match(output(p.text), /1>/u);
        await p.type('continue', false);
        await until(p.machine, () => p.text.consoleInput.mode === 'raw' && p.text.consoleInput.pending !== null);
        p.key('ArrowRight');
        await p.wait();
        assert.deepEqual(layer.pixel(1, 0), palette.red);
      } else assert.deepEqual(layer.pixel(1, 0), palette.clear, 'reference interruption unwinds, not continue');
      assert.deepEqual(layer.pixel(0, 0), rgba(12, 34, 56, 128), 'no duplicate blend after interruption');
      await p.type('_');
      if (!compiled) assert.match(output(p.text), /(?:^|\n)pixel-interrupt-result\n/u);
      // A header is not a pixel overlay exception; a screen scope intentionally
      // hides program layers even while its separately owned raw input waits.
      await p.type('(with-console-screen (lambda () (with-console-input-mode \'raw console-read-event)))', false);
      await until(p.machine, () => p.text.consoleInput.pending !== null);
      const before = renders;
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, before, 'console screen scope hides program pixels');
      p.key('ArrowRight');
      await p.wait();
      await p.type('(with-console-reserved-top 1 (lambda () (with-console-input-mode \'raw console-read-event)))', false);
      await until(p.machine, () => p.text.consoleInput.pending !== null);
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, before + 1, 'header reservation does not hide raw pixels');
      p.key('ArrowRight');
      await p.wait();
      assert.deepEqual(layer.pixel(0, 0), rgba(12, 34, 56, 128));
      assert.equal(p.text.consoleInput.mode, 'line');
      if (compiled) {
        await p.type('(dynamic-wind (lambda () (if #f #f)) (lambda () (with-console-input-mode \'raw console-read-event)) (lambda () (set-display-mode! 0 \'off)))', false);
        await until(p.machine, () => p.text.consoleInput.pending !== null);
        assert.equal(p.machine.interrupt(), true);
        await p.wait();
        assert.equal(p.manager.display(0), layer, 'debugger suspension does not run cleanup');
        await p.type('abort');
        assert.equal(p.manager.display(0).mode, 0, 'abort executes program cleanup');
        await p.type("(set-display-mode! 0 'pixel)");
        await p.type('(%runtime.%stack-mark 1073741823)');
        await p.type('(define (pixel-deep n) (+ 1 (pixel-deep n)))');
        await p.type('(with-console-input-mode \'raw (lambda () (set-pixel! (display-layer 0) 2 0 color:blue) (console-flush) (pixel-deep 0)))');
        assert.match(output(p.text), /error: stack overflow/u);
        assert.equal(p.text.consoleInput.mode, 'line');
        await p.type('(color=? (pixel (display-layer 0) 2 0) color:blue)');
        assert.match(output(p.text), /(?:^|\n)#t\n/u);
      }
      await p.type('(exit)');
      assert.equal(p.manager.display(0).mode, 0, 'halt discards pixel reserves');
      assert.equal(p.manager.display(3), p.text);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text wrappers draw literal cells and clipped positioned text without console state changes`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      const history = p.text.history.slice();
      const source = `(let ((d (display-layer 0)) (position (console-position)) (colors (console-colors)) (mode (console-input-mode)))
        (hash-table-set! *env* 'tab-width 4)
        (set-display-colors! d (color 12 34 56) (color 70 80 90 0))
        (set-display-inverse! d #t)
        (display-write-at! d -2 1 "XYA\\tB")
        (set-display-cell! d 0 0 9)
        (set-display-cell! d 1 0 255 color:red)
        (set-display-cell! d 2 0 0 color:blue (color 1 2 3 0))
        (display-write-at! d 0 2 "Z" color:green color:blue)
        (console-flush)
        (list (equal? position (console-position))
              (let ((now (console-colors))) (and (color=? (car colors) (car now)) (color=? (cadr colors) (cadr now))))
              (eq? mode (console-input-mode))
              (display-inverse? d) (equal? (display-dimensions d) (console-size))
              (color=? (cadr (display-cell d 0 0)) (color 12 34 56))
              (color=? (caddr (display-cell d 0 0)) (color 70 80 90 0))))`.replaceAll('\n', ' ');
      await p.type(source);
      assert.match(output(p.text), /(?:^|\n)\(#t #t #t #t #t #t #t\)\n/u);
      assert.deepEqual(p.text.history, [...history, source]);
      assert.equal(layer.cell(0, 0), '\t');
      assert.equal(layer.cell(1, 0).charCodeAt(0), 255);
      assert.equal(layer.cell(2, 0).charCodeAt(0), 0);
      assert.equal(layer.cell(0, 1), 'A');
      assert.equal(layer.cell(3, 1), ' ');
      assert.equal(layer.cell(4, 1), 'B', 'tabs use the VM tab-width at absolute cell stops');
      assert.deepEqual(layer.getCellColor(0, 0), { fg: rgba(12, 34, 56), bg: rgba(70, 80, 90, 0) });
      assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: rgba(12, 34, 56) });
      assert.deepEqual(layer.getCellColor(0, 2), { fg: palette.blue, bg: palette.green });
      assert.deepEqual(layer.getCellColor(1, 0), { fg: palette.red, bg: rgba(70, 80, 90, 0) });
      assert.deepEqual(layer.getCellColor(2, 0), { fg: palette.blue, bg: rgba(1, 2, 3, 0) });
      assert.deepEqual(layer.history, []);
      assert.equal(layer.consoleInput.target, null);
      await p.type('(if (every (lambda (name) (not (eq? #f (documentation name)))) \'(display-dimensions display-colors set-display-colors! display-inverse? set-display-inverse! display-write-at! display-cell set-display-cell! display-clear! display-clear-region! display-scroll!)) \'documented \'missing)');
      assert.match(output(p.text), /(?:^|\n)documented\n/u);
      const stable = [layer.cell(0, 1), layer.getCellColor(0, 1), layer.alpha];
      let renders = 0;
      const render = layer.render.bind(layer);
      layer.render = (...args) => { renders += 1; render(...args); };
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, 0, 'prompt line focus suppresses program text presentation');
      assert.deepEqual([layer.cell(0, 1), layer.getCellColor(0, 1), layer.alpha], stable);
      p.text.cancelInput();
      p.text.consoleInput.setMode('raw');
      p.manager.render(makeContext(), pageOf(640, 480));
      assert.equal(renders, 1);
      assert.deepEqual([layer.cell(0, 1), layer.getCellColor(0, 1), layer.alpha], stable);
      p.text.consoleInput.reset();
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text wrappers reject arities, types, malformed invisible suffixes and invalid handles`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      await p.type('(define td (display-layer 0))');
      const bad = [
        '(display-dimensions)', '(display-dimensions td 0)', '(display-colors)', '(display-colors td 0)',
        '(display-inverse?)', '(display-inverse? td 0)', '(display-clear!)', '(display-clear! td 0)',
        '(display-cell td 0)', '(display-cell td 0 0 0)', '(set-display-cell! td 0 0)',
        '(set-display-cell! td 0 0 0 color:red color:black color:white)',
        '(display-write-at! td 0 0)', '(display-write-at! td 0 0 "" color:red color:black color:white)',
        '(display-scroll! td)', '(display-scroll! td 0 1)',
        '(display-clear-region! td 0 0 1)', '(display-clear-region! td 0 0 1 1 1)',
        '(set-display-colors! td color:red)', '(set-display-colors! td color:red color:black 0)',
        '(set-display-inverse! td)', '(set-display-inverse! td #t 0)',
        '(set-display-inverse! td 1)', '(set-display-colors! td "red" color:black)',
        '(set-display-cell! td 0 0 256)', '(set-display-cell! td 0 0 -1)', '(set-display-cell! td 0 0 1.0)',
        '(set-display-cell! td 0 0 #\\A)', '(set-display-cell! td 0 0 0 "red")',
        '(display-write-at! td 0 0 "X" color:red #f)', '(display-write-at! td 0 0 #f)',
        '(display-write-at! td 2147483647 0 (string #\\X #\\newline))',
        '(display-write-at! td 0 -1 (string #\\X #\\return))',
        '(display-cell td 0.0 0)', '(display-cell td 2147483648 0)',
        '(display-clear-region! td 0 0 -1 1)', '(display-clear-region! td 0 0 1 1.0)',
        '(display-scroll! td -2147483649)', '(display-scroll! td 1/2)',
        '(display-layer 3)', '(display-dimensions #f)', '(display-dimensions (display-layer 7))',
        '(display-dimensions (display-layer 1))',
        '(let () (define-record-type <display> (fake id) fake? (id fake-id)) (display-dimensions (fake 1)))',
        '(begin (set-display-cell! (display-layer 7) 0 0 88) (console-flush))',
        '(begin (display-clear! (display-layer 1)) (console-flush))',
      ];
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      layer.setCell(0, 0, 75);
      for (let i = 0; i < bad.length; i += 8) {
        const guards = bad.slice(i, i + 8).map((call) => `(guard (e (#t #t)) (begin ${call} (console-flush) #f))`).join(' ');
        await p.type(`(if (and ${guards}) 'validated 'failed)`);
        assert.match(output(p.text), /(?:^|\n)validated\n/u);
        assert.equal(layer.cell(0, 0), 'K', 'validation cannot draw a prefix');
      }
      await p.type('(let ((cell (display-cell td 0 0)) (colors (display-colors td))) (list (color? (cadr cell)) (color? (caddr cell)) (color? (car colors)) (color? (cadr colors)) (display-cell td -1 0)))');
      assert.match(output(p.text), /(?:^|\n)\(#t #t #t #t #f\)\n/u);
      await p.type('(let ((d td)) (display-write-at! d -2147483648 0 "ABC") (display-write-at! d 2147483647 0 "") (display-clear-region! d -2147483648 0 2147483647 2147483647) (set-display-cell! d 2147483647 -2147483648 255) (console-flush) (car (display-cell d 0 0)))');
      assert.match(output(p.text), /(?:^|\n)75\n/u);
      await p.type('(let ((old td)) (set-display-mode! 0 \'off) (set-display-mode! 0 \'text) (guard (e (#t \'stale)) (display-cell old 0 0)))');
      assert.match(output(p.text), /(?:^|\n)stale\n/u);
      assert.doesNotMatch(output(p.text), /(?:^|\n)error:/u);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text query barriers, atomic failures, bounded batching and images`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      await p.type('(let ((d (display-layer 0))) (set-display-cell! d 0 0 65) (car (display-cell d 0 0)))');
      assert.match(output(p.text), /(?:^|\n)65\n/u);
      await p.type('(let ((old (display-layer 0))) (set-display-mode! 0 \'off) (set-display-mode! 0 \'text) (guard (e (#t \'atomic)) (begin (set-display-cell! (display-layer 0) 0 0 88) (set-display-cell! old 0 0 89) (console-flush))))');
      assert.match(output(p.text), /(?:^|\n)atomic\n/u);
      assert.equal(layer.cell(0, 0), 'A');
      await p.type('(begin (console-flush) \'consumed)');
      assert.match(output(p.text), /(?:^|\n)consumed\n/u);
      const start = p.posts.length;
      await p.type('(let ((d (display-layer 0))) (do ((i 0 (+ i 1))) ((= i 100)) (set-display-cell! d 0 0 66)) (console-flush))');
      assert.equal(layer.cell(0, 0), 'B');
      if (compiled) assert.deepEqual(p.posts.slice(start).filter((m) => m.type === 'graphics-text-batch').map((m) => m.bytes.length), [2988, 612]);
      let draws = 0;
      const draw = layer.setConsoleCell.bind(layer);
      layer.setConsoleCell = (...args) => { draws += 1; draw(...args); };
      await p.type('(let ((d (display-layer 0))) (display-write-at! d 1 0 "C") (wait-frame) (car (display-cell d 1 0)))');
      assert.match(output(p.text), /(?:^|\n)67\n/u);
      assert.equal(draws, 1, 'frame replay never repeats delivered text');
      if (compiled) {
        await p.type('(save "/home/ephemeral-text.image")');
        assert.match(output(p.text), /saved \/home\/ephemeral-text\.image/u);
        await p.type('(define live-text (display-layer 0))');
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/refused-text.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        await p.type('(restore "/home/ephemeral-text.image")');
        assert.equal(p.manager.display(0).mode, 0);
        assert.equal(p.manager.display(3), p.text);
      }
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public positioned text bounds chunks and huge tabs before effects`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      p.manager.layout(pageOf(10400, 480));
      await Promise.resolve();
      await p.wait();
      await p.type('(let ((d (display-layer 0))) (display-write-at! d 0 0 (make-string 1400 #\\X)) (console-flush))');
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      assert.equal(layer.cols, 1300);
      assert.equal(layer.cell(0, 0), 'X', output(p.text));
      assert.equal(layer.cell(1023, 0), 'X', output(p.text));
      assert.equal(layer.cell(1299, 0), 'X', output(p.text));
      if (compiled) assert.ok(p.posts.filter((m) => m.type === 'graphics-text-batch').every((m) => m.bytes.length <= 3000));
      await p.type('(let ((d (display-layer 0))) (guard (e (#t \'suffix)) (display-write-at! d 0 0 (string-append (make-string 2000 #\\Y) (string #\\newline)))))');
      assert.match(output(p.text), /(?:^|\n)suffix\n/u);
      assert.equal(layer.cell(0, 0), 'X');
      assert.equal(layer.cell(1299, 0), 'X');
      await p.type('(begin (hash-table-set! *env* \'tab-width 9007199254740991) (display-write-at! (display-layer 0) -2147483648 1 "\\tZ") (console-flush))');
      assert.equal(layer.cell(0, 1), ' ');
      assert.equal(layer.cell(1299, 1), ' ');
      assert.doesNotMatch(output(p.text), /(?:^|\n)error:/u);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: public text clear, signed scrolling, Unicode fallback and live resize bounds`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'text)");
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      await p.type('(let ((d (display-layer 0))) (display-write-at! d 0 1 (string (integer->char 955))) (display-scroll! d 1) (console-flush))');
      assert.equal(layer.cell(0, 0), '?');
      await p.type('(let ((d (display-layer 0))) (display-scroll! d -1) (display-clear-region! d -1 0 2 1) (console-flush))');
      assert.equal(layer.cell(0, 0), ' ');
      assert.equal(layer.cell(0, 1), '?');
      layer.setCell(10, 10, 72);
      for (const [width, height] of [[0, 0], [16, 12], [640, 480]]) {
        p.text.cancelInput();
        await Promise.resolve();
        p.manager.layout(pageOf(/** @type {number} */ (width), /** @type {number} */ (height)));
        // Query directly through the same graphics bridge while tiny geometry
        // cannot present a readable prompt; the library calls this operation.
        const id = request(p.machine.host, 0, 0).view.getUint32(4, true);
        const packet = new Uint8Array(16);
        const view = new DataView(packet.buffer);
        view.setUint32(0, id, true); view.setUint32(4, 1, true);
        p.machine.host.memory.writeBytes(256, packet);
        assert.equal(p.machine.host.syscall(31, 12, 256, 16), 16);
        packet.set(p.machine.host.memory.readBytes(256, 16));
        assert.deepEqual([view.getUint32(8, true), view.getUint32(12, true)], [layer.cols, layer.rows]);
        if (width === 16) {
          const clear = new Uint8Array(8);
          const cv = new DataView(clear.buffer);
          cv.setUint32(0, id, true);
          p.machine.host.memory.writeBytes(256, clear);
          assert.equal(p.machine.host.syscall(31, 12, 256, 8), 0);
        }
      }
      assert.equal(layer.cell(10, 10), 'H', 'clear on a tiny grid preserves hidden backing cells');
      await p.wait();
      await p.type('(begin (console-clear!) (display-dimensions (display-layer 0)))');
      assert.match(output(p.text), /(?:^|\n)\(80 40\)\n/u);
      await p.type('(let ((d (display-layer 0))) (set-display-colors! d color:red (color 1 2 3 0)) (display-clear! d) (console-flush))');
      assert.equal(layer.cell(10, 10), ' ');
      assert.deepEqual(layer.getCellColor(0, 0), { fg: palette.red, bg: rgba(1, 2, 3, 0) });
      await p.type('(let ((d (display-layer 0))) (set-display-inverse! d #t) (display-scroll! d -2147483648) (console-flush))');
      assert.equal(layer.cell(0, 1), ' ');
      assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: palette.red });
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: text drawing bridge batches actual cells without console ownership`, async () => {
    const p = await prompt(compiled);
    try {
      const before = [p.text.color, p.text.selectedBackgroundColor, p.text.inverse, p.text.consoleInput.mode];
      await p.type("(set-display-mode! 0 'text)");
      await p.type('(let ((id (%display-id (display-layer 0)))) (%graphics-text-call id 5 #(12 34 56 255 0 0 0 0)) (%graphics-text-call id 7 #(1 0 0 0)) (%graphics-text-call id 17 #(0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 65 9 66)) (console-flush))');
      const layer = /** @type {TextDisplay} */ (p.manager.display(0));
      assert.equal(layer.cell(0, 1), 'A');
      assert.equal(layer.cell(8, 1), 'B');
      assert.deepEqual(layer.getCellColor(0, 1), { fg: palette.black, bg: rgba(12, 34, 56) });
      assert.equal(layer.consoleInput.target, null);
      await p.type('(let ((id (%display-id (display-layer 0)))) (do ((i 0 (+ i 1))) ((= i 100)) (%graphics-text-call id 19 #(0 0 0 0 0 0 0 0 9 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))) (console-flush))');
      assert.equal(layer.cell(0, 0), '\t');
      assert.deepEqual(layer.getCellColor(0, 0), { fg: rgba(12, 34, 56), bg: palette.clear });
      if (compiled) {
        const batches = p.posts.filter((m) => m.type === 'graphics-text-batch' && m.bytes.length >= 500);
        assert.equal(batches.length, 2, '100 cells cost two bounded posts, not 100 round trips');
        assert.deepEqual(batches.map((m) => m.bytes.length), [2988, 612]);
      }
      await p.type('(let ((id (%display-id (display-layer 0)))) (%graphics-text-call id 18 #(0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0)))');
      assert.match(output(p.text), /#\(1 0 0 0 9 0 0 0 12 34 56 255 0 0 0 0\)/u);
      assert.deepEqual([p.text.color, p.text.selectedBackgroundColor, p.text.inverse, p.text.consoleInput.mode], before);
      assert.doesNotMatch(output(p.text), /error:/u);
      if (compiled) {
        await p.type('(save "/home/text.image")');
        assert.match(output(p.text), /saved \/home\/text\.image/u);
        await p.type('(define text-handle (display-layer 0))');
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/no-text.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        await p.type('(restore "/home/text.image")');
        assert.equal(p.manager.display(0).mode, 0);
      }
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: integrated home init boots Linux-style templates and backdrop with real metadata, warm mounts and images`, async () => {
    const source = '/native/東京';
    const init = `
(hash-table-set! *env* 'tab-width 4)
(set-display-mode! 7 'solid-color)
(set-display-color! (display-layer 7) (color 24 36 56))
(set-display-alpha! (display-layer 7) 1)
(set-console-colors! color:white color:transparent)
(set-prompt! (list (prompt-segment 'home-source color:green)
                  (prompt-segment ":" color:white)
                  (prompt-segment 'home-relative-directory color:blue)) "$ ")
(change-directory "/home")
(define init-source (%prompt-home-source))
`;
    for (let boot = 0; boot < 2; boot += 1) {
      const p = await prompt(compiled, { homeSource: source, homeInit: init });
      try {
        assert.equal(p.text.tabWidth, 4);
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(24, 36, 56));
        assert.equal(p.manager.display(7).alpha, 1);
        assert.deepEqual(p.text.color, palette.white);
        assert.deepEqual(p.text.selectedBackgroundColor, palette.clear);
        const expected = `(list->string (map integer->char '( ${Array.from(source, (c) => c.codePointAt(0)).join(' ')})))`;
        await p.type(`(string=? init-source ${expected})`);
        assert.match(output(p.text), /(?:^|\n)#t\n/u, 'actual native Unicode source was available inside init');
        await p.type('(change-directory "/tmp")');
        assert.ok(output(p.text).trimEnd().endsWith(':/tmp$'));
        if (compiled) await p.type('(save "/tmp/integrated.wdimg")');
        assert.ok(!output(p.text).includes('error:'), output(p.text));
        p.key('a');
        p.vfs.remount('/home', new MemoryProvider());
        seedRoot(p.vfs, [['/home/init.lisp', init]]);
        p.machine.kernel.requestHomeInit?.('obsolete');
        p.machine.kernel.requestHomeInit?.('fresh-folder');
        p.machine.tick();
        assert.equal(p.text.typing, 'a');
        p.key('Escape');
        await Promise.resolve();
        await p.wait();
        await p.type('(%prompt-home-source)');
        assert.match(output(p.text), /"fresh-folder"/u);
        assert.ok(output(p.text).trimEnd().endsWith('fresh-folder:~$'));
        await p.type('(list init-source (current-directory))');
        assert.match(output(p.text), /\("fresh-folder" "\/home"\)/u, 'new-home script sees new source and deliberately changes cwd');
        await p.type('(set-display-color! (display-layer 7) (color 60 70 80))');
        if (compiled) await p.type('(restore "/tmp/integrated.wdimg")');
        await p.type('(%prompt-home-source)');
        assert.match(output(p.text), /"fresh-folder"/u);
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(60, 70, 80));
        assert.deepEqual(p.text.color, palette.white);
        assert.deepEqual(p.text.selectedBackgroundColor, palette.clear);
        assert.ok(!output(p.text).includes('error:'), output(p.text));
        p.manager.layout(pageOf(0, 0));
        p.machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 2));
        assert.equal(p.machine.status, 'running', 'zero CSS dimensions are valid');
        p.manager.layout(pageOf(16, 12));
        p.machine.tick();
        await new Promise((resolve) => setTimeout(resolve, 2));
        assert.equal(p.machine.status, 'running', 'tiny surfaces do not trap prompt rendering');
        p.manager.layout(pageOf(640, 480));
        await p.wait();
        await p.type('(reboot)');
        assert.equal(p.machine.host.rebooted, true, output(p.text));
      } finally { p.stop(); }
    }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: backdrop init recipe, canonical private contrast getter and save without opaque globals`, async () => {
    const p = await prompt(compiled);
    try {
      assert.equal(p.manager.display(7).mode, 1);
      await p.type('(load "/usr/examples/console-backdrop-init.lisp")');
      assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(24, 36, 56));
      assert.equal(p.manager.display(7).alpha, 1);
      assert.deepEqual(p.text.color, palette.white);
      assert.deepEqual(p.text.selectedBackgroundColor, palette.clear);
      await p.type('(color=? (display-color (display-layer 7)) (color 24 36 56))');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      await p.type('(define display-color (lambda (x) #f))');
      await p.type('(list (color? (%console-backdrop-color)) (color=? (%console-backdrop-color) (color 24 36 56)))');
      assert.match(output(p.text), /\(#t #t\)/u);
      await p.type('(begin (set-display-color! (display-layer 7) (color 200 160 120 128)) (set-display-alpha! (display-layer 7) 1/2) (color=? (%console-backdrop-color) (color 50 40 30)))');
      assert.match(output(p.text), /(?:^|\n)#t\n/u);
      if (compiled) {
        await p.type('(save "/home/backdrop.image")');
        assert.match(output(p.text), /saved \/home\/backdrop\.image/u);
        await p.type('(begin (set-display-color! (display-layer 7) (color 100 80 60 64)) (set-display-alpha! (display-layer 7) 1/4) (console-flush))');
        const host = p.machine.host;
        const id = request(host, 0, 7).view.getUint32(4, true);
        await p.type('(restore "/home/backdrop.image")');
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, rgba(100, 80, 60, 64));
        assert.equal(p.manager.display(7).alpha, 0.25);
        assert.equal(request(host, 3, id).status, STATUS.invalid);
        await p.type("(set-display-mode! 7 'text)");
        await p.type('(color=? (%console-backdrop-color) color:black)');
        assert.match(output(p.text), /(?:^|\n)#t\n/u);
        await p.type('(restore "/home/backdrop.image")');
        assert.equal(p.manager.display(7).mode, 1);
        assert.deepEqual(/** @type {SolidColorDisplay} */ (p.manager.display(7)).color, palette.black);
        assert.equal(p.manager.display(7).alpha, 1);
      }
      assert.equal(p.manager.display(3), p.text);
    } finally { p.stop(); }
  });
  await check(`${compiled ? 'compiled' : 'reference'}: require, layers, colors, alpha, guard errors and standard display`, async () => {
    const p = await prompt(compiled);
    try {
      await p.type("(require 'display)");
      if (compiled) {
        await p.type('(save "/home/before-layers.image")');
        assert.doesNotMatch(output(p.text), /error:/u);
      }
      await p.type("(set-display-mode! 0 'solid-color)");
      await p.type('(define d (display-layer 0))');
      await p.type('(begin (set-display-alpha! d 1/4) (set-display-color! d (color 1 2 3 4)))');
      await p.type('(list (display? d) (display? #f) (display-mode 3) (display-mode 0) (display-alpha d) (color=? (display-color d) (color 1 2 3 4)))');
      assert.match(output(p.text), /\(#t #f text solid-color 0\.25 #t\)/u);
      assert.equal(p.manager.display(0).alpha, 0.25);
      await p.type('(begin (display "unchanged") (if #f #f))');
      assert.match(output(p.text), /unchanged\[\/\]>/u);
      await p.type("(begin (set-display-mode! 0 'off) (set-display-mode! 0 'solid-color))");
      await p.type("(guard (e (#t 'stale)) (display-alpha d))");
      assert.match(output(p.text), /(?:^|\n)stale\n/u);
      for (const bad of ["(display-layer 3)", "(set-display-mode! 3 'off)", "(set-display-mode! 1 'tile)", '(display-layer 1.0)', '(set-display-alpha! #f 0)', '(display-color (display-layer 1))']) {
        await p.type(`(guard (e (#t 'refused)) ${bad})`);
        assert.match(output(p.text), /(?:^|\n)refused\n/u);
      }
      await p.type('(define current (display-layer 0))');
      await p.type("(guard (e (#t 'stale-batch)) (begin (set-display-alpha! current 1/8) (set-display-alpha! d 1/2) (console-flush)))");
      assert.match(output(p.text), /(?:^|\n)stale-batch\n/u);
      assert.equal(p.manager.display(0).alpha, 0.25, 'a stale suffix cannot apply a valid prefix');
      await p.type('(console-flush)');
      await p.type('(guard (e (#t \'refused)) (set-display-alpha! current 2))');
      await p.type('(guard (e (#t \'refused)) (set-display-color! current "red"))');
      await p.type("(set-display-mode! 1 'text)");
      assert.equal(/** @type {TextDisplay} */ (p.manager.display(1)).consoleInput.target, null);
      await p.type("(guard (e (#t 'wrong-mode)) (begin (set-display-color! (display-layer 1) color:red) (console-flush)))");
      assert.match(output(p.text), /(?:^|\n)wrong-mode\n/u);
      await p.type('(begin (do ((i 0 (+ i 1))) ((= i 100)) (set-display-alpha! current 1/2)) (console-flush))');
      assert.equal(p.manager.display(0).alpha, 0.5);
      if (compiled) assert.equal(p.posts.filter((message) => message.type === 'graphics-batch' && message.bytes.length === 2000).length, 1);
      await p.type('(begin (display "once-only") (set-display-alpha! current 3/4) (wait-frame) (display-alpha current))');
      assert.equal(p.manager.display(0).alpha, 0.75);
      assert.match(output(p.text), /once-only0\.75\n/u);
      assert.equal(output(p.text).split('once-only0.75').length - 1, 1);
      if (compiled) {
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/layers.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        await p.type('(restore "/home/before-layers.image")');
        assert.equal(p.manager.display(0).mode, 0, output(p.text));
        assert.equal(p.manager.display(3), p.text);
      }
    } finally { p.stop(); }
  });
}
await check('F3 compiled: pixel colors/source data survive images; all live/stale handle roots refuse without damage', async () => {
  const p = await prompt(true);
  try {
    await p.type("(set-display-mode! 0 'pixel)");
    await p.type('(let ((d (display-layer 0))) (set-pixel! d 0 0 (color 10 20 30 128)) (set-pen-color! d color:green) (console-flush))');
    const layer = /** @type {PixelDisplay} */ (p.manager.display(0));
    await p.type('(define pixel-data (list (pixel (display-layer 0) 0 0) (pen-color (display-layer 0)) \'#(#(1 2) #(3 4))))');
    await p.type('(save "/home/pixel-data.image")');
    assert.match(output(p.text), /saved \/home\/pixel-data.image/u);
    for (const root of ['(display-layer 0)', '(define pixel-root (list (vector (display-layer 0))))',
      '(define pixel-root (let ((d (display-layer 0))) (lambda () d)))']) {
      await p.type(root);
      for (const stale of [false, true]) {
        if (stale) await p.type("(begin (set-display-mode! 0 'off) (set-display-mode! 0 'pixel))");
        const before = layer._data.slice(), pen = layer.penColor;
        await p.type('(guard (e (#t (error-object-message e))) (save "/home/no-pixel.image"))');
        assert.match(output(p.text), /save: cannot save a graphics handle/u);
        assert.deepEqual(layer._data, before);
        assert.deepEqual(layer.penColor, pen);
        // Restore _ as the handle root after the first refusal consumed it.
        if (root === '(display-layer 0)' && !stale) await p.type('(display-layer 0)');
      }
      if (root !== '(display-layer 0)') await p.type('(set! pixel-root #f)');
      await p.type("'pixel-pure-result");
    }
    await p.type('(restore "/home/pixel-data.image")');
    assert.equal(p.manager.display(0).mode, 0);
    await p.type('(list (color? (car pixel-data)) (color=? (car pixel-data) (color 10 20 30 128)) (color=? (cadr pixel-data) color:green) (equal? (caddr pixel-data) \'#(#(1 2) #(3 4))))');
    assert.match(output(p.text), /(?:^|\n)\(#t #t #t #t\)\n/u);
    assert.equal(p.manager.display(3), p.text);
  } finally { p.stop(); }
});
await check('compiled: image graph refuses borrowed handles through last results and closures, live or stale', async () => {
  const p = await prompt(true);
  try {
    await p.type("(set-display-mode! 0 'solid-color)");
    await p.type('(let ((d (display-layer 0))) (set-display-alpha! d 1/4) (set-display-color! d (color 12 34 56)) (console-flush))');
    await p.type('(save "/home/ephemeral-graph.image")');
    assert.match(output(p.text), /saved \/home\/ephemeral-graph\.image/u);
    const layer = p.manager.display(0);
    const console = p.manager.display(3);
    const state = [layer.alpha, /** @type {SolidColorDisplay} */ (layer).color, p.text.color, p.text.selectedBackgroundColor, p.text.inverse];
    let refusal = 0;
    const refuse = async () => {
      const marker = `graph-refused-${++refusal}`;
      await p.type(`(guard (e (#t (list '${marker} (error-object-message e)))) (save "/home/refused-graph.image"))`);
      assert.ok(output(p.text).includes(`(${marker} "save: cannot save a graphics handle")`));
      assert.equal(p.manager.display(0), layer);
      assert.equal(p.manager.display(3), console);
      assert.deepEqual([layer.alpha, /** @type {SolidColorDisplay} */ (layer).color, p.text.color, p.text.selectedBackgroundColor, p.text.inverse], state);
      assert.equal(await p.vfs.open('/home/refused-graph.image', OPEN.read), STATUS.notFound);
    };
    // No named handle: the last interactive result is the sole public root.
    await p.type('(display-layer 0)');
    await refuse();
    await p.type('(display-layer 0)');
    await p.type("(set-display-mode! 0 'off)");
    await p.type("(set-display-mode! 0 'solid-color)");
    await refuse();
    // The guarded refusal replaced _, so only this closure retains a handle.
    await p.type('(define held-display (let ((d (display-layer 0))) (lambda () d)))');
    await p.type("'no-handle-result");
    await refuse();
    await p.type("(set-display-mode! 0 'off)");
    await p.type("(set-display-mode! 0 'solid-color)");
    await refuse();
    await p.type('(set! held-display #f)');
    await p.type("'no-handle-result");
    await p.type('(save "/home/released-roots.image")');
    assert.match(output(p.text), /saved \/home\/released-roots\.image/u);
    assert.equal(p.manager.display(0), layer, 'saving does not discard page reserves');
    assert.equal(p.manager.display(3), console);
  } finally { p.stop(); }
});
await check('F4 compiled: session writer refuses live/stale roots and reader refuses forged graphs before effects', async () => {
  const p = await prompt(true);
  try {
    await p.type('(save "/home/f4-pure.image")');
    await putPng(p.vfs,'/home/session-bitmap.png',CHECKER_PNG);
    await p.type('(define image (load-image "/home/session-bitmap.png"))');
    for (const released of [false, true]) {
      if (released) await p.type('(release-image! image)');
      await p.type('(guard (e (else (error-object-message e))) (save "/home/f4-refused.image"))');
      assert.match(output(p.text), /save: cannot save a graphics handle/u);
      assert.equal(await p.vfs.open('/home/f4-refused.image', OPEN.read), STATUS.notFound);
    }
    await p.type('(set! image #f)');
    await p.type('(define holder (let ((i (make-image 1 1))) (lambda () i)))');
    await p.type('(guard (e (else \'f4-closure-refused)) (save "/home/f4-refused.image"))');
    assert.match(output(p.text), /(?:^|\n)f4-closure-refused\n/u);
    await p.type('(set! holder #f)');
    await p.type('(make-image 1 1)');
    await p.type('(guard (e (else \'f4-underscore-refused)) (save "/home/f4-refused.image"))');
    assert.match(output(p.text), /(?:^|\n)f4-underscore-refused\n/u);
    await p.type('(define image (make-image 1 1 color:red))');
    // Privileged fixture bypass, never public behavior: create a valid-format hostile graph.
    await p.type('(define saved-predicate %runtime.%bitmap-handle?)');
    await p.type('(set! %runtime.%bitmap-handle? (lambda (x) #f))');
    await p.type('(call-with-output-file "/home/f4-side.txt" (lambda (p) (display "forged" p)))');
    await p.type('(save "/home/f4-forged.image")');
    assert.match(output(p.text), /saved \/home\/f4-forged.image/u);
    await p.type('(set! %runtime.%bitmap-handle? saved-predicate)');
    await p.type('(call-with-output-file "/home/f4-side.txt" (lambda (p) (display "current" p)))');
    const count = p.machine.host._graphics.bitmaps.entries.size;
    await p.type('(guard (e (else (list \'f4-reader-refused (error-object-message e)))) (restore "/home/f4-forged.image"))');
    assert.match(output(p.text), /f4-reader-refused.*it holds a bit[\s\S]*map image handle/u);
    assert.equal(p.machine.host._graphics.bitmaps.entries.size, count);
    await p.type('(call-with-input-file "/home/f4-side.txt" read-line)');
    assert.match(output(p.text), /(?:^|\n)"current"\n/u);
    await p.type('(color=? (image-pixel image 0 0) color:red)');
    assert.match(output(p.text), /(?:^|\n)#t\n/u);
    await p.type('(let ((old image)) (set! image #f) (restore "/home/f4-pure.image") (list (image? old) (guard (e (else \'stale)) (image-width old))))');
    assert.match(output(p.text), /\(#t stale\)/u);
    assert.equal(p.machine.host._graphics.bitmaps.entries.size, 0);
  } finally { p.stop(); }
});
await check('F5 CLI refuses sprite capability honestly without a REPL fallback',()=>{
  const result=spawnSync(process.execPath,['bin/wdos.mjs','docs/examples/sprite-bounds.lisp'],
    {cwd:ROOT,encoding:'utf8',timeout:30000});
  assert.ifError(result.error);assert.equal(result.status,1,result.stdout+result.stderr);
  assert.match(result.stderr,/graphics/u);assert.doesNotMatch(result.stdout,/wdos 0\.1\.0|\/\]>/u);
});
await check('F5 raw Host: atomic scalar/image preflight, ownership, retained quotas and copied batches', () => {
  const {manager,text}=stack(),host=new Host({memory:new Memory(),terminal:text,vfs:createRoot()});
  const g=host._graphics;
  const image=g.bitmaps.add({width:2,height:4,data:new Uint8ClampedArray(32)});
  /** @param {number} target ID @param {number} op operation @param {number} size payload */
  const packet=(target,op,size)=>{const b=new Uint8Array(size+8),v=new DataView(b.buffer);v.setUint32(0,target,true);v.setUint32(4,op,true);return b;};
  const make=packet(1,300,8);new DataView(make.buffer).setUint32(8,image,true);
  assert.equal(g.call(12,make),16);const id=new DataView(make.buffer).getUint32(12,true);
  const s=g.sprites.get(id).sprite;
  assert.equal(s.image,g.bitmaps.get(image));
  const move=packet(id,309,16),v=new DataView(move.buffer);v.setFloat64(8,10.5,true);v.setFloat64(16,-2.25,true);
  const bad=packet(id,304,8);new DataView(bad.buffer).setFloat64(8,0,true);
  const batch=new Uint8Array(4+move.length+4+bad.length),bv=new DataView(batch.buffer);
  bv.setUint32(0,move.length,true);batch.set(move,4);bv.setUint32(4+move.length,bad.length,true);batch.set(bad,8+move.length);
  assert.equal(g.call(14,batch),STATUS.invalid);assert.equal(s.x,0);
  for(const value of [NaN,Infinity,-Infinity,1048577]) {
    v.setFloat64(8,value,true);assert.equal(g.call(12,move),STATUS.invalid);assert.equal(s.x,0);
  }
  v.setFloat64(8,10.5,true);assert.equal(g.call(13,move),0);move.fill(99);assert.equal(g.call(10,new Uint8Array()),0);
  assert.deepEqual([s.x,s.y],[10.5,-2.25]);
  const foreign=new Graphics(manager,text),foreignMake=packet(1,300,8);new DataView(foreignMake.buffer).setUint32(8,image,true);
  assert.equal(foreign.call(12,foreignMake),STATUS.invalid);
  g.bitmaps.release(image);assert.throws(()=>g.bitmaps.get(image));assert.equal(g.bitmaps.bytes,32);
  assert.equal(g.bitmaps.retained.size,1);assert.equal(s.image?.width,2);
  assert.equal(g.call(12,packet(id,316,0)),8);assert.equal(g.bitmaps.bytes,0);
  assert.equal(g.call(12,packet(id,301,48)),STATUS.invalid);
  const again=packet(1,300,8),image2=g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)});
  new DataView(again.buffer).setUint32(8,image2,true);
  assert.equal(g.call(12,again),16);assert.ok(new DataView(again.buffer).getUint32(12,true)>id);
  g.bitmaps.release(image2);
  for(let n=0;n<63;n++)g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)});
  assert.throws(()=>g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)}),'retained source consumes one of64 slots');
  const headless=new Host({memory:new Memory(),terminal:{print(){},clear(){}},vfs:createRoot()});
  const headlessImage=headless._graphics.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)});
  const noRenderer=packet(1,300,8);new DataView(noRenderer.buffer).setUint32(8,headlessImage,true);
  assert.equal(headless._graphics.call(12,noRenderer),STATUS.invalid);assert.equal(headless._graphics.sprites.entries.size,0);
  headless.closeFiles();
  host.closeFiles();
});
await check('F5 native SpriteDisplay: exact radius bounds, rotated/cull/visibility, stable sort and bounded tint CPU conversions', () => {
  /** @type {ReturnType<typeof makeCanvas>[]} */ const canvases=[];
  const d=new SpriteDisplay({createCanvas:()=>{const c=makeCanvas();canvases.push(c);return c;}});
  const image={width:2,height:4,data:new Uint8ClampedArray([255,100,50,128,...new Array(28).fill(0)])};
  const a=new Sprite({image,x:10.25,y:20.5,scale:2,rotation:90,tint:rgba(128,255,0,0)});
  const b=new Sprite({image,x:11,y:20.5}),far=new Sprite({image,x:10000,y:10000}),hidden=new Sprite({image,visible:false});
  d.add(a);d.add(b);d.add(far);d.add(hidden);d.add(a);assert.equal(d.sprites.length,4);
  assert.throws(()=>new SpriteDisplay().add(a));d.sortByY=true;
  const radius=Math.hypot(4,8)/2;assert.deepEqual(a.bounds,{left:10.25-radius,top:20.5-radius,right:10.25+radius,bottom:20.5+radius});
  a.rotation=35;assert.equal(a.bounds.left,10.25-radius);assert.ok(a.overlap(b));hidden.x=b.x;hidden.y=b.y;assert.ok(hidden.overlap(b));
  const ctx=makeContext();d.render(ctx,pageOf(640,480));
  assert.equal(d.drawn,2);assert.equal(d.culled,1);
  assert.deepEqual(ctx.calls.filter(c=>c[0]==='translate'),[['translate',10.25,20.5],['translate',11,20.5]]);
  assert.deepEqual([.../** @type {ImageData} */(canvases[0]?.context.puts[0]?.[0]).data.subarray(0,4)],[128,100,0,0]);
  for(let i=0;i<40;i++){a.tint=rgba(i,20,30);d.render(makeContext(),pageOf(640,480));}
  assert.ok(d._assetCount<=32);assert.ok(d._assetPixels<=4194304);
  d.clear();assert.equal(d._assets.size,0);assert.ok(canvases.every(c=>c.width===0&&c.height===0));
  assert.equal(a._display,null);
  for(const tinted of [false,true]) {
    const refused=makeCanvas();
    const context=/** @type {CanvasRenderingContext2D} */(/** @type {unknown} */(refused.context));
    context.putImageData=()=>{throw new Error('injected native upload failure');};
    const failed=new SpriteDisplay({createCanvas:()=>refused});
    failed.add(new Sprite({image,tint:tinted?rgba(100,200,50):null}));
    assert.throws(()=>failed.render(makeContext(),pageOf(640,480)),/injected native upload failure/u);
    assert.deepEqual([refused.width,refused.height,failed._assetCount],[0,0,0]);
  }
});
for(const compiled of [false,true]) {
  await check(`F5 ${compiled?'compiled':'reference'}: public fields, bounds, lifecycle, aliases, replacement and stable attachments`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'sprite)");
      await p.type('(define d (display-layer 0))');
      await p.type('(define i (make-image 2 4 (color 200 100 50 128)))');
      await p.type('(define s (make-sprite i))');
      await p.type('(let () (define-record-type <sprite> (fake id) fake? (id fake-id)) (sprite? (fake 1)))');
      assert.match(output(p.text),/(?:^|\n)#f\n/u);
      await p.type('(list (sprite? s) (sprite-x s) (sprite-y s) (sprite-scale s) (sprite-rotation s) (sprite-visible? s) (sprite-tint s) (image-width (sprite-image s)))');
      assert.match(output(p.text),/\(#t 0(?:\.0)? 0(?:\.0)? 1(?:\.0)? 0(?:\.0)? #t #f 2\)/u);
      await p.type('(display-add-sprite! d s)');
      await p.type('(display-add-sprite! d s)');
      const layer=/** @type {SpriteDisplay} */(p.manager.display(0)),s=layer.sprites[0];assert.ok(s);
      assert.equal(layer.sprites.length,1);
      await p.type('(set-sprite-position! s 10.5 -2.25)');
      await p.type('(set-sprite-scale! s 2)');await p.type('(set-sprite-rotation! s 90)');
      await p.type('(set-sprite-tint! s (color 100 200 50 0))');await p.type('(set-sprite-visible! s #f)');
      await p.type('(list (sprite-x s) (sprite-y s) (sprite-scale s) (sprite-rotation s) (sprite-visible? s) (color-alpha (sprite-tint s)))');
      assert.match(output(p.text),/\(10\.5 -2\.25 2(?:\.0)? 90(?:\.0)? #f 0\)/u);
      assert.deepEqual([s.x,s.y,s.scale,s.rotation,s.visible,s.tint],[10.5,-2.25,2,90,false,rgba(100,200,50,0)]);
      await p.type('(sprite-bounds s)');assert.match(output(p.text),/6\.027864/u);
      await p.type('(sprite-overlap? s s)');assert.match(output(p.text),/(?:^|\n)#t\n/u);
      await p.type('(set-display-sort-by-y! d #t)');await p.type('(display-sort-by-y? d)');assert.ok(layer.sortByY);
      await p.type('(release-image! i)');assert.equal(p.machine.host._graphics.bitmaps.retained.size,1);
      await p.type('(guard (e (else \'stale-image)) (image-width (sprite-image s)))');assert.match(output(p.text),/stale-image/u);
      await p.type('(define j (make-image 1 1))');await p.type('(set-sprite-image! s j)');
      assert.equal(p.machine.host._graphics.bitmaps.retained.size,0);
      await p.type("(guard (e (else 'stale-source-batch)) (set-sprite-x! s 99) (set-sprite-image! s i) (console-flush))");
      assert.match(output(p.text),/stale-source-batch/u);
      assert.equal(s.x,10.5,'stale image replacement suffix refuses the valid movement prefix');
      await p.type("(guard (e (else 'bad-source-id)) (set-sprite-image! s (%make-bitmap 4294967297)))");
      assert.match(output(p.text),/bad-source-id/u);
      assert.equal(s.image?.width,1);
      await p.type('(image-height (sprite-image s))');assert.match(output(p.text),/(?:^|\n)1\n/u);
      await p.type("(set-display-mode! 1 'sprite)");
      await p.type("(guard (e (else 'cross-owner)) (display-add-sprite! (display-layer 1) s))");assert.match(output(p.text),/cross-owner/u);
      await p.type('(display-remove-sprite! d s)');assert.match(output(p.text),/(?:^|\n)#t\n/u);
      await p.type('(display-remove-sprite! d s)');assert.match(output(p.text),/(?:^|\n)#f\n/u);
      await p.type('(display-add-sprite! d s)');
      await p.type("(set-display-mode! 0 'off)");await p.type("(set-display-mode! 0 'sprite)");
      assert.equal(p.manager.display(0),layer);assert.equal(layer.sprites[0],s);
      await p.type("(guard (e (else 'stale-display)) (display-clear-sprites! d))");assert.match(output(p.text),/stale-display/u);
      await p.type('(release-sprite! s)');assert.equal(layer.sprites[0],s);
      await p.type('(release-image! j)');assert.equal(p.machine.host._graphics.bitmaps.retained.size,1);
      await p.type("(guard (e (else 'stale-sprite)) (sprite-x s))");assert.match(output(p.text),/stale-sprite/u);
      await p.type('(display-clear-sprites! (display-layer 0))');
      assert.equal(p.machine.host._graphics.sprites.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    }finally{p.stop();}
  });
  await check(`F5 ${compiled?'compiled':'reference'}: arity/type/domains, quota and poisoned suffix preserve state and last result`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type('(define i (make-image 1 1))');await p.type('(define s (make-sprite i))');
      for(const form of ['(make-sprite)','(make-sprite i i)','(make-sprite #f)','(sprite-x i)','(set-sprite-scale! s 0)',
        '(set-sprite-scale! s -1)','(set-sprite-scale! s 1025)','(set-sprite-x! s 1048577)','(set-sprite-y! s +inf.0)',
        '(set-sprite-rotation! s +nan.0)','(set-sprite-visible! s 1)','(set-sprite-tint! s 1)',
        '(set-sprite-position! s 0)','(set-display-mode! 3 \'sprite)','(set-display-sort-by-y! (display-layer 7) #t)',
        '(%graphics-text-call 4294967297 301 (make-vector 48 0))',
        '(sprite-x (%make-sprite 4294967297))']) {
        await p.type(`(guard (e (else 'f5-refused)) ${form})`);assert.match(output(p.text),/f5-refused/u,form);
      }
      await p.type("'sentinel");
      await p.type("(begin (set-sprite-x! s 20) (%graphics-text-call 1 304 (%audio-f64 1)) (console-flush))");
      if(compiled) {await p.type('abort');}
      assert.equal([...p.machine.host._graphics.sprites.entries.values()][0]?.sprite.x,0);
      await p.type('_');assert.match(output(p.text),/(?:^|\n)sentinel\n/u);
      for(let n=1;n<256;n++)p.machine.host._graphics.sprites.prepare(1,300,(()=>{const b=new Uint8Array(8);new DataView(b.buffer).setUint32(0,[...p.machine.host._graphics.bitmaps.entries.keys()][0]??0,true);return b;})())();
      await p.type("(guard (e (else 'quota)) (make-sprite i))");assert.match(output(p.text),/quota/u);
    }finally{p.stop();assert.equal(p.machine.host._graphics.sprites.entries.size,0);}
  });
  await check(`F5 ${compiled?'compiled':'reference'}: interruption/continue/abort, pending replay, console scopes and guarded examples`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'sprite)");
      const layer=/** @type {SpriteDisplay} */(p.manager.display(0)),store=p.machine.host._graphics.sprites;
      const program=`(let* ((i (make-image 2 2 color:red)) (s (make-sprite i)) (d (display-layer 0)))
        (dynamic-wind (lambda () #f)
          (lambda () (display-add-sprite! d s) (set-sprite-position! s 20.5 30.25)
            (with-console-input-mode 'raw (lambda () (console-flush) (console-read-event) (set-sprite-x! s 40.5))))
          (lambda () (display-remove-sprite! d s) (release-sprite! s) (release-image! i))))`;
      await p.type(program,false);await until(p.machine,()=>p.text.consoleInput.pending!==null);
      const ids=[...store.entries.keys()];assert.equal(ids.length,1);assert.equal(layer.sprites[0]?.x,20.5);
      assert.equal(p.machine.interrupt(),true);await p.wait();
      if(compiled) {
        assert.deepEqual([...store.entries.keys()],ids);
        await p.type('continue',false);await until(p.machine,()=>p.text.consoleInput.mode==='raw'&&p.text.consoleInput.pending!==null);
        assert.deepEqual([...store.entries.keys()],ids);p.key('ArrowRight');await p.wait();
      }
      assert.equal(store.entries.size,0);assert.equal(layer.sprites.length,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      if(compiled) {
        await p.type(program,false);await until(p.machine,()=>p.text.consoleInput.pending!==null);
        assert.equal(p.machine.interrupt(),true);await p.wait();assert.equal(store.entries.size,1);
        await p.type('abort');assert.equal(store.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      }
      let renders=0;layer.render=()=>{renders++;};
      await p.type('(with-console-screen (lambda () (with-console-input-mode \'raw console-read-event)))',false);
      await until(p.machine,()=>p.text.consoleInput.pending!==null);
      p.manager.render(makeContext(),pageOf(640,480));assert.equal(renders,0);p.key('ArrowRight');await p.wait();
      await p.type('(with-console-reserved-top 1 (lambda () (with-console-input-mode \'raw console-read-event)))',false);
      await until(p.machine,()=>p.text.consoleInput.pending!==null);
      p.manager.render(makeContext(),pageOf(640,480));assert.equal(renders,1);p.key('ArrowRight');await p.wait();
      for(const name of ['sprite-bounds','sprite-animation'])seedRoot(p.vfs,[[`/usr/examples/${name}.lisp`,readFileSync(join(ROOT,`docs/examples/${name}.lisp`),'utf8')]]);
      await p.type('(load "/usr/examples/sprite-bounds.lisp")');await p.type('(load "/usr/examples/sprite-animation.lisp")');
      assert.equal(store.entries.size,0);
      await p.type('(run-file "/usr/examples/sprite-bounds.lisp")');assert.equal(store.entries.size,0);
      await p.type("(guard (e (else 'sprite-busy)) (run-file \"/usr/examples/sprite-animation.lisp\"))");assert.match(output(p.text),/sprite-busy/u);
      await p.type("(set-display-mode! 0 'off)");
      if(compiled) {
        await p.type('(run-file "/usr/examples/sprite-animation.lisp")');
        assert.equal(p.manager.display(0).mode,0);assert.equal(store.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      }
      // Exhaustion after partial example setup must preserve caller resources
      // and release each successfully created example-owned sprite/image.
      await p.type('(define quota-image (make-image 1 1))');
      const bitmaps=p.machine.host._graphics.bitmaps,imageId=[...bitmaps.entries.keys()][0];
      assert.ok(imageId);
      /** @type {number[]} */ const heldIds=[];
      const fill=()=>{
        const packet=new Uint8Array(8),view=new DataView(packet.buffer);
        view.setUint32(0,imageId,true);store.prepare(1,300,packet)();
        heldIds.push(view.getUint32(4,true));
      };
      for(let n=0;n<250;n++)fill();
      await p.type("(guard (e (else 'allocation-refused)) (run-file \"/usr/examples/sprite-animation.lisp\"))");
      assert.match(output(p.text),/allocation-refused/u);
      assert.equal(store.entries.size,250);assert.equal(bitmaps.bytes,4);
      assert.equal(p.manager.display(0).mode,0);
      for(let n=0;n<6;n++)fill();
      await p.type("(guard (e (else 'allocation-refused)) (run-file \"/usr/examples/sprite-bounds.lisp\"))");
      assert.match(output(p.text),/allocation-refused/u);
      assert.equal(store.entries.size,256);assert.equal(bitmaps.bytes,4);
      for(const id of heldIds)store.prepare(id,316,new Uint8Array())();
      await p.type('(release-image! quota-image)');
      assert.equal(store.entries.size,0);assert.equal(bitmaps.bytes,0);
      await p.type('(define held (make-sprite (make-image 1 1)))');
      await p.type('(exit)');assert.equal(store.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    }finally{p.stop();}
  });
  await check(`F5 ${compiled?'compiled':'reference'}:100 real public moves in one2800-byte post, query/frame replay and resource IDs once`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'sprite)");await p.type('(define i (make-image 1 1))');
      await p.type('(define sprites \'())');
      for(let n=0;n<4;n++)await p.type('(set! sprites (append sprites (map (lambda (n) (make-sprite i)) (iota 25))))');
      await p.type('(define d (display-layer 0))');
      for(let n=0;n<4;n++)await p.type(`(let loop ((ss (list-tail sprites ${n*25})) (left 25)) (unless (= left 0) (display-add-sprite! d (car ss)) (loop (cdr ss) (- left 1))))`);
      const layer=/** @type {SpriteDisplay} */(p.manager.display(0));
      assert.equal(layer.sprites.length,100,output(p.text));
      const ids=[...p.machine.host._graphics.sprites.entries.keys()],posts=p.posts.length;
      await p.type('(begin (let loop ((ss sprites) (n 0)) (unless (null? ss) (set-sprite-position! (car ss) (+ n 0.5) (- n)) (loop (cdr ss) (+ n 1)))) (wait-frame) (sprite-x (car sprites)))');
      assert.deepEqual(layer.sprites.map(s=>[s.x,s.y]),Array.from({length:100},(_,n)=>[n+0.5,n===0?0:-n]),output(p.text));
      assert.deepEqual([...p.machine.host._graphics.sprites.entries.keys()],ids);
      if(compiled) {
        assert.deepEqual(p.posts.slice(posts).filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[2800]);
        assert.equal(p.posts.slice(posts).filter(m=>m.type==='call'&&m.number===31&&m.args[0]===13).length,0);
      }
      await p.type('(display-clear-sprites! (display-layer 0))');
      for(let n=0;n<4;n++)await p.type(`(let loop ((ss (list-tail sprites ${n*25})) (left 25)) (unless (= left 0) (release-sprite! (car ss)) (loop (cdr ss) (- left 1))))`);
      await p.type('(release-image! i)');
      assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    }finally{p.stop();}
  });
}
await check('F5 compiled: recoverable native trap preserves bounded committed ownership until explicit cleanup',async()=>{
  const p=await prompt(true);
  try {
    await p.type('(define i (make-image 1 1))');await p.type('(define s (make-sprite i))');
    await p.type('(%runtime.%stack-mark 1073741823)');
    await p.type('(define (sprite-deep n) (+ 1 (sprite-deep n)))');
    await p.type('(with-console-input-mode \'raw (lambda () (set-sprite-x! s 12.5) (console-flush) (sprite-deep 0)))');
    assert.match(output(p.text),/error: stack overflow/u);assert.equal(p.text.consoleInput.mode,'line');
    assert.equal(p.machine.host._graphics.sprites.entries.size,1);
    await p.type('(sprite-x s)');assert.match(output(p.text),/(?:^|\n)12\.5\n/u);
    await p.type('(release-sprite! s)');await p.type('(release-image! i)');
    assert.equal(p.machine.host._graphics.sprites.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
  }finally{p.stop();}
});
await check('F5 compiled: live/stale session roots and forged reader refuse before VFS effects, accepted restore cleans resources',async()=>{
  const p=await prompt(true);
  try {
    await p.type('(save "/home/f5-pure.image")');
    await p.type('(make-sprite (make-image 1 1))');
    await p.type('(guard (e (else \'f5-underscore-refused)) (save "/home/f5-no.image"))');assert.match(output(p.text),/f5-underscore-refused/u);
    await p.type('(define holder (let ((s (make-sprite (make-image 1 1)))) (lambda () s)))');
    await p.type("'pure-result");
    await p.type('(guard (e (else \'f5-closure-refused)) (save "/home/f5-no.image"))');assert.match(output(p.text),/f5-closure-refused/u);
    await p.type('(set! holder #f)');
    await p.type('(define i (make-image 1 1))');await p.type('(define s (make-sprite i))');
    await p.type('(set! i #f)');
    for(const form of ['s','(list s)','(lambda () s)']) {
      await p.type(form);await p.type('(guard (e (else \'f5-save-refused)) (save "/home/f5-no.image"))');assert.match(output(p.text),/f5-save-refused/u);
    }
    await p.type('(define saved %runtime.%sprite-handle?)');await p.type('(set! %runtime.%sprite-handle? (lambda (x) #f))');
    await p.type('(call-with-output-file "/home/f5-side" (lambda (p) (display "forged" p)))');
    await p.type('(save "/home/f5-forged.image")');assert.match(output(p.text),/saved \/home\/f5-forged.image/u);
    await p.type('(set! %runtime.%sprite-handle? saved)');await p.type('(call-with-output-file "/home/f5-side" (lambda (p) (display "current" p)))');
    const ids=[...p.machine.host._graphics.sprites.entries.keys()];
    await p.type('(guard (e (else \'f5-reader-refused)) (restore "/home/f5-forged.image"))');assert.match(output(p.text),/f5-reader-refused/u);
    assert.deepEqual([...p.machine.host._graphics.sprites.entries.keys()],ids);
    await p.type('(call-with-input-file "/home/f5-side" read-line)');assert.match(output(p.text),/"current"/u);
    await p.type('(release-sprite! s)');await p.type('(guard (e (else \'f5-stale-refused)) (save "/home/f5-no.image"))');assert.match(output(p.text),/f5-stale-refused/u);
    await p.type('(restore "/home/f5-pure.image")');assert.equal(p.machine.host._graphics.sprites.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
  }finally{p.stop();}
});
await check('F6 native TileDisplay: conversion, fractional offsets, overlap row order, scaling, negative queries, scrolling and culling',()=>{
  let uploads=0;
  /** @type {any[]} */ const canvases=[];
  const createCanvas=/** @type {any} */((/** @type {number} */ width,/** @type {number} */ height)=>{
    const canvas={width,height,getContext(){return {createImageData(/** @type {number} */ w,/** @type {number} */ h){return {data:new Uint8ClampedArray(w*h*4)};},putImageData(){uploads++;}};}};
    canvases.push(canvas);return canvas;
  });
  const image={width:4,height:2,data:new Uint8ClampedArray(32).fill(255)};
  const d=new TileDisplay({image,tileSize:2,cellSize:1,createCanvas});
  d.layout(pageOf(4,3));d.setCell(1,1,1);d.setCell(0,0,0);d.setCell(3,2,99);
  d.oddRowOffset=.5;d.oddColOffset=-.5;d.overlap=true;
  /** @type {any[][]} */ const draws=[];
  const ctx=/** @type {any} */({save(){},restore(){},drawImage(/** @type {any[]} */ ...args){draws.push(args);}});
  d.render(ctx,pageOf(4,3));d.render(ctx,pageOf(4,3));
  assert.equal(uploads,1);assert.equal(draws.length,4);
  assert.deepEqual(draws[0]?.slice(5),[0,0,2,2]);assert.deepEqual(draws[1]?.slice(5),[1.5,.5,2,2]);
  assert.equal(d.cell(-1,-1),null);
  d.scrollX(-1);assert.equal(d.cell(0,1),1);assert.equal(d.cell(-1,0),null);
  d.scrollY(10);draws.length=0;d.render(ctx,pageOf(4,3));assert.equal(d.drawn,0);assert.equal(d.culled,2);
  d.clearAssets();assert.equal(canvases[0].width,0);
  d.image=image;d.clear();d.setCell(0,0,0);d.overlap=false;d.cellSize={width:3,height:2};
  draws.length=0;d.render(ctx,pageOf(4,3));assert.deepEqual(draws[0]?.slice(5),[0,0,3,2]);
  d.clearAssets();
});
await check('JRPG compiled sound fixture supplies the full synthesis library chain', async () => {
  const p = await prompt(true);
  try {
    for (const name of ['sfx', 'audio-synth', 'random']) {
      const path = `/lib/${name}.lisp`;
      const fd = await p.vfs.open(path, OPEN.read);
      assert.ok(fd >= 0, `missing compiled graphics fixture: ${path}`);
      assert.equal(await p.vfs.close(fd), 0);
    }
  } finally { p.stop(); }
});

await check('JRPG loading compiled: cold run shows library/asset stages before handing over to the UI',async()=>{
  const p=await prompt(true);
  try {
    seedRoot(p.vfs,[['/usr/examples/jrpg-scene.lisp',readFileSync(join(ROOT,'docs/examples/jrpg-scene.lisp'),'utf8')]]);
    const seen=new Set();
    p.text.setCell(0,0,75);
    await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
    await until(p.machine,()=>{
      const plane=p.manager.display(0);
      if(!(plane instanceof TextDisplay))return false;
      const panel=output(plane);
      for(const label of ['Preparing demo','Loading sound recipes','Loading graphics library','Rendering terrain SVG','Ready - arrows move'])
        if(panel.includes(label))seen.add(label);
      return panel.includes('File')&&panel.includes('Pos: 1,2')&&p.text.consoleInput.selection===2;
    }, 'cold-start');
    for(const label of ['Preparing demo','Loading sound recipes','Loading graphics library','Rendering terrain SVG','Ready - arrows move'])
      assert.ok(seen.has(label),`visible cold loading stage: ${label}`);
    assert.equal(p.text.cell(0,0),'K');
    p.key('Escape');await p.wait();
    assert.equal(p.machine.host._graphics.displays.entries.size,0);
    assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
  } finally {p.stop();}
});
await check('JRPG finishing compiled: Escape cancels early/partial loading and a fresh run remains usable',async()=>{
  const p=await prompt(true);
  try {
    seedRoot(p.vfs,[['/usr/examples/jrpg-scene.lisp',readFileSync(join(ROOT,'docs/examples/jrpg-scene.lisp'),'utf8')]]);
    const panel=()=>p.manager.display(0) instanceof TextDisplay
      ? output(/** @type {TextDisplay} */(p.manager.display(0))) : '';
    for(const stage of ['Preparing demo','Rendering slime walk-3']){
      await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
      await until(p.machine,()=>panel().includes(stage)&&p.text.consoleInput.selection===2);
      if(stage.includes('walk'))assert.ok(p.machine.host._graphics.bitmaps.bytes>0,'partial graphics exist before cancellation');
      p.key('Escape');await p.wait();
      const g=p.machine.host._graphics;
      assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
      assert.equal(p.text.consoleInput.selection,0);
      assert.doesNotMatch(output(p.text),/error:/u);
    }
    await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
    await until(p.machine,()=>panel().includes('File')&&panel().includes('Pos: 1,2'));
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2'));
    assert.ok(panel().includes('Face:R'));
    p.key('ArrowUp');await until(p.machine,()=>panel().includes('Blocked at 2,1'));
    const sprite=/** @type {SpriteDisplay} */(p.manager.display(1)).sprites[1];
    assert.ok(sprite?.tint,'blocked movement has visible transient feedback');
    await until(p.machine,()=>sprite.tint===null);
    assert.ok(!panel().includes('Space: touch sign'),'interaction hint appears only in reach');
    p.key('F1');await until(p.machine,()=>panel().includes('Controls')&&panel().includes('F2'));
    const position=[sprite.x,sprite.y];
    p.key('ArrowRight');
    for(let n=0;n<20;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
    assert.deepEqual([sprite.x,sprite.y],position,'Help owns input and freezes movement');
    p.key('Escape');await until(p.machine,()=>!panel().includes('Controls'));
    assert.equal(p.text.consoleInput.selection,2,'closing Help does not exit');
    const ground=/** @type {TileDisplay} */(p.manager.display(2)),plain=ground.image;
    p.key('g');await until(p.machine,()=>ground.image!==plain);
    const gridded=ground.image;
    p.key('p');await until(p.machine,()=>panel().includes('Paused:'));
    const g=p.machine.host._graphics,images=[...g.bitmaps.entries.keys()],sets=[...g.tiles.entries.keys()];
    p.key('F2');await until(p.machine,()=>panel().includes('Pos: 1,2')&&panel().includes('Face:D')&&sprite.x===96);
    assert.deepEqual([...g.bitmaps.entries.keys()],images,'restart reuses all images');
    assert.deepEqual([...g.tiles.entries.keys()],sets,'restart reuses tile sets');
    assert.equal(ground.image,gridded,'restart keeps grid preference');
    assert.ok(!panel().includes('Paused:'),'restart resets gameplay pause');
    assert.equal(ground.originX,0);assert.equal(ground.originY,0);
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2'));
    p.key('F10');await until(p.machine,()=>panel().includes('Restart (F2)'));
    p.key('ArrowDown');p.key('Enter');
    await until(p.machine,()=>panel().includes('Pos: 1,2')&&sprite.x===96);
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2'));
    p.down('ArrowRight');p.key('F2');
    await until(p.machine,()=>panel().includes('Pos: 1,2')&&sprite.x===96);
    p.key('ArrowRight',{repeat:true});
    for(let n=0;n<100;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
    assert.equal(sprite.x,96,'restart refuses the old held arrow until release');
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2'));
    p.key('h',{altKey:true});await until(p.machine,()=>panel().includes('Controls (F1)'));
    p.key('Enter');await until(p.machine,()=>panel().includes('Controls')&&panel().includes('Browser audio'));
    p.key('Escape');await until(p.machine,()=>!panel().includes('Controls'));
    p.key('Escape');await p.wait();
    assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
    assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
  } finally {p.stop();}
});
await check('JRPG sounds compiled: gameplay cues, menu mute, recovery, refusal and exit without OS audio',async()=>{
  const backend=new RecordingAudioBackend(),p=await prompt(true,{audio:()=>backend});
  try {
    seedRoot(p.vfs,[['/usr/examples/jrpg-scene.lisp',readFileSync(join(ROOT,'docs/examples/jrpg-scene.lisp'),'utf8')]]);
    await p.type('(load "/usr/examples/jrpg-scene.lisp")', true, 'cold-start');
    assert.equal(backend.events.length,0);
    const panel=()=>output(/** @type {TextDisplay} */(p.manager.display(0)));
    await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
    await until(p.machine,()=>p.manager.display(0).mode===2&&panel().includes('Pos: 1,2'));
    assert.equal(backend.events.length,0,'startup is silent');
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2'));
    assert.equal(backend.events.at(-1)?.gain,0.004);
    p.key('ArrowUp');await until(p.machine,()=>panel().includes('Blocked at 2,1'));
    assert.equal(backend.events.at(-1)?.gain,0.012);
    p.key('F10');await until(p.machine,()=>panel().includes('Exit'));
    assert.equal(backend.voices.size,0,'opening a menu stops owned cues');
    p.key('Escape');await until(p.machine,()=>!panel().includes('Exit'));
    p.key('ArrowLeft');await until(p.machine,()=>panel().includes('Pos: 1,2'));
    p.key(' ');await until(p.machine,()=>panel().includes('Trail sign'));
    assert.equal(backend.events.at(-1)?.gain,0.02);
    p.key('Escape');await until(p.machine,()=>!panel().includes('Trail sign'));
    p.key('v',{altKey:true});await until(p.machine,()=>panel().includes('Sound effects (M)'));
    p.key('ArrowDown');p.key('ArrowDown');p.key('Enter');
    await until(p.machine,()=>panel().includes('Sound off'));
    assert.equal(backend.voices.size,0);
    const starts=backend.events.filter(e=>e.kind==='start').length;
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2'));
    assert.equal(backend.events.filter(e=>e.kind==='start').length,starts,'muted motion is silent');
    backend.setState('blocked');p.key('m');
    await until(p.machine,()=>panel().includes('Sound locked'));
    backend.setState('ready');
    for(let n=0;n<30;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
    assert.equal(backend.events.filter(e=>e.kind==='start').length,starts,'activation does not replay skipped cues');
    p.key('g');await until(p.machine,()=>backend.voices.size===1);
    assert.equal(backend.events.at(-1)?.gain,0.006);
    p.text.consoleInput.recover(3);
    await until(p.machine,()=>backend.voices.size===0&&p.machine.host.waitingForFrame);
    for(let n=0;n<60;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
    p.key('ArrowLeft');await until(p.machine,()=>panel().includes('Pos: 1,2'));
    assert.equal(backend.voices.size,1,'a fresh step after recovery plays its own cue');
    p.key('Escape');await p.wait();
    assert.equal(backend.voices.size,0,'exit stops this run voice');
    assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    assert.equal(p.machine.host._graphics.displays.entries.size,0);
    backend.start=()=>{throw new Error('recording refusal');};
    await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
    await until(p.machine,()=>p.manager.display(0).mode===2&&panel().includes('Pos: 1,2'));
    p.key('ArrowRight');await until(p.machine,()=>panel().includes('Pos: 2,2')&&panel().includes('Sound error'));
    assert.equal(backend.voices.size,0,'refused sound does not stop gameplay or retry');
    p.key('Escape');await p.wait();
    assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    assert.equal(p.machine.host._graphics.displays.entries.size,0);
  } finally {p.stop();}
});
await check('F6 raw graphics: retained released sources, atomic suffixes, bounded staging and deterministic reset',()=>{
  const {manager,text}=stack(),g=new Graphics(manager,text);
  manager.setMode(0,4);
  const h=new Uint8Array(16),hv=new DataView(h.buffer);assert.equal(g.call(0,h),16);const id=hv.getUint32(4,true);
  const image=g.bitmaps.add({width:2,height:2,data:new Uint8ClampedArray(16)});
  /** @param {number} target ID @param {number} op operation @param {number[]} values words */
  const packet=(target,op,values)=>{
    const b=new Uint8Array(8+values.length*4),v=new DataView(b.buffer);v.setUint32(0,target,true);v.setUint32(4,op,true);
    values.forEach((n,i)=>v.setInt32(8+i*4,n,true));return b;
  };
  const make=packet(1,400,[image,1,1,0]);assert.equal(g.call(12,make),24);
  const set=new DataView(make.buffer).getUint32(20,true);
  assert.equal(g.call(12,packet(id,403,[set])),12);
  assert.equal(g.call(12,packet(set,402,[])),8);g.bitmaps.release(image);
  assert.equal(g.bitmaps.retained.size,1);assert.equal(g.tiles.entries.size,1);
  const a=packet(id,413,[0,0,1]),bad=packet(id,413,[0,0,-2]);
  const batch=new Uint8Array(48),v=new DataView(batch.buffer);v.setUint32(0,20,true);batch.set(a,4);v.setUint32(24,20,true);batch.set(bad,28);
  assert.equal(g.call(14,batch),STATUS.invalid);assert.equal(/** @type {TileDisplay} */(manager.display(0)).cell(0,0),null);
  const begin=packet(id,420,[2,1,0]);assert.equal(g.call(12,begin),20);const tid=new DataView(begin.buffer).getUint32(16,true);
  assert.equal(g.call(12,packet(id,421,[tid,0,1,-2])),STATUS.invalid);
  assert.equal(g.tiles.transaction?.values.length,0);assert.equal(g.call(12,packet(id,423,[tid])),12);
  assert.equal(g.call(12,packet(id,403,[0])),12);assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
  g.reset();assert.equal(g.tiles.transaction,null);
});
for(const compiled of [false,true]) {
  const label=compiled?'compiled':'reference';
  await check(`JRPG sounds ${label}: quiet preparation, bounded cues, mute/readiness and owned-voice cleanup`,async()=>{
    const backend=new RecordingAudioBackend(),p=await prompt(compiled,{audio:()=>backend});
    try {
      seedRoot(p.vfs,[['/usr/examples/jrpg-scene.lisp',readFileSync(join(ROOT,'docs/examples/jrpg-scene.lisp'),'utf8')]]);
      await p.type('(load "/usr/examples/jrpg-scene.lisp")', true, 'cold-start');
      await p.type('(define sound-bank (%jrpg-make-sounds))');
      assert.equal(backend.events.length,0,'load/render never plays or activates sound');
      await p.type('(define caller-voice (audio-play-voice! (audio-clip #(1000 0 -1000 0) 8000) 0.01))');
      await p.type("(%jrpg-play-sound! sound-bank 'step 1000)");
      assert.equal(backend.voices.size,2);assert.equal(backend.events.at(-1)?.gain,0.004);
      assert.ok([...backend.voices].some(v=>v.buffer.length===360),'step uses the cached wall recipe');
      const starts=backend.events.filter(e=>e.kind==='start').length;
      await p.type("(%jrpg-play-sound! sound-bank 'blocked 1001)");
      assert.equal(backend.events.filter(e=>e.kind==='start').length,starts,'repeated bumps are throttled');
      await p.type("(%jrpg-play-sound! sound-bank 'touch 1002)");
      assert.equal(backend.voices.size,2,'replace only this bank voice, never the caller voice');
      assert.equal(backend.events.at(-1)?.gain,0.02);
      assert.ok([...backend.voices].some(v=>v.buffer.length===960),'touch uses pickup');
      await p.type('(vector-set! sound-bank 2 #f)');
      await p.type('(%jrpg-stop-sounds! sound-bank)');
      assert.equal(backend.voices.size,1);
      await p.type("(list (audio-voice-state caller-voice) (vector-ref sound-bank 1))");
      assert.match(output(p.text),/\(playing #f\)/u);
      await p.type('(audio-stop! caller-voice)');
      await p.type('(vector-set! sound-bank 2 #t)');
      backend.setState('blocked');
      const before=backend.events.filter(e=>e.kind==='start').length;
      await p.type("(%jrpg-play-sound! sound-bank 'step 1500)");
      backend.setState('ready');
      assert.equal(backend.events.filter(e=>e.kind==='start').length,before,'not-ready cues are never replayed');
      await p.type("(%jrpg-play-sound! sound-bank 'ui 1501)");
      assert.equal(backend.voices.size,1);assert.equal(backend.events.at(-1)?.gain,0.006);
      assert.equal([...backend.voices][0]?.buffer.length,320);
      backend.setState('suspended');
      await p.type('(%jrpg-stop-sounds! sound-bank)');
      assert.equal(backend.voices.size,0);
      await p.type('(vector-ref sound-bank 1)');assert.match(output(p.text),/#f/u);
      // Corrupt only this isolated fixture's trusted seed, never a user VFS.
      const fd=await p.vfs.open('/usr/sounds/pickup.sfx',OPEN.write|OPEN.truncate);
      assert.ok(fd>=0);await p.vfs.write(fd,new TextEncoder().encode('(invalid-recipe)'));await p.vfs.close(fd);
      const beforeBadAssets=backend.events.filter(e=>e.kind==='start').length;
      await p.type('(define bad-sound-bank (%jrpg-make-sounds))');
      await p.type('(list (vector-ref bad-sound-bank 2) (vector-ref bad-sound-bank 4))');
      assert.match(output(p.text),/\(#f assets-refused\)/u);
      assert.equal(backend.events.filter(e=>e.kind==='start').length,beforeBadAssets,'corrupt optional assets do not play');
    } finally {p.stop();}
  });
  await check(`tile origin ${label}: public translation preserves cells, captures and batches 100 changes`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(define origin-display (make-display 'tile))");
      await p.type('(resize-display! origin-display 4 2)');
      await p.type('(define origin-image (make-image 2 1 color:red))');
      await p.type('(define origin-set (make-tile-set origin-image 1 1))');
      await p.type('(set-display-tile-set! origin-display origin-set)');
      await p.type('(set-cell-size! origin-display 2 2)');
      await p.type('(set-tile-map! origin-display #(#(0 1)))');
      await p.type('(set-tile-origin! origin-display -0.5 0.25)');
      await p.type('(define origin-snapshot (image-region origin-display 0 0 4 2))');
      await p.type('(list (= (car (tile-origin origin-display)) -0.5) (tile origin-display 1 0) (color-alpha (image-pixel origin-snapshot 3 0)))');
      assert.match(output(p.text),/\(#t 1 0\)/u);
      const before=p.posts.length;
      await p.type('(do ((n 0 (+ n 1))) ((= n 100)) (set-tile-origin! origin-display (- n) (/ n 2)))');
      if(compiled)assert.deepEqual(p.posts.slice(before).filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[2800]);
      await p.type('(list (= (car (tile-origin origin-display)) -99) (= (cadr (tile-origin origin-display)) 49.5) (tile origin-display 1 0))');
      assert.match(output(p.text),/\(#t #t 1\)/u);
      await p.type("(guard (e (else 'origin-refused)) (set-tile-origin! origin-display 0 1048577))");
      assert.match(output(p.text),/origin-refused/u);
      await p.type('(set-display-tile-set! origin-display #f)');
      await p.type('(release-display! origin-display)');
      await p.type('(release-tile-set! origin-set)');
      await p.type('(release-image! origin-image)');
      await p.type('(release-image! origin-snapshot)');
      assert.equal(p.machine.host._graphics.displays.entries.size,0);
      assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    } finally {p.stop();}
  });
  await check(`F6 ${label}: public tile sets, map copies, indices, empty cells, offsets, resize, scrolling, reserve retention and release`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type('(define i (make-image 4 2 color:red))');
      await p.type('(define s (make-tile-set i 2 2))');
      await p.type("(set-display-mode! 0 'tile)");await p.type('(define d (display-layer 0))');
      await p.type('(set-display-tile-set! d s)');await p.type('(set-cell-size! d 2 2)');
      await p.type('(list (tile-set? s) (tile-size s) (tile-set-dimensions s) (cell-size d) (tile-overlap? d))');
      assert.match(output(p.text),/\(#t \(2 2\) \(2 1\) \(2 2\) #f\)/u);
      await p.type('(define rows (vector (vector 0 #f 1) (list 1 0 99)))');
      await p.type('(set-tile-map! d rows)');await p.type('(vector-set! (vector-ref rows 0) 0 99)');
      await p.type('(list (tile d 0 0) (tile d 1 0) (tile d 2 1) (tile d -1 -1))');
      assert.match(output(p.text),/\(0 #f 99 #f\)/u);
      await p.type('(set-odd-row-offset! d 1/2)');await p.type('(set-odd-column-offset! d -1/4)');await p.type('(set-tile-overlap! d #t)');
      await p.type('(list (odd-row-offset d) (odd-column-offset d) (tile-overlap? d))');assert.match(output(p.text),/\(0.5 -0.25 #t\)/u);
      await p.type('(scroll-x! d -1)');await p.type('(list (tile d 0 0) (tile d 0 1))');assert.match(output(p.text),/\(#f 0\)/u);
      /** @type {TileDisplay} */(p.manager.display(0)).layout(pageOf(10,10));
      await p.type('(tile-dimensions d)');assert.match(output(p.text),/\(5 5\)/u);
      await p.type('(release-image! i)');await p.type('(release-tile-set! s)');
      assert.equal(p.machine.host._graphics.bitmaps.retained.size,1);
      await p.type("(set-display-mode! 0 'off)");await p.type("(set-display-mode! 0 'tile)");
      await p.type('(define fresh (display-layer 0))');await p.type('(list (tile fresh 0 1) (tile-set? (display-tile-set fresh)))');
      assert.match(output(p.text),/\(0 #t\)/u);
      await p.type('(guard (e (else \'stale-set)) (tile-size (display-tile-set fresh)))');assert.match(output(p.text),/stale-set/u);
      await p.type('(set-display-tile-set! fresh #f)');assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      await p.type('(clear! fresh)');await p.type('(tile fresh 0 1)');assert.match(output(p.text),/#f/u);
    } finally {p.stop();}
  });
  await check(`F6 ${label}: whole-source arity/type/ragged/bounds/poisoned suffix atomicity and first-error once`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'tile)");await p.type('(define d (display-layer 0))');
      await p.type('(set-tile-map! d \'((7)))');
      for(const form of ['(set-tile-map! d \'((1 2) (3)))','(set-tile-map! d \'((1 2) (3 -1)))',
        '(set-tile-map! d (vector (vector 1) (vector color:red)))','(set-tile-map! d \'((1) (2 . 3)))',
        '(set-tile-map! d (make-vector 4097 \'()))','(set-tile! d 0 0 2147483648)','(set-tile! d 0 0 -1)',
        '(set-tile! d 0 0 1 2)','(tile d 1/2 0)','(set-tile-overlap! d 1)',
        '(set-odd-row-offset! d 1025)','(set-cell-size! d 0 1)','(make-tile-set (make-image 1 1) 0 1)',
        '(tile-size (%make-tile-set 4294967297))']) {
        await p.type(`(guard (e (else 'f6-invalid)) ${form})`);assert.match(output(p.text),/f6-invalid/u,form);
        assert.equal(/** @type {TileDisplay} */(p.manager.display(0)).cell(0,0),7,form);
      }
      await p.type("(set-display-mode! 1 'pixel)");await p.type('(define wrong (display-layer 1))');
      await p.type("(guard (e (else 'f6-batch-refused)) (set-tile! d 0 0 2) (set-tile! wrong 0 0 3) (console-flush))");
      assert.match(output(p.text),/f6-batch-refused/u);assert.equal(/** @type {TileDisplay} */(p.manager.display(0)).cell(0,0),7);
      await p.type('(console-flush)');await p.type('42');await p.type('(set-tile! d 0 0 #f)');await p.type('_');
      assert.match(output(p.text),/42/u);assert.equal(p.machine.host._graphics.tiles.transaction,null);
    } finally {p.stop();}
  });
  await check(`F6 ${label}: CPU composition, full-parts preflight, independent snapshot, alpha clipping, PNG roundtrip and quotas`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type('(define a (make-image 2 2 (color 255 0 0 128)))');
      await p.type('(define b (make-image 2 2 color:blue))');
      await p.type('(define c (compose-image 3 2 (list (list b 0 0 3 2 0 0 2 2) (list a -1 0 2 2 0 0 2 2))))');
      await p.type('(list (image-width c) (image-height c) (color-red (image-pixel c 0 0)) (color-blue (image-pixel c 0 0)))');
      assert.match(output(p.text),/\(3 2 128 85\)/u);
      const before=p.machine.host._graphics.bitmaps.entries.size;
      await p.type("(guard (e (else 'bad-part)) (compose-image 1 1 (list (list b 0 0 1 1 0 0 1 1) (list a 0 0 1 1 -1 0 1 1))))");
      assert.match(output(p.text),/bad-part/u);assert.equal(p.machine.host._graphics.bitmaps.entries.size,before);
      await p.type('(release-image! a)');await p.type('(release-image! b)');
      await p.type('(save-image c "/tmp/f6.png")');await p.type('(define loaded (load-image "/tmp/f6.png"))');
      await p.type('(color=? (image-pixel c 0 0) (image-pixel loaded 0 0))');assert.match(output(p.text),/#t/u);
      await p.type('(release-image! loaded)');await p.type('(release-image! c)');assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      await p.type('(define owned (make-image 1 1))');
      const bm=p.machine.host._graphics.bitmaps,ids=[];
      for(let i=0;i<63;i++) ids.push(bm.add({width:1,height:1,data:new Uint8ClampedArray(4)}));
      await p.type("(guard (e (else 'quota)) (compose-image 1 1 (list (list owned 0 0 1 1 0 0 1 1))))");
      assert.match(output(p.text),/quota/u);assert.equal(bm.entries.size,64);
      ids.forEach(id=>bm.release(id));
    } finally {p.stop();}
  });
  await check(`F6 ${label}:100 public mutations one2400-byte worker post and16384-cell atomic map transport with replay`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'tile)");await p.type('(define d (display-layer 0))');
      const before=p.posts.filter(m=>m.type==='graphics-text-batch').length;
      await p.type('(do ((n 0 (+ n 1))) ((= n 100)) (set-tile! d (modulo n 20) (quotient n 20) n))');
      if(compiled) assert.deepEqual(p.posts.filter(m=>m.type==='graphics-text-batch').slice(before).map(m=>m.bytes.length),[2400]);
      assert.equal(/** @type {TileDisplay} */(p.manager.display(0)).cell(19,4),99);
      const mapPosts=p.posts.length;
      await p.type('(set-tile-map! d (make-vector 128 (make-vector 128 3)))');
      if(compiled) {
        const calls=p.posts.slice(mapPosts).filter(m=>m.type==='call'&&m.number===31&&m.args[0]===12&&m.payload?.length>=8);
        assert.deepEqual(calls.map(m=>new DataView(m.payload.buffer,m.payload.byteOffset,m.payload.length).getUint32(4,true)),[420,...new Array(24).fill(421),422]);
        assert.ok(calls.every(m=>m.payload.length<=3000));
      }
      const d=/** @type {TileDisplay} */(p.manager.display(0));assert.equal(d._cells.size,16384);assert.equal(d.cell(127,127),3);
      await p.type('(begin (set-tile-map! d \'((4))) (wait-frame) (tile d 0 0))');
      assert.equal(d._cells.size,1);assert.equal(d.cell(0,0),4);assert.equal(p.machine.host._graphics.tiles.transaction,null);
    } finally {p.stop();}
  });
  await check(`F6 ${label}: guarded examples quiet-load, finite runs, busy/repeat refusal and partial quota cleanup preserve caller resources`,async()=>{
    const p=await prompt(compiled);
    try {
      for(const name of ['tile-map','tile-composition']) {
        seedRoot(p.vfs,[[`/usr/examples/${name}.lisp`,readFileSync(join(ROOT,`docs/examples/${name}.lisp`),'utf8')]]);
        await p.type(`(load "/usr/examples/${name}.lisp")`);
      }
      const g=p.machine.host._graphics;assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      await p.type('(run-file "/usr/examples/tile-map.lisp")');assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      await p.type('(run-file "/usr/examples/tile-composition.lisp")');assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      await p.type('(guard (e (else \'repeat-refused)) (run-file "/usr/examples/tile-composition.lisp"))');assert.match(output(p.text),/repeat-refused/u);
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/tile-map.lisp"))');assert.match(output(p.text),/busy-refused/u);
      await p.type("(set-display-mode! 0 'off)");
      await p.type('(define owned (make-image 1 1))');
      const image=[...g.bitmaps.entries.keys()][0],sets=[];assert.ok(image);
      for(let n=0;n<64;n++) {
        const b=new Uint8Array(16),v=new DataView(b.buffer);v.setUint32(0,image,true);v.setUint32(4,1,true);v.setUint32(8,1,true);
        g.tiles.prepare(1,400,b,null)();sets.push(v.getUint32(12,true));
      }
      await p.type('(guard (e (else \'set-quota)) (run-file "/usr/examples/tile-map.lisp"))');assert.match(output(p.text),/set-quota/u);
      assert.equal(g.tiles.entries.size,64);assert.equal(g.bitmaps.bytes,4);assert.equal(p.manager.display(0).mode,0);
      sets.forEach(id=>g.tiles.prepare(id,402,new Uint8Array(),null)());
      const ids=[];for(let n=0;n<62;n++)ids.push(g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)}));
      await p.type('(delete-file "/tmp/f6-composed.png")');
      await p.type('(guard (e (else \'image-quota)) (run-file "/usr/examples/tile-composition.lisp"))');
      assert.match(output(p.text),/image-quota/u);assert.equal(g.bitmaps.entries.size,63);
      ids.forEach(id=>g.bitmaps.release(id));await p.type('(release-image! owned)');assert.equal(g.bitmaps.bytes,0);
    } finally {p.stop();}
  });
  await check(`I7 ${label}: raster-strokes.lisp quiet-loads, draws each join and cap, and releases everything`,async()=>{
    const p=await prompt(compiled);
    try {
      seedRoot(p.vfs,[['/usr/examples/raster-strokes.lisp',readFileSync(join(ROOT,'docs/examples/raster-strokes.lisp'),'utf8')]]);
      await p.type('(load "/usr/examples/raster-strokes.lisp")');
      const g=p.machine.host._graphics;assert.equal(p.manager.display(0).mode,0);assert.equal(g.bitmaps.bytes,0);
      // The miter's tip is above the round and bevel joins' tops; the square
      // cap reaches past the butt cap's end.
      await p.type("(let ((r (stroke-sheet))) (map (lambda (xy) (color-blue (raster-pixel r (car xy) (cadr xy)))) '((26 3) (74 3) (122 3) (21 48) (21 72))))");
      assert.match(output(p.text),/\(200 40 40 40 200\)\n/u,output(p.text));
      const from=output(p.text).length;
      await p.type('(run-file "/usr/examples/raster-strokes.lisp")');
      assert.doesNotMatch(output(p.text).slice(from),/error:|break>|1>/u,output(p.text).slice(from));
      assert.equal(g.bitmaps.bytes,0);assert.equal(p.manager.display(0).mode,0);
      await p.type("(set-display-mode! 0 'solid-color)");
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/raster-strokes.lisp"))');assert.match(output(p.text),/busy-refused/u);
      await p.type("(set-display-mode! 0 'off)");
    } finally {p.stop();}
  });
  await check(`I6 ${label}: raster-tile.lisp draws its sheet in code, quiet-loads, runs finitely and releases everything`,async()=>{
    const p=await prompt(compiled);
    try {
      seedRoot(p.vfs,[['/usr/examples/raster-tile.lisp',readFileSync(join(ROOT,'docs/examples/raster-tile.lisp'),'utf8')]]);
      await p.type('(load "/usr/examples/raster-tile.lisp")');
      const g=p.machine.host._graphics;assert.equal(p.manager.display(0).mode,0);assert.equal(g.bitmaps.bytes,0);
      // Grass, a flower's hard centre, the path's sand and the stone's body.
      await p.type("(let ((r (tile-sheet))) (map (lambda (xy) (let ((c (raster-pixel r (car xy) (cadr xy)))) (list (color-red c) (color-green c) (color-blue c) (color-alpha c)))) '((0 0) (27 9) (36 10) (55 10))))");
      assert.match(output(p.text),/\(\(68 170 34 255\) \(250 210 40 255\) \(190 150 90 255\) \(140 140 150 255\)\)\n/u,output(p.text));
      const from=output(p.text).length;
      await p.type('(run-file "/usr/examples/raster-tile.lisp")');
      assert.doesNotMatch(output(p.text).slice(from),/error:|break>|1>/u,output(p.text).slice(from));
      assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(p.manager.display(0).mode,0);
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/raster-tile.lisp"))');assert.match(output(p.text),/busy-refused/u);
      await p.type("(set-display-mode! 0 'off)");
    } finally {p.stop();}
  });
  await check(`I9 ${label}: svg-tiles.lisp renders the SVG sheet into a tile set, shows its map and releases everything`,async()=>{
    const p=await prompt(compiled);
    try {
      seedRoot(p.vfs,[['/usr/examples/svg-tiles.lisp',readFileSync(join(ROOT,'docs/examples/svg-tiles.lisp'),'utf8')]]);
      await p.type('(load "/usr/examples/svg-tiles.lisp")');
      const g=p.machine.host._graphics;assert.equal(p.manager.display(0).mode,0);assert.equal(g.bitmaps.bytes,0);
      const from=output(p.text).length;
      await p.type('(run-file "/usr/examples/svg-tiles.lisp")');
      assert.doesNotMatch(output(p.text).slice(from),/error:|break>|1>/u,output(p.text).slice(from));
      assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(p.manager.display(0).mode,0);
      await p.type("(set-display-mode! 0 'pixel)");
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/svg-tiles.lisp"))');assert.match(output(p.text),/busy-refused/u);
      await p.type("(set-display-mode! 0 'off)");
    } finally {p.stop();}
  });
  if (compiled) await check('I11 compiled: guarded Tiled example feeds a real F6 map and cleans up owned resources', async () => {
    const p = await prompt(true);
    try {
      seedRoot(p.vfs, [['/usr/examples/tiled-map.lisp', readFileSync(join(ROOT, 'docs/examples/tiled-map.lisp'), 'utf8')]]);
      await p.type('(load "/usr/examples/tiled-map.lisp")');
      const g = p.machine.host._graphics;
      assert.equal(g.bitmaps.bytes, 0);
      assert.equal(p.manager.display(0).mode, 0);
      /** @type {number[][]} */ const maps = [];
      const original = g.tiles.prepare.bind(g.tiles);
      g.tiles.prepare = (...args) => {
        const effect = original(...args);
        return () => {
          effect();
          if (args[1] === 422) {
            assert.ok(args[3]);
            maps.push([...args[3]._cells.values()]);
          }
        };
      };
      const unused = async () => {
        await p.type('(begin (console-clear!) (display-slot-unused? 0))');
        assert.match(output(p.text), /#t\n/u);
      };
      const empty = async () => {
        assert.equal(g.displays.entries.size, 0);
        assert.equal(g.tiles.entries.size, 0);
        assert.equal(g.bitmaps.entries.size, 0);
        assert.equal(g.bitmaps.bytes, 0);
        await unused();
      };
      await empty();
      for (let run = 0; run < 2; run++) {
        await p.type('(begin (console-clear!) (run-file "/usr/examples/tiled-map.lisp"))');
        assert.doesNotMatch(output(p.text), /error:|break>|1>/u, output(p.text));
        assert.deepEqual(maps[run], [0,0,1,0,0,2,0,1,0,0,3], 'actual native tile map must contain converted cells');
        await empty();
      }
      await p.type("(define caller (make-display 'pixel))");
      await p.type('(install-display! caller 0)');
      await p.type('(fill-rect caller 0 0 2 2 color:red)');
      const callerPlane = /** @type {PixelDisplay} */ (p.manager.display(0));
      const callerEntries = [...g.displays.entries.entries()];
      const callerPixels = new Uint8ClampedArray(callerPlane._data);
      const callerSize = [callerPlane.width, callerPlane.height];
      await p.type('(begin (console-clear!) (guard (e (else \'busy-refused)) (run-file "/usr/examples/tiled-map.lisp")))');
      assert.match(output(p.text), /busy-refused/u);
      assert.equal(p.manager.display(0), callerPlane);
      assert.deepEqual([...g.displays.entries.entries()], callerEntries);
      assert.ok([...g.displays.entries.values()].every(entry => entry.owned), 'caller ownership stays live');
      assert.deepEqual(callerPlane._data, callerPixels, 'caller pixels remain unchanged');
      assert.deepEqual([callerPlane.width, callerPlane.height], callerSize);
      assert.equal(g.tiles.entries.size, 0);
      assert.equal(g.bitmaps.bytes, 0);
      await p.type('(uninstall-display! caller)');
      await p.type('(release-display! caller)');
      await p.type('(set! caller #f)');
      await empty();
      const owned = Array.from({length:64}, (_,i) => g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray([i,255-i,30,255])}));
      const callerImages = [...g.bitmaps.entries.entries()];
      const callerImagePixels = callerImages.map(([id,image]) => [id, [...image.data]]);
      await unused();
      let quotaAttempted = false, quotaRefused = false;
      const room = g.bitmaps.room.bind(g.bitmaps);
      g.bitmaps.room = (width, height) => {
        if (width === 64 && height === 16) quotaAttempted = true;
        try { return room(width, height); }
        catch (error) {
          if (width === 64 && height === 16 && error instanceof Error && error.message === 'bitmap quota exhausted')
            quotaRefused = true;
          throw error;
        }
      };
      await p.type('(begin (console-clear!) (guard (e (else \'image-quota)) (run-file "/usr/examples/tiled-map.lisp")))');
      g.bitmaps.room = room;
      assert.match(output(p.text), /image-quota/u);
      assert.ok(quotaAttempted, 'example must reach actual atlas bitmap quota preflight');
      assert.ok(quotaRefused, 'the actual bitmap quota code must refuse the atlas');
      assert.deepEqual([...g.bitmaps.entries.entries()], callerImages);
      assert.deepEqual([...g.bitmaps.entries.entries()].map(([id,image]) => [id, [...image.data]]), callerImagePixels);
      assert.equal(g.bitmaps.bytes, 256);
      assert.equal(g.tiles.entries.size, 0);
      assert.equal(g.displays.entries.size, 0);
      await unused();
      owned.forEach(id => g.bitmaps.release(id));
      await empty();
      // Fail after all resources are acquired but before installation.
      const prepare = g.displays.prepare.bind(g.displays);
      let installAttempted = false;
      g.displays.prepare = (...args) => {
        if (args[1] === 503) { installAttempted = true; throw new Error('injected Tiled install refusal'); }
        return prepare(...args);
      };
      await p.type('(begin (console-clear!) (guard (e (else \'install-refused)) (run-file "/usr/examples/tiled-map.lisp")))');
      g.displays.prepare = prepare;
      assert.ok(installAttempted);
      assert.match(output(p.text), /install-refused/u);
      await empty();
      // One failed uninstall is reported after retry and all dependency cleanup.
      let uninstallAttempts = 0;
      g.displays.prepare = (...args) => {
        if (args[1] === 504 && ++uninstallAttempts === 1) throw new Error('injected Tiled cleanup refusal');
        return prepare(...args);
      };
      await p.type('(begin (console-clear!) (guard (e (else \'cleanup-refused)) (run-file "/usr/examples/tiled-map.lisp")))');
      g.displays.prepare = prepare;
      assert.equal(uninstallAttempts, 2);
      assert.match(output(p.text), /cleanup-refused/u);
      await empty();
    } finally { p.stop(); }
  });
  await check(`I10 ${label}: jrpg-scene.lisp renders every picture from /usr/images, walks the slime over the map and releases everything`,async()=>{
    const p=await prompt(compiled);
    try {
      seedRoot(p.vfs,[['/usr/examples/jrpg-scene.lisp',readFileSync(join(ROOT,'docs/examples/jrpg-scene.lisp'),'utf8')]]);
      await p.type('(load "/usr/examples/jrpg-scene.lisp")', true, 'cold-start');
      const g=p.machine.host._graphics;
       for(const slot of [0,1,2])assert.equal(p.manager.display(slot).mode,0);
       assert.equal(g.bitmaps.bytes,0);
       await p.type('(list jrpg-scene-cell (vector-length jrpg-scene-map) (vector-length (vector-ref jrpg-scene-map 0)))');
        assert.match(output(p.text),/\(64 10 20\)/u);
        await p.type('(list (%jrpg-passable? -1 2) (%jrpg-passable? 2 1) (%jrpg-passable? 0 0) (%jrpg-passable? 1 1) (%jrpg-passable? 1 2))');
        assert.match(output(p.text),/\(#f #f #f #t #t\)/u);
        await p.type('(list (%jrpg-camera 19 9 640 480) (%jrpg-camera 1 2 1600 960) (%jrpg-near-sign? 1 2) (%jrpg-near-sign? 4 2))');
        assert.match(output(p.text),/\(\(640 160\) \(0 0\) #t #f\)/u);
        await p.type('(list (and (%jrpg-blocking-entity 1 2 1 3) #t) (and (%jrpg-blocking-entity 1 3 1 4) #t) (and (%jrpg-blocking-entity 1 4 1 3) #t) (and (%jrpg-blocking-entity 0 3 1 3) #t) (and (%jrpg-blocking-entity 0 4 1 4) #t))');
        assert.match(output(p.text),/\(#f #t #t #f #f\)/u);
        await p.type('(list (%jrpg-near-sign? 1 3) (%jrpg-near-sign? 0 3) (%jrpg-near-sign? 2 3) (%jrpg-near-sign? 1 4) (%jrpg-near-sign? 0 2))');
        assert.match(output(p.text),/\(#t #t #t #t #f\)/u);
       // Layer 0 is the foreground UI; the slime walks on layer 1 above map 2.
      /** @type {number[]} */ const placed=[];
      const from=output(p.text).length;
       let finished=false;
       const run=p.type('(demo-jrpg-scene 10)').then(()=>{finished=true;});
       // SVG rasterization at 64px takes longer than the old 32px setup.
       for(let k=0;k<3000&&!finished&&placed.length<3;k++){
        await new Promise(r=>setTimeout(r,5));
         const s=/** @type {any} */ (p.manager.display(1)).sprites?.[1];if(s&&!placed.includes(s.x))placed.push(s.x);
      }
       await run;
       assert.doesNotMatch(output(p.text),/error:|break>|1>/u,output(p.text));
       assert.ok(placed.length>=2&&placed.every(x=>x>=32&&x<=1248),`the slime walked the expanded path: ${placed}`);
      assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(g.sprites.entries.size,0);
       for(const slot of [0,1,2])assert.equal(p.manager.display(slot).mode,0);
       await p.type("(define busy-jrpg (make-display 'pixel))");
       await p.type('(install-display! busy-jrpg 1)');
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/jrpg-scene.lisp"))');assert.match(output(p.text),/busy-refused/u);
       await p.type('(uninstall-display! busy-jrpg)');
       await p.type('(release-display! busy-jrpg)');
       await p.type('(set! busy-jrpg #f)');
       await p.type("(guard (e (else 'limit-refused)) (demo-jrpg-scene 11))");
       assert.match(output(p.text),/limit-refused/u);assert.equal(g.bitmaps.bytes,0);
        if(compiled){
          /** @param {() => boolean} predicate state @param {string} label stage */
          const sceneUntil=async(predicate,label)=>{
            try {await until(p.machine,predicate);}
            catch(error){throw new Error(`${label}: ${error}\n${output(p.text)}\n${output(/** @type {TextDisplay} */(p.manager.display(0)))}`);}
          };
           const continuousFrom=output(p.text).length;
           await p.type('42');
           p.text.setCell(0,0,75);
           /** @type {Set<string>} */const loadingSnapshots=new Set();
           let earlyLoading=false,renderedLoading=false;
          await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
            await sceneUntil(()=>{
              const plane=p.manager.display(0);
              if(plane instanceof TextDisplay){
                const text=output(plane);
                if(text.includes('Loading JRPG scene')){
                  if(loadingSnapshots.size<64)loadingSnapshots.add(text);
                  if(g.bitmaps.bytes===0&&text.includes('Preparing demo'))earlyLoading=true;
                  if(!renderedLoading){
                    const render=plane.render.bind(plane);let paints=0;
                    plane.render=(ctx,page)=>{paints++;render(ctx,page);};
                    p.manager.render(makeContext(),pageOf(640,480));
                    plane.render=render;
                    assert.equal(paints,1,'loading layer is actually presented without a screen/input lease');
                    renderedLoading=true;
                  }
                }
                return p.text.consoleInput.selection===2&&text.includes('File')&&text.includes('Pos: 1,2')&&
                  /** @type {SpriteDisplay} */(p.manager.display(1)).sprites?.length===3;
              }
              return false;
            },'initial UI and loading log');
           assert.ok(earlyLoading&&renderedLoading,'loading appears before graphics allocation');
           assert.ok([...loadingSnapshots].some(text=>text.includes('Rendering terrain SVG')));
           assert.ok([...loadingSnapshots].some(text=>text.includes('Rendering slime walk-4')));
           assert.ok([...loadingSnapshots].some(text=>text.includes('Ready - arrows move')));
          const overlay=/** @type {TextDisplay} */(p.manager.display(0));
          const sprite=/** @type {SpriteDisplay} */(p.manager.display(1)).sprites[1];
          assert.ok(sprite);
          assert.equal(p.text.cell(0,0),'K','the UI never paints the caller console');
          const ground=/** @type {TileDisplay} */(p.manager.display(2));
          assert.equal(ground.tileWidth,64);assert.equal(ground.tileHeight,64);
          assert.equal(ground.cellWidth,64);assert.equal(ground.cellHeight,64);
          assert.equal(ground._cells.size,200);
          assert.equal(ground.cell(19,9),3,'the expanded map retains its far corner offscreen');
          assert.ok(sprite.image);
          assert.equal(sprite.image.width,64);assert.equal(sprite.image.height,64);
          await sceneUntil(()=>sprite.x===96&&sprite.y===128,'initial player position');
          assert.equal(ground.image?.width,256);assert.equal(ground.image?.height,128,'two cached water phases');
          const atlas=ground.image?.data;
          assert.ok(atlas);
          for(let y=0;y<64;y++){
            assert.deepEqual([...atlas.slice((y*256+127)*4,(y*256+127)*4+4)],[42,111,219,255],'no brown water seam');
            for(let x=0;x<64;x++){
              const original=(y*256+64+x)*4, flipped=((y+64)*256+64+63-x)*4;
              assert.deepEqual(atlas.slice(original,original+4),atlas.slice(flipped,flipped+4),'water phase is an exact horizontal reflection');
            }
          }
          const initial=sprite.x;
          const cellWrite=overlay.setConsoleCell.bind(overlay);
          let paintedCells=0;const paintedRows=new Set();
          overlay.setConsoleCell=(...args)=>{paintedCells++;paintedRows.add(args[1]);cellWrite(...args);};
          /** @type {number[]} */ const travel=[];
          const travelFrames=new Set();
          p.key('ArrowRight');
          await sceneUntil(()=>{
            if(!travel.includes(sprite.x))travel.push(sprite.x);
            travelFrames.add(sprite.image);
            return output(overlay).includes('Pos: 2,2');
          },'smooth arrow movement');
          overlay.setConsoleCell=cellWrite;
          assert.ok(travel.some(x=>x>initial&&x<initial+64),`intermediate positions: ${travel}`);
          assert.ok(travelFrames.size>=2,'slime animation continues while moving');
          assert.ok(paintedCells<=160,`movement paints a footer, not a whole screen: ${paintedCells} cells`);
          assert.deepEqual([...paintedRows],[overlay.rows-1]);
          assert.equal(sprite.x,initial+64);
          const waterBytes=g.bitmaps.bytes;
          const waterImages=[...g.bitmaps.entries.keys()];
          const waterPhase=ground.cell(2,1);
          await sceneUntil(()=>ground.cell(2,1)!==waterPhase,'water animation');
          assert.ok([1,5].includes(ground.cell(2,1)??-1));
          assert.equal(g.bitmaps.bytes,waterBytes);
          assert.deepEqual([...g.bitmaps.entries.keys()],waterImages,'water never allocates/uploads new images while running');
          const atWater=sprite.x;
          p.key('ArrowUp');
          await sceneUntil(()=>output(overlay).includes('Blocked at 2,1'),'water collision');
          assert.equal(sprite.x,atWater);
          assert.ok(output(overlay).includes('Pos: 2,2'));
          p.key('ArrowLeft');
          await sceneUntil(()=>output(overlay).includes('Pos: 1,2'),'return to sign');
          p.key(' ');
          await sceneUntil(()=>output(overlay).includes('Trail sign'),'sign dialog');
          const dialogImage=sprite.image;
          for(let n=0;n<80;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
          assert.equal(sprite.image,dialogImage,'dialogs freeze animation');
          p.key('Escape');
          await sceneUntil(()=>!output(overlay).includes('Trail sign')&&output(overlay).includes('Sign touched'),'close sign dialog');
          assert.equal(p.text.cell(0,0),'K','modal uncover never paints the caller console');
          const actors=/** @type {SpriteDisplay} */(p.manager.display(1));
          const sign=actors.sprites[2];
          assert.ok(sign);assert.equal(actors.sortByY,true,'entities use native Y sorting');
          /** Record the production renderer's actual sprite transforms. */
          const entityOrder=()=>{
            /** @type {number[]} */ const ys=[];
            const context=makeContext();
            context.translate=(x,y)=>{ys.push(y);};
            actors.render(context,pageOf(640,480));
            assert.equal(actors.drawn,3);
            return ys;
          };
          p.key('ArrowDown');
          await sceneUntil(()=>output(overlay).includes('Pos: 1,3'),'stand behind sign');
          assert.equal(sprite.y,192);
          assert.equal(entityOrder().at(-1),sign.y,'the sign draws over the slime standing behind it');
          p.key('ArrowDown');
          await sceneUntil(()=>output(overlay).includes('Blocked by sign at 1,4'),'sign swept collision from behind');
          assert.equal(sprite.y,192);assert.ok(output(overlay).includes('Pos: 1,3'));
          p.key(' ');
          await sceneUntil(()=>output(overlay).includes('Trail sign')&&output(overlay).includes('You touch'),'touch from behind');
          p.key('Escape');
          await sceneUntil(()=>!output(overlay).includes('Trail sign'),'dismiss touch');
          /** @type {Array<[string,number,number]>} */ const route=[
            ['ArrowRight',2,3],['ArrowRight',3,3],['ArrowRight',4,3],
            ['ArrowDown',4,4],['ArrowDown',4,5],['ArrowDown',4,6],
            ['ArrowDown',4,7],['ArrowLeft',3,7],['ArrowLeft',2,7],
            ['ArrowLeft',1,7],['ArrowLeft',0,7],['ArrowUp',0,6],
            ['ArrowUp',0,5],['ArrowRight',1,5],['ArrowUp',1,4],
          ];
          for(const [key,x,y] of route){
            p.key(/** @type {string} */(key));
            await sceneUntil(()=>output(overlay).includes(`Pos: ${x},${y}`),'walk around sign');
          }
          assert.equal(entityOrder().at(-1),sprite.y,'the slime draws over the sign when standing in front');
          p.key('ArrowUp');
          await sceneUntil(()=>output(overlay).includes('Blocked by sign at 1,3'),'sign swept collision from front');
          assert.ok(output(overlay).includes('Pos: 1,4'));
          p.key(' ');
          await sceneUntil(()=>output(overlay).includes('Trail sign'),'touch from front');
          p.key('Escape');await sceneUntil(()=>!output(overlay).includes('Trail sign'),'dismiss front touch');
          /** @type {Array<[string,number,number]>} */ const back=[
            ['ArrowDown',1,5],['ArrowLeft',0,5],['ArrowDown',0,6],
            ['ArrowDown',0,7],['ArrowRight',1,7],['ArrowRight',2,7],
            ['ArrowRight',3,7],['ArrowRight',4,7],['ArrowUp',4,6],['ArrowUp',4,5],
            ['ArrowUp',4,4],['ArrowUp',4,3],['ArrowLeft',3,3],
            ['ArrowLeft',2,3],['ArrowLeft',1,3],['ArrowUp',1,2],
          ];
          for(const [key,x,y] of back){
            p.key(/** @type {string} */(key));
            await sceneUntil(()=>output(overlay).includes(`Pos: ${x},${y}`),'return around sign');
          }
          p.down('ArrowRight');
          await sceneUntil(()=>output(overlay).includes('Pos: 3,2'),'held movement without OS repeat');
          p.up('ArrowRight');
          await sceneUntil(()=>output(overlay).includes('Pos: 4,2'),'finish held step after release');
          const releasedX=sprite.x;
          for(let n=0;n<100;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
          assert.equal(sprite.x,releasedX,'releasing an arrow stops at the next tile');
          for(let column=3;column>=1;column--){
            p.key('ArrowLeft');await sceneUntil(()=>output(overlay).includes(`Pos: ${column},2`),'return after held movement');
          }
          p.key('p');
          await sceneUntil(()=>output(overlay).includes('Paused:'),'pause toggle');
          const frozenImage=sprite.image, frozenX=sprite.x, frozenWater=ground.cell(2,1);
          p.key('ArrowRight');
          for(let n=0;n<220;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
          assert.equal(sprite.image,frozenImage);assert.equal(sprite.x,frozenX);
          assert.equal(ground.cell(2,1),frozenWater,'Pause freezes water too');
          p.key('p');
          await sceneUntil(()=>!output(overlay).includes('Paused:'),'resume toggle');
          const plainImage=ground.image;
          p.key('g');await sceneUntil(()=>ground.image!==plainImage,'grid toggle');
          const gridImage=ground.image;
          assert.ok(gridImage?.data&&plainImage?.data);
          assert.notDeepEqual(gridImage.data.slice(0,4),plainImage.data.slice(0,4),'grid adds actual tile-edge ink');
          p.key('g');await sceneUntil(()=>ground.image===plainImage,'grid restore');
          p.key('v',{altKey:true});
          await sceneUntil(()=>output(overlay).includes('Pause animation (P)'),'View menu');
          p.key('Enter');
          await sceneUntil(()=>output(overlay).includes('Paused:'),'View pause command');
          p.key('v',{altKey:true});
          await sceneUntil(()=>output(overlay).includes('[x] Pause animation'),'View check mark');
          p.key('ArrowDown');p.key('Enter');
          await sceneUntil(()=>ground.image!==plainImage,'View grid command');
          p.key('p');p.key('g');
          await sceneUntil(()=>!output(overlay).includes('Paused:')&&ground.image===plainImage,'restore View settings');
          p.key('ArrowLeft');
          await sceneUntil(()=>output(overlay).includes('Pos: 0,2'),'left path edge');
          p.key('ArrowUp');
          await sceneUntil(()=>output(overlay).includes('Pos: 0,1'),'grass movement');
          p.key('ArrowUp');
          await sceneUntil(()=>output(overlay).includes('Blocked at 0,0'),'tree collision');
          assert.ok(output(overlay).includes('Pos: 0,1'));
          p.key('ArrowLeft');
          await sceneUntil(()=>output(overlay).includes('Blocked at -1,1'),'world boundary');
          assert.ok(output(overlay).includes('Pos: 0,1'));
          p.key('ArrowDown');
          await sceneUntil(()=>output(overlay).includes('Pos: 0,2'),'back to path');
          p.key('ArrowRight');
          await sceneUntil(()=>output(overlay).includes('Pos: 1,2'),'back to starting tile');
          for(let column=2;column<=13;column++){
            p.key('ArrowRight');
            await sceneUntil(()=>output(overlay).includes(`Pos: ${column},2`),'walk along path');
          }
          assert.ok(output(overlay).includes('Camera: 544,0'),'pixel camera follows across the world');
          assert.equal(ground._cells.size,200,'camera translates the full world without changing cells');
          assert.equal(ground.originX,-544);assert.equal(ground.originY,0);
          assert.ok(sprite.x<640,'the camera keeps the player onscreen');
          for(let column=14;column<=19;column++){
            p.key('ArrowRight');await sceneUntil(()=>output(overlay).includes(`Pos: ${column},2`),'walk to right edge');
          }
          assert.equal(ground.originX,-640,'camera clamps at exact map width minus viewport width');
          assert.equal(sprite.x,608,'player can reach the right edge without overscrolling');
          for(let column=18;column>=13;column--){
            p.key('ArrowLeft');await sceneUntil(()=>output(overlay).includes(`Pos: ${column},2`),'return from right edge');
          }
          for(let column=12;column>=10;column--){
            p.key('ArrowLeft');await sceneUntil(()=>output(overlay).includes(`Pos: ${column},2`),'vertical route');
          }
          for(let row=3;row<=9;row++){
            p.key('ArrowDown');await sceneUntil(()=>output(overlay).includes(`Pos: 10,${row}`),'walk down world');
          }
          assert.ok(output(overlay).includes('Camera: 352,160'),'pixel camera follows vertically and clamps at the exact bottom');
          assert.equal(ground.originY,-160);assert.equal(ground.cell(19,9),3);
          assert.ok(sprite.y<456,'player stays above the status bar');
          for(let row=8;row>=2;row--){
            p.key('ArrowUp');await sceneUntil(()=>output(overlay).includes(`Pos: 10,${row}`),'return up world');
          }
          for(let column=11;column<=13;column++){
            p.key('ArrowRight');await sceneUntil(()=>output(overlay).includes(`Pos: ${column},2`),'return along path');
          }
          p.key(' ');
          await sceneUntil(()=>output(overlay).includes('No sign nearby'),'interaction requires proximity');
         p.key('a');
         for(let n=0;n<20;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
         assert.equal(p.text.consoleInput.selection,2,'unrelated key must not exit');
          assert.equal(p.manager.display(2).mode,4);
          assert.equal(p.text.consoleScreenActive,false,'general input keeps the graphics visible');
          assert.equal(overlay.cell(2,5),' ','the overlay stays transparent below the menu');
          assert.equal(overlay.getCellColor(2,5).bg?.a??0,0);
          p.key('F10');
          await sceneUntil(()=>output(overlay).includes('Exit'),'open File');
          const paused=sprite.x;
          for(let n=0;n<20;n++){p.machine.tick();await new Promise(r=>setTimeout(r,2));}
          assert.equal(sprite.x,paused,'the menu pauses the scene');
          p.key('Escape');
          await sceneUntil(()=>!output(overlay).includes('Exit'),'close File');
          assert.equal(p.text.consoleInput.selection,2,'Escape first dismisses an open menu');
          assert.equal(overlay.cell(3,2),' ','dismissed menus uncover the tile map');
          assert.equal(overlay.getCellColor(3,2).bg?.a??0,0);
           p.key('ArrowLeft');
           /** @type {number[]} */const cameraTravel=[];
           await sceneUntil(()=>{
             if(!cameraTravel.includes(ground.originX))cameraTravel.push(ground.originX);
             return output(overlay).includes('Pos: 12,2');
           },'smooth camera movement');
           assert.ok(cameraTravel.some(x=>x>-544&&x<-480),`camera traverses intermediate pixel origins: ${cameraTravel}`);
           assert.equal(sprite.x,320,'player remains centered while the camera follows');
          p.key('f',{altKey:true});
          await sceneUntil(()=>output(overlay).includes('Exit'),'Alt+F before resize');
          p.manager.layout(pageOf(800,360));
          await sceneUntil(()=>!output(overlay).includes('Exit')&&overlay.cols===100&&output(overlay).includes('File'),'resize closes File');
          assert.ok(output(overlay).includes('File'));
          await sceneUntil(()=>output(overlay).includes('Camera: 400,0'),'resize recomputes pixel camera');
          assert.equal(ground.originX,-400);
          p.manager.layout(pageOf(1600,960));
          await sceneUntil(()=>overlay.cols===200&&output(overlay).includes('Camera: 0,0')&&output(overlay).includes('File'),'viewport larger than world');
          assert.equal(ground.originX,0);assert.equal(ground.originY,0);
          p.manager.layout(pageOf(800,360));
          await sceneUntil(()=>overlay.cols===100&&output(overlay).includes('Camera: 400,0')&&output(overlay).includes('File'),'restore viewport');
          assert.equal(overlay.getCellColor(3,2).bg?.a??0,0);
          p.key('F10');
          await sceneUntil(()=>output(overlay).includes('Exit'),'open before recovery');
          p.text.consoleInput.recover(3);
          await until(p.machine,()=>p.text.consoleInput.recovery===null&&p.machine.host.waitingForFrame);
          assert.ok(!output(overlay).includes('Exit'),'recovery dismisses the menu, not the scene');
         p.key('Escape');await p.wait();
         assert.equal(p.text.consoleInput.selection,0,'Escape restores line input');
          assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(g.sprites.entries.size,0);
          assert.equal(g.displays.entries.size,0,'the owned UI plane is released');
          for(const slot of [0,1,2])assert.equal(p.manager.display(slot).mode,0);
         assert.doesNotMatch(output(p.text).slice(continuousFrom),/error:|break>|1>/u,output(p.text).slice(continuousFrom));
          await p.type('_');assert.match(output(p.text),/_\n"\/usr\/examples\/jrpg-scene\.lisp"\n/u);
          await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
          await until(p.machine,()=>p.text.consoleInput.selection===2&&p.manager.display(2).mode===4&&
            output(/** @type {TextDisplay} */(p.manager.display(0))).includes('File'));
          p.key('F10');
          await until(p.machine,()=>output(/** @type {TextDisplay} */(p.manager.display(0))).includes('Exit'));
          p.key('Enter');await p.wait();
          assert.equal(p.text.consoleInput.selection,0,'File > Exit restores line input');
          assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
          for(const slot of [0,1,2])assert.equal(p.manager.display(slot).mode,0);
          await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
          await until(p.machine,()=>p.text.consoleInput.selection===2&&p.manager.display(0).mode===2&&
            output(/** @type {TextDisplay} */(p.manager.display(0))).includes('File'));
          const pointer=(/** @type {number} */ action,/** @type {number} */ x,/** @type {number} */ y,/** @type {number} */ buttons)=>
            p.text.consoleInput.admitDevice({kind:'pointer',x:x*8+4,y:y*12+6,id:1,pointerType:1,
              action,button:1,buttons,modifiers:0});
          pointer(2,2,0,1);pointer(3,2,0,0);
          await until(p.machine,()=>output(/** @type {TextDisplay} */(p.manager.display(0))).includes('Exit'));
          pointer(2,3,2,1);pointer(3,3,2,0);await p.wait();
          assert.equal(p.text.consoleInput.selection,0,'mouse File > Exit restores line input');
          assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
          await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
          await until(p.machine,()=>p.text.consoleInput.selection===2&&p.manager.display(2).mode===4);
         assert.equal(p.machine.interrupt(),true);await p.wait();
         await p.type('abort');
         assert.equal(p.text.consoleInput.selection,0,'abort restores line input');
         assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(g.sprites.entries.size,0);
           assert.equal(g.displays.entries.size,0);
           for(const slot of [0,1,2])assert.equal(p.manager.display(slot).mode,0);
           await p.type('(run-file "/usr/examples/jrpg-scene.lisp")',false);
           await sceneUntil(()=>p.manager.display(0).mode===2&&
             output(/** @type {TextDisplay} */(p.manager.display(0))).includes('Rendering terrain SVG'),'loading interruption');
           assert.equal(p.machine.interrupt(),true);await p.wait();await p.type('abort');
           assert.equal(g.displays.entries.size,0,'abort releases the early loading plane');
           assert.equal(g.bitmaps.bytes,0);assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
           assert.equal(p.text.consoleInput.selection,0);
           await p.type("(define reserved-jrpg (map (lambda (n) (make-display 'off)) (iota 14)))");
          await p.type("(guard (e (else 'ui-quota-refused)) (run-file \"/usr/examples/jrpg-scene.lisp\"))");
          assert.match(output(p.text),/ui-quota-refused/u);
          assert.equal(g.displays.entries.size,14,'failed UI allocation retains only caller-owned displays');
          assert.equal(p.text.consoleInput.selection,0);assert.equal(g.bitmaps.bytes,0);
          assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);
          for(const slot of [0,1,2])assert.equal(p.manager.display(slot).mode,0);
          await p.type('(for-each release-display! reserved-jrpg)');
          await p.type('(set! reserved-jrpg #f)');
       }
    } finally {p.stop();}
  });
  await check(`I9 ${label}: svg-sprites.lisp renders walk frames by id into sprites, animates them and releases everything`,async()=>{
    const p=await prompt(compiled);
    try {
      seedRoot(p.vfs,[['/usr/examples/svg-sprites.lisp',readFileSync(join(ROOT,'docs/examples/svg-sprites.lisp'),'utf8')]]);
      await p.type('(load "/usr/examples/svg-sprites.lisp")');
      const g=p.machine.host._graphics;assert.equal(p.manager.display(0).mode,0);assert.equal(g.bitmaps.bytes,0);
      // Each frame differs from the others: rendering by id picks the layer.
      await p.type('(let ((d (svg-load "/usr/images/slime-walk.svg"))) (let ((f (map (lambda (id) (raster-rgba (svg-render d 32 32 \'id id))) \'("walk-1" "walk-2" "walk-3" "walk-4")))) (list (equal? (car f) (cadr f)) (equal? (car f) (caddr f)) (equal? (cadr f) (cadddr f)))))');
      assert.match(output(p.text),/\(#f #f #f\)\n/u,output(p.text));
      const from=output(p.text).length;
      await p.type('(run-file "/usr/examples/svg-sprites.lisp")');
      assert.doesNotMatch(output(p.text).slice(from),/error:|break>|1>/u,output(p.text).slice(from));
      assert.equal(g.bitmaps.bytes,0);assert.equal(p.manager.display(0).mode,0);
      await p.type("(set-display-mode! 0 'tile)");
      await p.type('(guard (e (else \'busy-refused)) (run-file "/usr/examples/svg-sprites.lisp"))');assert.match(output(p.text),/busy-refused/u);
      await p.type("(set-display-mode! 0 'off)");
    } finally {p.stop();}
  });
  await check(`F6 ${label}: input interruption continue/abort and console screen/header suppression preserve ownership`,async()=>{
    const p=await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'tile)");
      const g=p.machine.host._graphics,layer=/** @type {TileDisplay} */(p.manager.display(0));
      const code=`(let ((image #f) (tiles #f) (d (display-layer 0)))
        (dynamic-wind (lambda () #f)
          (lambda () (set! image (make-image 2 2 color:red)) (set! tiles (make-tile-set image 1 1))
            (set-display-tile-set! d tiles) (set-tile-map! d '((1)))
            (with-console-input-mode 'raw (lambda () (console-read-event) (set-tile! d 0 0 2))))
          (lambda () (set-display-tile-set! d #f) (release-tile-set! tiles) (release-image! image))))`;
      await p.type(code,false);await until(p.machine,()=>p.text.consoleInput.pending!==null);
      const ids=[...g.tiles.entries.keys()];assert.equal(layer.cell(0,0),1);
      assert.equal(p.machine.interrupt(),true);await p.wait();
      if(compiled) {
        assert.deepEqual([...g.tiles.entries.keys()],ids);
        await p.type('continue',false);await until(p.machine,()=>p.text.consoleInput.mode==='raw'&&p.text.consoleInput.pending!==null);
        p.key('ArrowRight');await p.wait();
        await p.type(code,false);await until(p.machine,()=>p.text.consoleInput.pending!==null);
        assert.equal(p.machine.interrupt(),true);await p.wait();await p.type('abort');
      }
      assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
      let renders=0;layer.render=()=>{renders++;};
      await p.type('(with-console-screen (lambda () (with-console-input-mode \'raw console-read-event)))',false);
      await until(p.machine,()=>p.text.consoleInput.pending!==null);p.manager.render(makeContext(),pageOf(640,480));assert.equal(renders,0);
      p.key('ArrowRight');await p.wait();
      await p.type('(with-console-reserved-top 1 (lambda () (with-console-input-mode \'raw console-read-event)))',false);
      await until(p.machine,()=>p.text.consoleInput.pending!==null);p.manager.render(makeContext(),pageOf(640,480));assert.equal(renders,1);
      p.key('ArrowRight');await p.wait();
    } finally {p.stop();}
  });
}
// I10: chapter 12's Track I sections, typed into both evaluators: the
// pixel layer each leaves must be the same, byte for byte.
await check('I10: chapter 12\'s circles-to-thick-lines and rgba->image examples draw the same pixels in both evaluators', async () => {
  const chapter = readFileSync(join(ROOT, 'docs/manual/12-console-input-and-layers.md'), 'utf8');
  /** @param {string} heading @returns {string[]} the top-level forms of the section's first lisp block */
  const forms = (heading) => {
    const section = chapter.slice(chapter.indexOf(heading));
    const block = /** @type {string} */ (/```lisp\n([\s\S]*?)\n```/u.exec(section)?.[1]);
    const text = block.split('\n').map((line) => line.replace(/;.*$/u, '')).join(' ');
    /** @type {string[]} */ const out = [];
    let depth = 0, start = -1;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '(') { if (depth === 0) start = i; depth++; }
      else if (text[i] === ')' && --depth === 0) out.push(text.slice(start, i + 1).replace(/\s+/gu, ' '));
    }
    return out;
  };
  const typed = [...forms('### Circles, arcs, curves and thick lines'), ...forms('### Building an image from pixels')];
  assert.ok(typed.length >= 5, typed.join('\n'));
  /** @type {Buffer[]} */ const layers = [];
  for (const compiled of [false, true]) {
    const p = await prompt(compiled);
    try {
      await p.type("(set-display-mode! 0 'pixel)");
      for (const form of typed) await p.type(form);
      await p.type('(console-flush)');
      assert.doesNotMatch(output(p.text), /error:|break>|1>/u, output(p.text));
      const layer = /** @type {any} */ (p.manager.display(0));
      layers.push(Buffer.from(layer._data));
      await p.type("(set-display-mode! 0 'off)");
    } finally { p.stop(); }
  }
  const [reference, compiled] = /** @type {[Buffer, Buffer]} */ (layers);
  assert.ok(reference.some((byte) => byte !== 0), 'the examples drew something');
  assert.equal(reference.length, compiled.length);
  assert.ok(reference.equals(compiled), 'the reference and compiled layers differ');
});
await check('F6 CLI has CPU composition/set geometry but refuses tile layers without fake capability',()=>{
  const cpu=spawnSync(process.execPath,['bin/wdos.mjs','tools/fixtures/tile-cpu.lisp'],{cwd:ROOT,encoding:'utf8'});
  assert.equal(cpu.status,0,cpu.stderr);assert.equal(cpu.stdout,'(4 (2 2) (2 1))\n');
  const root=spawnSync(process.execPath,['bin/wdos.mjs','docs/examples/tile-map.lisp'],{cwd:ROOT,encoding:'utf8'});
  assert.equal(root.status,1);assert.match(root.stderr,/graphics/u);
});
await check('F6 compiled: recoverable native trap retains committed sets/maps but cancels unfinished private staging',async()=>{
  const p=await prompt(true);
  try {
    await p.type('(define i (make-image 1 1))');await p.type('(define s (make-tile-set i 1 1))');
    await p.type("(set-display-mode! 0 'tile)");await p.type('(define d (display-layer 0))');
    await p.type('(set-display-tile-set! d s)');await p.type('(set-tile-map! d \'((7)))');
    await p.type('(%runtime.%stack-mark 1073741823)');await p.type('(define (tile-deep n) (+ 1 (tile-deep n)))');
    await p.type('(begin (%graphics-text-call (%display-id d) 420 (vector-append (%display-i32 2) (%display-i32 2) (make-vector 4 0))) (tile-deep 0))');
    assert.match(output(p.text),/error: stack overflow/u);
    const g=p.machine.host._graphics;assert.equal(g.tiles.transaction,null);assert.equal(g.tiles.entries.size,1);
    assert.equal(/** @type {TileDisplay} */(p.manager.display(0)).cell(0,0),7);
    await p.type('(set-tile-map! d \'((8)))');await p.type('(set-display-tile-set! d #f)');
    await p.type('(release-tile-set! s)');await p.type('(release-image! i)');assert.equal(g.bitmaps.bytes,0);
  } finally {p.stop();}
});
await check('F6 raw limits: shared quotas, released attachments, foreign IDs, map growth/scroll overflow and conversion failure cleanup',()=>{
  const {manager,text}=stack(),g=new Graphics(manager,text);manager.setMode(0,4);
  const query=new Uint8Array(16);g.call(0,query);const id=new DataView(query.buffer).getUint32(4,true);
  const image=g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)});
  /** @type {number[]} */ const ids=[];
  for(let n=0;n<64;n++) {
    const b=new Uint8Array(16),v=new DataView(b.buffer);v.setUint32(0,image,true);v.setUint32(4,1,true);v.setUint32(8,1,true);
    g.tiles.prepare(1,400,b,null)();ids.push(v.getUint32(12,true));
  }
  assert.equal(g.bitmaps.bytes,4);assert.equal(g.bitmaps.references.get(image),64);
  const extra=new Uint8Array(16),ev=new DataView(extra.buffer);ev.setUint32(0,image,true);ev.setUint32(4,1,true);ev.setUint32(8,1,true);
  assert.throws(()=>g.tiles.prepare(1,400,extra,null));assert.equal(g.tiles.entries.size,64);
  const other=new Graphics(manager,text);assert.throws(()=>other.tiles.get(ids[0] ?? 0));
  const d=/** @type {TileDisplay} */(manager.display(0));
  const attach=new Uint8Array(4);new DataView(attach.buffer).setUint32(0,ids[0] ?? 0,true);
  g.tiles.prepare(id,403,attach,d)();g.tiles.prepare(ids[0] ?? 0,402,new Uint8Array(),null)();g.bitmaps.release(image);
  assert.equal(g.bitmaps.retained.size,1);assert.throws(()=>g.tiles.get(ids[0] ?? 0));
  d._cells=new Map(Array.from({length:16384},(_,n)=>[`${n%4096},${Math.floor(n/4096)}`,0]));
  const set=new Uint8Array(12),sv=new DataView(set.buffer);sv.setInt32(4,4,true);
  assert.throws(()=>g.tiles.prepare(id,413,set,d));assert.equal(d._cells.size,16384);
  d._cells=new Map([['2147483647,0',0]]);const scroll=new Uint8Array(4);new DataView(scroll.buffer).setInt32(0,1,true);
  assert.throws(()=>g.tiles.prepare(id,415,scroll,d));assert.equal(d.cell(2147483647,0),0);
  g.reset();assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
  const canvas={width:1,height:1,getContext(){throw new Error('injected upload');}};
  const failing=new TileDisplay({image:{width:1,height:1,data:new Uint8ClampedArray(4)},
    createCanvas:/** @type {any} */(()=>canvas)});
  assert.throws(()=>failing._drawableSurface());assert.equal(canvas.width,0);assert.equal(failing._surface,null);
});
await check('F6 compiled: live/stale/closure/last-result roots and forged session reader refuse before file effects; restore cleans graph',async()=>{
  const p=await prompt(true);
  try {
    await p.type('(save "/home/f6-pure.image")');
    await p.type('(define holder (let ((hidden (make-tile-set (make-image 1 1) 1 1))) (lambda () hidden)))');
    await p.type("'pure-result");
    await p.type('(guard (e (else \'tile-captured-root)) (save "/home/no.image"))');assert.match(output(p.text),/\ntile-captured-root\n/u);
    await p.type('(let ((hidden (holder))) (release-image! (tile-set-image hidden)) (release-tile-set! hidden))');
    await p.type('(set! holder #f)');
    await p.type('(define s (make-tile-set (make-image 1 1) 1 1))');
    for(const form of ['s','(list s)','(lambda () s)']) {
      await p.type(form);await p.type('(guard (e (else \'tile-root)) (save "/home/no.image"))');assert.match(output(p.text),/tile-root/u);
    }
    await p.type('(define saved %runtime.%tile-set-handle?)');await p.type('(set! %runtime.%tile-set-handle? (lambda (x) #f))');
    await p.type('(call-with-output-file "/home/f6-side" (lambda (p) (display "forged" p)))');
    await p.type('(save "/home/f6-forged.image")');assert.match(output(p.text),/saved \/home\/f6-forged.image/u);
    await p.type('(set! %runtime.%tile-set-handle? saved)');
    await p.type('(call-with-output-file "/home/f6-side" (lambda (p) (display "current" p)))');
    await p.type('(guard (e (else \'tile-reader)) (restore "/home/f6-forged.image"))');assert.match(output(p.text),/tile-reader/u);
    assert.equal(p.machine.host._graphics.tiles.entries.size,1);
    await p.type('(call-with-input-file "/home/f6-side" read-line)');assert.match(output(p.text),/"current"/u);
    await p.type('(release-tile-set! s)');await p.type('(guard (e (else \'tile-stale)) (save "/home/no.image"))');assert.match(output(p.text),/tile-stale/u);
    await p.type('(restore "/home/f6-pure.image")');assert.equal(p.machine.host._graphics.tiles.entries.size,0);
    assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
  } finally {p.stop();}
});
await check('F7 portable CPU: actual CP437 font pixels, backgrounds, clipping, no native canvas/caret/layer alpha',async()=>{
  const png=readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.png'));
  const pixels=await decodePng(png),independent=glyphDecodePng(png);
  assert.deepEqual(Buffer.from(pixels.data),independent.rgba);
  const atlas={...atlasFromDescriptor(JSON.parse(readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.json'),'utf8')),ATLAS.image),pixels};
  const loaded=await loadFontAtlas({
    fetch:async url=>new Response(String(url).endsWith('.json')?readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.json'),'utf8'):new Uint8Array(png)),
    decode:async()=>ATLAS.image,
  });
  assert.deepEqual(loaded.pixels?.data,pixels.data,'production loader preserves real portable font bytes');
  const d=new TextDisplay({atlas,createCanvas:()=>{throw new Error('no native capture');}});
  d.layout(pageOf(8,12));d.setCell(0,0,65);d.setCellColor(0,0,rgba(7,8,9,128),rgba(10,20,30,255));d.alpha=0;d.cursorVisible=true;
  const captured=prepareCapture(d,8,12)();
  const expected=new PixelDisplay({createCanvas:()=>null});expected.layout(pageOf(8,12));expected.clear(rgba(10,20,30));
  for(let y=0;y<12;y++)for(let x=0;x<8;x++){
    const alpha=pixels.data[((4*12+y)*128+8+x)*4+3]??0;
    if(alpha)expected.setPixel(x,y,rgba(7,8,9,Math.round(alpha*128/255)));
  }
  assert.deepEqual(captured.data,expected._data);
  assert.ok(captured.data.some((n,i)=>i%4===0&&n!==10),'real A ink');
  assert.throws(()=>prepareCapture(new TextDisplay(),8,12),/CPU atlas/u);
});
await check('F7 portable CPU: tile order, offsets, scaling and sprite inverse-transform rotation/tint/stable sort analytical pixels',()=>{
  const image={width:2,height:1,data:new Uint8ClampedArray([255,0,0,255,0,255,0,255])};
  const tile=new TileDisplay({image,tileSize:1,cellSize:2,createCanvas:()=>{throw new Error('no canvas');}});
  tile.layout(pageOf(4,2));tile.setCell(0,0,0);tile.setCell(1,0,1);
  const out=prepareCapture(tile,4,2)();
  assert.deepEqual([...out.data.slice(0,16)],[255,0,0,255,255,0,0,255,0,255,0,255,0,255,0,255]);
  tile.oddColOffset=.5;
  const shifted=prepareCapture(tile,4,2)();assert.deepEqual([...shifted.data.slice(8,12)],[0,0,0,0]);
  const display=new SpriteDisplay({createCanvas:()=>{throw new Error('no canvas');}});
  display.layout(pageOf(2,2));
  const sprite=new Sprite({image});sprite.x=1;sprite.y=1;sprite.rotation=90;display.add(sprite);
  const rotated=prepareCapture(display,2,2)();
  assert.deepEqual([...rotated.data.slice(4,8)],[255,0,0,255]);
  assert.deepEqual([...rotated.data.slice(12,16)],[0,255,0,255]);
  sprite.tint=rgba(1,2,3,0);assert.ok(prepareCapture(display,2,2)().data.every(n=>n===0));
  sprite.visible=false;assert.ok(prepareCapture(display,2,2)().data.every(n=>n===0));
});
await check('F7 raw Graphics: all modes, unlaidout/explicit layout, ownership IDs, quota, protected/foreign/duplicate install, release and reserve cleanup',()=>{
  const {manager,text}=stack(),g=new Graphics(manager,text);
  /** @param {number} id ID @param {number} op operation @param {number[]} words payload */
  const call=(id,op,words)=>{
    const b=new Uint8Array(8+words.length*4),v=new DataView(b.buffer);v.setUint32(0,id,true);v.setUint32(4,op,true);
    words.forEach((n,i)=>v.setUint32(8+i*4,n,true));const status=g.call(12,b);
    return {status,words:words.map((_,i)=>v.getUint32(8+i*4,true))};
  };
  assert.deepEqual(call(1,507,[0,0]).words,[0,1]);assert.equal(call(1,507,[3,0]).status,STATUS.invalid);
  for(let mode=0;mode<6;mode++){
    const made=call(1,500,[mode,0]);assert.equal(made.status,16);const id=made.words[1]??0;
    assert.ok(id>=0x10000000&&id<0x20000000);assert.deepEqual(call(id,501,[0,0]).words,[0,0]);
    assert.deepEqual(call(id,506,[0]).words,[1]);
    assert.throws(()=>g.displays.capture(id));
    if(mode===3)assert.equal(call(id,105,[0,0,0,0]).status,STATUS.invalid,'unlaidout point cannot infer backing');
    assert.equal(call(id,502,[8,12]).status,16);assert.equal(g.displays.get(id).display.index,-1);
    assert.deepEqual(call(id,506,[0]).words,[mode===2?2:0]);
    assert.equal(call(id,503,[3]).status,STATUS.invalid);
    assert.equal(call(id,503,[0]).status,12);assert.equal(call(id,503,[1]).status,STATUS.invalid);
    assert.equal(call(id,502,[2,2]).status,STATUS.invalid);
    assert.equal(call(id,504,[]).status,8);assert.equal(call(id,502,[2,2]).status,16);
    assert.equal(call(id,505,[]).status,8);assert.equal(call(id,501,[0,0]).status,STATUS.invalid);
  }
  const id=call(1,500,[3,0]).words[1]??0;
  assert.equal(call(id,502,[0,1]).status,STATUS.invalid);assert.equal(call(id,502,[4097,1]).status,STATUS.invalid);
  assert.throws(()=>new Graphics(manager,text).displays.get(id));
  assert.equal(call(id,503,[0]).status,12);manager.setMode(0,1);
  assert.equal(call(id,505,[]).status,8);assert.equal(g.displays.entries.size,1);
  manager.install(0,manager.create(3));g.displays.collect();assert.equal(g.displays.entries.size,0);
  for(let i=0;i<16;i++)assert.equal(call(1,500,[0,0]).status,16);
  assert.equal(call(1,500,[0,0]).status,STATUS.invalid);g.reset();assert.equal(g.displays.entries.size,0);
});
await check('F7 raw: explicit CPU operations without page/canvas, no fake page geometry and bounded raster overlap refusal',()=>{
  const manager=new DisplayManager();manager.registerType(3,options=>new PixelDisplay({...options,createCanvas:()=>null}));
  const g=new Graphics(manager);
  const bytes=new Uint8Array(8);new DataView(bytes.buffer).setUint32(0,3,true);g.displays.prepare(1,500,bytes)();
  const id=new DataView(bytes.buffer).getUint32(4,true),e=g.displays.get(id);
  g.displays.layout(e,pageOf(2,2));assert.equal(manager._page,null);
  assert.deepEqual(g.displays.capture(id)().data,new Uint8ClampedArray(16));
  const sprites=new SpriteDisplay(),image={width:1,height:1,data:new Uint8ClampedArray([1,2,3,255])};
  for(let n=0;n<64;n++){const sprite=new Sprite({image});sprite.x=512;sprite.y=512;sprite.scale=1024;sprites.add(sprite);}
  assert.throws(()=>prepareCapture(sprites,1024,1024),/visit quota/u);
  g.reset();
});
await check('F7 CLI retains honest no-renderer refusal instead of fake page/input capability',()=>{
  const result=spawnSync(process.execPath,['bin/wdos.mjs','docs/examples/offscreen-reuse.lisp'],{cwd:ROOT,encoding:'utf8',timeout:30000});
  assert.equal(result.status,1);assert.match(result.stderr,/graphics|display/u);assert.doesNotMatch(result.stdout,/wdos|restarts|>\s/u);
});
await check('F7 raw native install: layout failure preserves slot/reserve/generation and committed owned backing',()=>{
  const {manager,text}=stack(),g=new Graphics(manager,text);
  const b=new Uint8Array(8);new DataView(b.buffer).setUint32(0,3,true);
  g.displays.prepare(1,500,b)();const id=new DataView(b.buffer).getUint32(4,true),entry=g.displays.get(id);
  g.displays.layout(entry,pageOf(2,2));const d=/** @type {PixelDisplay} */(entry.display);
  d.setPixel(0,0,rgba(7,8,9));const old=manager.display(0),generation=manager.generation(0),reserve=manager._slots[0]?.reserve;
  const canvas={width:2,height:2,getContext(){return {putImageData(){},createImageData(w=2,h=2){return {width:w,height:h,data:new Uint8ClampedArray(w*h*4)};}};}};
  d._createCanvas=/** @type {any} */(()=>canvas);assert.ok(d._surfaceFor());
  const original=entry.layout;
  entry.layout=page=>{original(page);throw new Error('injected layout failure');};
  const install=new Uint8Array(4);
  assert.throws(()=>g.displays.prepare(id,503,install)());
  assert.equal(manager.display(0),old);assert.equal(manager.generation(0),generation);assert.equal(manager._slots[0]?.reserve,reserve);
  assert.equal(d.index,-1);assert.deepEqual(d.pixel(0,0),rgba(7,8,9));assert.equal(d.width,2);
  assert.equal(canvas.width,0);assert.equal(d._surface,null,'discarded presentation cache must not be resurrected');
  entry.layout=original;g.reset();
});
await check('F7 native conversion failure: pixel/text provisional backing is zeroed and owned text has no input owner',()=>{
  const canvas={width:8,height:12,getContext(){throw new Error('injected context failure');}};
  const pixel=new PixelDisplay({createCanvas:/** @type {any} */(()=>canvas)});pixel.layout(pageOf(8,12));
  assert.throws(()=>pixel._surfaceFor());assert.equal(canvas.width,0);assert.equal(pixel._surface,null);
  const text=new TextDisplay({atlas:ATLAS,dataOnly:true,createCanvas:/** @type {any} */(()=>canvas)});
  assert.equal(text._consoleInput,null);assert.throws(()=>text.consoleInput,/no input owner/u);
  assert.throws(()=>text._tintedAtlas(rgba(7,8,9)));assert.equal(canvas.width,0);assert.equal(text._tinted.size,0);
});
await check('F7 replacement: displaced borrowed sprite/tile reserves drop ghost dependencies; live owned offscreen models remain retained',()=>{
  const {manager,text}=stack(),g=new Graphics(manager,text);
  /** @param {number[]} words payload */
  const bytes=words=>{const b=new Uint8Array(words.length*4),v=new DataView(b.buffer);words.forEach((n,i)=>v.setUint32(i*4,n,true));return b;};
  /** @param {number} mode mode */
  const make=mode=>{const b=bytes([mode,0]);g.displays.prepare(1,500,b)();return new DataView(b.buffer).getUint32(4,true);};
  manager.setMode(0,5);const oldSprites=/** @type {SpriteDisplay} */(manager.display(0));
  let image=g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray([1,2,3,255])});
  const spriteBytes=bytes([image,0]);g.sprites.prepare(1,300,spriteBytes)();
  const sprite=new DataView(spriteBytes.buffer).getUint32(4,true);
  g.sprites.prepare(1,312,bytes([sprite]),oldSprites)();g.sprites.prepare(sprite,316,new Uint8Array())();g.bitmaps.release(image);
  assert.equal(g.bitmaps.bytes,4);const ownedSprites=make(5);g.displays.prepare(ownedSprites,503,bytes([0]))();
  assert.equal(g.sprites.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(oldSprites._sprites.length,0);
  manager.setMode(0,4);const oldTiles=/** @type {TileDisplay} */(manager.display(0));
  image=g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)});
  const tileBytes=bytes([image,1,1,0]);g.tiles.prepare(1,400,tileBytes,null)();
  const tiles=new DataView(tileBytes.buffer).getUint32(12,true);
  g.tiles.prepare(1,403,bytes([tiles]),oldTiles)();g.tiles.prepare(tiles,402,new Uint8Array(),null)();g.bitmaps.release(image);
  g.tiles.prepare(1,420,bytes([2,2,0]),oldTiles)();assert.ok(g.tiles.transaction);
  const ownedTiles=make(4);g.displays.prepare(ownedTiles,503,bytes([0]))();
  assert.equal(g.tiles.entries.size,0);assert.equal(g.tiles.attachments.has(oldTiles),false);assert.equal(g.bitmaps.bytes,0);assert.equal(g.tiles.transaction,null);
  const ownedMap=/** @type {TileDisplay} */(g.displays.get(ownedTiles).display);
  g.tiles.prepare(1,420,bytes([2,2,0]),ownedMap)();
  g.displays.prepare(ownedTiles,505,new Uint8Array())();assert.equal(g.tiles.transaction,null);
  const foreign=new Graphics(manager,text),foreignBytes=bytes([4,0]);
  foreign.displays.prepare(1,500,foreignBytes)();const foreignId=new DataView(foreignBytes.buffer).getUint32(4,true);
  const before=manager.display(0),generation=manager.generation(0);
  assert.throws(()=>foreign.displays.prepare(foreignId,503,bytes([0])),/foreign/u);
  assert.equal(manager.display(0),before);assert.equal(manager.generation(0),generation);foreign.displays.reset();
  g.displays.prepare(ownedSprites,504,new Uint8Array())();
  g.displays.prepare(ownedSprites,503,bytes([0]))();
  const live=/** @type {SpriteDisplay} */(g.displays.get(ownedSprites).display);
  image=g.bitmaps.add({width:1,height:1,data:new Uint8ClampedArray(4)});
  const liveBytes=bytes([image,0]);g.sprites.prepare(1,300,liveBytes)();const liveId=new DataView(liveBytes.buffer).getUint32(4,true);
  g.sprites.prepare(1,312,bytes([liveId]),live)();
  const replacement=make(5);g.displays.prepare(replacement,503,bytes([0]))();
  assert.equal(g.displays.get(ownedSprites).display,live);assert.equal(live._sprites.length,1);
  g.displays.prepare(ownedSprites,505,new Uint8Array())();
  assert.equal(g.sprites.get(liveId).sprite._display,null);
  g.sprites.prepare(liveId,316,new Uint8Array())();g.bitmaps.release(image);assert.equal(g.bitmaps.bytes,0);g.reset();
});
for(const compiled of [false,true]){
  const label=compiled?'compiled':'reference';
  await check(`F7 ${label}: all-mode construction, owned destination batching, source snapshots draw/sprite/tiles, independent edits, install/uninstall and cleanup`,async()=>{
    const p=await prompt(compiled);
    try{
      await p.type("(every (lambda (m) (let ((d (make-display m))) (let ((ok (and (owned-display? d) (display? d) (equal? (display-pixel-size d) '(0 0))))) (release-display! d) ok))) '(off solid-color text pixel tile sprite))");
      assert.match(output(p.text),/\n#t\n/u);
      await p.type("(define src (make-display 'pixel))");await p.type("(resize-display! src 8 8)");
      const start=p.posts.length;
      await p.type("(do ((n 0 (+ n 1))) ((= n 100)) (set-pixel! src (modulo n 8) 0 color:red))");
      if(compiled){const posts=p.posts.slice(start).filter(m=>m.type==='graphics-text-batch');assert.equal(posts.length,1);assert.equal(posts[0].bytes.length,2800);}
      await p.type("(define s (make-sprite src))");await p.type("(define ts (make-tile-set src 4 4))");
      await p.type("(define dst (make-display 'pixel))");await p.type("(resize-display! dst 8 8)");
      await p.type("(draw-image dst src 0 0 8 8 0 0 8 8)");await p.type("(clear! src color:blue)");
      await p.type("(color=? (pixel dst 0 0) color:red)");assert.match(output(p.text),/\n#t\n/u);
      const g=p.machine.host._graphics;
      assert.equal(g.bitmaps.entries.size,0);assert.equal(g.bitmaps.retained.size,2);
      for(const image of g.bitmaps.retained.values())assert.deepEqual([...image.data.slice(0,4)],[170,0,0,255]);
      await p.type("(set-pixel! dst 1 0 color:blue)");
      await p.type("(draw-image dst dst 1 0 2 1 0 0 2 1)");
      const native=/** @type {PixelDisplay} */([...g.displays.entries.values()].find(e=>e.display!==g.displays.entries.values().next().value?.display)?.display);
      assert.ok(native);assert.deepEqual(native.pixel(2,0),rgba(0,0,170),'self-source is isolated, not raster feedback');
      await p.type("(install-display! dst 0)");await p.type("(set-display-mode! 0 'solid-color)");
      await p.type("(display-pixel-size dst)");assert.match(output(p.text),/\(640 480\)/u);
      await p.type("(uninstall-display! dst)");await p.type("(resize-display! dst 4 4)");
      await p.type("(release-sprite! s)");await p.type("(release-tile-set! ts)");
      await p.type("(release-display! dst)");await p.type("(release-display! src)");
      assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
    }finally{p.stop();}
  });
  await check(`F7 ${label}: actual CPU font, portable text/tile/sprite captures, finite examples, PNG and pending frame replay`,async()=>{
    const p=await prompt(compiled);
    try{
      const pixels=await decodePng(readFileSync(join(ROOT,'assets/fonts/cp437-8x12.atlas.png')));
      const atlas={...ATLAS,pixels};
      p.manager.registerType(2,options=>new TextDisplay({...options,atlas,createCanvas:()=>null}));
      for(const name of ['offscreen-reuse','offscreen-capture'])seedRoot(p.vfs,[[`/usr/examples/${name}.lisp`,readFileSync(join(ROOT,`docs/examples/${name}.lisp`),'utf8')]]);
      await p.type('(load "/usr/examples/offscreen-capture.lisp")');await p.type('(demo-offscreen-capture)');assert.match(output(p.text),/\(16 8 24\)/u);
      assert.equal(p.machine.host._graphics.displays.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      await p.type('(run-file "/usr/examples/offscreen-reuse.lisp")');
      assert.doesNotMatch(output(p.text),/error:/u);assert.equal(p.machine.host._graphics.displays.entries.size,0);
      await p.type("(let ((d (make-display 'solid-color))) (resize-display! d 2 2) (set-display-color! d color:red) (save-image d \"/tmp/f7.png\") (wait-frame) (release-display! d) 'captured)");
      assert.match(output(p.text),/\ncaptured\n/u);
      const bytes=await pngBytes(p.vfs,'/tmp/f7.png');assert.deepEqual([...(await decodePng(bytes)).data.slice(0,4)],[170,0,0,255]);
      assert.equal(p.machine.host._graphics.displays.entries.size,0);assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
    }finally{p.stop();}
  });
  await check(`F7 ${label}: poisoned batch suffix, malformed IDs, wrong source, missing font, stale aliases and first refusal preserve last result`,async()=>{
    const p=await prompt(compiled);
    try{
      await p.type("'sentinel");await p.type("(define d (make-display 'pixel))");await p.type("(resize-display! d 2 2)");
      await p.type("(guard (e (else 'batch-refused)) (begin (set-pixel! d 0 0 color:red) (set-display-colors! d color:red color:blue) (console-flush)))");
      assert.match(output(p.text),/\nbatch-refused\n/u);
      await p.type("(color=? (pixel d 0 0) color:transparent)");assert.match(output(p.text),/\n#t\n/u);
      await p.type("(guard (e (else 'bad-id)) (pixel (%make-owned-display 4294967297) 0 0))");assert.match(output(p.text),/\nbad-id\n/u);
      await p.type("(set-display-mode! 1 'text)");
      await p.type("(guard (e (else 'bad-target)) (draw-image (display-layer 1) d 0 0))");assert.match(output(p.text),/\nbad-target\n/u);
      assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      await p.type("(let ((t (make-display 'text))) (resize-display! t 8 12) (guard (e (else 'no-font)) (image-region t 0 0 8 12)) (release-display! t))");
      assert.equal(p.machine.host._graphics.bitmaps.bytes,0);
      await p.type("(let ((t (make-display 'text))) (resize-display! t 8 12) (guard (e (else (display (condition-report e)) (newline))) (image-region t 0 0 8 12)) (release-display! t))");
      assert.match(output(p.text),/CPU CP437 atlas unavailable/u);
      await p.type("(set-display-mode! 0 'pixel)");await p.type("(set-pixel! (display-layer 0) 0 0 color:yellow)");
      await p.type("(set-display-mode! 0 'off)");
      seedRoot(p.vfs,[['/usr/examples/offscreen-reuse.lisp',readFileSync(join(ROOT,'docs/examples/offscreen-reuse.lisp'),'utf8')]]);
      await p.type("(guard (e (else 'hidden-reserve)) (run-file \"/usr/examples/offscreen-reuse.lisp\"))");assert.match(output(p.text),/\nhidden-reserve\n/u);
      assert.deepEqual(/** @type {PixelDisplay} */(p.manager._slots[0]?.reserve.get(3)).pixel(0,0),palette.yellow);
      await p.type("(release-display! d)");await p.type("(guard (e (else 'stale)) (pixel d 0 0))");assert.match(output(p.text),/\nstale\n/u);
    }finally{p.stop();}
  });
  await check(`F7 ${label}: accepted allocation/capture once across input replay, interruption/continue/abort and owned cleanup`,async()=>{
    const p=await prompt(compiled);
    try{
      const code=`(let ((d #f) (image #f))
        (dynamic-wind (lambda () #f)
          (lambda () (set! d (make-display 'pixel)) (resize-display! d 2 2)
            (set-pixel! d 0 0 color:red) (set! image (image-region d 0 0 2 2))
            (install-display! d 0)
            (with-input-events '(key) (lambda ()
              (let loop () (let ((event (input-read-event)))
                (if (eq? (input-event-kind event) 'recovery) (loop) event)))))
            (color=? (image-pixel image 0 0) color:red))
          (lambda () (when d (uninstall-display! d) (release-display! d))
            (when image (release-image! image)))))`;
      const g=p.machine.host._graphics;
      await p.type(code,false);await until(p.machine,()=>p.text.consoleInput.pending!==null);
      const displays=[...g.displays.entries.keys()],images=[...g.bitmaps.entries.keys()];
      assert.equal(displays.length,1);assert.equal(images.length,1);
      assert.equal(p.machine.interrupt(),true);await p.wait();
      if(compiled){
        assert.deepEqual([...g.displays.entries.keys()],displays);assert.deepEqual([...g.bitmaps.entries.keys()],images);
        await p.type('continue',false);await until(p.machine,()=>p.text.consoleInput.mode==='raw'&&p.text.consoleInput.pending!==null);
        assert.deepEqual([...g.displays.entries.keys()],displays);assert.deepEqual([...g.bitmaps.entries.keys()],images);
        p.key('ArrowRight');await p.wait();
        await p.type(code,false);await until(p.machine,()=>p.text.consoleInput.pending!==null);
        assert.equal(p.machine.interrupt(),true);await p.wait();await p.type('abort');
      }
      assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);assert.equal(p.text.consoleInput.selection,0);
    }finally{p.stop();}
  });
  await check(`F7 ${label}: temporary-source release refusal cleans a newly accepted sprite/set before ownership transfer`,async()=>{
    const p=await prompt(compiled);
    try{
      await p.type("(define d (make-display 'pixel))");await p.type("(resize-display! d 2 2)");
      const g=p.machine.host._graphics,call=g.call.bind(g);let refuse=false;
      g.call=(request,packet)=>{
        if(refuse&&request===12&&packet.length>=8&&new DataView(packet.buffer,packet.byteOffset,packet.length).getUint32(4,true)===205){
          refuse=false;return STATUS.invalid;
        }
        return call(request,packet);
      };
      for(const form of ['(make-sprite d)','(make-tile-set d 1 1)']){
        refuse=true;await p.type(`(guard (e (else 'cleanup-refused)) ${form})`);
        assert.match(output(p.text),/\ncleanup-refused\n/u);
        assert.equal(g.sprites.entries.size,0);assert.equal(g.tiles.entries.size,0);assert.equal(g.bitmaps.bytes,0);
        assert.equal(g.displays.entries.size,1,'source ownership survives consumer cleanup refusal');
      }
      await p.type('(release-display! d)');
    }finally{p.stop();}
  });
}
await check('F7 compiled: recoverable native trap preserves committed owned display and CPU capture authority',async()=>{
  const p=await prompt(true);
  try{
    await p.type("(define d (make-display 'pixel))");await p.type("(resize-display! d 2 2)");await p.type("(set-pixel! d 0 0 color:red)");
    const g=p.machine.host._graphics,ids=[...g.displays.entries.keys()];
    await p.type('(%runtime.%stack-mark 1073741823)');await p.type('(define (f7-deep n) (+ 1 (f7-deep n)))');
    await p.type('(f7-deep 0)');assert.match(output(p.text),/error: stack overflow/u);
    assert.deepEqual([...g.displays.entries.keys()],ids);
    await p.type("(color=? (image-pixel d 0 0) color:red)");assert.match(output(p.text),/\n#t\n/u);
    await p.type('(release-display! d)');assert.equal(g.displays.entries.size,0);assert.equal(g.bitmaps.bytes,0);
  }finally{p.stop();}
});
await check('F7 compiled: owned live/stale/closure roots refuse session writer, successful restore clears owned backing',async()=>{
  const p=await prompt(true);
  try{
    await p.type('(save "/home/f7-pure.image")');
    await p.type("(define d (make-display 'pixel))");await p.type("(resize-display! d 2 2)");
    for(const form of ['d','(list d)','(lambda () d)']){
      await p.type(form);await p.type('(guard (e (else \'owned-root)) (save "/home/no.image"))');assert.match(output(p.text),/\nowned-root\n/u);
    }
    await p.type('(define saved-graphics %runtime.%graphics-handle?)');
    await p.type('(set! %runtime.%graphics-handle? (lambda (x) #f))');
    await p.type('(call-with-output-file "/home/f7-side" (lambda (p) (display "forged" p)))');
    await p.type('(save "/home/f7-forged.image")');
    await p.type('(set! %runtime.%graphics-handle? saved-graphics)');
    await p.type('(call-with-output-file "/home/f7-side" (lambda (p) (display "current" p)))');
    await p.type('(guard (e (else \'owned-reader)) (restore "/home/f7-forged.image"))');assert.match(output(p.text),/\nowned-reader\n/u);
    await p.type('(call-with-input-file "/home/f7-side" read-line)');assert.match(output(p.text),/"current"/u);
    await p.type('(release-display! d)');await p.type('(guard (e (else \'owned-stale)) (save "/home/no.image"))');assert.match(output(p.text),/\nowned-stale\n/u);
    await p.type('(restore "/home/f7-pure.image")');assert.equal(p.machine.host._graphics.displays.entries.size,0);
  }finally{p.stop();}
});
report();
