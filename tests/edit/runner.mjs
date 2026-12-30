/** Actual wdos evaluators/compiled console; no JS editing model or OS backends. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { COG_LIBRARY } from '../../src/cog/kernel.js';
import { SEED_FILES } from '../../src/cog/programs.js';
import { COG_UTILITIES } from '../../src/cog/utilities.js';
import { HostProvider } from '../../src/fs/providers/host.js';
import { MemoryProvider } from '../../src/fs/providers/memory.js';
import { createRoot } from '../../src/fs/root.js';
import { OPEN, SEEK } from '../../src/fs/status.js';
import { TextDisplay } from '../../src/display/text.js';
import { DisplayManager } from '../../src/display/manager.js';
import { SolidColorDisplay } from '../../src/display/solid-color.js';
import { Machine } from '../../src/os/index.js';
import { createReplWorkerKernel } from '../../src/wasm/repl-worker-kernel.js';
import { APP_CONFIG } from '../../tools/app-config.mjs';
import { spawnNodeWorker } from '../../tools/repl-worker-node.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));
const runtime = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
let vm, suite, filter;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--vm') vm = args[++i];
  else if (args[i] === '--suite') suite = args[++i];
  else if (args[i] === '--check') filter = args[++i];
  else throw new Error(`Unknown argument: ${args[i]}`);
}
if (vm && !['compiled', 'reference'].includes(vm)) throw new Error('Unknown VM');
if (suite && !['model', 'files', 'editing', 'search', 'workspace', 'scale', 'syntax-scale', 'host'].includes(suite)) throw new Error('Supported suites: model, files, editing, search, workspace, scale, syntax-scale, host');
if (vm === 'reference' && suite === 'host') throw new Error('Host suite is compiled-only');
// The reused pacing fixtures parse process.argv during import. Our runner owns
// its arguments; do not let --vm/--suite become unrelated pace filters.
process.argv.splice(2);
const {ATLAS,makeKeyboard,pageOf}=await import('../../tools/paces-fixtures.mjs');
const {typeLines}=await import('../../tools/cog-transcripts.mjs');
function sources(directory = root) {
  return readdirSync(directory, {withFileTypes:true}).flatMap(entry => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? sources(path) : entry.name.endsWith('.lisp') ?
      [[`/home/${relative(root,path).replaceAll('\\','/')}`,readFileSync(path,'utf8')]] : [];
  });
}
const files = Object.fromEntries(sources());
const seed = [...SEED_FILES,
  ...COG_LIBRARY.map(path=>[`/${path}`,readFileSync(resolve(runtime,path),'utf8')]),
  ...COG_UTILITIES.map(path=>[`/${path}`,readFileSync(resolve(runtime,path),'utf8')]),
  ...Object.entries(files)];
async function transcript(lines,compiled) {
  let log='';
  const vfs=createRoot({seed,sink:bytes=>{log+=new TextDecoder().decode(bytes);return bytes.length;}});
  const output=await typeLines(lines,{compiled,boot:true,lib:true,vfs});
  assert.doesNotMatch(log,/FAIL|error:/u);
  return output;
}
let passed = 0;
async function check(label, action) {
  if(filter&&!label.toLowerCase().includes(filter.toLowerCase()))return;
  await action(); passed++; console.log(`PASS ${label}`);
}
if (suite !== 'host') for (const compiled of vm ? [vm === 'compiled'] : [false,true]) {
  await check(`${compiled ? 'compiled' : 'reference'} ${suite==='files'?'file lifecycle':suite==='editing'?'editing and navigation':suite==='search'?'search and presentation':suite==='workspace'?'workspace':suite==='scale'?'scale and resilience':suite==='syntax-scale'?'syntax scale':'shell and document'} models`, async () => {
    const output = await transcript([
      ...(['files','editing','search','workspace','scale','syntax-scale'].includes(suite)?['(load "/usr/util/edit/init.lisp")',"(require 'test)",`(load "/home/${suite}.lisp")`]:
        ['(load "/home/tests.lisp")']),
      ...(!compiled&&(!suite||['scale','model'].includes(suite))?
        ['(set! %edit-scale-size 2048)', '(set! %edit-scale-edits 40)']:[]),
      ...(!compiled&&(!suite||['syntax-scale','model'].includes(suite))?
        ['(set! %edit-syntax-lines 64)', '(set! %edit-syntax-long 2048)']:[]),
      '(define result (run-tests/report))',
      '(and (> (cadr result) 0) (= (car result) (cadr result)))',
    ], compiled);
    if(/error:|FAIL/u.test(output))console.error(output);
    assert.doesNotMatch(output,/error:|FAIL/u);
    assert.ok(output.endsWith('#t\n> '),output);
    const result=output.match(/== RESULT: ([0-9]+\/[0-9]+) checks passed ==/u);
    if(result)console.log(`  ${result[1]} Lisp checks`);
    if(!compiled&&(!suite||['scale','model'].includes(suite)))
      console.log('  reference scale workload: 2048 scalars / 40 history edits; maximum-scale evidence is compiled-only');
    if(!compiled&&(!suite||['syntax-scale','model'].includes(suite)))
      console.log('  reference syntax workload: 64 lines / 2048-scalar long line; maximum-scale evidence is compiled-only');
  });
}
function prompt(clipboard) {
  const keyboard = makeKeyboard(), manager = new DisplayManager();
  manager.registerType(1, options => new SolidColorDisplay(options));
  manager.registerType(2, options => new TextDisplay({...options,atlas:ATLAS,window:keyboard.window}));
  manager.reset({3:2,7:1}); manager.layout(pageOf(640,300));
  const text = manager.display(3);
  let machine;
  const vfs = createRoot({...(clipboard===undefined?{}:{clipboard:()=>clipboard}),seed:[...SEED_FILES,
    ...COG_LIBRARY.map(path=>[`/${path}`,readFileSync(resolve(runtime,path),'utf8')]),
    ...COG_UTILITIES.map(path=>[`/${path}`,readFileSync(resolve(runtime,path),'utf8')]),
    ...Object.entries(files),
    ['/tmp/workbench.lisp',readFileSync(resolve(runtime,'docs/examples/console-ui.lisp'),'utf8')]],
    sink:bytes=>machine.host.printCells(bytes)});
  const ports = [];
  const kernel = createReplWorkerKernel({
    runtime:new Uint8Array(readFileSync(resolve(runtime,'assets/wasm/wdos-runtime.wasm'))),
    compiler:new Uint8Array(readFileSync(resolve(runtime,'assets/wasm/wdos-compiler.wasm'))),
    config:APP_CONFIG,
    spawn:()=>{const port=spawnNodeWorker();ports.push(port);return port;},
  });
  machine = new Machine({terminal:text,kernel,vfs}); machine.boot();
  const rows = () => Array.from({length:text.rows},(_,y)=>
    Array.from({length:text.cols},(_,x)=>text.cell(x,y)).join('').trimEnd());
  const cells = () => Array.from({length:text.rows*text.cols},(_,i)=>
    [text.cell(i%text.cols,Math.floor(i/text.cols)),text.getCellColor(i%text.cols,Math.floor(i/text.cols))]);
  async function until(condition) {
    let stable=0;
    for(const start=Date.now();Date.now()-start<30000;) {
      machine.tick(); await new Promise(resolve=>setTimeout(resolve,5));
      stable=condition()?stable+1:0;if(stable>=5)return;
    }
    throw new Error(`Timed out:\n${rows().join('\n')}`);
  }
  async function type(line,wait=true) {
    assert.ok(text.inputActive,'Trusted line reader must be ready');
    for(const key of line){keyboard.key(key);keyboard.release(key);}
    keyboard.key('Enter');keyboard.release('Enter');
    await Promise.resolve();machine.tick();
    if(wait)await until(()=>text.inputActive&&text.consoleInput.selection===0);
  }
  const press=(key,mods={})=>{keyboard.key(key,mods);keyboard.release(key,mods);};
  return {machine,text,manager,vfs,rows,cells,until,type,press,
    close(){machine.host.closeFiles();text.consoleInput.dispose();for(const port of ports)port.terminate();}};
}
if (!['model','files','editing','search','workspace','scale','syntax-scale'].includes(suite) && vm !== 'reference') {
  function writeFixture(p,path,bytes){
    const fd=p.vfs.open(path,OPEN.write|OPEN.create|OPEN.truncate);
    assert.ok(fd>=0);assert.equal(p.vfs.write(fd,bytes),bytes.length);assert.equal(p.vfs.close(fd),0);
  }
  function readFixture(p,path){
    const fd=p.vfs.open(path,OPEN.read);assert.ok(fd>=0);
    try {
      const size=p.vfs.seek(fd,0,SEEK.end);p.vfs.seek(fd,0,SEEK.start);
      const bytes=new Uint8Array(size);let at=0;
      while(at<size){const n=p.vfs.read(fd,bytes.subarray(at));assert.ok(n>0);at+=n;}
      return bytes;
    }finally{p.vfs.close(fd);}
  }
  await check('compiled EDIT picker uses metadata only and recovers from refused reads',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    let count=4, denied=false, reads=0, writes=0, lists=0;
    const data=new TextEncoder().encode('selected');
    const bridge={
      async stat(path) {
        if(!path)return {kind:'dir',identity:'root'};
        if(path==='init.lisp')throw {kind:'not-found'};
        return {kind:'file',size:path==='file0'?data.length:1073741824,identity:path};
      },
      async pickerList() {
        lists++;
        if(count>256)throw new RangeError('too many entries');
        return Array.from({length:count},(_,i)=>({name:`file${i}`,kind:'file'}));
      },
      async read(path){reads++;if(denied||path!=='file0')throw {kind:'refused'};return data;},
      async write(){writes++;throw {kind:'refused'};},
    };
    try {
      await p.until(()=>p.text.inputActive);
      p.vfs.remount('/home',new HostProvider(bridge));p.machine.kernel.requestHomeInit();
      await p.until(()=>p.text.inputActive);
      await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type(`(define pick (ui-file-selection-dialog "Save" 'save "/home" "file0" (lambda args #f)))`);
      await p.type(`(%ui-file-selection-action! pick 'accept)`);
      await p.type('(vector-ref (%ui-select-browser pick) 11)');
      assert.ok(p.rows().includes('"/home/file0"'),p.rows().join('\n'));
      p.vfs.remount('/home',new HostProvider(bridge));p.machine.kernel.requestHomeInit();
      await p.until(()=>p.text.inputActive);
      await p.type(`(if (or (%ui-file-selection-action! pick 'accept) (vector-ref (%ui-select-browser pick) 11)) #f "STALE-REFUSED")`);
      assert.ok(p.rows().includes('"STALE-REFUSED"'),p.rows().join('\n'));
      await p.type('(define app (edit-application))');
      await p.type('(define original-info (%edit-document-info app))');
      await p.type('(ui-run! app)',false);
      await p.until(()=>owner.text.context?.text===''&&p.rows()[24]?.includes('untitled'));
      owner.text.commit('keep',3);await p.until(()=>owner.text.context?.text==='keep');
      p.press('F2');await p.until(()=>owner.text.context?.text==='*');
      assert.equal(reads,0,'browsing must not request content, even if the read would fail');
      await p.until(()=>p.rows().some(row=>row.includes('file0')));
      count=257;p.press('F5');await p.until(()=>p.rows().some(row=>row.includes('Cannot list')));
      assert.ok(p.rows().some(row=>row.includes('file0')));
      count=4;p.press('Escape');await p.until(()=>owner.text.context?.text==='keep');
      p.press('F3',{shiftKey:true});await p.until(()=>owner.text.context?.text!=='keep'&&p.rows().some(row=>row.includes('file0')));
      p.press('Escape');await p.until(()=>owner.text.context?.text==='keep');
      assert.equal(reads,0);assert.equal(writes,0);assert.ok(lists>=3);
      for(denied of [true,false]){
        p.press('F2');await p.until(()=>owner.text.context?.text==='*');
        owner.replaceText(owner.text.context,0,1,'file0',3);
        await p.until(()=>owner.text.context?.text==='file0');p.press('Enter');
        await p.until(()=>owner.text.context?.text===(denied?'keep':'selected')&&
          p.rows()[24]?.includes(denied?'Open failed':'file0'));
        if(denied){
          assert.ok(p.rows().some(row=>row.includes('Open failed')),p.rows().join('\n'));
          p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);await p.type('abort');
          await p.type('(and (eq? original-info (%edit-document-info app)) (= (length (%edit-documents app)) 1) (not (vector-ref original-info 2)) (not (vector-ref original-info 8)) (ui-text-editor-dirty? (%edit-editor app)) (equal? (edit-application-text app) "keep") "DIRTY-SAFE")');
          assert.ok(p.rows().includes('"DIRTY-SAFE"'),p.rows().join('\n'));
          await p.type('(ui-run! app)',false);await p.until(()=>owner.text.context?.text==='keep');
        }
      }
      assert.ok(reads>=2);assert.equal(writes,0);
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);await p.type('abort');
    }finally{p.close();}
  });
  await check('system EDIT command returns the path, saves to the selected home and restores ownership', async () => {
    const p = prompt(), owner = p.text.consoleInput;
    const ready = () => p.text.inputActive && owner.selection === 0;
    const editing = () => owner.selection === 2 && owner.text.context?.text === '' && p.rows()[24]?.includes('untitled');
    try {
      await p.until(ready);
      await p.type('(cd "/tmp")');
      await p.type('(guard (e (#t "ARITY-REFUSED")) (edit 1 2) #f)');
      assert.ok(p.rows().includes('"ARITY-REFUSED"'), p.rows().join('\n'));
      const oldHome = p.vfs.resolve('/home').mount.provider;
      const home = new MemoryProvider();
      p.vfs.remount('/home', home);
      writeFixture(p, '/home/init.lisp', new TextEncoder().encode('(define mount-marker 713)'));
      p.machine.kernel.requestHomeInit();
      await p.until(ready);
      await p.type('(list mount-marker (current-directory) (procedure? edit))');
      assert.ok(p.rows().includes('(713 "/tmp" #t)'), p.rows().join('\n'));
      await p.type('(edit)', false);
      await p.until(editing);
      owner.text.commit('new home', 3);
      await p.until(() => owner.text.context?.text === 'new home');
      p.press('F3', {shiftKey:true});
      await p.until(() => owner.text.context !== null && owner.text.context.text !== 'new home');
      const ctx = owner.text.context;
      owner.replaceText(ctx, 0, ctx.text.length, '/home/selected.txt', 3);
      await p.until(() => owner.text.context?.text === '/home/selected.txt');
      p.press('Enter');
      await p.until(() => owner.text.context?.text === 'new home' && p.rows()[24]?.includes('selected.txt'));
      assert.equal(new TextDecoder().decode(readFixture(p, '/home/selected.txt')), 'new home');
      assert.ok(oldHome.open('/selected.txt', OPEN.read) < 0);
      p.press('q', {ctrlKey:true});
      await p.until(ready);
      assert.ok(p.rows().includes('"/usr/util/edit"'), p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive, false);
      await p.type('(edit)', false);
      await p.until(editing);
      p.machine.interrupt(); await p.until(ready);
      await p.type('continue', false); await p.until(editing);
      p.machine.interrupt(); await p.until(ready);
      await p.type('abort');
      assert.equal(p.text.consoleScreenActive, false);
      assert.equal(owner.text.proxy, null);
      await p.type('(not (ui-current-application))');
      assert.ok(p.rows().includes('#t'), p.rows().join('\n'));
    } finally { p.close(); }
  });
  await check('compiled EDIT word navigation and Lisp depth colors',async()=>{
    const p=prompt(),owner=p.text.consoleInput, name='/home/words.lisp';
    const source='(set-prompt! (foo?))', bytes=new TextEncoder().encode(source);
    const rgb=x=>{const {r,g,b}=p.text.getCellColor(x,1).fg;return `${r},${g},${b}`;};
    const yellow='255,255,85',cyan='85,255,255',magenta='255,85,255';
    const at=(a,b=a)=>owner.text.context?.start===a && owner.text.context?.end===b;
    const toggle=async()=>{
      p.press('v',{altKey:true}); await p.until(()=>p.rows().some(row=>row.includes('Syntax colors')));
      p.press('End'); p.press('ArrowUp'); p.press('Enter');
      await p.until(()=>!p.rows().some(row=>row.includes('Syntax colors')));
    };
    try {
      await p.until(()=>p.text.inputActive); writeFixture(p,name,bytes);
      await p.type('(edit "words.lisp")',false);
      await p.until(()=>owner.text.context?.text===source && rgb(13)===cyan && rgb(19)===yellow);
      p.press('ArrowRight',{ctrlKey:true});
      // The input context can move before the console batch paints the new caret.
      await p.until(()=>{
        const {bg}=p.text.getCellColor(1,1);
        return at(1)&&rgb(1)==='0,0,0'&&bg.r===170&&bg.g===170&&bg.b===170;
      });
      assert.equal(rgb(0),yellow);assert.equal(rgb(18),cyan);
      p.press('ArrowRight',{ctrlKey:true,shiftKey:true});await p.until(()=>at(1,14)&&p.text.getCellColor(3,1).bg.r===170);
      p.press('ArrowLeft',{ctrlKey:true});await p.until(()=>at(1));
      p.press('Home',{ctrlKey:true});await p.until(()=>at(0));
      owner.text.commit('(',3);await p.until(()=>owner.text.context?.text==='('+source && rgb(14)===magenta);
      p.press('z',{ctrlKey:true});await p.until(()=>owner.text.context?.text===source && rgb(13)===cyan);
      await toggle();await p.until(()=>rgb(13)!==cyan && rgb(13)===rgb(19));
      await toggle();await p.until(()=>rgb(13)===cyan && rgb(19)===yellow);
      p.press('q',{ctrlKey:true});await p.until(()=>p.text.inputActive && owner.selection===0);
      assert.equal(p.text.consoleScreenActive,false);assert.deepEqual(readFixture(p,name),bytes);
    }finally{p.close();}
  });
  await check('compiled EDIT cold named Markdown launch, selection, explicit save and reopen', async () => {
    const p=prompt(), owner=p.text.consoleInput, name='/home/README.md';
    const ready=()=>p.text.inputActive&&owner.selection===0;
    const encode=text=>new TextEncoder().encode('\ufeff'+text.replaceAll('\n','\r\n'));
    const initial='# Title\n', edited=initial+'o';
    try {
      await p.until(ready); writeFixture(p,name,encode(initial));
      await p.type('(edit "README.md")',false);
      await p.until(()=>owner.text.context?.text===initial&&p.rows()[24]?.includes(name)&&p.rows()[0]?.includes('File')&&p.text.getCellColor(0,1).bg.r===170);
      assert.equal(p.text.getCellColor(0,1).bg.r,170,'caret overrides heading');
      p.press('a',{ctrlKey:true}); await p.until(()=>p.text.getCellColor(3,1).bg.r===170);
      p.press('End',{ctrlKey:true}); await p.until(()=>p.text.getCellColor(3,1).bg.r===0);
      owner.text.commit('o',3); await p.until(()=>owner.text.context?.text===edited);
      assert.deepEqual(readFixture(p,name),encode(initial),'typing outside the menu does not write');
      p.press('s',{ctrlKey:true}); await p.until(()=>p.rows().some(row=>row.includes('Saved:')));
      assert.deepEqual(readFixture(p,name),encode(edited));
      p.press('q',{ctrlKey:true}); await p.until(ready);
      await p.type('(edit "README.md")',false); await p.until(()=>owner.text.context?.text===edited&&
        p.rows()[24]?.includes(name)&&p.text.getCellColor(0,1).bg.r===170&&p.text.getCellColor(2,1).fg.g===255);
      const {r,g,b}=p.text.getCellColor(2,1).fg;
      assert.deepEqual([r,g,b],[255,255,85]);
      p.press('f',{altKey:true}); await p.until(()=>p.rows().some(row=>row.includes('Exit (Alt+X)')));
      p.press('x'); await p.until(ready);
      assert.ok(p.rows().includes('"/usr/util/edit"')); assert.equal(p.text.consoleScreenActive,false);
    } finally { p.close(); }
  });
  await check('compiled EDIT deep named document survives Open and Save As cancellation', async () => {
    const p=prompt(), owner=p.text.consoleInput;
    try {
      await p.until(()=>p.text.inputActive);
      let dir='/home';
      for(let i=0;i<3;i++) {dir+='/'+String(i).repeat(i===2?79:80);assert.equal(p.vfs.mkdir(dir),0);}
      const name=dir+'/deep.md';
      assert.equal(Buffer.byteLength(name),255);
      await p.type(`(guard (e (#t "TOO-LONG")) (edit "${name}x") #f)`);
      assert.ok(p.rows().includes('"TOO-LONG"'),p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive,false);
      writeFixture(p,name,new TextEncoder().encode('old'));
      await p.type(`(edit ${JSON.stringify(name)})`,false);
      await p.until(()=>owner.text.context?.text==='old'&&p.rows()[24]?.includes('deep.md'));
      owner.text.commit('x',3);await p.until(()=>owner.text.context?.text==='xold');
      for(const [key,field] of [['F2','*'],['F3',name]]){
        p.press(key,{shiftKey:key==='F3'});
        await p.until(()=>owner.text.context?.text===field||p.text.inputActive);
        assert.equal(owner.text.context?.text,field,p.rows().join('\n'));
        p.press('Escape');await p.until(()=>owner.text.context?.text==='xold'&&p.rows()[24]?.includes('deep.md'));
      }
      assert.equal(new TextDecoder().decode(readFixture(p,name)),'old');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);await p.type('abort');
    } finally {p.close();}
  });
  await check('compiled EDIT named launch refuses invalid paths before entry and restores caller', async () => {
    const p = prompt(), owner = p.text.consoleInput;
    const ready = () => p.text.inputActive && owner.selection === 0;
    try {
      await p.until(ready);
      await p.type('(cd "/tmp")');
      const bytes = new TextEncoder().encode('# Title\na *b* `d` [x](y)\n```\n# nested\n');
      writeFixture(p, '/tmp/A file.MD', bytes);
      writeFixture(p, '/home/Title.markdown', bytes);
      writeFixture(p, '/tmp/bad', Uint8Array.of(0xff));
      writeFixture(p, '/tmp/large', new Uint8Array(262148));
      const home=p.vfs.resolve('/home').mount.provider._root;
      home.readonly=true; home.children.get('Title.markdown').readonly=true;
      assert.ok(p.vfs.open('/home/Title.markdown',OPEN.write)<0);
      await p.type("(require 'console-ui)");
      await p.type('(define saved-run ui-run!)');
      await p.type('(define captured #f)');
      await p.type('(set! ui-run! (lambda (app) (set! captured app) (saved-run app)))');
      await p.type('(define before-files (directory-list "/tmp"))');
      for (const [i,arg] of ['"a" "b"','1','""','"/dev/null"','"/home"','"bad"','"large"','"missing.md"'].entries()) {
        await p.type(`(guard (e (#t "REFUSED-${i}")) (edit ${arg}) #f)`);
        assert.ok(p.rows().includes(`"REFUSED-${i}"`),p.rows().join('\n'));
        assert.equal(p.text.consoleScreenActive,false); assert.equal(owner.text.proxy,null);
      }
      await p.type('(and (not captured) (not (ui-current-application)) (equal? before-files (directory-list "/tmp")) (string=? (current-directory) "/tmp") "No changes")');
      assert.ok(p.rows().includes('"No changes"'),p.rows().join('\n'));
      assert.deepEqual(readFixture(p,'/tmp/bad'),Uint8Array.of(0xff));
      assert.deepEqual(readFixture(p,'/tmp/large'),new Uint8Array(262148));
      for (const path of ['./A file.MD','/tmp/A file.MD','~/Title.markdown']) {
        const name=path.startsWith('~')?'/home/Title.markdown':'/tmp/A file.MD';
        await p.type(`(edit "${path}")`,false);
        await p.until(()=>ready() || (owner.text.context?.text===new TextDecoder().decode(bytes)&&p.rows()[24]?.includes(name)&&p.rows()[0]?.includes('File')));
        assert.equal(owner.selection,2,p.rows().join('\n'));
        // A replay/recovery repaint can expose the plain row between the
        // background write and its syntax overlay, even after chrome appears.
        await p.until(()=>p.text.getCellColor(0,1).bg.r===170 &&
          p.text.getCellColor(0,3).fg.g===255 && p.text.getCellColor(0,4).fg.g===255);
        const rgb=(x,y)=>{const {r,g,b}=p.text.getCellColor(x,y).fg;return [r,g,b];};
        assert.deepEqual(rgb(1,1),[255,255,85]);
        assert.deepEqual(rgb(2,2),[255,85,255]); assert.deepEqual(rgb(6,2),[85,255,85]);
        assert.deepEqual(rgb(10,2),[85,255,255]); assert.deepEqual(rgb(0,3),[85,255,85]);
        assert.deepEqual(rgb(0,4),[85,255,85]);
        p.press('f',{altKey:true}); await p.until(()=>p.rows().some(row=>row.includes('Exit (Alt+X)')));
        for (const [x,y] of [[3,2],[3,3],[3,4],[3,5],[8,6],[4,9]])
          assert.deepEqual(rgb(x,y),[170,0,0],`File mnemonic ${x},${y}`);
        assert.deepEqual(rgb(4,6),[0,0,0],'interior a of Save is not marked');
        p.press('o'); await p.until(()=>p.rows().some(row=>row.includes('Folders'))&&owner.text.context?.text==='*');
        assert.equal(owner.text.context?.text,'*');
        p.press('Escape'); await p.until(()=>owner.text.context?.text===new TextDecoder().decode(bytes));
        p.press('q',{ctrlKey:true}); await p.until(ready);
        assert.ok(p.rows().includes('"/usr/util/edit"'));assert.equal(p.text.consoleScreenActive,false);
        await p.type(`(and (= (length (%edit-documents captured)) 1) (not (ui-text-editor-dirty? (%edit-editor captured))) (let ((snap (vector-ref (%edit-document-info captured) 3))) (and (string=? (vector-ref snap 0) "${name}") (%editor-bytes=? (vector-ref snap 1) (vector-ref (editor-file-snapshot "${name}") 1)))) (string=? (current-directory) "/tmp") "Clean ${path}")`);
        assert.ok(p.rows().includes(`"Clean ${path}"`),p.rows().join('\n'));
        assert.deepEqual(readFixture(p,name),bytes);
      }
      await p.type('(edit "A file.MD")',false); await p.until(()=>owner.selection===2);
      p.machine.interrupt(); await p.until(ready); await p.type('abort');
      assert.equal(p.text.consoleScreenActive,false); assert.equal(owner.text.proxy,null);
    } finally { p.close(); }
  });
  await check('compiled quiet load and headless interactive refusal',async()=>{
    const refused = await transcript(['(procedure? edit)', '(guard (e (#t #t)) (edit) #f)', '(guard (e (#t #t)) (edit "/usr/util/edit/README.md") #f)'], true);
    assert.equal(refused, '> #t\n> #t\n> #t\n> ', refused);
    const output=await transcript(['(load "/usr/util/edit/init.lisp")',
      '(and (procedure? edit-run!) (not (ui-current-application)))',
      '(load "/home/physical-context.lisp")',
      '(define large-probe (edit-acceptance-large-application))',
      '(and (= (length (%edit-documents large-probe)) 9) (every (lambda (doc) (= (ui-text-editor-length (vector-ref doc 0)) 65536)) (%edit-documents large-probe)) (not (ui-current-application)))',
      '(guard (e (else #t)) (edit-run!) #f)'],
      true);
    assert.doesNotMatch(output,/error:/u);assert.equal(output.match(/#t\n/gu)?.length,3,output);
  });
  await check('compiled workbench Continue reproduces incomplete repaint',async()=>{
    const p=prompt();
    try {
      await p.until(()=>p.text.inputActive);
      await p.type('(load "/tmp/workbench.lisp")');
      await p.type('(define app (ui-editor-text-application "/tmp"))');
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>p.text.consoleInput.text.context?.text===''&&p.rows()[1]?.includes('Text editor:'));
      const before=p.cells();
      assert.equal(p.machine.interrupt(),true);
      await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('continue',false);
      await p.until(()=>p.text.consoleInput.selection===2&&p.text.consoleInput.text.context?.text==='');
      const differences=p.cells().filter((cell,i)=>JSON.stringify(cell)!==JSON.stringify(before[i])).length;
      assert.ok(differences>0,'Historical repaint defect did not reproduce; inspect before claiming a fix');
      console.log(`  observed ${differences} changed cells after old workbench Continue`);
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('abort');
    }finally{p.close();}
  });
  await check('compiled EDIT full Continue repaint, modal retention and Abort data',async()=>{
    const p=prompt();
    try {
      await p.until(()=>p.text.inputActive);
      await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define app (edit-application "kept"))');
      await p.type('(define render-serial 0)');
      await p.type('(define render-owned (vector-ref (vector-ref app 9) 3))');
      await p.type('(vector-set! (vector-ref app 9) 3 (lambda (app damage) (render-owned app damage) (set! render-serial (+ render-serial 1)) (set-console-cell! 79 24 (+ 33 (modulo render-serial 80)) color:white color:black)))');
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>p.text.consoleInput.text.context?.text==='kept'&&p.rows()[24]?.includes('untitled'));
      let marker=p.text.cell(79,24);
      p.text.consoleInput.text.commit('X',3);
      await p.until(()=>p.text.consoleInput.text.context?.text==='Xkept'&&p.text.cell(79,24)!==marker);
      const before=p.cells().slice(0,-1);
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('continue',false);
      await p.until(()=>p.text.consoleInput.selection===2&&JSON.stringify(p.cells().slice(0,-1))===JSON.stringify(before));
      marker=p.text.cell(79,24);
      p.press('F1');await p.until(()=>p.rows().some(row=>row.includes('EDIT Controls'))&&p.text.cell(79,24)!==marker);
      const modal=p.cells().slice(0,-1);
      marker=p.text.cell(79,24);
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('continue',false);
      await p.until(()=>p.text.consoleInput.selection===2&&p.text.cell(79,24)!==marker);
      const modalAfter=p.cells().slice(0,-1);
      const changed=modalAfter.flatMap((cell,i)=>JSON.stringify(cell)===JSON.stringify(modal[i])?[]:[{x:i%80,y:Math.floor(i/80),before:modal[i],after:cell}]);
      assert.equal(changed.length,0,JSON.stringify(changed.slice(0,12)));
      p.press('Escape');await p.until(()=>p.text.consoleInput.text.context?.text==='Xkept');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('abort');
      assert.equal(p.text.consoleScreenActive,false);
      assert.equal(p.text.consoleInput.text.proxy,null);
      await p.type('(and (equal? (edit-application-text app) "Xkept") (not (ui-current-application)))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
    }finally{p.close();}
  });
  await check('compiled repeated EDIT launch, resize, tiny refusal and exit restoration',async()=>{
    const p=prompt();
    try {
      await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define refusal (edit-application "preserved"))');
      await p.type('(with-console-screen (lambda () (guard (e (else #t)) (ui-run! refusal) #f)))');
      await p.type('(and (not (ui-started? refusal)) (not (vector-ref refusal 8)) (equal? (edit-application-text refusal) "preserved") (not (vector-ref (ui-model refusal) 3)))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
      await p.type('(console-write-at! 0 0 "CALLER" color:yellow color:red)');
      const caller=p.cells().slice(0,6);
      for(let i=0;i<2;i++){
        await p.type(i===0 ? '(begin (run-file "/usr/util/edit") (if #f #f))' :
          '(begin (ui-run! (edit-application)) (if #f #f))',false);
        await p.until(()=>p.text.consoleInput.selection===2&&p.rows()[24]?.includes('untitled'));
        p.manager.layout(pageOf(312,132));
        await p.until(()=>p.rows().some(row=>row.includes('too small')));
        p.press('x');p.manager.layout(pageOf(640,300));
        await p.until(()=>p.text.consoleInput.text.context?.text===''&&p.rows()[24]?.includes('untitled'));
        p.press('q',{ctrlKey:true});
        await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
        assert.equal(p.text.consoleScreenActive,false);assert.equal(p.text.consoleInput.text.proxy,null);
        assert.deepEqual(p.cells().slice(0,6),caller,'Caller cells/colors survive EDIT screen scope');
      }
    }finally{p.close();}
  });
  await check('compiled EDIT line-local edits and native pointer/wheel routing',async()=>{
    const p=prompt();
    try {
      await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
      const initial='L'.repeat(160)+'\n'+Array.from({length:40},(_,i)=>`; row ${i}\n`).join('');
      await p.type(`(define app (edit-application ${JSON.stringify(initial)}))`);
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>p.text.consoleInput.text.context?.text===initial&&p.rows()[24]?.includes('Col 1'));
      const draw=p.text.setConsoleCell.bind(p.text);
      let drawn=0;const repaired=new Set();
      p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{
        if(x<79&&y>=1&&y<23){drawn++;repaired.add(y);}
        return draw(x,y,glyph,fg,bg);
      };
      p.text.consoleInput.text.commit('X',3);
      await p.until(()=>p.text.consoleInput.text.context?.text==='X'+initial&&p.rows()[24]?.includes('Col 2'));
      assert.equal(drawn,79,'Local typing repairs one document row, not the full viewport');
      assert.deepEqual([...repaired],[1]);
      const pointer=(action,x,y,buttons)=>p.text.consoleInput.admitDevice({
        kind:'pointer',x:x*8+4,y:y*12+6,id:1,pointerType:1,action,button:action===1?0:1,buttons,modifiers:0});
      pointer(2,79,22,1);pointer(3,79,22,0);
      await p.until(()=>p.rows()[1]?.startsWith('; row 0'));
      pointer(2,78,23,1);pointer(3,78,23,0);
      await p.until(()=>p.rows()[1]?.startsWith(' row 0'));
      pointer(2,79,8,1);pointer(1,79,12,1);pointer(3,90,30,0);
      await p.until(()=>p.text.consoleInput.pointer.buttons===0);
      p.text.consoleInput.admitDevice({kind:'wheel',x:16,y:24,dx:0,dy:-3,unit:1,modifiers:0});
      await p.until(()=>p.text.consoleInput.general.length===0&&p.text.consoleInput.text.context?.text==='X'+initial);
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      await p.type('abort');
    }finally{p.close();}
  });
  await check('compiled EDIT overwrite, Go To Line and injected clipboard Continue/Abort',async()=>{
    let shared='',reads=0,writes=0,deny=false,hold=false,finish;
    const backend={available:true,
      async read(){reads++;return hold?new Promise(resolve=>{finish=resolve;}):shared;},
      async write(text){writes++;if(deny)throw {kind:'refused'};shared=text;}};
    const p=prompt(backend),owner=p.text.consoleInput;
    try{
      await p.until(()=>p.text.inputActive);
      await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define app (edit-application "abc\\ndef"))');
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text==='abc\ndef');
      p.press('Insert');await p.until(()=>p.rows()[24]?.includes('OVR'));
      owner.text.commit('X',3);await p.until(()=>owner.text.context?.text==='Xbc\ndef');
      p.press('g',{ctrlKey:true});await p.until(()=>owner.text.context?.text==='1');
      owner.replaceText(owner.text.context,0,1,'2',3);
      await p.until(()=>owner.text.context?.text==='2');p.press('Enter');
      await p.until(()=>owner.text.context?.text==='Xbc\ndef'&&p.rows()[24]?.includes('Ln 2 Col 1'));
      owner.text.commit('Y\nZ',3);await p.until(()=>owner.text.context?.text==='Xbc\nY\nZdef');
      p.press('a',{ctrlKey:true});
      await p.until(()=>owner.text.context?.start===0&&owner.text.context?.end===10);
      p.press('F4');await p.until(()=>writes===1&&p.rows()[24]?.includes('Clipboard: copy'));
      assert.equal(shared,'Xbc\nY\nZdef');assert.equal(reads,0);
      deny=true;p.press('F5');await p.until(()=>p.rows()[24]?.includes('Clipboard refused'));
      assert.equal(owner.text.context.text,'Xbc\nY\nZdef');deny=false;
      p.press('F5');await p.until(()=>owner.text.context?.text==='');
      p.press('z',{ctrlKey:true});await p.until(()=>owner.text.context?.text==='Xbc\nY\nZdef');
      shared='P\r\nQ';p.press('F6');await p.until(()=>owner.text.context?.text==='P\nQ');
      assert.equal(reads,1);
      p.press('v',{ctrlKey:true});
      owner.text.commit('native\n',3);await p.until(()=>owner.text.context?.text==='P\nQnative\n');
      assert.equal(reads,1,'Native paste never performs a second clipboard read');
      hold=true;p.press('F6');await p.until(()=>reads===2&&typeof finish==='function');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('continue',false);finish('joined');
      await p.until(()=>owner.text.context?.text==='P\nQnative\njoined');
      assert.equal(reads,2,'Continue joins the original read');
      finish=undefined;p.press('F6');await p.until(()=>reads===3&&typeof finish==='function');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('abort');finish('late');
      await p.type('(and (not (vector-ref (%edit-editing app) 1)) (equal? (edit-application-text app) "P\\nQnative\\njoined"))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive,false);
    }finally{if(finish)finish('');p.close();}
  });
  await check('compiled EDIT 64K native windows, wide selection and scalar preservation',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    try{
      await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define app (edit-application (make-string 65536 #\\a)))');
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text.length===750&&p.rows()[24]?.includes('Col 1'));
      owner.text.commit('X',3);await p.until(()=>p.rows()[24]?.includes('Document limit'));
      assert.equal(owner.text.context.text,'a'.repeat(750));
      p.press('Insert');await p.until(()=>p.rows()[24]?.includes('OVR'));
      owner.text.commit('X',3);await p.until(()=>owner.text.context?.text.startsWith('Xa'));
      p.press('End',{ctrlKey:true});
      await p.until(()=>p.rows()[24]?.includes('Col 65537')&&owner.text.context?.start===750);
      p.press('Home',{ctrlKey:true,shiftKey:true});
      await p.until(()=>owner.text.context?.text===''&&p.rows()[24]?.includes('Col 1'));
      owner.text.commit('😀',3);
      await p.until(()=>owner.text.context?.text==='😀'&&p.rows()[24]?.includes('Col 2'));
      assert.equal(p.text.cell(0,1),'?','Display fallback never alters the scalar');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('abort');
      await p.type('(and (= (ui-text-editor-length (%edit-editor app)) 1) (= (char->integer (string-ref (edit-application-text app) 0)) 128512))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
    }finally{p.close();}
  });
  await check('compiled EDIT native search/replace, options, tabs and modal recovery',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    const initial='cat cats CAT-cat\tend\n"open\ncontinued\nend"\n42';
    async function field(value){
      await p.until(()=>owner.text.context!==null&&owner.selection===2);
      const context=owner.text.context;
      owner.replaceText(context,0,Array.from(context.text).length,value,3);
      await p.until(()=>owner.text.context?.text===value);p.press('Enter');
    }
    async function searchOption(last){
      p.press('s',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Whole word')));
      p.press('End');if(!last)p.press('ArrowUp');p.press('Enter');
      await p.until(()=>owner.text.context?.text===initial);
    }
    try{
      await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type(`(define app (edit-application ${JSON.stringify(initial)}))`);
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text===initial);
      const clear=p.text.clear.bind(p.text);let clears=0;
      p.text.clear=()=>{clears++;return clear();};
      p.press('F7');await p.until(()=>owner.text.context?.text==='');await field('cat');
      await p.until(()=>owner.text.context?.text===initial&&owner.text.context?.end===3);
      p.press('F8');await p.until(()=>owner.text.context?.start===4);
      await searchOption(true);
      p.press('F8');await p.until(()=>owner.text.context?.start===9);
      p.press('F8',{shiftKey:true});await p.until(()=>owner.text.context?.start===0);
      p.press('F8',{shiftKey:true});await p.until(()=>owner.text.context?.start===13&&p.rows()[24]?.includes('Wrapped'));
      await searchOption(false);
      p.press('F8',{shiftKey:true});await p.until(()=>owner.text.context?.start===0);
      p.press('F8');await p.until(()=>owner.text.context?.start===13);
      await searchOption(false);
      p.press('F9');await p.until(()=>owner.text.context?.text==='cat');await field('cat');
      await p.until(()=>owner.text.context?.text==='');
      owner.text.commit('dog',3);await p.until(()=>owner.text.context?.text==='dog');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('continue',false);await p.until(()=>owner.text.context?.text==='dog');
      p.press('Enter');await p.until(()=>p.rows().some(row=>row.includes('Replace all')));
      p.press('ArrowDown');p.press('Tab');p.press('Enter');
      const replaced='dog cats dog-dog\tend\n"open\ncontinued\nend"\n42';
      await p.until(()=>owner.text.context?.text===replaced&&p.rows()[24]?.includes('Replaced 3'));
      p.press('z',{ctrlKey:true});await p.until(()=>owner.text.context?.text===initial);
      p.press('F9');await p.until(()=>owner.text.context?.text==='cat');await field('cats');
      await p.until(()=>owner.text.context?.text==='dog');p.press('Escape');
      await p.until(()=>owner.text.context?.text===initial);
      p.press('F7');await p.until(()=>owner.text.context?.text==='cat');await field('absent');
      await p.until(()=>owner.text.context?.text===initial&&p.rows()[24]?.includes('Not found'));
      p.press('v',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Show tabs')));
      p.press('End');p.press('Enter');
      await p.until(()=>owner.text.context?.text===initial&&p.text.cell(16,1).charCodeAt(0)===26);
      p.press('v',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Show tabs')));
      p.press('End');p.press('ArrowUp');p.press('Enter');
      await p.until(()=>owner.text.context?.text===initial&&p.text.getCellColor(0,3).fg.g===255);
      assert.equal(p.text.getCellColor(0,3).fg.b,85,'Open string colors its continuation');
      const quote=initial.indexOf('"'),withoutQuote=initial.slice(0,quote)+initial.slice(quote+1);
      owner.replaceText(owner.text.context,quote,quote+1,'',3);
      await p.until(()=>owner.text.context?.text===withoutQuote&&p.text.getCellColor(0,3).fg.b===255);
      p.press('z',{ctrlKey:true});
      await p.until(()=>owner.text.context?.text===initial&&p.text.getCellColor(0,3).fg.b===85);
      assert.equal(clears,0,'Search/modal/menu presentation never clears the console');
      p.press('q',{ctrlKey:true});await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('(and (equal? (edit-application-text app) "cat cats CAT-cat\\tend\\n\\"open\\ncontinued\\nend\\"\\n42") (equal? (vector-ref (%edit-search app) 0) "absent") (not (ui-text-editor-dirty? (%edit-editor app))))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
    }finally{p.close();}
  });
  await check('compiled EDIT workspace panes, pointer capture, resize and Continue/Abort',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    const original='AAAA\n'+Array.from({length:40},(_,i)=>`row${i}\n`).join('');
    async function viewItem(index){
      p.press('v',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Close Pane')));
      const label=['Split','Close Pane','Next Pane'][index],y=p.rows().findIndex(row=>row.includes(label));
      assert.ok(y>=0);const x=p.rows()[y].indexOf(label)+1;
      for(const action of [2,3])owner.admitDevice({kind:'pointer',x:x*8+4,y:y*12+6,
        id:1,pointerType:1,action,button:1,buttons:action===2?1:0,modifiers:0});
      await p.until(()=>!p.rows().some(row=>row.includes('Close Pane'))&&owner.text.context!==null);
    }
    try{
      await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type(`(define app (edit-application ${JSON.stringify(original)}))`);
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text===original);
      p.press('n',{ctrlKey:true});await p.until(()=>owner.text.context?.text===''&&p.rows()[24]?.includes('[2 docs]'));
      owner.text.commit('BBBB',3);await p.until(()=>owner.text.context?.text==='BBBB');
      p.press('F6',{ctrlKey:true,shiftKey:true});await p.until(()=>owner.text.context?.text===original);
      await viewItem(0);await p.until(()=>p.rows()[12]?.includes('Pane 2'));
      await viewItem(2);await p.until(()=>p.rows()[12]?.includes('Pane 2 >'));
      owner.text.commit('X',3);await p.until(()=>owner.text.context?.text==='X'+original&&p.rows()[2]?.startsWith('XAAAA')&&p.rows()[13]?.startsWith('XAAAA'));
      p.press('F6',{ctrlKey:true});await p.until(()=>owner.text.context?.text==='BBBB'&&p.rows()[13]?.startsWith('BBBB'));
      const draw=p.text.setConsoleCell.bind(p.text);let otherWrites=0;
      p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{if(y>=1&&y<12)otherWrites++;return draw(x,y,glyph,fg,bg);};
      owner.text.commit('Y',3);await p.until(()=>owner.text.context?.text==='BBBBY');
      assert.equal(otherWrites,0,'Editing another document must not repaint pane one');
      const pointer=(action,x,y,buttons)=>owner.admitDevice({kind:'pointer',x:x*8+4,y:y*12+6,
        id:1,pointerType:1,action,button:action===1?0:1,buttons,modifiers:0});
      pointer(2,1,2,1);pointer(1,4,30,1);pointer(3,4,30,0);
      await p.until(()=>owner.text.context?.text==='X'+original&&owner.pointer.buttons===0);
      await viewItem(0);await viewItem(0);
      await p.until(()=>p.rows().filter(row=>row.includes('Pane ')).length===4);
      p.manager.layout(pageOf(320,144));await p.until(()=>p.rows().some(row=>row.includes('too small')));
      await viewItem(1);await viewItem(1);
      await p.until(()=>owner.text.context?.text==='X'+original&&!p.rows().some(row=>row.includes('too small')));
      p.manager.layout(pageOf(640,300));
      await p.until(()=>p.rows()[0]?.endsWith('EDIT')&&p.rows()[24]?.includes('[2 docs]')&&
        p.rows()[0].indexOf('EDIT')===p.rows()[0].lastIndexOf('EDIT')&&
        !p.rows().slice(1,24).some(row=>row.includes('Ln '))&&p.rows()[21]?.endsWith('°')&&
        p.machine.host.waitingForFrame);
      const before=p.cells();
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('continue',false);
      try{await p.until(()=>owner.selection===2&&p.machine.host.waitingForFrame&&
        JSON.stringify(p.cells())===JSON.stringify(before));}
      catch(error){
        const after=p.cells();
        console.error('Continue cell differences',before.flatMap((cell,i)=>JSON.stringify(cell)===JSON.stringify(after[i])?[]:[{i,before:cell,after:after[i]}]).slice(0,30));
        throw error;
      }
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('abort');
      await p.type(`(equal? (map (lambda (r) (vector-ref r 0)) (edit-workspace-result app)) (list ${JSON.stringify('X'+original)} "BBBBY"))`);
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive,false);assert.equal(owner.text.proxy,null);
    }finally{p.close();}
  });
  await check('compiled EDIT workspace nine documents, picker and transactional Close All',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    async function closeAll(){
      p.press('f',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Close All')));
      p.press('End');p.press('ArrowUp');p.press('Enter');
      await p.until(()=>p.rows().some(row=>row.includes('Unsaved changes')));
    }
    function discard(){p.press('Tab');p.press('ArrowDown');p.press('Tab');p.press('Enter');}
    try{
      await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define app (edit-application "base"))');await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text==='base');
      owner.text.commit('X',3);await p.until(()=>owner.text.context?.text==='Xbase');
      p.press('n',{ctrlKey:true});await p.until(()=>owner.text.context?.text==='');
      owner.text.commit('second',3);await p.until(()=>owner.text.context?.text==='second');
      await closeAll();discard();await p.until(()=>p.rows()[1]?.startsWith('second')&&p.rows().some(row=>row.includes('Unsaved changes')));
      p.press('Escape');await p.until(()=>owner.text.context?.text==='second');
      await closeAll();p.press('Tab');p.press('Space');p.press('Tab');p.press('Enter');
      await p.until(()=>owner.text.context?.text==='untitled.txt');
      const context=owner.text.context;owner.replaceText(context,0,context.text.length,'/tmp/workspace-first.txt',3);
      await p.until(()=>owner.text.context?.text==='/tmp/workspace-first.txt');p.press('Enter');
      await p.until(()=>p.rows()[1]?.startsWith('second')&&p.rows().some(row=>row.includes('Unsaved changes')));
      discard();await p.until(()=>owner.text.context?.text===''&&!p.rows()[24]?.includes('[2 docs]'));
      assert.equal(new TextDecoder().decode(readFixture(p,'/tmp/workspace-first.txt')),'Xbase');
      for(let i=1;i<9;i++){
        p.press('n',{ctrlKey:true});await p.until(()=>owner.text.context?.text===''&&p.rows()[24]?.includes(`[${i+1} docs]`));
        owner.text.commit(`d${i}`,3);await p.until(()=>owner.text.context?.text===`d${i}`);
      }
      p.press('n',{ctrlKey:true});await p.until(()=>p.rows()[24]?.includes('Workspace refused'));
      assert.equal(owner.text.context.text,'d8');
      p.press('v',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Documents')));
      const y=p.rows().findIndex(row=>row.includes('Documents')),x=p.rows()[y].indexOf('Documents')+1;
      for(const action of [2,3])owner.admitDevice({kind:'pointer',x:x*8+4,y:y*12+6,
        id:1,pointerType:1,action,button:1,buttons:action===2?1:0,modifiers:0});
      await p.until(()=>p.rows().some(row=>row.includes('Select a document')));
      p.press('Home');p.press('Space');p.press('Tab');p.press('Enter');
      await p.until(()=>owner.text.context?.text==='');
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);await p.type('abort');
      await p.type('(and (= (length (edit-workspace-result app)) 9) (equal? (map (lambda (r) (vector-ref r 0)) (edit-workspace-result app)) (list "" "d1" "d2" "d3" "d4" "d5" "d6" "d7" "d8")) (not (vector-ref (%edit-workspace app) 5)))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
    }finally{p.close();}
  });
  await check('compiled EDIT maximum aggregate workspace, bounded copies and measured damage',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    try{
      await p.until(()=>p.text.inputActive);
      await p.type('(load "/usr/util/edit/init.lisp")');
      const prepare=performance.now();
      await p.type('(define app (edit-application (make-string 65536 #\\a)))');
      await p.type('(begin (ui-layout! app \'(80 25)) (do ((i 1 (+ i 1))) ((= i 9)) (%edit-workspace-add! app (cond ((= i 1) (string-append (string-join (vector->list (make-vector 4096 "bbbbbbbbbbbbbbb")) "\\n") "b")) ((= i 2) (make-string 65536 #\\tab)) (else (make-string 65536 (integer->char (+ 97 i))))))) (%edit-workspace-split! app) (%edit-workspace-activate! app (cadr (%edit-panes app))) (%edit-workspace-show! app (car (%edit-documents app))) (%edit-workspace-split! app) (%edit-workspace-activate! app (caddr (%edit-panes app))) (%edit-workspace-show! app (cadr (%edit-documents app))) (%edit-workspace-split! app) (%edit-workspace-activate! app (cadddr (%edit-panes app))) (%edit-workspace-show! app (caddr (%edit-documents app))) (%edit-workspace-activate! app (car (%edit-panes app))) (if #f #f))');
      console.log(`  nine-document preparation: ${(performance.now()-prepare).toFixed(1)}ms (compiled Node host)`);
      await p.type('(define scale-copy-count 0)');
      await p.type('(define scale-large-read-count 0)');
      await p.type('(define scale-text %ui-editor-text)');
      await p.type('(define scale-range %ui-editor-range)');
      await p.type('(define (scale-distinct-buffers? docs) (or (null? docs) (and (every (lambda (other) (not (eq? (vector-ref (vector-ref (car docs) 0) 18) (vector-ref (vector-ref other 0) 18)))) (cdr docs)) (scale-distinct-buffers? (cdr docs)))))');
      const start=performance.now();
      await p.type('(dynamic-wind (lambda () (set! %ui-editor-text (lambda (e) (set! scale-copy-count (+ scale-copy-count 1)) (scale-text e))) (set! %ui-editor-range (lambda (e a b) (when (> (- b a) 750) (set! scale-large-read-count (+ scale-large-read-count 1))) (scale-range e a b)))) (lambda () (ui-run! app)) (lambda () (set! %ui-editor-text scale-text) (set! %ui-editor-range scale-range)))',false);
      await p.until(()=>owner.text.context?.text==='i'.repeat(750)&&p.rows()[24]?.includes('[9 docs]')&&
        p.rows()[2]?.startsWith('iii')&&p.rows()[7]?.startsWith('aaa')&&p.rows()[13]?.startsWith('bbb'));
      console.log(`  four-pane first paint: ${(performance.now()-start).toFixed(1)}ms (includes input readiness)`);
      const draw=p.text.setConsoleCell.bind(p.text);let unrelated=0,documentWrites=0;
      p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{
        if(y>=6&&y<24)unrelated++;
        if(y>=2&&y<5&&x<79)documentWrites++;
        return draw(x,y,glyph,fg,bg);
      };
      p.press('ArrowRight',{shiftKey:true});await p.until(()=>owner.text.context?.end===1);
      unrelated=0;documentWrites=0;
      const edit=performance.now();owner.text.commit('Z',3);
      await p.until(()=>owner.text.context?.text.startsWith('Zii')&&owner.text.context?.start===1);
      console.log(`  64K equal-length edit: ${(performance.now()-edit).toFixed(1)}ms; ${documentWrites} document cell writes; ${unrelated} unrelated-pane writes`);
      assert.equal(unrelated,0);assert.ok(documentWrites<=79,`Unexpected document repair: ${documentWrites}`);
      // Ordinary navigation must keep publishing bounded native windows, even
      // when the logical caret goes far beyond a 750-scalar context.
      p.press('End',{ctrlKey:true});
      await p.until(()=>owner.text.context?.text==='i'.repeat(750)&&owner.text.context?.start===750);
      p.press('Home',{ctrlKey:true});await p.until(()=>owner.text.context?.text.startsWith('Zii')&&owner.text.context?.start===0);
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('abort');
      await p.type('(and (= scale-copy-count 1) (= scale-large-read-count 1) (= (length (%edit-documents app)) 9) (= (length (%edit-panes app)) 4) (scale-distinct-buffers? (%edit-documents app)) (every (lambda (doc) (and (= (ui-text-editor-length (vector-ref doc 0)) 65536) (= (vector-length (vector-ref (vector-ref doc 0) 18)) 65536) (not (vector-ref (vector-ref doc 4) 8)) (not (vector-ref (vector-ref doc 5) 1)))) (%edit-documents app)) (= (vector-length (vector-ref (vector-ref (cadr (%edit-documents app)) 0) 15)) 4096) (= (vector-length (vector-ref (vector-ref (caddr (%edit-documents app)) 0) 23)) 65536) (char=? (%ui-editor-char (vector-ref (list-ref (%edit-documents app) 8) 0) 0) #\\Z) (not (vector-ref (%edit-workspace app) 5)))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
      assert.equal(p.text.consoleScreenActive,false);assert.equal(owner.text.proxy,null);
      console.log('  589824 stored scalars; zero ordinary full-text copies; one explicit cleanup copy');
    }finally{p.close();}
  });
  await check('compiled EDIT maximum syntax propagation, rejoin and repaint timing',async()=>{
    for(const longLine of [false,true]){
      const p=prompt(),owner=p.text.consoleInput,lines=longLine?1:4096;
      const source=longLine?'"'+'a'.repeat(65535):
        '"'+Array.from({length:4096},()=> 'a'.repeat(15)).join('\n').slice(1)+'a';
      try{
        await p.until(()=>p.text.inputActive);await p.type('(load "/usr/util/edit/init.lisp")');
        await p.type(longLine?'(define app (edit-application (string-append "\\\"" (make-string 65535 #\\a))))':
          '(define app (edit-application (string-append "\\\"" (substring (string-join (vector->list (make-vector 4096 "aaaaaaaaaaaaaaa")) "\\n") 1) "a")))');
        await p.type('(vector-set! (ui-model app) 2 #t)');
        await p.type('(define syntax-row-counts (make-vector 4 0))');
        await p.type('(define syntax-parse %ui-syntax-line)');
        // Test-only callback/driver receipts, outside the measured document.
        // A render exit alone is not a flush or a completed fresh-frame wait.
        const exits=new Map(),boundaries=new Map();
        const receiptDraw=p.text.setConsoleCell.bind(p.text);
        p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{
          const result=receiptDraw(x,y,glyph,fg,bg);
          if(x===79&&y===24){
            const revision=owner.text.context?.revision;
            if(typeof revision==='bigint'&&glyph>=41&&glyph<=44)exits.set(glyph-40,revision);
            if(typeof revision==='bigint'&&glyph>=81&&glyph<=84&&exits.has(glyph-80)&&
              exits.get(glyph-80)===revision)boundaries.set(glyph-80,revision);
          }
          return result;
        };
        const completed=(serial,previous)=>boundaries.has(serial)&&
          boundaries.get(serial)===owner.text.context?.revision&&
          (previous===undefined||boundaries.get(serial)>previous);
        await p.type('(define syntax-render-serial 0)');
        await p.type('(define syntax-render-owned (vector-ref (vector-ref app 9) 3))');
        await p.type('(define syntax-driver-owned ui-driver)');
        await p.type('(vector-set! (vector-ref app 9) 3 (lambda (app damage) (syntax-render-owned app damage) (set! syntax-render-serial (+ syntax-render-serial 1)) (set-console-cell! 79 24 (+ 40 syntax-render-serial) color:white color:black)))');
        const cold=performance.now();
        await p.type('(dynamic-wind (lambda () (set! ui-driver (lambda (size clock read-events wait flush) (syntax-driver-owned size clock read-events (lambda () (wait) (set-console-cell! 79 24 (+ 80 syntax-render-serial) color:white color:black) (console-flush)) flush))) (set! %ui-syntax-line (lambda (text state) (let ((i (vector-ref (%edit-editor app) 21))) (when (< i 4) (vector-set! syntax-row-counts i (+ 1 (vector-ref syntax-row-counts i))))) (syntax-parse text state)))) (lambda () (ui-run! app)) (lambda () (set! ui-driver syntax-driver-owned) (set! %ui-syntax-line syntax-parse)))',false);
        await p.until(()=>completed(1)&&owner.text.context?.text===source.slice(0,750)&&p.text.getCellColor(5,1).fg.b===85&&
          (longLine||p.text.getCellColor(0,22).fg.b===85));
        const coldRevision=boundaries.get(1);
        const coldMs=performance.now()-cold;
        const draw=p.text.setConsoleCell.bind(p.text);let documentWrites=0,clears=0;
        p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{if(x<79&&y>=1&&y<23)documentWrites++;return draw(x,y,glyph,fg,bg);};
        const clear=p.text.clear.bind(p.text);p.text.clear=()=>{clears++;return clear();};
        const full=performance.now();owner.replaceText(owner.text.context,0,1,'a',3);
        await p.until(()=>completed(2,coldRevision)&&owner.text.context?.text.startsWith('aaa')&&p.text.getCellColor(5,1).fg.b===255&&
          (longLine||p.text.getCellColor(0,22).fg.b===255));
        const fullMs=performance.now()-full,fullWrites=documentWrites;
        assert.equal(fullWrites,longLine?79:79*22,'Syntax repair is clipped to the visible document rows');
        const fullRevision=boundaries.get(2);
        documentWrites=0;const undo=performance.now();p.press('z',{ctrlKey:true});
        await p.until(()=>completed(3,fullRevision)&&owner.text.context?.text.startsWith('"aa')&&p.text.getCellColor(5,1).fg.b===85&&
          (longLine||p.text.getCellColor(0,22).fg.b===85));
        const undoMs=performance.now()-undo;
        assert.equal(documentWrites,longLine?79:79*22);
        const undoRevision=boundaries.get(3);
        documentWrites=0;const local=performance.now();owner.replaceText(owner.text.context,1,2,'b',3);
        await p.until(()=>completed(4,undoRevision)&&owner.text.context?.text.startsWith('"ba')&&p.text.cell(1,1)==='b'&&p.text.getCellColor(5,1).fg.b===85);
        const localMs=performance.now()-local;
        assert.equal(documentWrites,79,'Stable outgoing syntax state rejoins without repainting the viewport');
        assert.equal(clears,0);
        console.log(`  ${longLine?'65536-scalar line':'65536 scalars / 4096 lines'}: first syntax paint ${coldMs.toFixed(1)}ms; propagation ${fullMs.toFixed(1)}ms (${fullWrites} cells); Undo ${undoMs.toFixed(1)}ms; local repair ${localMs.toFixed(1)}ms (79 cells), compiled Node host`);
        p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);await p.type('abort');
        await p.type(`(and (equal? syntax-row-counts (vector ${lines} ${lines} ${lines} 1)) (= (ui-text-editor-length (%edit-editor app)) 65536) (= (vector-length (vector-ref (%edit-editor app) 15)) ${lines}) (char=? (%ui-editor-char (%edit-editor app) 0) #\\") (char=? (%ui-editor-char (%edit-editor app) 1) #\\b) (ui-text-editor-dirty? (%edit-editor app)))`);
        assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
        assert.equal(p.text.consoleScreenActive,false);assert.equal(owner.text.proxy,null);
      }finally{p.close();}
    }
  });
  await check('compiled EDIT startup and final-cell menu chrome',async()=>{
    for(const large of [false,true]){
      const p=prompt();
      try {
        if(large)p.manager.layout(pageOf(1600,1200));
        await p.until(()=>p.text.inputActive);
        let start=performance.now();
        await p.type('(load "/usr/util/edit/init.lisp")');
        const load=performance.now()-start;
        start=performance.now();await p.type('(define app (edit-application))');
        const construct=performance.now()-start;
        start=performance.now();await p.type('(begin (ui-run! app) (if #f #f))',false);
        await p.until(()=>p.text.consoleInput.selection===2&&p.rows()[0]?.includes('EDIT')&&p.rows().at(-1)?.includes('untitled'));
        const firstPaint=performance.now()-start;
        console.log(`  ${p.text.cols}x${p.text.rows}: load ${load.toFixed(1)}ms; construct ${construct.toFixed(1)}ms; start/first paint ${firstPaint.toFixed(1)}ms (Node host, not Tauri)`);
        const draw=p.text.setConsoleCell.bind(p.text);const header=[];
        p.text.setConsoleCell=(x,y,glyph,fg,bg)=>{
          if(y===0&&x===2)header.push(glyph);
          return draw(x,y,glyph,fg,bg);
        };
        p.press('F10');await p.until(()=>p.rows().some(row=>row.includes('Exit (Alt+X)')));
        assert.ok(header.length>0,'Observed actual header writes');
        assert.ok(!header.includes(32),`Menu heading temporarily blanked: ${header}`);
        p.press('ArrowRight');await p.until(()=>p.rows().some(row=>row.includes('Select All')));
        assert.ok(!header.includes(32),'Switching pull-downs must retain final heading labels');
        // Both the menu and the empty document publish ''. Wait for the editor's new revision.
        const menuRevision=p.text.consoleInput.text.context?.revision;
        assert.equal(typeof menuRevision,'bigint','Expected the active menu text context');
        p.press('Escape');
        await p.until(()=>{
          const context=p.text.consoleInput.text.context;
          return context?.text===''&&context.revision>menuRevision;
        });
        p.text.consoleInput.text.commit('x',3);
        await p.until(()=>p.text.consoleInput.text.context?.text==='x'&&p.rows().at(-1)?.includes('Col 2'));
        header.length=0;
        p.press('Home');await p.until(()=>p.text.consoleInput.text.context?.start===0&&p.rows().at(-1)?.includes('Col 1'));
        assert.equal(header.length,0,'Caret-only damage must not repaint the menu heading row');
        p.press('q',{ctrlKey:true});await p.until(()=>p.rows().some(row=>row.includes('Unsaved changes')));
        p.press('Escape');await p.until(()=>p.text.consoleInput.text.context?.text==='x');
        p.press('z',{ctrlKey:true});await p.until(()=>p.text.consoleInput.text.context?.text==='');
        p.press('q',{ctrlKey:true});await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
        start=performance.now();
        await p.type('(begin (edit-run!) (if #f #f))',false);
        await p.until(()=>p.text.consoleInput.selection===2&&p.rows()[0]?.includes('EDIT')&&p.rows().at(-1)?.includes('untitled'));
        console.log(`  warm edit-run!: ${(performance.now()-start).toFixed(1)}ms (Node host)`);
        p.press('q',{ctrlKey:true});await p.until(()=>p.text.inputActive&&p.text.consoleInput.selection===0);
      }finally{p.close();}
    }
  });
  await check('compiled EDIT native file dialogs, formats, overwrite cancellation and external conflict',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    const original=new TextEncoder().encode('\ufeffone\r\ntwo');
    async function filename(path){
      await p.until(()=>owner.text.context!==null&&owner.text.context.text!==''&&owner.selection===2);
      const context=owner.text.context;
      owner.replaceText(context,0,context.text.length,path,3);
      await p.until(()=>owner.text.context?.text===path);
      p.press('Enter');
    }
    try{
      await p.until(()=>p.text.inputActive);
      writeFixture(p,'/tmp/edit.txt',original);
      writeFixture(p,'/tmp/exists.txt',new TextEncoder().encode('precious'));
      await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define app (edit-application))');
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.selection===2&&owner.text.context?.text===''&&
        p.rows()[24]?.includes('untitled')&&p.machine.host.waitingForFrame);
      p.press('F2');await p.until(()=>owner.text.context?.text==='*');
      await filename('/tmp/edit.txt');
      await p.until(()=>owner.text.context?.text==='one\ntwo'&&p.rows()[24]?.includes('CRLF'));
      owner.text.commit('X',3);await p.until(()=>owner.text.context?.text==='Xone\ntwo');
      p.press('F3');
      await p.until(()=>new TextDecoder('utf-8',{ignoreBOM:true}).decode(readFixture(p,'/tmp/edit.txt'))==='\ufeffXone\r\ntwo'&&owner.text.context?.text==='Xone\ntwo');
      assert.deepEqual(readFixture(p,'/tmp/.wdos-editor-backup-1/original'),original);
      p.press('F3',{shiftKey:true});
      await p.until(()=>owner.text.context?.text==='/tmp/edit.txt');
      await filename('/tmp/exists.txt');await p.until(()=>p.rows().some(row=>row.includes('Confirm overwrite')));
      p.press('Escape');await p.until(()=>owner.text.context?.text==='/tmp/exists.txt');
      p.press('Escape');await p.until(()=>owner.text.context?.text==='Xone\ntwo');
      await p.until(()=>p.text.getCellColor(1,1).bg.r===170);
      assert.equal(new TextDecoder().decode(readFixture(p,'/tmp/exists.txt')),'precious');
      owner.text.commit('Y',3);await p.until(()=>owner.text.context?.text==='XYone\ntwo');
      writeFixture(p,'/tmp/edit.txt',new TextEncoder().encode('OUTSIDE'));
      p.press('F3');await p.until(()=>p.rows()[24]?.includes('Save failed'));
      assert.equal(owner.text.context.text,'XYone\ntwo');
      assert.equal(new TextDecoder().decode(readFixture(p,'/tmp/edit.txt')),'OUTSIDE');
      p.press('F3',{shiftKey:true});await p.until(()=>owner.text.context?.text==='/tmp/edit.txt');
      await filename('/tmp/edit-copy.txt');
      await p.until(()=>owner.text.context?.text==='XYone\ntwo'&&p.rows()[24]?.includes('edit-copy.txt'));
      assert.equal(new TextDecoder('utf-8',{ignoreBOM:true}).decode(readFixture(p,'/tmp/edit-copy.txt')),'\ufeffXYone\r\ntwo');
      p.press('q',{ctrlKey:true});await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('(and (equal? (edit-application-text app) "XYone\\ntwo") (equal? (vector-ref (edit-application-result app) 4) "/tmp/edit-copy.txt") (not (ui-current-application)))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
    }finally{p.close();}
  });
  await check('compiled EDIT dirty Save/Discard/Cancel and mixed-ending confirmation',async()=>{
    const p=prompt(),owner=p.text.consoleInput;
    try{
      await p.until(()=>p.text.inputActive);
      writeFixture(p,'/tmp/mixed.txt',new TextEncoder().encode('a\r\nb\n'));
      await p.type('(load "/usr/util/edit/init.lisp")');
      await p.type('(define app (edit-application))');
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text==='');
      owner.text.commit('draft',3);await p.until(()=>owner.text.context?.text==='draft');
      p.press('q',{ctrlKey:true});await p.until(()=>p.rows().some(row=>row.includes('Unsaved changes')));
      p.press('Escape');await p.until(()=>owner.text.context?.text==='draft');
      p.press('f',{altKey:true});await p.until(()=>p.rows().some(row=>row.includes('Close')));
      p.press('ArrowDown');p.press('ArrowDown');p.press('Enter');
      await p.until(()=>p.rows().some(row=>row.includes('Discard changes')));
      p.press('Tab');p.press('ArrowDown');p.press('Tab');p.press('Enter');
      // A non-text choice modal can already publish an empty context and the
      // old untitled status. Even final cells precede the completed input batch:
      // wait for the real application frame wait after Close, not just pixels,
      // or F2 can belong to the already-read tail discarded at that boundary.
      await p.until(()=>owner.selection===2&&owner.text.context?.text===''&&
        p.rows()[24]?.includes('Document(s) closed.')&&
        !p.rows().some(row=>row.includes('Unsaved changes')||row.includes('Discard changes'))&&
        p.machine.host.waitingForFrame);
      p.press('F2');await p.until(()=>owner.text.context?.text==='*');
      owner.replaceText(owner.text.context,0,1,'/tmp/mixed.txt',3);
      await p.until(()=>owner.text.context?.text==='/tmp/mixed.txt');p.press('Enter');
      await p.until(()=>owner.text.context?.text==='a\nb\n'&&p.rows()[24]?.includes('mixed'));
      owner.text.commit('X',3);await p.until(()=>owner.text.context?.text==='Xa\nb\n');
      p.press('F3');await p.until(()=>p.rows().some(row=>row.includes('Mixed line endings')));
      p.press('Escape');await p.until(()=>owner.text.context?.text==='Xa\nb\n');
      assert.equal(new TextDecoder().decode(readFixture(p,'/tmp/mixed.txt')),'a\r\nb\n');
      p.press('F3');await p.until(()=>p.rows().some(row=>row.includes('Mixed line endings')));
      p.press('Tab');p.press('Enter');
      await p.until(()=>owner.text.context?.text==='Xa\nb\n'&&new TextDecoder().decode(readFixture(p,'/tmp/mixed.txt'))==='Xa\r\nb\r\n');
      p.press('q',{ctrlKey:true});await p.until(()=>p.text.inputActive&&owner.selection===0);
      assert.equal(p.text.consoleScreenActive,false);
      writeFixture(p,'/tmp/mixed.txt',new TextEncoder().encode('a\r\nb\n'));
      await p.type('(begin (ui-run! app) (if #f #f))',false);
      await p.until(()=>owner.text.context?.text==='Xa\nb\n');
      p.press('F2');await p.until(()=>owner.text.context?.text==='*');
      owner.replaceText(owner.text.context,0,1,'/tmp/mixed.txt',3);
      await p.until(()=>owner.text.context?.text==='/tmp/mixed.txt');p.press('Enter');
      await p.until(()=>owner.text.context?.text==='a\nb\n');
      owner.text.commit('Y',3);await p.until(()=>owner.text.context?.text==='Ya\nb\n');
      p.press('F3');await p.until(()=>p.rows().some(row=>row.includes('Mixed line endings')));
      p.machine.interrupt();await p.until(()=>p.text.inputActive&&owner.selection===0);
      await p.type('abort');
      await p.type('(and (not (vector-ref (%edit-document-info app) 8)) (equal? (edit-application-text app) "Ya\\nb\\n"))');
      assert.ok(p.rows().some(row=>row==='#t'),p.rows().join('\n'));
      assert.equal(new TextDecoder().decode(readFixture(p,'/tmp/mixed.txt')),'a\r\nb\n');
    }finally{p.close();}
  });
}
if(!passed)throw new Error('No EDIT groups matched the requested filters.');
console.log(`${passed} EDIT groups passed; no physical/OS clipboard acceptance claimed.`);
