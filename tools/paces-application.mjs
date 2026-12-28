/** Standalone packaging/actual compiled host checks. No sibling checkout required. */
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { packageApplication } from './package-app.mjs';
import { appPath, decodeAppBundle, appScript } from '../src/app/bundle.js';
import { ConsoleAliasProvider } from '../src/fs/providers/console-alias.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { createApplication } from '../src/app/machine.js';
import { createBootLog, BOOT_LIMITS, applicationPresented } from '../src/app/boot-log.js';
import { COG_LIBRARY } from '../src/cog/kernel.js';
import { COG_IMAGES, imagePath } from '../src/cog/images.js';
import { DisplayManager } from '../src/display/manager.js';
import { TextDisplay } from '../src/display/text.js';
import { SolidColorDisplay } from '../src/display/solid-color.js';
import { PixelDisplay } from '../src/display/pixel.js';
import { SpriteDisplay } from '../src/display/sprite.js';
import { TileDisplay } from '../src/display/tile.js';
import { ATLAS, check, group, report, pageOf, makeKeyboard } from './paces-fixtures.mjs';
import { spawnNodeWorker } from './repl-worker-node.mjs';
import { CHECKER_PNG } from './images-fixtures.mjs';

const temporary = await mkdtemp(join(tmpdir(), 'paces-application-'));
const source = join(temporary, 'source'), manifest = join(temporary, 'manifest.json');
const program = `(require "helper.lisp")
(write (list helper-main? (main-module?)
  (char->integer (string-ref (call-with-input-file "data.txt" read-line) 0)))) (newline)
(display "APP-READY: ")
(write (read-line)) (newline)
(write (command-line)) (newline)
(write (char->integer (string-ref (list-ref (command-line) 2) 0))) (newline)
(write (guard (e (else 'read-only))
  (call-with-output-file "/app/app/data.txt" (lambda (p) (display "NO" p))))) (newline)`;
await mkdir(join(source, 'app'), { recursive: true });
await mkdir(join(source, 'home'));
await writeFile(join(source, 'app/init.lisp'), program);
await writeFile(join(source, 'app/helper.lisp'), '(define helper-main? (main-module?))');
await writeFile(join(source, 'app/data.txt'), 'λ\n');
await writeFile(join(source, 'home/init.lisp'), '(error "PERSONAL INIT MUST NOT RUN")');
await writeFile(join(source, 'secret.txt'), 'DO NOT PACKAGE ME');
const spec = { format: 1, name: 'Test <app>', version: '1', entry: 'app',
  args: ['") (error "INJECTION")', 'λ'],
  files: ['app/init.lisp','app/helper.lisp','app/data.txt','home/init.lisp'] };
await writeFile(manifest, JSON.stringify(spec));
const out = join(temporary, 'site');
/** @type {any} */
let encoded;

