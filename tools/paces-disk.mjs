/**
 * The disk slot and the host key (TODO-TAURI.md, section 3).
 *
 * `/home` is a slot, as Mini Micro's `/usr` is: it shows the app's store or a
 * folder, and swapping one for the other is a remount, never a copy. The host
 * key, Right Ctrl, makes the chord held with it the page's, so host+O can
 * choose the folder without taking a key from a program. Both are checked
 * here headlessly, against a fake event target and trees in memory.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { MemoryProvider } from '../src/fs/providers/memory.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { Vfs } from '../src/fs/vfs.js';
import {
  HOST_KEY,
  HOST_KEY_STORAGE,
  hostKeyRefusal,
  keyName,
  listenForHostKey,
  saveHostKey,
  savedHostKey,
} from '../src/os/host-key.js';
import { browserFolders, createHomeDisk, desktopFolders } from '../src/os/disk.js';
import { openHome } from '../src/os/home.js';
import { createPromptCommand } from '../src/os/prompt-command.js';
import { createSessionSave } from '../src/os/session-save.js';

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} one entry per check */
const results = [];

/**
 * Run one check and record its outcome instead of throwing.
 *
 * @param {string} name what the check proves
 * @param {() => void | Promise<void>} fn the check; it throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  const finish = beginCheck(`disk / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({ name, status: 'fail', error: error instanceof Error ? error : new Error(String(error)) });
  } finally {
    finish();
  }
}

/** @param {string} text @returns {Uint8Array} its UTF-8 bytes */
const bytes = (text) => new TextEncoder().encode(text);

/* ---------------------------------------------------------------- host key */

/**
 * A window in miniature: listeners by type, and a way to send it an event
 * the way the browser would, capture listeners first.
 */
function fakeWindow() {
  /** @type {Map<string, ((event: any) => void)[]>} */
  const listeners = new Map();
  return {
    addEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== listener));
    },
    /**
     * Send an event; a later listener (the console's) runs only when no
     * earlier one stopped it.
     *
     * @param {string} type the event's type
     * @param {Record<string, unknown>} [fields] its fields
     * @returns {{ stopped: boolean, prevented: boolean }} what the listeners did
     */
    send(type, fields = {}) {
      const event = {
        ...fields,
        stopped: false,
        prevented: false,
        stopImmediatePropagation() {
          this.stopped = true;
        },
        preventDefault() {
          this.prevented = true;
        },
      };
      for (const listener of listeners.get(type) ?? []) {
        if (event.stopped) break;
        listener(event);
      }
      return { stopped: event.stopped, prevented: event.prevented };
    },
    count(/** @type {string} */ type) {
      return (listeners.get(type) ?? []).length;
    },
  };
}

await check('a chord held with Right Ctrl is the page\'s, and runs its action', () => {
  const window = fakeWindow();
  const ran = /** @type {string[]} */ ([]);
  listenForHostKey({ target: window, actions: { o: () => ran.push('o') } });
  window.send('keydown', { code: HOST_KEY, key: 'Control', ctrlKey: true });
  const chord = window.send('keydown', { code: 'KeyO', key: 'o', ctrlKey: true });
  assert.deepEqual(ran, ['o']);
  assert.equal(chord.stopped, true, 'the console never sees it');
  assert.equal(chord.prevented, true, "and the browser's own Ctrl+O does not run");
});

await check('a chord with no action is still the page\'s: no program sees it', () => {
  const window = fakeWindow();
  listenForHostKey({ target: window, actions: {} });
  window.send('keydown', { code: HOST_KEY });
  assert.equal(window.send('keydown', { code: 'KeyX', key: 'x', ctrlKey: true }).stopped, true);
});

