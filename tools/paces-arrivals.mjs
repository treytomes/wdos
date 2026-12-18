/**
 * Arrivals paces (TODO-TAURI.md, section 6): what reaches the installed web
 * app from outside it. The manifest declares it, `sw.js` keeps a share for the
 * page, `src/os/arrivals.js` decides where each file goes and what the prompt
 * is given, and the text layer offers a line that waits for Enter.
 *
 * Run by `npm run paces`, or alone with `node tools/paces-arrivals.mjs`.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { TextDisplay } from '../src/display/text.js';
import {
  OPENED,
  SHARED,
  SHARE_ACTION,
  SHARE_CACHE,
  SHARE_WAITING,
  kindOf,
  openedPlan,
  safeName,
  sharedPlan,
} from '../src/os/arrivals.js';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (/** @type {string} */ path) => readFileSync(join(ROOT, path), 'utf8');

/** @param {string} text UTF-8 text @returns {Uint8Array} its bytes */
const bytes = (text) => new TextEncoder().encode(text);

/**
 * The precache list `sw.js` declares.
 *
 * @returns {string[]} its entries
 */
function precached() {
  const script = read('public/sw.js');
  const list = /const PRECACHE = \[([\s\S]*?)\];/u.exec(script)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/gu)].map((match) => /** @type {string} */ (match[1]));
}

group('arrivals');

const manifest = JSON.parse(read('public/manifest.webmanifest'));

await check('manifest / the description is true, and the shortcuts open pages the app keeps', () => {
  assert.doesNotMatch(manifest.description, /browser-hosted DOS environment/u);
  assert.match(manifest.description, /Lisp/u);
  assert.ok(manifest.shortcuts.length >= 2);
  const kept = new Set(precached());
  for (const shortcut of manifest.shortcuts) {
    assert.ok(shortcut.name && shortcut.url, 'a shortcut has a name and a URL');
    assert.ok(kept.has(shortcut.url), `${shortcut.url} is precached, so it opens offline`);
    const source = shortcut.url.replace(/^\.\/docs\/manual\/(.*)\.html$/u, 'docs/manual/$1.md').replace('index.md', 'README.md');
    assert.ok(existsSync(join(ROOT, source)), `${shortcut.url} is built from ${source}`);
    for (const icon of shortcut.icons ?? []) assert.ok(existsSync(join(ROOT, 'public', icon.src)), `${icon.src} exists`);
  }
});

await check('manifest / .lisp and .wdimg open in a window already open, and shares post files to the worker', () => {
  const [handler] = manifest.file_handlers;
  assert.equal(handler.action, './');
  const extensions = Object.values(handler.accept).flat();
  assert.deepEqual(extensions.sort(), ['.lisp', '.wdimg']);
  assert.deepEqual(manifest.launch_handler.client_mode, ['focus-existing', 'auto']);
  const share = manifest.share_target;
  assert.equal(share.action, `./${SHARE_ACTION}`);
  assert.equal(share.method, 'POST');
  assert.equal(share.enctype, 'multipart/form-data');
  assert.deepEqual([share.params.title, share.params.text, share.params.url], ['title', 'text', 'url']);
  assert.equal(share.params.files[0].name, 'files');
  for (const accepted of ['.lisp', '.wdimg']) assert.ok(share.params.files[0].accept.includes(accepted));
});

await check('plans / names are made safe, unique, and sorted into scripts, images and the rest', () => {
  assert.equal(safeName('hello.lisp'), 'hello.lisp');
  assert.equal(safeName('my game (1).lisp'), 'my_game__1_.lisp');
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('C:\\Users\\a\\b.lisp'), 'b.lisp');
  assert.equal(safeName('.hidden'), 'hidden');
  assert.equal(safeName('日本.lisp'), 'file.lisp');
  assert.equal(safeName(''), 'file');
  assert.equal(safeName(`${'a'.repeat(100)}.wdimg`), `${'a'.repeat(58)}.wdimg`);
  assert.deepEqual(['a.lisp', 'b.LISP', 'c.wdimg', 'd.img', 'e.txt'].map(kindOf), ['script', 'script', 'image', 'image', 'other']);
  const plan = openedPlan([
    { name: 'game.lisp', bytes: bytes('1') },
    { name: 'Game.lisp', bytes: bytes('2') },
    { name: 'save "1".wdimg', bytes: bytes('3') },
    { name: 'notes.txt', bytes: bytes('4') },
  ]);
  assert.deepEqual(
    plan.map((step) => [step.path, step.line]),
    [
      [`${OPENED}/game.lisp`, '(load "/tmp/opened/game.lisp")'],
      [`${OPENED}/Game-2.lisp`, '(load "/tmp/opened/Game-2.lisp")'],
      [`${OPENED}/save__1_.wdimg`, '(restore "/tmp/opened/save__1_.wdimg")'],
      [`${OPENED}/notes.txt`, null],
    ],
  );
});

