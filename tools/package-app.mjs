#!/usr/bin/env node
/** Explicit allowlist -> standalone graphical script page. Never publishes or deletes output. */
import { readFile, writeFile, mkdir, lstat, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appPath, appArguments, appScript, APP_LIMITS } from '../src/app/bundle.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hash = (/** @type {Uint8Array|string} */ bytes) => createHash('sha256').update(bytes).digest('hex');
const escape = (/** @type {string} */ text) => text.replace(/[&<>"']/gu, c =>
  /** @type {Record<string,string>} */ ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c] ?? c);

/** Reject symlinks at every source component, including internal ones.
 * @param {string} root @param {string} path */
async function selectedFile(root, path) {
  appPath(path);
  let current = root;
  for (const part of path.split('/')) {
    current = join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error(`Symlink source refused: ${path}`);
  }
  const info = await lstat(current);
  if (!info.isFile() || info.size > APP_LIMITS.file) throw new Error(`Invalid or oversized source: ${path}`);
  const bytes = await readFile(current);
  if (bytes.length > APP_LIMITS.file) throw new Error(`Source grew over its limit: ${path}`);
  return bytes;
}

/** Exact source preflight shared with editor tooling. Reads only selected files;
 * never evaluates Lisp or creates an output directory.
 * @param {{source:string,manifest:string}} options */
export async function prepareApplication({ source, manifest }) {
  source = resolve(source);
  if ((await lstat(source)).isSymbolicLink() || !(await lstat(source)).isDirectory())
    throw new Error('Application source must be an actual directory');
  const manifestFile = resolve(manifest), manifestInfo = await lstat(manifestFile);
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink() || manifestInfo.size > APP_LIMITS.file)
    throw new Error('Application manifest must be a regular file of at most 4 MiB');
  const manifestBytes = await readFile(manifestFile);
  if (manifestBytes.length > APP_LIMITS.file) throw new Error('Application manifest is too large');
  const spec = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  if (!spec || typeof spec !== 'object') throw new Error('Invalid application manifest');
  if (Object.keys(spec).some(key => !['format','name','version','entry','args','files','notices'].includes(key)))
    throw new Error('Unknown application manifest field');
  if (spec.format !== 1 || typeof spec.name !== 'string' || !spec.name.trim() || spec.name.length > 80 ||
      typeof spec.version !== 'string' || !spec.version || spec.version.length > 40 ||
      /[\u0000-\u001f\u007f]/u.test(spec.name + spec.version) ||
      !Array.isArray(spec.files) || spec.files.length === 0 || spec.files.length > APP_LIMITS.files ||
      !Array.isArray(spec.notices ?? [])) throw new Error('Invalid application manifest');
  const entry = appPath(spec.entry), args = appArguments(spec.args ?? []);
  appScript(entry, args);
  /** @type {{path:string,size:number,sha256:string,base64:string}[]} */
  const files = [];
  const seen = new Set();
  let total = 0;
  for (const value of spec.files) {
    const path = appPath(value);
    if (seen.has(path)) throw new Error(`Duplicate application file: ${path}`);
    seen.add(path);
    const bytes = await selectedFile(source, path);
    total += bytes.length;
    if (total > APP_LIMITS.total) throw new Error('Application files exceed 16 MiB');
    files.push({ path, size: bytes.length, sha256: hash(bytes), base64: bytes.toString('base64') });
  }
  if (!seen.has(entry) && !seen.has(entry + '/init.lisp')) throw new Error('Entry/init.lisp is not included in the manifest');
  for (const path of seen) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++)
      if (seen.has(parts.slice(0, i).join('/'))) throw new Error('Application file/directory collision');
  }
  const projectNotice = await readFile(join(ROOT, 'LICENSES/README.md'), 'utf8');
  const notices = [{ path: 'wdos third-party/project notices', text: projectNotice,
    size: Buffer.byteLength(projectNotice), sha256: hash(projectNotice) }];
  if ((spec.notices ?? []).length > 64) throw new Error('Too many application notices');
  for (const value of spec.notices ?? []) {
    const path = appPath(value), bytes = await selectedFile(source, path);
    total += bytes.length;
    if (total > APP_LIMITS.total) throw new Error('Application files/notices exceed 16 MiB');
    notices.push({ path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), size: bytes.length, sha256: hash(bytes) });
  }
  return { source, name: spec.name, version: spec.version, entry, args, files, notices, total };
}