await check('Left Ctrl is not the host key: its chords stay the programs\'', () => {
  const window = fakeWindow();
  const ran = /** @type {string[]} */ ([]);
  listenForHostKey({ target: window, actions: { o: () => ran.push('o') } });
  window.send('keydown', { code: 'ControlLeft', key: 'Control', ctrlKey: true });
  const chord = window.send('keydown', { code: 'KeyO', key: 'o', ctrlKey: true });
  assert.deepEqual(ran, []);
  assert.equal(chord.stopped, false);
});

await check('letting Right Ctrl go, or leaving the window, ends the chord', () => {
  const window = fakeWindow();
  const ran = /** @type {string[]} */ ([]);
  const key = listenForHostKey({ target: window, actions: { o: () => ran.push('o') } });
  window.send('keydown', { code: HOST_KEY });
  assert.equal(key.held, true);
  window.send('keyup', { code: HOST_KEY });
  assert.equal(key.held, false);
  assert.equal(window.send('keydown', { code: 'KeyO', key: 'o' }).stopped, false, 'a plain o types');
  window.send('keydown', { code: HOST_KEY });
  window.send('blur');
  assert.equal(key.held, false, 'a release in another window sends no keyup here');
  assert.deepEqual(ran, []);
});

await check('a held chord runs once, not once per repeat', () => {
  const window = fakeWindow();
  const ran = /** @type {string[]} */ ([]);
  listenForHostKey({ target: window, actions: { o: () => ran.push('o') } });
  window.send('keydown', { code: HOST_KEY });
  window.send('keydown', { code: 'KeyO', key: 'o' });
  const repeat = window.send('keydown', { code: 'KeyO', key: 'O', repeat: true });
  assert.deepEqual(ran, ['o'], 'case does not matter, and a repeat does not run it again');
  assert.equal(repeat.stopped, true, 'though the repeat is the page\'s too');
});

await check('G5 configured Host+S owns repeat/release even after host up, and new press runs once',()=>{
  for(const code of [HOST_KEY,'Insert','ContextMenu']) {
    const window=fakeWindow();let saves=0;
    listenForHostKey({target:window,code,actions:{s:()=>{saves++;}}});
    const events=/** @type {string[]} */([]);
    window.addEventListener('keydown',e=>events.push(e.code));
    window.addEventListener('keyup',e=>events.push(e.code));
    window.send('keydown',{code});
    window.send('keydown',{code:'KeyS',key:'s'});
    window.send('keydown',{code:'KeyS',key:'s'});
    window.send('keyup',{code});
    assert.equal(window.send('keydown',{code:'KeyS',key:'s',repeat:true}).stopped,true);
    assert.equal(window.send('keyup',{code:'KeyS',key:'s'}).stopped,true);
    assert.equal(saves,1);assert.deepEqual(events,[]);
    window.send('keydown',{code});
    window.send('keydown',{code:'KeyS',key:'s'});
    window.send('keyup',{code:'KeyS',key:'s'});
    assert.equal(saves,2);
    window.send('blur');
    assert.equal(window.send('keydown',{code:'KeyS',key:'s',ctrlKey:true}).stopped,false);
  }
});

await check('G5 shared session Save serializes toolbar/host, skips stale downloads and recovers refusals',async()=>{
  let supported=true,ok=true,reads=0,downloads=0,lists=0;
  const errors=/** @type {string[]} */([]);
  let release=()=>{};
  let hold=true;
  const save=createSessionSave({closeMenus:()=>{},supported:()=>supported,
    command:async line=>{
      assert.equal(line,'(save "/home/session.wdimg")');
      if(hold)await new Promise(resolve=>{release=()=>resolve(true);});
      return ok;
    },read:async()=>{reads++;return new Uint8Array([1,2,3]);},
    download:bytes=>{assert.deepEqual([...bytes],[1,2,3]);downloads++;},
    list:async()=>{lists++;},failure:async(_what,error)=>{errors.push(String(error));}});
  const first=save();await save();assert.match(errors[0]??'',/still running/);
  release();await first;assert.deepEqual([reads,downloads,lists],[1,1,1]);
  hold=false;ok=false;await save();assert.deepEqual([reads,downloads,lists],[1,1,1]);
  supported=false;await save();assert.match(errors.at(-1)??'',/compiled/);
  supported=true;ok=true;await save();assert.deepEqual([reads,downloads,lists],[2,2,2]);
});

