/**
 * Installed-app paces: the manifest, the icons, the offline shell and the user
 * manual.
 *
 * Nothing here needs a browser. It reads what the site ships and checks the
 * parts that fail silently: a manifest that is not installable, an icon that is
 * not the size it claims, a precache list naming a file that no longer exists,
 * a page that never points at the manifest, a cache version that no longer
 * matches the files the shell precaches, and a manual a reader cannot walk
 * through.
 *
 * Run by `npm run paces`, after the tile checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COG_EXAMPLES, COG_LIBRARY } from '../src/cog/kernel.js';
import { readAll } from '../src/cog/reader.js';
import { startDevServer } from './dev-server.mjs';
import { iconFiles } from './make-icons.mjs';
import { parseDocumentation, renderGlossary } from './manual-glossary.mjs';
import { writeManual } from './manual-site.mjs';
import { committedVersion, precacheEntries, shellFile, shellVersion } from './shell-version.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC = join(ROOT, 'public');

/**
 * One check's outcome, collected for the summary at the end.
 *
 * @typedef {object} CheckResult
 * @property {string} name the check's label
 * @property {'ok' | 'fail'} status whether the check passed
 * @property {Error} [error] what it threw, present only on a failure
 */

/** @type {CheckResult[]} */
const results = [];

/**
 * Run one check and record whether it passed, so a failure cannot hide the rest.
 *
 * @param {string} name the check's label
 * @param {() => void | Promise<void>} fn the assertions; throwing fails the check
 * @returns {Promise<void>} resolves once the check has been recorded
 */
async function check(name, fn) {
  const finish = beginCheck(name);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
  }
}

const read = (/** @type {string} */ path) => readFile(join(ROOT, path), 'utf8');

/**
 * Read the PNG header: the signature and the size the file actually has.
 *
 * @param {Buffer} bytes the file's contents
 * @returns {{width: number, height: number}} the size the header declares
 */
function pngSize(bytes) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  assert.deepEqual(
    [...bytes.subarray(0, 8)],
    signature,
    'the file starts with the PNG signature',
  );
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/* ---------------------------------------------------------------- the page */

await check('page / the console declares the manifest and a theme color', async () => {
  const html = await read('public/index.html');
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest" \/>/, 'the manifest is linked');
  assert.match(html, /<meta name="theme-color" content="#000000" \/>/, 'the theme color is set');
  assert.match(html, /<link rel="apple-touch-icon" href="icons\/icon-192\.png" \/>/, 'iOS gets an icon');
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes" \/>/, 'iOS opens it standalone');
});