await check('plans / what is shared is saved under /tmp/shared and offered, one line', () => {
  assert.deepEqual(sharedPlan({ text: '(+ 1 2)' }), { writes: [], offer: '(+ 1 2)' });
  assert.deepEqual(sharedPlan({ title: 'A page', text: 'see', url: 'https://example.com/' }).offer, 'see https://example.com/');
  assert.deepEqual(sharedPlan({ title: 'Only a title' }).offer, 'Only a title');
  assert.deepEqual(sharedPlan({}), { writes: [], offer: null });
  const long = sharedPlan({ text: '(define x 1)\r\n(display x)' });
  assert.deepEqual(long.writes.map((write) => [write.path, new TextDecoder().decode(write.bytes)]), [
    [`${SHARED}/text.lisp`, '(define x 1)\n(display x)\n'],
  ]);
  assert.equal(long.offer, '(load "/tmp/shared/text.lisp")');
  assert.equal(sharedPlan({ text: '(+ 1 2)' }, () => false).offer, '(load "/tmp/shared/text.lisp")', 'a line that does not fit is saved');
  const files = sharedPlan({
    text: 'hello',
    files: [
      { name: 'notes.txt', bytes: bytes('n') },
      { name: 'text.lisp', bytes: bytes('t') },
      { name: 'b.wdimg', bytes: bytes('b') },
    ],
  });
  assert.deepEqual(
    files.writes.map((write) => write.path),
    [`${SHARED}/notes.txt`, `${SHARED}/text.lisp`, `${SHARED}/b.wdimg`, `${SHARED}/text-2.lisp`],
    'the text, not offered, is saved too',
  );
  assert.equal(files.offer, '(load "/tmp/shared/text.lisp")', 'the first script, ahead of the text');
  const both = sharedPlan({ text: 'a\nb', files: [{ name: 'text.lisp', bytes: bytes('t') }] });
  assert.deepEqual(both.writes.map((write) => write.path), [`${SHARED}/text.lisp`, `${SHARED}/text-2.lisp`], 'shared text never replaces a shared file');
});

/**
 * `sw.js` run in a context of its own, with a cache store in memory.
 *
 * @returns {{ listeners: Record<string, (event: any) => void>, stores: Map<string, Map<string, Response>>, scope: string }} its handlers and caches
 */