await check('G5 protected prompt command refuses busy/reference contexts without submitting or changing input',async()=>{
  let state='prompt',typing=/** @type {string|null} */(''),status='running',supported=true,submitted=0;
  const command=createPromptCommand({state:()=>state,typing:()=>typing,status:()=>status,
    supported:()=>supported,submit:()=>{submitted++;}});
  for(const next of ['application-input','debugger-input','continuation','executing','starting']) {
    state=next;await assert.rejects(command('(save "/home/session.wdimg")'),/busy/);
  }
  state='prompt';typing='(user draft';
  await assert.rejects(command('save'),/half typed/);assert.equal(typing,'(user draft');
  typing=null;await assert.rejects(command('save'),/busy/);
  typing='';status='halted';await assert.rejects(command('save'),/busy/);
  status='running';supported=false;await assert.rejects(command('save'),/compiled/);
  assert.equal(submitted,0);
});
await check('G5 protected prompt command serializes effects and never reports debugger/abort/fault as success',async()=>{
  let state='prompt',typing=/** @type {string|null} */(''),failures=0,mode='success',status='running';
  let count=0;
  const command=createPromptCommand({state:()=>state,typing:()=>typing,status:()=>status,
    supported:()=>true,failureVersion:()=>failures,submit:()=>{count++;state='executing';typing=null;},
    wait:async()=>{
      await assert.rejects(command('second'),/busy/);
      if(mode==='fault'){status='halted';return;}
      if(mode==='debugger'){state='debugger-input';return;}
      if(mode==='abort')failures++;
      state='prompt';typing='';
    }});
  assert.equal(await command('save'),true);
  mode='abort';assert.equal(await command('save'),false);
  mode='debugger';assert.equal(await command('save'),false);
  state='prompt';typing='';mode='fault';
  await assert.rejects(command('save'),/stopped/);
  assert.equal(count,4);
});

await check('another key can be the host key, and Right Ctrl is then the programs\'', () => {
  const window = fakeWindow();
  const ran = /** @type {string[]} */ ([]);
  const key = listenForHostKey({ target: window, code: 'AltRight', actions: { o: () => ran.push('o') } });
  window.send('keydown', { code: 'ControlRight', key: 'Control' });
  assert.equal(window.send('keydown', { code: 'KeyO', key: 'o', ctrlKey: true }).stopped, false, 'Right Ctrl+O is a program\'s');
  window.send('keyup', { code: 'ControlRight' });
  const press = window.send('keydown', { code: 'AltRight', key: 'AltGraph' });
  assert.equal(press.stopped, true, 'the host key itself reaches no program either');
  // AltGr+O types ó on some layouts: the action goes by the physical key.
  window.send('keydown', { code: 'KeyO', key: 'ó', altKey: true, ctrlKey: true });
  assert.deepEqual(ran, ['o']);
  window.send('keyup', { code: 'AltRight' });
  key.set('ContextMenu');
  assert.equal(key.code, 'ContextMenu');
  window.send('keydown', { code: 'ContextMenu', key: 'ContextMenu' });
  window.send('keydown', { code: 'KeyO', key: 'o' });
  assert.deepEqual(ran, ['o', 'o'], 'and set() changes it while the page runs');
});