/** @param {string} path @param {string} code */
function data(path, code) {
  const bytes = Buffer.from(code);
  return { path, size: bytes.length, base64: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex') };
}
/** @param {import('../src/app/bundle.js').DecodedApp} bundle */
function host(bundle) {
  const keyboard = makeKeyboard(), manager = new DisplayManager(), page = pageOf(640, 360);
  manager.registerType(1, options => new SolidColorDisplay(options));
  manager.registerType(2, options => new TextDisplay({ ...options, atlas: ATLAS, window: keyboard.window }));
  manager.registerType(3, options => new PixelDisplay(options));
  manager.registerType(5, options => new SpriteDisplay(options));
  manager.registerType(4, options => new TileDisplay(options));
  manager.reset({3:2,7:1}); manager.layout(page);
  const text = /** @type {TextDisplay} */ (manager.display(3));
  /** @type {string[]} */ const states = [];
  /** @type {string[]} */ const faults = [];
  /** @type {any[]} */ const posts = [];
  const application = createApplication({ app: bundle, text, page,
    runtime: new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-runtime.wasm', import.meta.url))),
    compiler: new Uint8Array(readFileSync(new URL('../assets/wasm/wdos-compiler.wasm', import.meta.url))),
    library: [...COG_LIBRARY.map(path => /** @type {const} */ (['/'+path,readFileSync(new URL('../'+path,import.meta.url),'utf8')])),
      ...COG_IMAGES.map(path => /** @type {const} */ ([imagePath(path),readFileSync(new URL('../'+path,import.meta.url),'utf8')]))],
    onFault: message => faults.push(message),
    spawn: () => {
      const port = spawnNodeWorker();
      return { post: message => port.post(message), terminate: () => port.terminate(),
        listen: handler => port.listen(message => {
          posts.push(message);
          if (message.type === 'repl-state') states.push(message.state);
          handler(message);
        }) };
    } });
  const rows = () => {
    let output = '';
    for(let y=0;y<text.rows;y++) {
      let row='';for(let x=0;x<text.cols;x++)row+=text.cell(x,y);
      output+=row.trimEnd()+'\n';
    }
    return output;
  };
  return { application, keyboard, manager, posts, text, states, faults, rows };
}
/** @param {ReturnType<typeof host>} p @param {()=>boolean} ready */
async function until(p, ready) {
  const deadline = Date.now()+30000;
  while(!ready()) {
    if(Date.now()>deadline) throw new Error('Application check timed out: '+p.rows());
    if(p.application.machine.status==='running') p.application.tick();
    await new Promise(resolve=>setTimeout(resolve,4));
  }
}

group('standalone applications');
try {
  await check('allowlisted bundle builds without personal source, REPL page or host-path metadata',async()=>{
    const result=await packageApplication({source,manifest,out});
    assert.equal(result.files,4);
    encoded=JSON.parse(await readFile(join(out,'application.json'),'utf8'));
    assert.equal(encoded.files.length,4);
    assert.doesNotMatch(JSON.stringify(encoded),/DO NOT PACKAGE ME|paces-application-/u);
    const index=await readFile(join(out,'index.html'),'utf8');
    assert.match(index,/Test &lt;app&gt;/u);
    assert.match(index,/id="boot-lines" role="log" aria-live="polite"/u);
    assert.match(index,/Loading application host/u);
    assert.match(await readFile(join(out,'app.css'),'utf8'),/prefers-reduced-motion/u);
    assert.match(await readFile(join(out,'sw.js'),'utf8'),/src\/app\/boot-log\.js/u);
    assert.doesNotMatch(index,/session-save|disk-choose|public\/app\.js/u);
    assert.match(await readFile(join(out,'sw.js'),'utf8'),/Cross-Origin-Opener-Policy/u);
    const notices = await readFile(join(out,'notices.html'),'utf8');
    assert.match(notices, /MIT License/u);
    assert.match(notices, /Permission is hereby granted, free of charge/u);
    assert.match(notices, /THE SOFTWARE IS PROVIDED/u);
  });
  await check('boot log bounds safe text, scrolls, retains failures and stops after readiness',()=>{
    class Element {
      id=''; textContent=''; hidden=false; className=''; style={cssText:''};
      /** @type {Element[]} */ children=[];
      /** @type {Element|null} */ parent=null;
      scrollTop=0;
      get scrollHeight(){return this.children.length;}
      get firstElementChild(){return this.children[0];}
      setAttribute(){}
      /** @param {Element[]} children */
      append(...children){for(const child of children){child.parent=this;this.children.push(child);}}
      replaceChildren(){this.children=[];}
      remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);}
    }
    const body=new Element();
    /** @param {Element} node @param {string} id @returns {Element|null} */
    const find=(node,id)=>node.id===id?node:node.children.map(child=>find(child,id)).find(Boolean)??null;
    const doc=/** @type {Document} */ (/** @type {unknown} */ ({
      body,createElement:()=>new Element(),getElementById:/** @param {string} id */ id=>find(body,id),
    }));
    const log=createBootLog(doc);
    for(let i=0;i<BOOT_LIMITS.lines+8;i++)log.log(`resource ${i}`,'ok');
    log.log('<img src=x onerror=bad>\n'+'x'.repeat(400));
    assert.equal(log.snapshot().length,BOOT_LIMITS.lines);
    assert.equal(log.snapshot().at(-1)?.text.length,BOOT_LIMITS.characters);
    assert.doesNotMatch(log.snapshot().at(-1)?.text??'',/\n/u);
    assert.match(find(body,'boot-lines')?.children.at(-1)?.textContent??'',/<img/u);
    assert.equal(find(body,'boot-lines')?.scrollTop,BOOT_LIMITS.lines);
    log.activity('Initializing app data…');
    log.finish();log.log('late reply');log.activity('late activity');
    assert.equal(find(body,'boot')?.hidden,true);
    assert.equal(find(body,'boot-current')?.textContent,'Initializing app data…');
    assert.doesNotMatch(JSON.stringify(log.snapshot()),/late reply/u);
    const failed=createBootLog(doc);failed.fail('Decoder refused');failed.log('late reply');
    assert.equal(find(body,'boot')?.hidden,false);
    assert.equal(failed.snapshot().at(-1)?.state,'fail');
    failed.dispose();failed.log('disposed');
    assert.equal(failed.snapshot().length,1);
  });
  await check('boot readiness ignores the backdrop and empty screen leases, accepts input and program presentation',()=>{
    const p=host({name:'Readiness',version:'1',entry:'app',args:[],script:new TextEncoder().encode('(wait-frame)'),files:[['app/init.lisp',new TextEncoder().encode('(wait-frame)')]]});
    const screen=/** @type {import('../src/display/index.js').DisplaySystem} */ (/** @type {unknown} */ ({
      text:p.text,manager:p.manager,display:/** @param {number} index */ index=>p.manager.display(index),
    }));
    try {
      assert.equal(applicationPresented(screen),false,`initial: row=${p.text.row} col=${p.text.column} input=${p.text.consoleInput.selection} modes=${Array.from({length:7},(_,i)=>p.manager.display(i).mode)}`);
      const receipt=p.text.saveConsoleScreen();
      assert.equal(applicationPresented(screen),false,'empty screen scope');
      p.text.restoreConsoleScreen(receipt);
      p.text.print('Hello');assert.equal(applicationPresented(screen),true);
      p.text.clear();
      p.manager.setMode(0,3);assert.equal(applicationPresented(screen),true);
    } finally {p.application.dispose();}
  });
  await check('existing output and source files are never overwritten or deleted',async()=>{
    await writeFile(join(out,'keep.txt'),'keep');
    await assert.rejects(packageApplication({source,manifest,out}),/EEXIST/u);
    assert.equal(await readFile(join(out,'keep.txt'),'utf8'),'keep');
    assert.equal(await readFile(join(source,'app/init.lisp'),'utf8'),program);
  });
  await check('source traversal, hidden paths, collisions, duplicate files and missing entries refuse',async()=>{
    for(const path of ['../secret.txt','/secret.txt','.env','app//init.lisp','app/./x','x\\y','a:b','x\0y'])
      assert.throws(()=>appPath(path));
    assert.throws(()=>appPath('a'.repeat(241)));
    for(const change of [{files:['app/init.lisp','app/init.lisp']},{entry:'missing'},{files:['secret.txt']}]) {
      await writeFile(manifest,JSON.stringify({...spec,...change}));
      await assert.rejects(packageApplication({source,manifest,out:join(temporary,'bad')}));
    }
    await writeFile(manifest,JSON.stringify(spec));
  });
  await check('symlink sources and entry argument overflow refuse before output creation',async()=>{
    await symlink(join(source,'secret.txt'),join(source,'app/link.txt'));
    await writeFile(manifest,JSON.stringify({...spec,files:[...spec.files,'app/link.txt']}));
    await assert.rejects(packageApplication({source,manifest,out:join(temporary,'linked')}),/Symlink/u);
    await writeFile(manifest,JSON.stringify({...spec,args:['a'.repeat(65536)]}));
    await assert.rejects(packageApplication({source,manifest,out:join(temporary,'oversized')}),/64 KiB/u);
    await writeFile(manifest,JSON.stringify(spec));
  });
  await check('bundle size/hash/base64/entry validation precedes VM creation',async()=>{
    assert.equal((await decodeAppBundle(encoded)).files.length,4);
    for(const file of [{...encoded.files[0],sha256:'0'.repeat(64)},
      {...encoded.files[0],size:0},{...encoded.files[0],base64:'!'}]) {
      await assert.rejects(decodeAppBundle({...encoded,files:[file]}));
    }
    await assert.rejects(decodeAppBundle({...encoded,files:[...encoded.files,encoded.files[0]]}));
    await assert.rejects(decodeAppBundle({...encoded,entry:'missing'}));
    assert.throws(()=>appScript('app',['a'.repeat(65536)]));
  });
  await check('stdio aliases retain trusted per-Host console identity and fixed direction',()=>{
    const alias=new ConsoleAliasProvider(OPEN.write,{sink:bytes=>bytes.length});
    assert.equal(alias.open('/',OPEN.read),STATUS.invalid);
    assert.equal(alias.open('/',OPEN.write|OPEN.create),STATUS.invalid);
    const fd=alias.open('/',OPEN.write);
    assert.equal(alias.deviceIdentity(fd),'terminal');
    assert.equal(alias.write(fd,new Uint8Array([65])),1);
    const bound=alias.forConsole(()=>{},null,null,bytes=>bytes.length);
    assert.notEqual(bound,alias);assert.equal(bound.open('/other',OPEN.write),STATUS.notFound);
  });
  await check('cold-shell retry is bounded even when COOP discards history state',async()=>{
    const code=await readFile(new URL('../src/app/page.js',import.meta.url),'utf8');
    const begin=code.indexOf('async function isolated('),end=code.indexOf('export async function startApplicationPage');
    assert.ok(begin>=0&&end>begin);
    let runnable=false;
    const location={href:'https://example.test/eliza/',replace(/** @type {string} */ url){this.href=url;}};
    const history={state:null,replaceState(/** @type {unknown} */ _state,/** @type {string} */ _title,/** @type {string} */ url){location.href=url;}};
    const navigator={serviceWorker:{controller:null,register:()=>Promise.resolve({active:{state:'activated'}})}};
    const isolate=new Function('isSecureContext','canRunInWorker','navigator','location','history','bounded','base',
      `${code.slice(begin,end)}\nreturn isolated;`)(true,()=>runnable,navigator,location,history,
        (/** @type {Promise<unknown>} */ promise)=>promise,new URL('https://example.test/eliza/'));
    assert.equal(await isolate(),false);
    assert.match(location.href,/wdos-app-isolation-reload=1/u);
    await assert.rejects(isolate(),/Worker isolation is unavailable/u);
    runnable=true;assert.equal(await isolate(),true);
    assert.equal(location.href,'https://example.test/eliza/');
    assert.doesNotMatch(code,/localStorage|indexedDB|sessionStorage|createSessionSave|openHome/u);
  });
  await check('cold shell waits for its own worker activation, not global ready or document claim',async()=>{
    const code=await readFile(new URL('../src/app/page.js',import.meta.url),'utf8');
    const begin=code.indexOf('async function isolated('),end=code.indexOf('export async function startApplicationPage');
    /** @type {Set<()=>void>} */ const listeners=new Set();
    const worker={state:'installing',
      addEventListener:/** @param {string} _type @param {()=>void} listener */ (_type,listener)=>listeners.add(listener),
      removeEventListener:/** @param {string} _type @param {()=>void} listener */ (_type,listener)=>listeners.delete(listener)};
    const location={href:'https://example.test/eliza/',replace:/** @param {string} url */ url=>{location.href=url;}};
    const navigator={serviceWorker:{controller:null,register:()=>Promise.resolve({installing:worker}),
      get ready(){throw new Error('Global ready can belong to a different scope');},
      addEventListener(){throw new Error('Must not wait for controllerchange');}}};
    const isolate=new Function('isSecureContext','canRunInWorker','navigator','location','history','bounded','base',
      `${code.slice(begin,end)}\nreturn isolated;`)(true,()=>false,navigator,location,{},
        (/** @type {Promise<unknown>} */ promise)=>promise,new URL(location.href));
    const pending=isolate();
    await Promise.resolve();await Promise.resolve();
    assert.equal(listeners.size,1);
    assert.equal(location.href,'https://example.test/eliza/');
    worker.state='activated';for(const listener of listeners)listener();
    assert.equal(await pending,false);
    assert.equal(listeners.size,0);
    assert.match(location.href,/wdos-app-isolation-reload=1/u);
    location.href='https://example.test/eliza/';
    worker.state='redundant';
    await assert.rejects(isolate(),/failed to activate/u);
    assert.equal(listeners.size,0);
    assert.equal(location.href,'https://example.test/eliza/');
  });
  await check('actual compiled app runs main/relative siblings/stdin with no banner or REPL fallback',async()=>{
    const p=host(await decodeAppBundle(encoded));
    try {
      await until(p,()=>p.text.inputActive||p.application.machine.status==='halted');
      assert.ok(p.text.inputActive,p.rows());
      assert.ok(p.rows().startsWith('(#f #t 955)\n'),'only application output precedes its input: '+p.rows());
      assert.match(p.rows(),/\(#f #t 955\)/u);
      for(const c of 'hello'){p.keyboard.key(c);p.keyboard.release(c);}
      p.keyboard.key('Enter');p.keyboard.release('Enter');
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());
      assert.match(p.rows(),/"hello"/u);assert.match(p.rows(),/read-only/u);
      assert.match(p.rows(),/INJECTION/u);assert.doesNotMatch(p.rows(),/wdos 0\.1\.0|PERSONAL INIT/u);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.equal(p.text.inputActive,false);assert.deepEqual(p.faults,[]);
      assert.equal(p.application.files.openHandles,0);
    } finally {p.application.dispose();}
  });
  await check('bitmap-limit: standalone entry can request 256 without personal initialization',async()=>{
    const code = `(hash-table-set! *env* 'bitmap-limit 256)
      (define images (map (lambda (i) (make-image 1 1)) (iota 65)))
      (write (list (bitmap-limit) (length images))) (newline)
      (for-each release-image! images)`;
    const p=host(await decodeAppBundle({format:1,name:'capacity',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    try {
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());
      assert.match(p.rows(),/\(256 65\)/u);
      assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);
    } finally {p.application.dispose();}
  });
  await check('actual compiled app failures end with status1, not debugger or REPL',async()=>{
    const b={format:1,name:'failure',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp','(display "BEFORE\\n") (/ 1 0)')]};
    const p=host(await decodeAppBundle(b));
    try {
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,1,p.rows());
      assert.match(p.rows(),/BEFORE/u);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.equal(p.text.inputActive,false);
    } finally {p.application.dispose();}
  });
  await check('F3 compiled script host batches100 real points, reads canonical colors and halts without REPL or retained resources',async()=>{
    const code = `(set-display-mode! 0 'pixel)
      (let ((d (display-layer 0)))
        (do ((i 0 (+ i 1))) ((= i 100)) (set-pixel! d i 0 color:red))
        (wait-frame)
        (write (list (color=? (pixel d 99 0) color:red) (pixel-dimensions d))) (newline))`;
    const p=host(await decodeAppBundle({format:1,name:'pixels',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      const layer=/** @type {PixelDisplay} */ (p.manager.display(0));
      for(let i=0;i<100;i++) assert.deepEqual(layer.pixel(i,0),{r:170,g:0,b:0,a:255});
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());
      assert.match(p.rows(),/\(#t \(640 360\)\)/u);
      assert.deepEqual(p.posts.filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[2800]);
      assert.equal(p.posts.filter(m=>m.type==='call'&&m.number===31&&m.args[0]===13).length,0);
      assert.equal(p.manager.display(0).mode,0);
      assert.equal(p.application.files.openHandles,0);
      assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('F3 refused script batch has no valid prefix and exits1 without debugger, prompt or leaked ports',async()=>{
    const code=`(set-display-mode! 0 'pixel)
      (let ((d (display-layer 0)) (wrong (display-layer 7)))
        (set-pixel! d 0 0 color:red) (set-pixel! wrong 0 0 color:blue) (console-flush))`;
    const p=host(await decodeAppBundle({format:1,name:'pixel-refusal',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    let plots=0;
    p.manager.registerType(3,options=>{
      const layer=new PixelDisplay(options), native=layer.setPixel.bind(layer);
      layer.setPixel=(...args)=>{plots++;return native(...args);};
      return layer;
    });
    try {
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,1,p.rows());
      assert.equal(plots,0,'wrong-kind suffix refuses before applying the valid point');
      assert.deepEqual(p.posts.filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[56]);
      assert.equal(p.manager.display(0).mode,0);
      assert.equal(p.application.files.openHandles,0);
      assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('F5 compiled sprite script loads readonly images,100moves onepost, tmp snapshot and cleanup without REPL',async()=>{
    const code=`(set-display-mode! 0 'sprite)
      (let* ((image (load-image "Ship.png")) (d (display-layer 0))
             (sprites (map (lambda (n) (make-sprite image)) (iota 100))))
        (for-each (lambda (s) (display-add-sprite! d s)) sprites)
        (let loop ((ss sprites) (n 0)) (unless (null? ss)
          (set-sprite-position! (car ss) (+ n 0.5) 20) (loop (cdr ss) (+ n 1))))
        (wait-frame)
        (write (list (sprite-x (car sprites)) (image-width (sprite-image (car sprites))))) (newline)
        (write (guard (e (else 'readonly)) (save-image image "/app/Ship.png"))) (newline)
        (save-image image "/tmp/sprite.png")
        (release-image! image)
        (for-each release-sprite! sprites)
        (display-clear-sprites! d))`;
    const imageFile={path:'Ship.png',size:CHECKER_PNG.length,base64:Buffer.from(CHECKER_PNG).toString('base64'),
      sha256:createHash('sha256').update(CHECKER_PNG).digest('hex')};
    const p=host(await decodeAppBundle({format:1,name:'sprites',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code),imageFile]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      const layer=/** @type {SpriteDisplay} */(p.manager.display(0));
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      assert.equal(layer.sprites.length,100);assert.equal(layer.sprites[99]?.x,99.5);
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());assert.match(p.rows(),/\(0\.5 2\)/u);assert.match(p.rows(),/readonly/u);
      assert.deepEqual(p.posts.filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[2800]);
      assert.equal(p.application.machine.host._graphics.sprites.entries.size,0);
      assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);
      assert.equal(p.application.files.openHandles,0);assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));assert.deepEqual(p.faults,[]);
    }finally{p.application.dispose();}
  });
  await check('F5 malformed sprite batch exits1, no valid prefix, no REPL and no resource leaks',async()=>{
    const code=`(define image (make-image 1 1)) (define s (make-sprite image))
      (set-sprite-x! s 25) (%graphics-text-call 1 304 (%audio-f64 1)) (console-flush)`;
    const p=host(await decodeAppBundle({format:1,name:'sprite-refusal',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    let moved=0;
    const store=p.application.machine.host._graphics.sprites,prepare=store.prepare.bind(store);
    store.prepare=(...args)=>{const effect=prepare(...args);return ()=>{if(args[1]===302)moved++;effect();};};
    try {
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,1,p.rows());assert.equal(moved,0);
      assert.equal(store.entries.size,0);assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);
      assert.equal(p.application.files.openHandles,0);assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
    }finally{p.application.dispose();}
  });
  await check('F4 compiled script creates, snapshots, draws and releases bitmaps without REPL or retained resources',async()=>{
    const code=`(set-display-mode! 0 'pixel)
      (let ((image (make-image 2 2 (color 11 22 33 128))) (d (display-layer 0)))
        (draw-image d image 0 0 4 4 0 0 2 2)
        (let ((snapshot (image-region d 0 0 4 4)))
          (release-image! image)
          (draw-image d snapshot 8 0 4 4 0 0 4 4)
          (wait-frame)
          (write (list (color=? (image-pixel snapshot 0 0) (color 11 22 33 128))
            (color=? (pixel d 8 0) (color 11 22 33 128)))) (newline)
          (release-image! snapshot)))`;
    const p=host(await decodeAppBundle({format:1,name:'bitmaps',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      assert.equal(p.application.machine.host._graphics.bitmaps.entries.size,1);
      const layer=/** @type {PixelDisplay} */ (p.manager.display(0));
      assert.deepEqual(layer.pixel(8,0),{r:11,g:22,b:33,a:128});
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());
      assert.match(p.rows(),/\(#t #t\)/u);
      assert.deepEqual(p.posts.filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[48,48]);
      assert.equal(p.application.machine.host._graphics.bitmaps.entries.size,0);
      assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);
      assert.equal(p.application.files.openHandles,0);
      assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('I5 compiled application uploads computed pixels with rgba->image, draws them and exits without REPL or retained resources',async()=>{
    const code=`(set-display-mode! 0 'pixel)
      (let ((bytes (make-bytevector (* 40 30 4) 0)) (d (display-layer 0)))
        (do ((k 0 (+ k 4))) ((= k (bytevector-length bytes)))
          (bytevector-u8-set! bytes k 11) (bytevector-u8-set! bytes (+ k 1) 22)
          (bytevector-u8-set! bytes (+ k 2) 33) (bytevector-u8-set! bytes (+ k 3) 255))
        (let ((image (rgba->image 40 30 bytes)))
          (draw-image d image 5 6)
          (wait-frame)
          (write (list (image-width image) (color=? (pixel d 44 35) (color 11 22 33)))) (newline)
          (release-image! image)))`;
    const p=host(await decodeAppBundle({format:1,name:'upload',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      const layer=/** @type {PixelDisplay} */ (p.manager.display(0));
      assert.deepEqual(layer.pixel(5,6),{r:11,g:22,b:33,a:255});
      assert.deepEqual(layer.pixel(4,6),{r:0,g:0,b:0,a:0});
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());
      assert.match(p.rows(),/\(40 #t\)/u);
      const bitmaps=p.application.machine.host._graphics.bitmaps;
      assert.equal(bitmaps.entries.size,0);assert.equal(bitmaps.bytes,0);assert.equal(bitmaps.upload,null);
      assert.equal(bitmaps.reservedEntries,0);
      assert.equal(p.application.files.openHandles,0);
      assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('I9 compiled application requires xml, raster and svg, renders a /usr/images frame into a sprite and exits without REPL or retained resources',async()=>{
    const code=`(require 'xml) (require 'raster) (require 'svg)
      (set-display-mode! 0 'sprite)
      (let* ((doc (svg-load "/usr/images/slime-walk.svg"))
             (image (svg->image doc 32 32 'id "walk-2"))
             (sprite (make-sprite image)) (d (display-layer 0)))
        (display-add-sprite! d sprite)
        (set-sprite-position! sprite 40 30)
        (wait-frame)
        (write (list (image-width image) (xml-name (xml-root (xml-read "<a/>")))
                     (raster-width (svg-render doc 8 8))
                     (guard (e (#t 'read-only)) (delete-file "/usr/images/slime-walk.svg") 'deleted)))
        (newline)
        (display-clear-sprites! d)
        (release-sprite! sprite)
        (release-image! image)
        (set-display-mode! 0 'off))`;
    const p=host(await decodeAppBundle({format:1,name:'slime',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      const layer=/** @type {SpriteDisplay} */ (p.manager.display(0));
      assert.equal(layer.sprites.length,1);assert.equal(layer.sprites[0]?.x,40);
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());
      assert.match(p.rows(),/\(32 a 8 read-only\)/u);
      assert.equal(p.application.machine.host._graphics.sprites.entries.size,0);
      const bitmaps=p.application.machine.host._graphics.bitmaps;
      assert.equal(bitmaps.entries.size,0);assert.equal(bitmaps.bytes,0);assert.equal(bitmaps.upload,null);
      assert.equal(bitmaps.reservedEntries,0);
      assert.equal(p.application.files.openHandles,0);
      assert.equal(p.text.inputActive,false);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
      assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('F4 PNG declared readonly app image loads, draws and saves to tmp with no REPL or leaked resources',async()=>{
    const code=`(set-display-mode! 0 'pixel)
      (let ((image (load-image "Ship.png")) (d (display-layer 0)))
        (draw-image d image 0 0 4 4 0 0 2 2)
        (let ((snapshot (image-region d 0 0 4 4)))
          (write (> (save-image snapshot "/tmp/app.png") 0)) (newline)
          (write (guard (e (else 'readonly)) (save-image image "/app/Ship.png"))) (newline)
          (wait-frame)
          (write (list (= (color-red (pixel d 0 0)) 255) (= (image-width image) 2))) (newline)
          (release-image! snapshot))
        (release-image! image))`;
    const imageFile={path:'Ship.png',size:CHECKER_PNG.length,base64:Buffer.from(CHECKER_PNG).toString('base64'),
      sha256:createHash('sha256').update(CHECKER_PNG).digest('hex')};
    const p=host(await decodeAppBundle({format:1,name:'png',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code),imageFile]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      assert.deepEqual(/** @type {PixelDisplay} */(p.manager.display(0)).pixel(0,0),{r:255,g:0,b:0,a:255});
      assert.equal(p.application.machine.host.bitmapFiles.decodes,1);
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());assert.match(p.rows(),/#t\nreadonly\n/u);assert.match(p.rows(),/\(#t #t\)/u);
      assert.equal(p.application.machine.host._graphics.bitmaps.entries.size,0);
      assert.equal(p.application.machine.host.bitmapFiles.active,null);assert.equal(p.application.files.openHandles,0);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('F4 PNG readonly app save failure halts with status1, not debugger or prompt, and closes all bitmap/file resources',async()=>{
    const code='(define i (make-image 1 1 color:red)) (save-image i "/app/forbidden.png")';
    const p=host(await decodeAppBundle({format:1,name:'png-denial',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    try {
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,1,p.rows());
      assert.match(p.rows(),/save-image:.*forbidden.png/u);
      assert.equal(p.application.machine.host.bitmapFiles.opens,0);
      assert.equal(p.application.machine.host._graphics.bitmaps.entries.size,0);
      assert.equal(p.application.files.openHandles,0);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
    } finally {p.application.dispose();}
  });
  await check('F6 compiled readonly-PNG tile application composes/saves tmp, bulk map and100writes without REPL; cleanup',async()=>{
    const code=`(define image (load-image "Ship.png"))
      (define composed (compose-image 4 2 (list (list image 0 0 2 2 0 0 2 2) (list image 2 0 2 2 0 0 2 2))))
      (save-image composed "/tmp/tile-atlas.png")
      (define tiles (make-tile-set composed 2 2))
      (set-display-mode! 0 'tile) (define d (display-layer 0))
      (set-display-tile-set! d tiles) (set-cell-size! d 4 4)
      (set-tile-map! d (make-vector 100 (make-vector 100 1)))
      (do ((n 0 (+ n 1))) ((= n 100)) (set-tile! d (modulo n 20) (quotient n 20) 0))
      (wait-frame)
      (write (list (tile d 0 0) (tile d 99 99) (tile-size tiles))) (newline)
      (write (guard (e (else 'readonly)) (save-image composed "/app/Ship.png"))) (newline)
      (clear! d) (set-display-tile-set! d #f)
      (release-tile-set! tiles) (release-image! composed) (release-image! image)`;
    const imageFile={path:'Ship.png',size:CHECKER_PNG.length,base64:Buffer.from(CHECKER_PNG).toString('base64'),
      sha256:createHash('sha256').update(CHECKER_PNG).digest('hex')};
    const p=host(await decodeAppBundle({format:1,name:'tiles',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code),imageFile]}));
    try {
      await until(p,()=>p.application.machine.host.waitingForFrame||p.application.machine.status==='halted');
      assert.ok(p.application.machine.host.waitingForFrame,p.rows());
      assert.equal(/** @type {TileDisplay} */(p.manager.display(0))._cells.size,10000);
      assert.deepEqual(p.posts.filter(m=>m.type==='graphics-text-batch').map(m=>m.bytes.length),[2400]);
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());assert.match(p.rows(),/\(0 1 \(2 2\)\)/u);assert.match(p.rows(),/readonly/u);
      assert.equal(p.application.machine.host._graphics.tiles.entries.size,0);
      assert.equal(p.application.machine.host._graphics.tiles.transaction,null);
      assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);assert.equal(p.application.files.openHandles,0);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));assert.deepEqual(p.faults,[]);
    } finally {p.application.dispose();}
  });
  await check('F6 tile application poisoned batch has no prefix, exits1 and drops resources/staging without REPL',async()=>{
    const code=`(define i (make-image 1 1)) (define s (make-tile-set i 1 1))
      (set-display-mode! 0 'tile) (define d (display-layer 0)) (set-display-tile-set! d s)
      (set-tile! d 0 0 1)
      (%graphics-text-call (%display-id d) 413 (vector-append (%display-i32 0) (%display-i32 0) (%display-i32 -2)))
      (console-flush)`;
    const p=host(await decodeAppBundle({format:1,name:'tile-denial',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    let changed=0;
    const store=p.application.machine.host._graphics.tiles,prepare=store.prepare.bind(store);
    store.prepare=(...args)=>{const effect=prepare(...args);return ()=>{if(args[1]===413)changed++;effect();};};
    try {
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,1,p.rows());assert.equal(changed,0);
      assert.equal(store.entries.size,0);assert.equal(store.transaction,null);
      assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);assert.equal(p.application.files.openHandles,0);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
    } finally {p.application.dispose();}
  });
  await check('F7 compiled application: readonly PNG into owned display, draw/sprite/tile snapshots, portable captures, install/resize/tmp and cleanup without REPL',async()=>{
    const code=`(define image (load-image "Ship.png"))
      (define source (make-display 'pixel)) (resize-display! source 4 4)
      (draw-image source image 0 0 4 4 0 0 2 2)
      (define sprite (make-sprite source)) (define tiles (make-tile-set source 2 2))
      (define sprites (make-display 'sprite)) (resize-display! sprites 8 8)
      (display-add-sprite! sprites sprite) (set-sprite-position! sprite 4 4)
      (define map (make-display 'tile)) (resize-display! map 8 8)
      (set-display-tile-set! map tiles) (set-cell-size! map 4 4)
      (set-tile-map! map '((0 1) (2 3)))
      (define captured (image-region map 0 0 8 8))
      (save-image sprites "/tmp/f7-sprites.png")
      (write (guard (e (else 'readonly)) (save-image source "/app/Ship.png"))) (newline)
      (install-display! source 0) (wait-frame) (uninstall-display! source) (resize-display! source 4 4)
      (write (list (display-pixel-size source) (image-width captured))) (newline)
      (release-image! captured) (release-display! map)
      (display-clear-sprites! sprites) (release-display! sprites)
      (release-sprite! sprite) (release-tile-set! tiles)
      (release-display! source) (release-image! image)`;
    const imageFile={path:'Ship.png',size:CHECKER_PNG.length,base64:Buffer.from(CHECKER_PNG).toString('base64'),
      sha256:createHash('sha256').update(CHECKER_PNG).digest('hex')};
    const p=host(await decodeAppBundle({format:1,name:'offscreen',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code),imageFile]}));
    try{
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,0,p.rows());assert.match(p.rows(),/\(\(4 4\) 8\)/u);assert.match(p.rows(),/readonly/u);
      assert.equal(p.application.machine.host._graphics.displays.entries.size,0);
      assert.equal(p.application.machine.host._graphics.bitmaps.bytes,0);assert.equal(p.application.files.openHandles,0);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));assert.deepEqual(p.faults,[]);
    }finally{p.application.dispose();}
  });
  await check('F7 compiled application: poisoned owned drawing batch has no prefix and exits1 with bounded teardown/no REPL',async()=>{
    const code=`(define d (make-display 'pixel)) (resize-display! d 2 2)
      (set-pixel! d 0 0 color:red) (set-display-colors! d color:red color:blue) (console-flush)`;
    const p=host(await decodeAppBundle({format:1,name:'offscreen-fault',version:'1',entry:'init.lisp',args:[],files:[data('init.lisp',code)]}));
    let painted=0;
    const store=p.application.machine.host._graphics,prepare=store.prepare.bind(store);
    store.prepare=(...args)=>{
      const effect=prepare(...args);
      return ()=>{if(args[0]===12&&new DataView(args[1].buffer,args[1].byteOffset,args[1].length).getUint32(4,true)===105)painted++;effect();};
    };
    try{
      await until(p,()=>p.application.machine.status==='halted');
      assert.equal(p.application.machine.exitCode,1,p.rows());assert.equal(painted,0);
      assert.equal(store.displays.entries.size,0);assert.equal(store.bitmaps.bytes,0);assert.equal(p.application.files.openHandles,0);
      assert.ok(!p.states.includes('prompt')&&!p.states.includes('debugger-input'));
    }finally{p.application.dispose();}
  });
} finally {await rm(temporary,{recursive:true,force:true});}
report();