await check('page / the console boots the compiled REPL', async () => {
  const script = await read('public/app.js');
  assert.match(script, /from '\.\/src\/os\/console\.js'/, 'the page imports the console');
  assert.doesNotMatch(script, /core\/repl\.js/, 'and not the JavaScript reference');
  assert.doesNotMatch(script, /wdos-kernel\.wasm|src\/os\/wasm\.js|src\/os\/image\.js|'rust'/, 'and not the Rust prompt E9 retired');
  assert.match(script, /createConsole\(\{/, 'into the console');
  assert.match(script, /createConsole\(\{[\s\S]*?page:\s*screen\.page/, 'the VM receives the real CSS-pixel surface, not backing pixels');
  assert.match(script, /createRoot\(/, 'the page builds its own root filesystem');
  assert.doesNotMatch(script, /installPrograms/, 'and lets the root seed itself');
  assert.match(script, /wdos\.tick\(\)/, 'a frame loop ticks the machine');
  assert.match(script, /requestAnimationFrame\(frame\)/, 'on the page\'s own frame loop');
  assert.match(script, /onResize\(title\)/, 'and the tab title follows the grid');
});

await check("page / the console boots the compiled REPL, isolated; ?kernel=cog E3's prompt with its lib/ files", async () => {
  const script = await read('public/app.js');
  assert.match(script, /from '\.\/src\/cog\/kernel\.js'/, 'the page imports the cog kernel');
  assert.match(script, /const compiled = choice !== 'cog'/, "the query chooses E3's prompt");
  assert.match(
    script,
    /compiled \? await loadCompiledKernel\(config, disk\.source, \(state\) =>[\s\S]*?loadCogKernel\(library, config, disk\.source, \(state\) =>/,
    'and the compiled REPL is the default',
  );
  assert.match(script, /const config = await fetchAppConfig\(\)/, 'with the app config its boot header prints');
  assert.match(
    script,
    /if \(compiled\) \{\s*refuseMissingFeatures\(\);\s*await isolate\(\)/,
    'which asks the engine for its features first, then waits for isolation before it boots',
  );
  assert.match(script, /import \{ missingLine, probe \} from '\.\/src\/wasm\/probe\.js'/, 'with the probe the paces run');
  assert.match(
    script,
    /const missing = missingLine\(probe\(\)\);\s*if \(missing === null\) return;\s*throw new StartupError\(/,
    'and says what is missing in place of the console',
  );
  assert.match(script, /\?kernel=cog/, 'pointing to the prompt that needs none of it');
  assert.match(script, /sessionStorage\.setItem\(RELOADED_FOR_ISOLATION/, 'reloading once per tab at most');
  assert.match(
    script,
    /if \(!canRunInWorker\(\{ desktop: native\.isTauri\(\) \}\)\) \{\s*throw new StartupError/,
    'and says so where it cannot be isolated, the desktop window being the one shell that is relaxed',
  );
  assert.match(script, /kernel: createReplWorkerKernel\(/, 'and runs the machine in a worker, the one way it runs');
  assert.doesNotMatch(script, /createReplKernel/, 'with no page-thread machine beside it');
  assert.match(script, /'assets\/wasm\/wdos-runtime\.wasm', 'assets\/wasm\/wdos-compiler\.wasm'/, 'which boots the committed runtime and compiler');
  assert.match(
    script,
    /seed: \[\s*\.\.\.SEED_FILES,\s*\.\.\.\[\.\.\.library\]/,
    "on a tree seeded with the cog-lisp /etc and /bin, and the page's lib/ at /lib",
  );
  assert.match(script, /fetchTexts\(COG_LIBRARY\)/, 'and its lib/ files are fetched before it boots');
  assert.match(script, /fetchTexts\(COG_EXAMPLES\)/, 'and so are the example programs');
  assert.match(
    script,
    /\.\.\.\[\.\.\.examples\]\.map\(\(\[path, text\]\) => \/\*\* @type \{const\} \*\/ \(\[examplePath\(path\), text\]\)\)/,
    'which are seeded at /usr/examples',
  );
  assert.ok(
    script.indexOf('await fetchLibrary()') < script.indexOf('createRoot({'),
    'before the root is made, which is seeded with them',
  );
  const site = await read('tools/build-site.mjs');
  assert.match(site, /cp\(join\(root, 'lib'\)/, 'the site ships lib/');
  assert.match(site, /cp\(wasm, join\(dist, 'assets\/wasm'\)/, 'and every committed module');
  assert.match(site, /cp\(join\(root, 'package\.json'\)/, "and the app's config, which the page fetches");
});
await check('page / host+O chooses the folder /home shows, and says so through the console', async () => {
  const script = await read('public/app.js');
  assert.match(script, /createHomeDisk\(\{/, '/home is the disk slot');
  assert.match(script, /desktopFolders\(native\.homeFolders\(\)\)/, 'which the desktop fills from Rust');
  assert.match(script, /showDirectoryPicker/, 'and the browser from its own picker');
  assert.match(script, /await disk\.start\(\)/, 'a remembered folder comes back at boot');
  assert.match(script, /'\/dev\/console'/, 'and each change is said through the console device');
  assert.ok(
    script.indexOf('listenForHostKey({') > -1 && script.indexOf('listenForHostKey({') < script.indexOf('createConsole({'),
    'the host key listens before the console, so no program sees its chords',
  );
  assert.doesNotMatch(script, /picker\.js|isPickKey/, "Ctrl+O is retired: the chord is the programs' again");
  assert.match(script, /c: \(\) => void wdos\.machine\.interrupt\(\)/, 'Host+C is the page interrupt');
  assert.doesNotMatch(script, /isInterruptKey/, 'ordinary Ctrl+C is not a page interrupt');
  assert.doesNotMatch(await read('src/app/page.js'), /isInterruptKey/, 'standalone applications also leave Ctrl+C to their input');
  assert.match(script, /native\.onOpened\(openFiles\)/, 'a second launch hands its files to the window');
  assert.match(script, /await native\.openNext\(\)/, 'and the page takes each opened file from Rust');
  assert.match(script, /disk\.adopt\(next\.folder\.name, next\.folder\.path\)/, 'whose folder /home then shows, with honest native path metadata');
  const page = await read('public/index.html');
  for (const id of ['disk-state', 'disk-choose', 'disk-reconnect', 'disk-store', 'host-key']) {
    assert.match(page, new RegExp(`id="${id}"`, 'u'), `the page has #${id}`);
  }
});

await check('page / the console registers the offline shell', async () => {
  const script = await read('public/app.js');
  assert.match(script, /navigator\.serviceWorker\.register\('sw\.js'/, 'sw.js is registered');
  assert.match(script, /isSecureContext/, 'registration is limited to secure origins');
  assert.match(script, /\.catch\(/, 'a failed registration does not crash the console');
});

await check('G5 page Host+S and toolbar share protected Save without prompt parsing or keyboard injection',async()=>{
  const script=await read('public/app.js'),helper=await read('src/os/prompt-command.js');
  assert.match(script,/s: \(\) => void saveImage\(\)/u);
  assert.match(script,/saveButton\?\.addEventListener\('click', \(\) => void saveImage\(\)\)/u);
  assert.match(script,/text\.submitHostLine\(line\)/u);
  assert.match(script,/const saveImage = createSessionSave\(\{/u);
  assert.match(script,/supported: \(\) => compiled, command: typeLine/u);
  const save=await read('src/os/session-save.js');
  assert.match(save,/if \(!options\.supported\(\)\) throw new Error\('session images require the compiled prompt'\)/u);
  assert.match(save,/if \(!\(await options\.command\('\(save "\/home\/session\.wdimg"\)'\)\)\) return/u);
  assert.match(save,/options\.download\(await options\.read\(\)\)/u);
  assert.match(save,/saving = false/u);
  assert.match(script,/onReplState/u);
  assert.match(helper,/options\.state\(\) !== 'prompt'/u);
  assert.match(helper,/failureVersion/u);
  assert.doesNotMatch(script,/window\.dispatchEvent\(new KeyboardEvent|prompt\.trimEnd\(\) === '>'/u);
  assert.match(await read('public/sw.js'),/\.\/src\/os\/prompt-command\.js/u);
  assert.match(await read('public/sw.js'),/\.\/src\/os\/session-save\.js/u);
});

await check('page / Save action initializes before the later menu callback without crashing startup',async()=>{
  const script=await read('public/app.js');
  const start=script.indexOf('  const saveImage = createSessionSave({');
  const end=script.indexOf('  saveButton?.addEventListener',start);
  assert.ok(start>=0&&end>start,'production Save construction exists');
  const {createSessionSave}=await import('../src/os/session-save.js');
  const exercise=new Function('createSessionSave',`return async () => {
    let closes=0, failures=0;
    const compiled=true, typeLine=async()=>false;
    const readTreeFile=async()=>{throw new Error('unexpected image read');};
    const download=()=>{throw new Error('unexpected download');};
    const listImages=async()=>{throw new Error('unexpected image list');};
    const sayFailure=async()=>{failures++;};
    ${script.slice(start,end)}
    const closeMenus=()=>{closes++;};
    await saveImage();
    return {closes,failures};
  };`)(createSessionSave);
  assert.deepEqual(await exercise(),{closes:1,failures:0});
});

await check('page / persistent user settings load after home is mounted and before either REPL boots', async () => {
  const script = await read('public/app.js');
  assert.match(script, /import \{ environmentSource, loadUserConfig \} from '\.\/src\/os\/user-config\.js'/u);
  const mount = script.indexOf('await disk.start()');
  const settings = script.indexOf('await loadUserConfig(files)');
  const boot = script.indexOf('const wdos = createConsole');
  assert.ok(mount >= 0 && mount < settings && settings < boot);
  assert.match(script, /environmentSource\(userConfig\.config\)/u);
  assert.match(script, /\/etc\/environment\.lisp/u);
  assert.doesNotMatch(script, /text\.tabWidth = userConfig/u);
  assert.match(script, /userConfig\.warnings\.map/u);
});

await check('page / automatic sound is Tauri-only, before boot, with explicit fallback',async()=>{
  const script=await read('public/app.js');
  assert.match(script,/if \(native\.isTauri\(\)\) \{[\s\S]*?await pageAudio\.enableOnStartup\(true\)/u);
  assert.ok(script.indexOf('await pageAudio.enableOnStartup(true)')<script.indexOf('const wdos = createConsole'));
  assert.match(script,/auto-enable refused; use Enable sound/u);
  assert.match(script,/if \(!event\.isTrusted\) return;[\s\S]*?pageAudio\.enable\(\)/u);
  assert.doesNotMatch(script,/new AudioContext|\.createBufferSource\(/u);
});

await check('page / Linux sleep listener precedes startup; restricted commands and offline inventory',async()=>{
  const script=await read('public/app.js');
  assert.ok(script.indexOf('await connectAudioSleep(pageAudio')<script.indexOf('await pageAudio.enableOnStartup(true)'));
  assert.match(script,/if \(native\.isTauri\(\)\) \{\s*const closeAudioSleep = await connectAudioSleep/u);
  assert.match(script,/beforeunload.*closeAudioSleep/u);
  assert.match(script,/System-sleep audio:.*not certified/u);
  const capability=JSON.parse(await read('src-tauri/capabilities/default.json'));
  assert.deepEqual(capability.windows,['main']);
  for(const name of ['allow-audio-sleep-snapshot','allow-audio-sleep-ack']) assert.ok(capability.permissions.includes(name));
  const build=await read('src-tauri/build.rs');
  for(const name of ['audio_sleep_snapshot','audio_sleep_ack']) assert.ok(build.includes(`"${name}"`));
  assert.ok((await read('public/sw.js')).includes("'./src/os/audio-sleep.js'"));
});
await check('page / Tauri hides sound controls except refusal; browser retains controls',async()=>{
  const script=await read('public/app.js');
  const block=script.slice(script.indexOf('  let soundStatus = null;'),script.indexOf("  document.addEventListener('visibilitychange', () => pageAudio"));
  assert.ok(block.includes('const showSoundControls'), 'sound controls block exists');
  for (const desktop of [false,true]) {
    let state='blocked';
    /** @type {any[]} */
    const children=[];
    const toolbar={append(/** @type {any[]} */ ...nodes){children.push(...nodes);}};
    const document={createElement(){
      const element={textContent:'',setAttribute(){},addEventListener(){},remove(){
        const index=children.indexOf(element);if(index>=0) children.splice(index,1);
      }};
      return element;
    }};
    const pageAudio={state:()=>state,listeners:new Set()};
    const controls=new Function('document','toolbar','native','pageAudio',
      `${block}\nreturn {showSoundControls};`)(document,toolbar,{isTauri:()=>desktop},pageAudio);
    assert.equal(children.length,desktop?0:2,'native startup has no controls');
    if(desktop) controls.showSoundControls(); // native refusal fallback
    assert.equal(children.length,2);
    controls.showSoundControls();assert.equal(children.length,2,'fallback is idempotent');
    state='ready';
    for(const listener of pageAudio.listeners) listener();
    assert.equal(children.length,desktop?0:2,'successful native retry removes both controls');
  }
});

await check('page / home initialization queues only changed mounted providers after boot restoration', async () => {
  const script = await read('public/app.js');
  assert.ok(script.indexOf('await disk.start()') < script.indexOf('const wdos = createConsole'));
  const listener = script.slice(script.indexOf('let initializedHome'), script.indexOf('// The image menu'));
  assert.match(listener, /disk\.onChange/u);
  assert.match(listener, /files\.resolve\('\/home'\)\?\.mount\.provider/u);
  assert.match(listener, /if \(provider === initializedHome\) return/u);
  assert.match(listener, /wdos\.machine\.kernel\.requestHomeInit\?\.\(disk\.source\)/u);
  assert.doesNotMatch(listener, /typeLine|reboot|loadUserConfig/u);
});

await check('page / every module the page imports is precached', async () => {
  const shell = await read('public/sw.js');
  const precached = new Set([...shell.matchAll(/'(\.[^']+)'/gu)].map((match) => match[1]));

  // Walk the page's module graph from `app.js` through its relative imports.
  // A module the page loads but the shell never precached is only fetched on a
  // first visit, so it is missing exactly when the network is.
  const seen = new Set();
  const queue = ['./app.js'];
  while (queue.length > 0) {
    const module = /** @type {string} */ (queue.pop());
    if (seen.has(module)) continue;
    seen.add(module);

    // The entry point lives in `public/`; the modules it imports are the
    // repository's own `src/`, which the site build copies beside it.
    const source = await read(module === './app.js' ? 'public/app.js' : module.slice(2));
    for (const match of source.matchAll(/from\s+'(\.[^']+)'/gu)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      // A specifier is a URL path, so it resolves with `/` on every platform;
      // the native `join` would give `src\os\…` on Windows and match nothing.
      const resolved = posix.normalize(posix.join(posix.dirname(module), specifier)).replace(/^\.\//u, '');
      if (resolved.endsWith('.js')) queue.push(`./${resolved}`);
    }
  }

  const missing = [...seen].filter((module) => !precached.has(module));
  assert.deepEqual(missing, [], 'the shell precaches every module the page loads');
});

// The toolbar's menus are non-modal dialogs, and a non-modal dialog is not put
// in the top layer: it paints where its own z-index says, and the console's
// canvas is the last element in the page. A panel with no z-index therefore
// opens behind the console, and the control looks like one that does nothing —
// which is exactly what happened once. The canvas takes no stacking level of its
// own, so any positive z-index on the panel is enough, until someone gives the
// canvas one.
await check('page / the toolbar menus open above the console, not behind it', async () => {
  const html = await read('public/index.html');

  /**
   * One rule, by its selector.
   *
   * @param {string} selector the selector, exactly as the style spells it
   * @returns {string} the rule's text, from the selector to its closing brace
   */
  const ruleFor = (selector) => {
    const at = html.indexOf(`${selector} {`);
    assert.ok(at >= 0, `the page has a ${selector} rule`);
    return html.slice(at, html.indexOf('}', at));
  };

  /**
   * A rule's z-index.
   *
   * @param {string} rule the rule's text
   * @returns {number} the level it sets
   */
  const zIndexOf = (rule) => {
    const found = /z-index:\s*(\d+)/u.exec(rule);
    assert.ok(found !== null, `it sets a z-index: ${rule.trim()}`);
    return Number(found[1]);
  };

  const toolbar = zIndexOf(ruleFor('#toolbar'));
  const panel = zIndexOf(ruleFor('.panel'));
  assert.ok(panel > toolbar, `a menu is above the toolbar (${panel} > ${toolbar})`);
  assert.ok(panel > 0, 'and above the console, whose canvas has no z-index');
  assert.match(html, /\.panel\[open\]\s*\{\s*display:\s*flex/u, 'an open menu is shown');

  const page = await read('src/display/page.js');
  assert.doesNotMatch(page, /z-index|zIndex/u, 'the canvas takes no stacking level that could cover a menu');
});

/* -------------------------------------------------------------- the manual */

// The console page's **user manual** link is the only way into the manual, and
// the pages are generated at `npm run site`. All of it fails silently in a
// browser: a link that goes nowhere, a page the shell never cached, and a
// chapter that leaves a reader at a dead end.
await check('page / the console links the user manual, in a new tab', async () => {
  const html = await read('public/index.html');
  const link = /<a id="manual"[^>]*href="([^"]+)"[^>]*>user manual<\/a>/u.exec(html);
  assert.ok(link, 'the page has a link with id="manual" reading "user manual"');

  const target = link?.[1] ?? '';
  assert.ok(
    target.endsWith('docs/manual/index.html'),
    `the link opens the manual's index, not '${target}'`,
  );

  // A new tab keeps the wdos session on the page the reader came from.
  assert.match(link?.[0] ?? '', /target="_blank"/u, 'the link opens in a new tab');
  assert.match(link?.[0] ?? '', /rel="[^"]*noopener/u, 'and the new tab gets no handle on this page');
});

// The error replaces the page, and with it the page's own link to the manual, so
// the message carries one. Without it, a reader whose wdos will not start has
// nothing to follow.
await check("page / the start-up error links to the manual's troubleshooting chapter", async () => {
  const script = await read('public/app.js');
  const target = /link\.href = '(docs\/manual\/[^']+)'/u.exec(script)?.[1] ?? '';
  assert.ok(target !== '', 'the start-up error has a link to the manual');
  assert.match(script, /link\.textContent = '[^']+'/u, 'the link says what it is for');
  assert.match(script, /help\.append\(link\)/u, 'the link goes inside the element the error shows');
  assert.match(
    script,
    /document\.body\.replaceChildren\(message, help\)/u,
    'the message and the link both take the page',
  );

  const folder = await mkdtemp(join(tmpdir(), 'wdos-manual-'));
  try {
    const pages = (await writeManual(folder)).map((file) => basename(file));
    const page = target.slice('docs/manual/'.length);
    assert.ok(pages.includes(page), `${target} is a page the manual has`);

    const html = await readFile(join(folder, page), 'utf8');
    assert.match(html, /<h1[^>]*>[^<]*goes wrong/u, `${target} is the chapter on what to do`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

await check('manual / every page is precached, and each chapter links to its neighbours', async () => {
  const target = await mkdtemp(join(tmpdir(), 'wdos-manual-'));
  try {
    const written = (await writeManual(target)).map((file) => basename(file));
    assert.ok(written.includes('index.html'), 'the manual has an index page');

    // A page the shell does not precache is absent from an offline manual, and
    // absent only when the reader has no network.
    const precached = new Set(precacheEntries(await read('public/sw.js')));
    const missing = written
      .map((name) => `./docs/manual/${name}`)
      .filter((entry) => !precached.has(entry));
    assert.deepEqual(missing, [], 'the shell precaches every page of the manual');

    // Chapter order is file name order, which is the order the converter links.
    const chapters = written.filter((name) => name !== 'index.html').sort();
    assert.ok(chapters.length >= 2, `the manual has ${chapters.length} chapter pages`);

    for (const [at, name] of chapters.entries()) {
      const html = await readFile(join(target, name), 'utf8');
      const previous = /<a class="previous"[^>]*href="([^"]+)"/u.exec(html)?.[1] ?? '';
      const following = /<a class="next"[^>]*href="([^"]+)"/u.exec(html)?.[1] ?? '';
      const before = chapters[at - 1] ?? '';
      const after = chapters[at + 1] ?? '';

      assert.equal(previous, before, `${name} links back to '${before}', not '${previous}'`);
      assert.equal(following, after, `${name} links on to '${after}', not '${following}'`);
    }

    const index = await readFile(join(target, 'index.html'), 'utf8');
    assert.ok(index.includes(`href="${chapters[0]}"`), `the index leads to ${chapters[0]}`);
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

// Chapter 8 is generated from lib/documentation.lisp, so the glossary is the
// one page a hand edit cannot keep right: change the data and it must be run.
// The cache version covers the page, not the data it came from, so without this
// check a stale glossary ships with a fresh version and CI says nothing.
await check('manual / the glossary is what lib/documentation.lisp says', async () => {
  const sections = parseDocumentation(await read('lib/documentation.lisp'));
  const expected = renderGlossary(sections);
  const page = (await read('docs/manual/08-glossary.md')).replace(/\r\n/gu, '\n');

  assert.equal(
    page,
    expected,
    'docs/manual/08-glossary.md is out of date: run node tools/manual-glossary.mjs',
  );
});

await check('manual / console reference covers every documented public console and layer operation', async () => {
  const reference = await read('docs/manual/12-console-input-and-layers.md');
  const entries = parseDocumentation(await read('lib/documentation.lisp'))
    .flatMap((section) => section.entries)
    .filter((entry) => /^(?:console-|set-console-|with-console-|input-|set-input-|with-input-|display-|set-display-|prompt-|set-prompt!$|reset-prompt!$|color(?:$|[?:=-])|clear$|wait-frame$|get-internal-real-time$|internal-time-units-per-second$|display\?$)/u.test(entry.name));
  assert.ok(entries.length >= 70, 'coverage includes console, events, colors, prompt and all program-text methods');
  for (const name of ['set-input-text-caret!', 'set-input-text-context!']) {
    assert.ok(entries.some(entry => entry.name === name && entry.kind === 'procedure'),
      `${name} must enter signature coverage, not merely appear in prose`);
  }
  const inputLibrary = await read('lib/input-event.lisp');
  const publicAccessors = [...inputLibrary.matchAll(/\(define \((input-[^\s()]+)/gu)]
    .map(match => match[1]);
  for (const name of publicAccessors) {
    assert.ok(entries.some(entry => entry.name === name),
      `${name} has authoritative documentation and a manual signature`);
  }
  for (const entry of entries) {
    const escaped = entry.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    assert.match(reference, new RegExp(`(?:\\(|\`)${escaped}(?=[\\s)\`])`, 'u'), `${entry.name} has a reference entry`);
  }
  // Names alone also pass when an API is merely mentioned in future-work prose.
  // Require actual reference signatures with the documented argument structure.
  const signatures = [...reference.matchAll(/`\(([^`]+)\)`/gu)].map((match) => `(${match[1]})`);
  const shape = (/** @type {string} */ call) => call.replace(
    /^(\([^\s)]+)([\s\S]*)$/u,
    (_, name, args) => name + args.replace(/[^\s()[\].]+/gu, 'arg'),
  );
  for (const entry of entries.filter((entry) => entry.kind === 'procedure')) {
    const calls = entry.name === 'with-input-events'
      ? ['(with-input-events thunk)', '(with-input-events kinds thunk)']
      : [entry.call];
    for (const call of calls) {
      assert.ok(signatures.some((signature) => shape(signature) === shape(call)),
        `${entry.name} has a signature with the documented required/optional arguments: ${call}`);
    }
  }
  const index = await read('docs/manual/README.md');
  const prompt = await read('docs/manual/02-the-prompt.md');
  assert.ok(index.includes('(12-console-input-and-layers.md)'), 'index links the complete console reference');
  assert.ok(prompt.includes('(12-console-input-and-layers.md)'), 'prompt tutorial links the reference');
});

await check('manual / shipped general input is discoverable and distinct from legacy and future devices', async () => {
  const reference = await read('docs/manual/12-console-input-and-layers.md');
  for (const path of ['docs/manual/README.md', 'docs/manual/02-the-prompt.md']) {
    assert.ok((await read(path)).includes('(12-console-input-and-layers.md#general-keyboard-events)'),
      `${path} links directly to general input`);
  }
  const glossary = renderGlossary(parseDocumentation(await read('lib/documentation.lisp')));
  assert.ok(glossary.includes('[General keyboard events](12-console-input-and-layers.md#general-keyboard-events)'));
  const general = reference.split('## General keyboard events\n')[1]?.split('## Mouse and wheel input\n')[0] ?? '';
  for (const match of reference.matchAll(/```lisp\n([\s\S]*?)\n```/gu)) {
    assert.ok(readAll(match[1] ?? '').length > 0, 'each standalone console example parses completely');
  }
  assert.match(general, /255 ordinary events plus one priority recovery/u);
  assert.match(general, /256-event\/drop-oldest/u, 'legacy loss semantics remain distinct');
  assert.match(general, /without consuming an event/u, 'cross-reader refusal is documented');
  assert.match(general, /proper[\s\S]*unique list[\s\S]*shift[\s\S]*ctrl[\s\S]*alt[\s\S]*meta/u);
  assert.match(general, /validated[\s\S]*not a key/u, 'matcher validation is not skipped for other kinds');
  assert.match(general, /input-event-recovery-keys event[\s\S]*input-event-recovery-dropped event/u,
    'the inspector demonstrates recovery snapshots, not just the event name');
  assert.match(general, /input-key-down\? 'right[\s\S]*input-key-down\? 'left[\s\S]*wait-frame/u,
    'a finite held-arrow example uses mirrored state and frame pacing');
  const mouse=reference.split('## Mouse and wheel input\n')[1]?.split('## Text, IME and native editing\n')[0] ?? '';
  for(const name of ['input-event-pointer-id','input-event-pointer-type','input-event-pointer-action',
    'input-event-pointer-button','input-event-pointer-buttons','input-event-position',
    'input-event-wheel-delta','input-event-wheel-unit','input-position->console-cell']) {
    assert.ok(mouse.includes(`(${name} `),`${name} has a shipped reference entry`);
    assert.ok(glossary.includes(`(${name} `),`${name} has authoritative glossary documentation`);
  }
  assert.match(mouse,/mask \*\*31\*\*[\s\S]*mask19[\s\S]*511[\s\S]*explicit opt-in/u);
  assert.match(mouse,/negative or outside[\s\S]*not clamped/u);
  assert.match(mouse,/partial-cell[\s\S]*DPR[\s\S]*current/u);
  assert.match(mouse,/native defaults[\s\S]*toolbar\/editable/u);
  for(const name of ['pointer-inspector','pointer-console-draw','pointer-wheel-units']) {
    assert.ok(mouse.includes(`/usr/examples/${name}.lisp`));
    assert.ok((await read('public/sw.js')).includes(`./docs/examples/${name}.lisp`));
    assert.match(await read(`docs/examples/${name}.lisp`),/\(when \(main-module\?\)/u);
  }
  const images = await read('docs/manual/05-images.md');
  assert.match(images, /live terminal ports[\s\S]*graphics handles[\s\S]*even stale/u);
  assert.match(images, /not the reference/u);
  const layers = reference.split('## Program layers\n')[1]?.split('## Startup and prompts\n')[0] ?? '';
  assert.match(layers, /3 is protected[\s\S]*off[\s\S]*solid-color[\s\S]*text/u);
  assert.match(layers, /eleven methods/u);
  assert.match(layers, /display-dimensions d[\s\S]*cells[\s\S]*not CSS/u);
  assert.match(layers, /live \*\*or stale\*\*[\s\S]*image/u);
  assert.match(layers, /current[\s\S]*layer-7 color\/alpha[\s\S]*not an image's backdrop/u);
  assert.match(layers, /layers 0–2 and 4–6[\s\S]*Solid-color 7[\s\S]*non-solid 7/u);
  const files = await read('docs/manual/03-files-and-directories.md');
  assert.doesNotMatch(files, /Keys as they are pressed and released are not there yet|no call yet to put text/u);
  assert.ok(files.includes('(12-console-input-and-layers.md#general-keyboard-events)'));
  for(const path of ['docs/manual/02-the-prompt.md','docs/manual/03-files-and-directories.md']) {
    const intro=await read(path);
    assert.ok(intro.includes('(12-console-input-and-layers.md#mixed-device-loop)'));
    assert.doesNotMatch(intro,/Mouse, gamepad and paste support remain later work|does not implement mouse, wheel or committed text/u);
  }
  const mixed = reference.split('## Mixed-device loop\n')[1]?.split('## Live terminal ports\n')[0] ?? '';
  assert.ok(mixed.includes('../examples/input-mixed-devices.lisp'));
  assert.match(mixed,/one `input-read-event`/u);
  assert.match(mixed,/contextless[\s\S]*revision-tagged replacement/u);
  assert.match(mixed,/Recovery clears partial text[\s\S]*current/u);
  assert.ok((await read('public/sw.js')).includes('./docs/examples/input-mixed-devices.lisp'));
});

await check('manual / finite audio reference covers every shipped audio operation and example', async () => {
  const reference = await read('docs/manual/14-finite-audio.md');
  const entries = parseDocumentation(await read('lib/documentation.lisp'))
    .flatMap(section => section.entries).filter(entry => entry.category === 'Audio');
  assert.ok(entries.length >= 18, 'all five tracked APIs and the H2 core are covered');
  for (const entry of entries) {
    const escaped = entry.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    assert.match(reference, new RegExp(`(?:\\(|\`)${escaped}(?=[\\s)\`])`, 'u'), `${entry.name} has a reference entry`);
  }
  const index = await read('docs/manual/README.md');
  assert.ok(index.includes('(14-finite-audio.md)'), 'manual index links finite audio');
  for (const file of ['audio-tone.lisp', 'audio-overlap.lisp', 'audio-status.lisp',
    'audio-voice-control.lisp', 'audio-voice-completion.lisp']) {
    assert.ok(reference.includes(`../examples/${file}`), `manual links ${file}`);
    await read(`docs/examples/${file}`);
  }
  assert.match(reference, /not.*audibility promise/u);
  assert.match(reference, /Every reachable tracked token refuses images/u);
  assert.match(reference, /64 terminal descriptors per Host/u);
  assert.match(reference, /There is no completion-wait/u);
});

/**
 * The spaces before a line's first character.
 *
 * @param {string} line one line of Markdown
 * @returns {number} how many there are
 */
function indentation(line) {
  return /^\s*/u.exec(line)?.[0].length ?? 0;
}

/**
 * Markup as the reader sees it: tags out, entities read, spaces run together.
 *
 * @param {string} html the markup
 * @returns {string} the text
 */
function plain(html) {
  return html
    // A block boundary separates words; a tag inside a line leaves the text
    // around it as it stands, so '/bin</code>, which' reads '/bin, which'.
    .replace(/<\/?(?:p|li|ul|ol|pre|h[1-6]|table|tr|td|th|main|nav|div)\b[^>]*>/gu, ' ')
    .replace(/<[^>]*>/gu, '')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, '&')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * The lists a page holds, one entry per top-level `<ul>` or `<ol>`: its text,
 * whether a list sits inside it, and whether a table does. Content that belongs
 * to an item is inside its list; content that fell out of the item is a sibling
 * of the list and appears in none of these entries.
 *
 * @param {string} html the page
 * @returns {{text: string, nested: boolean, table: boolean}[]} each list
 */
function listRegions(html) {
  /** @type {{text: string, nested: boolean, table: boolean}[]} */
  const regions = [];
  let depth = 0;
  let buffer = '';
  let nested = false;
  let table = false;

  for (const token of html.match(/<\/?[^>]*>|[^<]+/gu) ?? []) {
    if (!token.startsWith('<')) {
      if (depth > 0) buffer += token;
      continue;
    }

    if (depth > 0 && /^<table\b/u.test(token)) table = true;

    // A block boundary separates words. A tag inside a line leaves the text
    // around it as it stands, so '/bin</code>, which' reads '/bin, which'.
    if (depth > 0 && /^<\/?(?:p|li|pre|h[1-6]|table|tr|td|th|div|br)\b/u.test(token)) {
      buffer += ' ';
    }

    const tag = /^<(\/?)(?:ul|ol)\b/u.exec(token);
    if (tag === null) continue;

    if (tag[1] === '') {
      if (depth > 0) nested = true;
      depth += 1;
      continue;
    }

    depth -= 1;
    if (depth <= 0) {
      const text = plain(buffer);
      if (text !== '') regions.push({ text, nested, table });
      depth = 0;
      buffer = '';
      nested = false;
      table = false;
    }
  }

  return regions;
}

/**
 * A line of Markdown as a list item, or null.
 *
 * @param {string} line one line of Markdown
 * @returns {{indent: number, text: string} | null} the item
 */
function listItem(line) {
  const match = /^(\s*)(?:[-*]|\d+\.)\s+(.*)$/u.exec(line);
  if (match === null) return null;
  return { indent: match[1]?.length ?? 0, text: match[2] ?? '' };
}

/**
 * Whether a line starts something other than a paragraph.
 *
 * @param {string} line one line of Markdown
 * @returns {boolean} true for a heading, fence, table row or comment
 */
function startsBlock(line) {
  return /^\s*(?:#{1,6}\s|```|\||<!--)/u.test(line);
}

/**
 * A line of Markdown as the text it becomes: a code span keeps its text, a link
 * keeps its label, and the bold and italic marks go.
 *
 * @param {string} text the Markdown
 * @returns {string} the text, spaces run together
 */
function phrase(text) {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[`*_]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * What a page writes under its list items, as the reader should see it: the
 * example after a colon, a second paragraph, a table, and the items of a nested
 * list. Each entry is written indented past a list item in the Markdown, so it
 * belongs inside that item.
 *
 * @param {string} markdown the page's Markdown
 * @returns {{line: number, kind: 'example' | 'paragraph' | 'list' | 'table', text: string}[]} each block, and the line it starts on
 */
function underListItems(markdown) {
  const lines = markdown.split('\n');
  /** @type {{line: number, kind: 'example' | 'paragraph' | 'list' | 'table', text: string}[]} */
  const blocks = [];
  let fenced = false;

  for (const [at, line] of lines.entries()) {
    if (/^\s*```/u.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;

    // An item indented past the one above it is a list nested in that item.
    const item = listItem(line);
    if (item !== null && item.indent > 0) {
      const text = phrase(item.text);
      if (text !== '') blocks.push({ line: at + 1, kind: 'list', text });
      continue;
    }

    // A blank line, then content indented past the item, is that item's too.
    if (line.trim() !== '') continue;
    const next = lines[at + 1] ?? '';
    const spaces = indentation(next);
    if (next.trim() === '' || spaces === 0) continue;

    // The item is the nearest block above that is not itself written under one.
    let above = at - 1;
    let indent = -1;
    for (;;) {
      while (above >= 0 && (lines[above] ?? '').trim() !== '') above -= 1;
      const start = lines[above + 1] ?? '';
      const found = /^(\s*)(?:[-*]|\d+\.)\s+\S/u.exec(start);
      if (found !== null) {
        indent = found[1]?.length ?? 0;
        break;
      }
      if (indentation(start) === 0) break;
      above -= 1;
    }
    if (indent === -1 || spaces <= indent) continue;

    /** @type {string[]} */
    const block = [];
    let index = at + 1;
    while (index < lines.length) {
      const row = lines[index] ?? '';
      if (row.trim() === '' || indentation(row) <= indent) break;
      block.push(row.trim());
      index += 1;
    }

    // A fenced example is checked by its first line of code.
    const first = block[0] ?? '';
    if (/^```/u.test(first)) {
      const code = block.find((row, place) => place > 0 && !/^```/u.test(row));
      if (code !== undefined) blocks.push({ line: at + 2, kind: 'example', text: code });
      continue;
    }

    if (/^\|/u.test(first)) {
      const cells = block
        .filter((row) => /^\|/u.test(row) && !/^\|[\s:|-]+\|$/u.test(row))
        .flatMap((row) => row.replace(/^\|/u, '').replace(/\|$/u, '').split('|'))
        .map((cell) => phrase(cell))
        .filter((cell) => cell !== '');
      if (cells.length > 0) blocks.push({ line: at + 2, kind: 'table', text: cells.join(' ') });
      continue;
    }

    // A nested list after a blank line: its items are read as nested items.
    if (listItem(first) !== null) continue;

    const text = phrase(block.join(' '));
    if (text !== '') blocks.push({ line: at + 2, kind: 'paragraph', text });
  }

  return blocks;
}

// A list item that ends with a colon carries its example, a second paragraph, a
// table or a nested list, indented under it in the Markdown. The converter once
// stopped the item at the blank line above that content, so the content was
// laid out at the left edge, outside the list: chapter 2 lost the blocks under
// three bullets, chapter 4 the examples under its steps, and chapter 5 the
// restore example under step 1. The page still showed every word, so only a
// reader noticed.
await check('manual / every example, paragraph, nested list and table under a list item stays inside the list', async () => {
  const target = await mkdtemp(join(tmpdir(), 'wdos-manual-'));
  try {
    await writeManual(target);
    const sources = (await readdir(join(ROOT, 'docs', 'manual')))
      .filter((file) => file.endsWith('.md'))
      .sort();
    /** @type {Record<string, number>} */
    const counts = {};

    for (const source of sources) {
      const page = source === 'README.md' ? 'index.html' : `${source.slice(0, -3)}.html`;
      const markdown = await read(`docs/manual/${source}`);
      const regions = listRegions(await readFile(join(target, page), 'utf8'));

      for (const block of underListItems(markdown)) {
        counts[block.kind] = (counts[block.kind] ?? 0) + 1;

        // A nested list has to be a list inside the list, and a table a table
        // inside it: words alone would pass for a paragraph or for a run of
        // dashes, and the loss would stay quiet.
        const holds = regions.some((region) => {
          if (!region.text.includes(block.text)) return false;
          if (block.kind === 'list') return region.nested;
          if (block.kind === 'table') return region.table;
          return true;
        });

        assert.ok(
          holds,
          `${source}:${block.line} writes "${block.text}" under a list item, but ${page} keeps it outside its list`,
        );
      }
    }

    assert.ok((counts.example ?? 0) > 0, 'the manual writes an example under a list item');
    assert.ok((counts.paragraph ?? 0) > 0, 'the manual writes a second paragraph under a list item');
    assert.ok((counts.list ?? 0) > 0, 'the manual writes a nested list under a list item');
  } finally {
    await rm(target, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------ the manifest */

/**
 * The fields of `public/manifest.webmanifest` these checks read.
 *
 * @typedef {object} Manifest
 * @property {string} name
 * @property {string} short_name
 * @property {string} [description]
 * @property {string} start_url
 * @property {string} scope
 * @property {string} display
 * @property {string} theme_color
 * @property {string} background_color
 * @property {{ src: string, sizes: string, type: string, purpose?: string }[]} icons
 */

/** @type {Manifest | null} */
let manifest = null;

await check('manifest / the web app manifest is installable', async () => {
  const parsed = JSON.parse(await read('public/manifest.webmanifest'));
  manifest = parsed;

  assert.equal(parsed.name, 'wdos');
  assert.equal(parsed.short_name, 'wdos');
  assert.ok(parsed.description?.length > 0, 'a description is present');
  assert.equal(parsed.start_url, './', 'start_url is relative to the manifest');
  assert.equal(parsed.scope, './', 'scope covers the whole app');
  assert.equal(parsed.display, 'standalone', 'it opens without browser chrome');
  assert.equal(parsed.theme_color, '#000000');
  assert.equal(parsed.background_color, '#000000');
  assert.ok(Array.isArray(parsed.icons) && parsed.icons.length > 0, 'icons are declared');
});

await check('manifest / every declared icon is a PNG of the size it claims', async () => {
  assert.ok(manifest, 'the manifest parsed');

  for (const icon of manifest.icons) {
    assert.equal(icon.type, 'image/png', `${icon.src} is a PNG`);
    const match = /^(\d+)x(\d+)$/.exec(icon.sizes);
    assert.ok(match, `${icon.src} declares a WxH size`);

    const bytes = await readFile(join(PUBLIC, icon.src));
    const actual = pngSize(bytes);
    assert.equal(actual.width, Number(match[1]), `${icon.src} is ${match[1]} px wide`);
    assert.equal(actual.height, Number(match[2]), `${icon.src} is ${match[2]} px tall`);
  }

  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes('192x192'), 'the 192 px icon installers want is there');
  assert.ok(sizes.includes('512x512'), 'the 512 px icon installers want is there');
  assert.ok(
    manifest.icons.some((icon) => icon.purpose === 'maskable'),
    'a maskable icon is declared',
  );
});

await check('icons / the committed PNGs match the icon generator', async () => {
  for (const file of iconFiles()) {
    const committed = await readFile(join(PUBLIC, file.path)).catch(() => null);
    assert.ok(committed, `public/${file.path} exists`);
    assert.ok(committed.equals(file.data), `public/${file.path} is what npm run icons writes`);
  }
});

/* -------------------------------------------------------- the service worker */

await check('service worker / the shell precaches files that exist', async () => {
  const entries = precacheEntries(await read('public/sw.js'));
  assert.ok(entries.length >= 10, `the shell names ${entries.length} files`);
  assert.ok(entries.includes('./'), 'the start url is precached');
  assert.ok(
    entries.some((entry) => entry === './assets/fonts/cp437-8x12.atlas.png'),
    'the glyph atlas is precached, so the console starts offline',
  );
  assert.ok(
    entries.some((entry) => entry.endsWith('.wasm')),
    'the compiled REPL is precached, so the prompt starts offline',
  );
  for (const path of COG_LIBRARY) {
    assert.ok(entries.includes(`./${path}`), `${path} is precached, so ?kernel=cog boots offline`);
  }
  for (const path of COG_EXAMPLES) {
    assert.ok(entries.includes(`./${path}`), `${path} is precached, so /usr/examples is there offline`);
  }

  for (const entry of entries) {
    const path = shellFile(entry);
    await access(join(ROOT, path)).catch(() => {
      assert.fail(`the precache entry ${entry} has no file at ${path}`);
    });
  }
});

await check('service worker / install, activate and fetch are wired', async () => {
  const script = await read('public/sw.js');
  assert.match(script, /addEventListener\('install'/, 'install precaches the shell');
  assert.match(script, /addEventListener\('activate'/, 'activate drops old caches');
  assert.match(script, /addEventListener\('fetch'/, 'fetch answers requests');
  assert.match(script, /self\.skipWaiting\(\)/, 'a new shell takes over at once');
  assert.match(script, /self\.clients\.claim\(\)/, 'open pages are claimed');
  assert.match(script, /request\.mode === 'navigate'/, 'navigations take the network first');
  assert.match(script, /url\.origin !== self\.location\.origin/, 'cross-origin requests are left alone');
});

// The machine runs in a worker that blocks on its calls (TODO.md, E7), which
// needs SharedArrayBuffer and so cross-origin isolation. GitHub Pages cannot
// send the headers, so the service worker adds them to what it serves; the
// desktop app sends them itself.
await check('service worker / what it serves is cross-origin isolated, and so is the desktop app', async () => {
  const script = await read('public/sw.js');
  assert.match(script, /\.then\(isolated\)/, 'every response passes through isolated()');
  assert.match(script, /headers\.set\('Cross-Origin-Opener-Policy', 'same-origin'\)/, 'COOP');
  assert.match(script, /headers\.set\('Cross-Origin-Embedder-Policy', 'require-corp'\)/, 'COEP');
  const tauri = JSON.parse(await read('src-tauri/tauri.conf.json'));
  assert.deepEqual(tauri.app.security.headers, {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  });
});

// `npm run tauri:dev` serves `dist/` through tools/dev-server.mjs instead of the
// Tauri CLI's built-in server, which sends no such headers: a page it served was
// not isolated, and the compiled REPL's worker could not start in it.
// The window loads `index.html` itself: no platform config sends it to the
// reference evaluator any more, so every system runs the compiled REPL.
await check('desktop configs / the window loads index.html and the compiled REPL', async () => {
  const base = JSON.parse(await read('src-tauri/tauri.conf.json'));
  assert.equal(base.app.windows[0].url, undefined, 'the base window loads index.html and the compiled REPL');
});

await check('dev server / the page it serves is cross-origin isolated', async () => {
  const server = await startDevServer({ dir: PUBLIC, port: 0 });
  try {
    const response = await fetch(`${server.url}/index.html`);
    assert.equal(response.status, 200, 'index.html is served');
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin', 'COOP');
    assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp', 'COEP');
    assert.match(await response.text(), /<html/, 'and the body is the page');
  } finally {
    await server.close();
  }
});

await check('service worker / the cache version matches the precached files', async () => {
  const committed = committedVersion(await read('public/sw.js'));
  const derived = await shellVersion(ROOT);

  assert.equal(
    committed,
    derived,
    `public/sw.js commits cache version '${committed}', but the precached files hash to '${derived}'; run npm run shell`,
  );
});

/* ------------------------------------------------------------------ report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ninstalled app');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} installed-app checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