await check('learn() takes the next key, which no program sees; Escape keeps the old one', async () => {
  const window = fakeWindow();
  const key = listenForHostKey({ target: window, actions: {} });
  const learned = key.learn();
  const press = window.send('keydown', { code: 'AltRight', key: 'AltGraph' });
  assert.deepEqual(await learned, { code: 'AltRight' });
  assert.equal(press.stopped, true);
  assert.equal(key.code, HOST_KEY, 'learning a key does not make it the host key: the page decides');

  const refused = key.learn();
  window.send('keydown', { code: 'KeyQ', key: 'q' });
  assert.deepEqual(await refused, { refused: "Q types, so it is the programs'" });

  const cancelled = key.learn();
  assert.equal(window.send('keydown', { code: 'Escape', key: 'Escape' }).stopped, true);
  assert.equal(await cancelled, null);
  assert.equal(window.send('keydown', { code: 'KeyQ', key: 'q' }).stopped, false, 'and then keys are the programs\' again');
});

await check('a key a program needs, or one that types, cannot be the host key', () => {
  for (const code of ['ControlLeft', 'ShiftRight', 'AltLeft', 'MetaLeft', 'Enter', 'Escape', 'Tab', 'ArrowUp']) {
    assert.notEqual(hostKeyRefusal({ code, key: code }), null, code);
  }
  assert.match(String(hostKeyRefusal({ code: 'Digit7', key: '7' })), /^7 types/u);
  for (const code of ['ControlRight', 'AltRight', 'ContextMenu', 'ScrollLock', 'Pause', 'Insert', 'F12', 'CapsLock']) {
    assert.equal(hostKeyRefusal({ code, key: code }), null, code);
  }
  assert.equal(keyName('ContextMenu'), 'Menu');
  assert.equal(keyName('AltRight'), 'Right Alt');
  assert.equal(keyName('F12'), 'F12');
});

await check('the chosen key is kept for the next visit, and a bad one falls back to Right Ctrl', () => {
  const kept = new Map();
  const storage = {
    getItem: (/** @type {string} */ name) => kept.get(name) ?? null,
    setItem: (/** @type {string} */ name, /** @type {string} */ value) => void kept.set(name, value),
  };
  assert.equal(savedHostKey(storage), HOST_KEY, 'nothing chosen is Right Ctrl');
  assert.equal(saveHostKey(storage, 'AltRight'), true);
  assert.equal(kept.get(HOST_KEY_STORAGE), 'AltRight');
  assert.equal(savedHostKey(storage), 'AltRight');
  kept.set(HOST_KEY_STORAGE, 'ShiftLeft');
  assert.equal(savedHostKey(storage), HOST_KEY, 'a key that may not be the host key is not taken from storage');
  const refusing = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(savedHostKey(refusing), HOST_KEY);
  assert.equal(saveHostKey(refusing, 'AltRight'), false, 'a refusal says the key lasts only this visit');
  assert.equal(saveHostKey(null, 'AltRight'), false);
});

await check('dispose takes every listener away', () => {
  const window = fakeWindow();
  const key = listenForHostKey({ target: window, actions: {} });
  key.dispose();
  assert.equal(window.count('keydown') + window.count('keyup') + window.count('blur'), 0);
});

/* ----------------------------------------------------------------- remount */

/**
 * A tree with `/` and a `/home` holding one file of its own.
 *
 * @param {string} said what `/home/note.txt` says
 * @returns {{ vfs: Vfs, home: MemoryProvider }} the tree and its `/home`
 */
function treeWithHome(said) {
  const home = new MemoryProvider();
  const vfs = new Vfs().mount('/', new MemoryProvider()).mount('/home', home);
  const fd = /** @type {number} */ (vfs.open('/home/note.txt', OPEN.write | OPEN.create));
  vfs.write(fd, bytes(said));
  vfs.close(fd);
  return { vfs, home };
}

/** @param {Vfs} vfs @param {string} path @returns {string | number} the file's text, or the status */
function readAll(vfs, path) {
  const fd = vfs.open(path, OPEN.read);
  if (typeof fd !== 'number' || fd < 0) return /** @type {number} */ (fd);
  const buffer = new Uint8Array(256);
  const count = /** @type {number} */ (vfs.read(fd, buffer));
  vfs.close(fd);
  return new TextDecoder().decode(buffer.subarray(0, count));
}