function worker() {
  const scope = 'https://wdos.test/app/';
  /** @type {Map<string, Map<string, Response>>} */
  const stores = new Map();
  const key = (/** @type {RequestInfo | URL} */ request) => (typeof request === 'string' ? request : request instanceof URL ? request.href : request.url);
  const open = (/** @type {string} */ name) => {
    let store = stores.get(name);
    if (store === undefined) stores.set(name, (store = new Map()));
    const held = store;
    return {
      async put(/** @type {RequestInfo} */ request, /** @type {Response} */ response) {
        held.set(key(request), response);
      },
      async match(/** @type {RequestInfo} */ request) {
        return held.get(key(request))?.clone();
      },
      async keys() {
        return [...held.keys()].map((url) => new Request(url));
      },
      async delete(/** @type {RequestInfo} */ request) {
        return held.delete(key(request));
      },
      async addAll() {},
    };
  };
  const caches = {
    open: async (/** @type {string} */ name) => open(name),
    keys: async () => [...stores.keys()],
    delete: async (/** @type {string} */ name) => stores.delete(name),
  };
  /** @type {Record<string, (event: any) => void>} */
  const listeners = {};
  const self = {
    location: new URL('sw.js', scope),
    registration: { scope },
    addEventListener: (/** @type {string} */ type, /** @type {(event: any) => void} */ listener) => {
      listeners[type] = listener;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(read('public/sw.js'), { self, caches, URL, Request, Response, Headers, fetch: async () => new Response('') });
  return { listeners, stores, scope };
}

await check("service worker / the share's names are arrivals.js's", () => {
  const script = read('public/sw.js');
  assert.ok(script.includes(`const SHARE_CACHE = '${SHARE_CACHE}';`));
  assert.ok(script.includes(`const SHARE_ACTION = '${SHARE_ACTION}';`));
  assert.ok(script.includes(`const SHARE_WAITING = '${SHARE_WAITING}';`));
  assert.ok(precached().includes('./src/os/arrivals.js'), 'the page imports it, so it is precached');
});

await check('service worker / a share is kept for the page, the page sent to ?shared, and kept across versions', async () => {
  const { listeners, stores, scope } = worker();
  const form = new FormData();
  form.set('title', 'A title');
  form.set('text', '(display 1)');
  form.set('url', '');
  form.append('files', new File(['(display "hi")'], 'hi.lisp', { type: 'text/x-lisp' }));
  form.append('files', new File([new Uint8Array(17 * 1024 * 1024)], 'huge.wdimg'));
  /** @type {Promise<Response> | null} */
  let answered = null;
  listeners.fetch?.({
    request: new Request(new URL(SHARE_ACTION, scope), { method: 'POST', body: form }),
    respondWith: (/** @type {Promise<Response>} */ response) => {
      answered = response;
    },
  });
  assert.ok(answered, 'the worker answers the post');
  const response = await /** @type {Promise<Response>} */ (answered);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), `${scope}?${SHARE_WAITING}`);
  const store = stores.get(SHARE_CACHE);
  assert.ok(store);
  const held = await store.get(new URL(`${SHARE_ACTION}/share.json`, scope).href)?.json();
  assert.deepEqual(held, { title: 'A title', text: '(display 1)', url: '', files: ['hi.lisp'], skipped: ['huge.wdimg'] });
  assert.equal(await store.get(new URL(`${SHARE_ACTION}/file/0`, scope).href)?.text(), '(display "hi")');

  stores.set('wdos-old', new Map());
  /** @type {Promise<void> | null} */
  let activated = null;
  listeners.activate?.({ waitUntil: (/** @type {Promise<void>} */ work) => (activated = work) });
  await activated;
  assert.deepEqual([...stores.keys()], [SHARE_CACHE], 'an old version goes, the share stays');

  let other = false;
  listeners.fetch?.({ request: new Request(new URL('elsewhere', scope), { method: 'POST', body: 'x' }), respondWith: () => (other = true) });
  assert.equal(other, false, 'another post is left to the network');
});

await check('text layer / an offered line waits at the prompt for Enter, and is refused over typing', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(640, 240));
  assert.equal(text.fitsHostLine('(+ 1 2)'), false, 'no prompt in progress');
  assert.throws(() => text.offerHostLine('(+ 1 2)'), /busy/u);
  const entered = text.input({ prompt: '> ' });
  assert.equal(text.fitsHostLine('two\nlines'), false);
  assert.equal(text.fitsHostLine('x'.repeat(10000)), false);
  text.offerHostLine('(+ 1 2)');
  assert.equal(text.typing, '(+ 1 2)', 'the line is in the editor');
  let done = false;
  void entered.then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(done, false, 'and is not entered');
  assert.throws(() => text.offerHostLine('again'), /busy/u, 'a line is never put over another');
  for (const key of ['Backspace', 'Backspace', '4', ')']) {
    keyboard.key(key);
    keyboard.release(key);
  }
  keyboard.key('Enter');
  keyboard.release('Enter');
  assert.equal(await entered, '(+ 1 4)', 'the person edits and enters it');
});

await check('page / the page reads launchQueue and ?shared, and offers what is shared', () => {
  const app = read('public/app.js');
  assert.match(app, /launchQueue\?\.setConsumer\(/u);
  assert.match(app, /openedPlan\(arrived\)/u);
  assert.match(app, /new URLSearchParams\(globalThis\.location\.search\)\.has\(SHARE_WAITING\)/u);
  assert.match(app, /text\.offerHostLine\(plan\.offer\)/u);
  assert.doesNotMatch(app, /typeLine\(plan\.offer\)/u, 'a share is never entered for the person');
  assert.match(app, /await caches\.delete\(SHARE_CACHE\)/u, 'a share is taken once');
});

report();