/** @param {{source:string,manifest:string,out:string}} options */
export async function packageApplication({ source, manifest, out }) {
  source = resolve(source); out = resolve(out);
  if ([source, ROOT].some(root => root === out || root.startsWith(out + sep)))
    throw new Error('Output cannot replace a source root or its ancestor');
  const { name, version: appVersion, entry, args, files, notices, total } = await prepareApplication({ source, manifest });
  const spec = { name, version: appVersion };
  /** @type {Map<string,Uint8Array|string>} */
  const output = new Map();
  /** @param {string} directory @param {string} target */
  async function tree(directory, target) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (item.name.startsWith('.') || (target === 'src' && item.name === 'node')) continue;
      if (item.isSymbolicLink()) throw new Error(`Runtime symlink refused: ${join(directory, item.name)}`);
      const path = target + '/' + item.name;
      if (item.isDirectory()) await tree(join(directory, item.name), path);
      else if (item.isFile()) output.set(path, await readFile(join(directory, item.name)));
    }
  }
  await tree(join(ROOT, 'src'), 'src'); await tree(join(ROOT, 'lib'), 'lib');
  // /usr/images, read-only to the application as to a session (src/cog/images.js).
  await tree(join(ROOT, 'assets/images'), 'assets/images');
  for (const path of ['assets/fonts/cp437-8x12.atlas.png','assets/fonts/cp437-8x12.atlas.json',
    'assets/wasm/wdos-runtime.wasm','assets/wasm/wdos-compiler.wasm',
    'public/icons/icon-192.png','public/icons/icon-512.png'])
    output.set(path.replace(/^public\//u, ''), await readFile(join(ROOT, path)));
  output.set('application.json', JSON.stringify({ format: 1, name: spec.name, version: spec.version, entry, args, files }) + '\n');
  output.set('app.js', "import { startApplicationPage } from './src/app/page.js';\nvoid startApplicationPage();\n");
  output.set('app.css', 'html,body{height:100%;margin:0;background:#000;overflow:hidden}#status,#restart,#about{position:fixed;z-index:10;bottom:8px;padding:8px;background:#182030;color:white;font:14px sans-serif}#status{left:8px;max-width:70vw}#restart{right:8px}#about{right:8px;top:8px;bottom:auto;font-size:11px}#boot{position:fixed;inset:0;z-index:8;background:#000;color:#bbb;padding:1rem;display:flex;flex-direction:column;font:13px/1.5 monospace}#boot h1{font:inherit;color:white;margin:0 0 1rem}#boot-lines{overflow:auto;flex:1;min-height:0;overflow-wrap:anywhere}#boot-current{padding-top:1rem;color:#ddd}#boot-current:after{content:" ▊";animation:boot-pulse 1s steps(2,end) infinite}.boot-ok{color:#8c8}.boot-fail{color:#f88}@keyframes boot-pulse{50%{opacity:0}}@media(prefers-reduced-motion:reduce){#boot-current:after{animation:none}}[data-app-state="running"] #about,[hidden]{display:none!important}\n');
  output.set('index.html', `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(spec.name)}</title><link rel="stylesheet" href="app.css"><link rel="manifest" href="manifest.webmanifest"><meta name="theme-color" content="#000000"><canvas id="screen" role="img" aria-label="${escape(spec.name)} application screen"></canvas><section id="boot" aria-label="Application startup"><h1>Booting ${escape(spec.name)}</h1><div id="boot-lines" role="log" aria-live="polite"></div><div id="boot-current" role="status">Loading application host…</div></section><div id="status" role="status" hidden>Loading ${escape(spec.name)}. Serve over HTTPS or localhost, not file://.</div><button id="restart" hidden>Restart application</button><a id="about" href="notices.html" target="_blank" rel="noopener">About / licenses</a><noscript>JavaScript is required.</noscript><script type="module" src="app.js"></script></html>\n`);
  output.set('manifest.webmanifest', JSON.stringify({ name: spec.name, short_name: Array.from(spec.name).slice(0, 20).join(''), start_url: './', scope: './', display: 'standalone',
    background_color: '#000000', theme_color: '#000000', icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] }) + '\n');
  output.set('notices.html', `<!doctype html><meta charset="utf-8"><title>${escape(spec.name)} notices</title><h1>${escape(spec.name)} — packaged application</h1><p>Powered by wdos. Application files are visible source/data, not encrypted or a hostile-code sandbox. This build launches only its declared application; it exposes no general REPL, personal home, session Save/Restore, native bridge or networking. Conversation/state is in memory and is lost on reload. The packager cannot grant licensing rights; review these notices before distributing.</p>${notices.map(n => `<h2>${escape(n.path)}</h2><pre style="white-space:pre-wrap">${escape(n.text)}</pre>`).join('')}\n`);
  output.set('README.txt', `${spec.name} ${spec.version}\nServe this directory over HTTPS or localhost (not file://).\nFrom this directory: python3 -m http.server 3001\nThen open http://localhost:3001/\nThe first visit may reload once to install the isolated offline shell.\nOnly /app/${entry} is launched. There is no general REPL or personal home/session UI.\n/home and /tmp are temporary; /app is read-only to the VM. Reload/restart loses conversation data.\nNo app network, persistent storage, native bridge or audible backend is supplied in this initial host.\nSource files and data are shipped, not encrypted. See notices.html; review distribution rights.\nRebuild to a new output directory; existing output is never deleted or overwritten.\n`);
  const inventory = [...output.keys()].sort();
  const version = hash(inventory.map(path => path + ':' + hash(/** @type {Uint8Array|string} */ (output.get(path)))).join('\n')).slice(0, 16);
  output.set('sw.js', `const VERSION=${JSON.stringify(version)}, FILES=${JSON.stringify(inventory)};
const PREFIX='wdos-app:'+self.registration.scope, CACHE=PREFIX+VERSION;
function isolated(response){if(!response||response.type==='opaque')return response;const h=new Headers(response.headers);h.set('Cross-Origin-Opener-Policy','same-origin');h.set('Cross-Origin-Embedder-Policy','require-corp');h.set('Cross-Origin-Resource-Policy','same-origin');return new Response(response.body,{status:response.status,statusText:response.statusText,headers:h});}
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll(FILES.map(p=>new URL(p,self.registration.scope).href));await self.skipWaiting();})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{const url=new URL(event.request.url);if(event.request.method!=='GET'||url.origin!==self.location.origin||!url.href.startsWith(self.registration.scope))return;event.respondWith((async()=>{const cache=await caches.open(CACHE);const request=url.pathname.endsWith('/')?new URL('index.html',url).href:event.request;return isolated(await cache.match(request,{ignoreSearch:true})||await fetch(event.request));})());});
`);
  // Validate all sources first; mkdir is exclusive. Existing output is never removed.
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out);
  for (const [path, bytes] of output) {
    await mkdir(dirname(join(out, path)), { recursive: true });
    await writeFile(join(out, path), bytes);
  }
  return { out, name: spec.name, files: files.length, bytes: total, version,
    inventory: files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
    notices: notices.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
    shipping: [...output].map(([path, bytes]) => ({ path,
      size: typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength, sha256: hash(bytes) }))
      .sort((a, b) => a.path.localeCompare(b.path)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  /** @type {Record<string,string>} */
  const options = {};
  for (let i = 2; i < process.argv.length; i += 2) {
    const flag = process.argv[i], value = process.argv[i + 1];
    if (!flag || !['--source','--manifest','--out'].includes(flag) || !value || options[flag.slice(2)]) {
      console.error('Usage: node tools/package-app.mjs --source DIRECTORY --manifest FILE --out NEW-DIRECTORY');
      process.exit(2);
    }
    options[flag.slice(2)] = value;
  }
  if (!options.source || !options.manifest || !options.out) {
    console.error('Usage: node tools/package-app.mjs --source DIRECTORY --manifest FILE --out NEW-DIRECTORY');
    process.exit(2);
  }
  packageApplication({ source: options.source, manifest: options.manifest, out: options.out })
    .then(result => console.log(`${result.name}: ${result.files} selected files, ${result.bytes} bytes; site ${result.out}`))
    .catch(error => { console.error(`Application package failed: ${error.message}`); process.exitCode = 1; });
}