await check('a remount swaps the disk at /home, copying nothing', () => {
  const { vfs, home } = treeWithHome('on the store');
  const folder = new MemoryProvider();
  assert.equal(vfs.remount('/home', folder), home, 'it hands back the disk it replaced');
  assert.equal(readAll(vfs, '/home/note.txt'), STATUS.notFound, 'the new disk is not a copy of the old');
  assert.equal(vfs.remount('/home', home), folder);
  assert.equal(readAll(vfs, '/home/note.txt'), 'on the store', 'and swapping back shows the old files again');
});

await check('a file open on the old disk keeps working until it is closed', () => {
  const { vfs, home } = treeWithHome('kept');
  const fd = /** @type {number} */ (vfs.open('/home/note.txt', OPEN.read | OPEN.write));
  vfs.remount('/home', new MemoryProvider());
  const buffer = new Uint8Array(16);
  assert.equal(vfs.read(fd, buffer), 4);
  assert.equal(new TextDecoder().decode(buffer.subarray(0, 4)), 'kept');
  assert.equal(vfs.close(fd), STATUS.ok);
  assert.equal(home.openHandles ?? 0, 0, 'and the close reached the old disk');
});

await check('remount refuses a path with nothing mounted, and a provider that is not one', () => {
  const { vfs } = treeWithHome('x');
  assert.throws(() => vfs.remount('/mnt/host', new MemoryProvider()), RangeError);
  assert.throws(() => vfs.remount('/home', /** @type {any} */ ({ open() {} })), TypeError);
  assert.equal(readAll(vfs, '/home/note.txt'), 'x', 'and a refused remount leaves the disk in place');
});

/* -------------------------------------------------------------- the slot */

/**
 * A backend over trees in memory, recording what the slot asked of it.
 *
 * @param {object} [options] what it answers
 * @param {import('../src/os/disk.js').Chosen} [options.chosen] what `choose` and `reconnect` answer
 * @param {Awaited<ReturnType<import('../src/os/disk.js').FolderBackend['recall']>>} [options.recalled] what `recall` answers
 * @returns {import('../src/os/disk.js').FolderBackend & { asked: string[] }} the backend
 */
function fakeBackend({ chosen = { refused: 'cancelled' }, recalled = null } = {}) {
  const asked = /** @type {string[]} */ ([]);
  return {
    asked,
    canChoose: true,
    choose: async () => (asked.push('choose'), chosen),
    recall: async () => (asked.push('recall'), recalled),
    reconnect: async () => (asked.push('reconnect'), chosen),
    forget: async () => {
      asked.push('forget');
    },
  };
}

/**
 * A folder in memory holding one file.
 *
 * @param {string} said what its `note.txt` says
 * @returns {MemoryProvider} the folder
 */
function folderSaying(said) {
  const folder = new MemoryProvider();
  const fd = /** @type {number} */ (folder.open('/note.txt', OPEN.write | OPEN.create));
  folder.write(fd, bytes(said));
  folder.close(fd);
  return folder;
}

/**
 * A tree, a backend and a slot, with what the slot said and noted.
 *
 * @param {Parameters<typeof fakeBackend>[0]} [answers] what the backend answers
 */
function slotOver(answers) {
  const { vfs } = treeWithHome('on the store');
  const backend = fakeBackend(answers);
  const said = /** @type {string[]} */ ([]);
  const noted = /** @type {string[]} */ ([]);
  const seen = /** @type {string[]} */ ([]);
  const disk = createHomeDisk({
    vfs,
    storeLine: 'home: this origin, persisted\n',
    backend,
    say: (line) => {
      said.push(line);
    },
    note: (line) => noted.push(line),
  });
  disk.onChange((state) => seen.push(state.kind));
  return { vfs, backend, disk, said, noted, seen };
}

await check('/home starts as the store, and a chosen folder takes its place', async () => {
  const { vfs, disk, said, noted, seen } = slotOver({ chosen: { provider: folderSaying('in the folder'), name: 'work' } });
  assert.deepEqual(disk.state, { kind: 'store' });
  await disk.start();
  assert.deepEqual(disk.state, { kind: 'store' }, 'nothing remembered, so still the store');
  assert.deepEqual(await disk.choose(), { kind: 'folder', name: 'work' });
  assert.equal(readAll(vfs, '/home/note.txt'), 'in the folder');
  assert.deepEqual(said, ['home: the folder work']);
  assert.deepEqual(noted, ['home: the folder work\n'], '/etc/store.txt says so too');
  assert.deepEqual(seen, ['store', 'folder'], 'and the control hears of it');
});

await check('going back to the store shows its files again, and forgets the folder', async () => {
  const { vfs, backend, disk, said, noted } = slotOver({ chosen: { provider: folderSaying('folder'), name: 'work' } });
  await disk.choose();
  assert.deepEqual(await disk.useStore(), { kind: 'store' });
  assert.equal(readAll(vfs, '/home/note.txt'), 'on the store', 'the store was never copied or changed');
  assert.ok(backend.asked.includes('forget'));
  assert.equal(said.at(-1), "home: the app's store");
  assert.equal(noted.at(-1), 'home: this origin, persisted\n', "and the note is the store's own line again");
});

await check('a folder that was not chosen leaves /home as it was, and says why', async () => {
  for (const [refused, words] of /** @type {const} */ ([
    ['cancelled', 'home: unchanged, no folder was chosen'],
    ['denied', 'home: unchanged, the folder may not be written'],
    ['unsupported', 'home: unchanged, folders cannot be chosen here'],
  ])) {
    const { vfs, disk, said } = slotOver({ chosen: { refused } });
    assert.deepEqual(await disk.choose(), { kind: 'store' });
    assert.equal(readAll(vfs, '/home/note.txt'), 'on the store');
    assert.deepEqual(said, [words]);
  }
});

await check('home initialization notifications skip failed mounts and obsolete pending choices', async () => {
  const { vfs } = treeWithHome('store');
  /** @type {((chosen: import('../src/os/disk.js').Chosen) => void)[]} */
  const resolve = [];
  const backend = fakeBackend();
  backend.choose = () => new Promise((done) => resolve.push(done));
  const disk = createHomeDisk({ vfs, backend, storeLine: 'store\n' });
  let provider = vfs.resolve('/home')?.mount.provider;
  let requests = 0;
  disk.onChange(() => {
    const next = vfs.resolve('/home')?.mount.provider;
    if (next !== provider) { provider = next; requests += 1; }
  });
  const stale = disk.choose();
  const current = disk.choose();
  const latest = folderSaying('latest');
  resolve[1]?.({ provider: latest, name: 'latest' });
  await current;
  resolve[0]?.({ provider: folderSaying('obsolete'), name: 'obsolete' });
  await stale;
  assert.equal(readAll(vfs, '/home/note.txt'), 'latest');
  assert.equal(requests, 1);
  const refused = disk.choose();
  resolve[2]?.({ refused: 'cancelled' });
  await refused;
  assert.equal(requests, 1);
  await disk.useStore();
  assert.equal(requests, 2);
  await disk.useStore();
  assert.equal(requests, 2, 'same provider never queues another initialization');
});

await check('home metadata uses real native paths, browser names and honest store labels without I/O', async () => {
  assert.equal((await openHome({ storage: null })).source, 'memory');
  assert.equal((await openHome({ storage: { getDirectory: async () => ({ name: 'opaque-origin-root' }) }, handles: null, where: 'example.test' })).source,
    'OPFS (example.test)');
  const { vfs } = treeWithHome('store');
  const backend = fakeBackend({ chosen: { provider: folderSaying('folder'), name: 'browser-folder' } });
  const disk = createHomeDisk({ vfs, backend, storeLine: 'store\n', storeSource: 'OPFS (example.test)' });
  assert.equal(disk.source, 'OPFS (example.test)');
  await disk.choose();
  assert.equal(disk.source, 'browser-folder', 'never invent a browser absolute path');
  backend.choose = async () => ({ provider: folderSaying('native'), name: 'project', path: '/home/trey/项目' });
  await disk.choose();
  assert.equal(disk.source, '/home/trey/项目');
  await disk.useStore();
  assert.equal(disk.source, 'OPFS (example.test)');
  backend.recall = async () => ({ waiting: 'not-mounted' });
  await disk.start();
  assert.equal(disk.source, 'OPFS (example.test)', 'a remembered but unmounted folder is not the source');
  backend.choose = async () => ({ refused: 'cancelled' });
  await disk.choose();
  assert.equal(disk.source, 'OPFS (example.test)');
});

await check('a folder remembered from last time is mounted at start, without a word', async () => {
  const { vfs, disk, said, noted } = slotOver({ recalled: { provider: folderSaying('again'), name: 'work' } });
  assert.deepEqual(await disk.start(), { kind: 'folder', name: 'work' });
  assert.equal(readAll(vfs, '/home/note.txt'), 'again');
  assert.deepEqual(said, [], 'the boot banner prints /etc/store.txt instead');
  assert.deepEqual(noted, ['home: the folder work\n']);
});

await check('a remembered folder without permission waits on the store for a click', async () => {
  const { vfs, disk, noted } = slotOver({
    recalled: { waiting: 'work' },
    chosen: { provider: folderSaying('reconnected'), name: 'work' },
  });
  assert.deepEqual(await disk.start(), { kind: 'reconnect', name: 'work' });
  assert.equal(readAll(vfs, '/home/note.txt'), 'on the store', 'until then /home is the store');
  assert.deepEqual(
    noted,
    ['home: this origin, persisted\nhome: work waits for a click to reconnect\n'],
    "/etc/store.txt is the store's line, and says the folder waits, for the boot banner to print",
  );
  assert.deepEqual(await disk.reconnect(), { kind: 'folder', name: 'work' });
  assert.equal(readAll(vfs, '/home/note.txt'), 'reconnected');
});

/* -------------------------------------------------------- browser folders */

/**
 * A directory handle as the picker answers one, with a permission state.
 *
 * @param {string} name its name
 * @param {'granted' | 'prompt' | 'denied'} state what `queryPermission` answers
 * @param {'granted' | 'denied'} [asked='granted'] what `requestPermission` answers
 */
function handleNamed(name, state, asked = 'granted') {
  const calls = /** @type {string[]} */ ([]);
  return {
    calls,
    name,
    queryPermission: async () => (calls.push('query'), state),
    requestPermission: async () => (calls.push('request'), asked),
    getDirectoryHandle: async () => {
      throw new Error('not here');
    },
    getFileHandle: async () => {
      throw new Error('not here');
    },
    removeEntry: async () => {},
    values: async function* () {},
  };
}

/** A key store over a map, as IndexedDB is in the page. */
function mapKeys() {
  const map = new Map();
  return {
    map,
    get: async (/** @type {string} */ key) => map.get(key),
    put: async (/** @type {string} */ key, /** @type {unknown} */ value) => {
      map.set(key, value);
    },
    delete: async (/** @type {string} */ key) => {
      map.delete(key);
    },
  };
}

await check('the browser remembers a chosen folder, and forgets it on request', async () => {
  const keep = mapKeys();
  const handle = handleNamed('work', 'granted');
  const folders = browserFolders({ pick: async () => handle, keep });
  const chosen = await folders.choose();
  assert.ok('provider' in chosen && chosen.name === 'work');
  assert.equal(keep.map.get('home'), handle);
  await folders.forget();
  assert.equal(keep.map.has('home'), false);
});

await check("at boot, a remembered folder whose permission lapsed waits; a click asks for it", async () => {
  const keep = mapKeys();
  const handle = handleNamed('work', 'prompt', 'granted');
  keep.map.set('home', handle);
  const folders = browserFolders({ pick: null, keep });
  assert.deepEqual(await folders.recall(), { waiting: 'work' });
  assert.deepEqual(handle.calls, ['query'], 'boot never shows a dialog: there is no click to show it in');
  const again = await folders.reconnect();
  assert.ok('provider' in again);
  assert.deepEqual(handle.calls, ['query', 'query', 'request']);
});

await check('the browser answers a refusal for each way a pick can fail', async () => {
  const keep = mapKeys();
  /** @param {string} name */
  const thrown = (name) => async () => {
    throw Object.assign(new Error(name), { name });
  };
  assert.deepEqual(await browserFolders({ pick: thrown('AbortError'), keep }).choose(), { refused: 'cancelled' });
  assert.deepEqual(await browserFolders({ pick: thrown('NotAllowedError'), keep }).choose(), { refused: 'denied' });
  assert.deepEqual(
    await browserFolders({ pick: async () => handleNamed('ro', 'prompt', 'denied'), keep }).choose(),
    { refused: 'denied' },
    'a folder whose write permission is refused',
  );
  const none = browserFolders({ pick: null, keep });
  assert.equal(none.canChoose, false, 'Firefox and Safari have no picker');
  assert.deepEqual(await none.choose(), { refused: 'unsupported' });
  assert.equal(keep.map.size, 0, 'and nothing refused is remembered');
});

/* -------------------------------------------------------- desktop folders */

await check('the desktop mounts the folder Rust chose, and a closed dialog is a cancel', async () => {
  const released = /** @type {boolean[]} */ ([]);
  const bridge = /** @type {any} */ ({});
  const folders = desktopFolders({
    choose: async () => ({ name: 'Projects' }),
    current: async () => null,
    release: async () => {
      released.push(true);
    },
    bridge,
  });
  const chosen = await folders.choose();
  assert.ok('provider' in chosen && chosen.name === 'Projects');
  assert.equal(await folders.recall(), null);
  await folders.forget();
  assert.deepEqual(released, [true]);
  const closed = desktopFolders({ choose: async () => null, current: async () => ({ name: 'Old' }), release: async () => {}, bridge });
  assert.deepEqual(await closed.choose(), { refused: 'cancelled' });
  const recalled = await closed.recall();
  assert.ok(recalled !== null && 'provider' in recalled && recalled.name === 'Old', 'Rust remembers between runs');
});

await check('a file opened with the desktop app mounts its folder, and the slot says so', async () => {
  const { vfs, disk, said } = slotOver({});
  await assert.rejects(disk.adopt('anything'), /does not open files/u, 'a shell with no files to open says so');

  const { vfs: tree } = treeWithHome('on the store');
  const heard = /** @type {string[]} */ ([]);
  const desktop = createHomeDisk({
    vfs: tree,
    storeLine: 'home: the webview, persisted\n',
    backend: desktopFolders({
      choose: async () => null,
      current: async () => null,
      release: async () => {},
      bridge: /** @type {any} */ ({}),
    }),
    say: (line) => {
      heard.push(line);
    },
  });
  assert.deepEqual(await desktop.adopt('games'), { kind: 'folder', name: 'games' });
  assert.deepEqual(heard, ['home: the folder games']);
  assert.notEqual(tree.resolve('/home')?.mount.provider, undefined);
  assert.equal(readAll(vfs, '/home/note.txt'), 'on the store', 'the other slot is untouched');
  assert.deepEqual(said, []);
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ndisk paces');
for (const result of results) {
  console.log(`  ${result.status === 'ok' ? 'ok  ' : 'FAIL'} disk / ${result.name}`);
  if (result.error) console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
}
console.log(`\n${results.length - failed.length} disk checks passed, ${failed.length} failed`);
if (failed.length > 0) process.exitCode = 1;
