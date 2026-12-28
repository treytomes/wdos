'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const readline = require('node:readline');
const { fileManifest, readToolchain, sha256 } = require('./toolchain.mjs');
const { diskBridge } = require('../../src/node/disk.mjs');
const wire = require('./preview-wire');

const INPUTS = ['src', 'lib', 'usr/util', 'usr/games', 'assets/wasm', 'assets/fonts', 'assets/sounds', 'assets/images', 'LICENSES', 'docs/examples'];
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
async function snapshotRuntime(root, { packaging = false } = {}) {
  const extraFiles = packaging ? ['tools/package-app.mjs', 'public/icons/icon-192.png', 'public/icons/icon-512.png'] : [];
  let files = 0, total = 0, directories = 0;
  const bound = async (name, depth = 0) => {
    if (depth > 16) throw new Error('Preview runtime directory depth exceeds its limit');
    const stat = await fsp.lstat(name);
    if (stat.isSymbolicLink()) throw new Error('Preview runtime symlinks are refused');
    if (stat.isDirectory()) {
      if (++directories > 2048) throw new Error('Preview runtime directory count exceeds its limit');
      const entries = await fsp.readdir(name);
      if (entries.length > 2048) throw new Error('Preview runtime directory entries exceed their limit');
      for (const entry of entries) await bound(path.join(name, entry), depth + 1);
    } else if (stat.isFile()) {
      files++; total += stat.size;
      if (files > 2048 || stat.size > 8 * 1024 * 1024 || total > 64 * 1024 * 1024)
        throw new Error('Preview runtime snapshot exceeds its file/byte limit');
    } else throw new Error('Preview runtime requires regular files');
  };
  await bound(path.join(root, 'package.json'));
  for (const name of INPUTS) await bound(path.join(root, name));
  for (const name of extraFiles) {
    let current = root;
    for (const part of name.split('/')) {
      current = path.join(current, part);
      if ((await fsp.lstat(current)).isSymbolicLink()) throw new Error('Packager runtime symlinks are refused');
    }
    await bound(current);
  }
  readToolchain(root);
  if (!fs.existsSync(path.join(root, 'assets/fonts/cp437-8x12.atlas.png'))) throw new Error('Generate the selected runtime font atlas before previewing (npm run atlas).');
  const expected = { 'package.json': sha256(fs.readFileSync(path.join(root, 'package.json'))) };
  for (const name of INPUTS) for (const [file, hash] of Object.entries(fileManifest(path.join(root, name)))) expected[name + '/' + file] = hash;
  for (const name of extraFiles) expected[name] = sha256(fs.readFileSync(path.join(root, name)));
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'wdos-preview-'));
  try {
    for (const name of INPUTS) await fsp.cp(path.join(root, name), path.join(directory, name), { recursive: true });
    await fsp.copyFile(path.join(root, 'package.json'), path.join(directory, 'package.json'));
    for (const name of extraFiles) {
      await fsp.mkdir(path.dirname(path.join(directory, name)), { recursive: true });
      await fsp.copyFile(path.join(root, name), path.join(directory, name));
    }
    const files = fileManifest(directory);
    const ordered = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
    if (ordered(files) !== ordered(expected)) throw new Error('Runtime changed while preparing preview; retry.');
    const manifest = { schema: 1, tooling: 1, version: JSON.parse(fs.readFileSync(path.join(directory, 'package.json'))).version,
      runtime: files['assets/wasm/wdos-runtime.wasm'], compiler: files['assets/wasm/wdos-compiler.wasm'],
      files, fingerprint: sha256(JSON.stringify(files)) };
    await fsp.writeFile(path.join(directory, 'toolchain.json'), JSON.stringify(manifest));
    return { directory, toolchain: readToolchain(directory) };
  } catch (error) { await fsp.rm(directory, { recursive: true, force: true }); throw error; }
}

class PreviewPanel {
  constructor({ vscode, context, project, entry, mode, application, nodePath, log, onDispose, column, cacheManager, cacheProject }) {
    Object.assign(this, { vscode, context, project, entry, mode, application, nodePath, log, onDispose, cacheManager, cacheProject });
    this.cachePending = 0; this.cacheReady = false; this.cache = null;
    this.cacheOutstanding = new Set();
    this.column = column ?? vscode.ViewColumn.Beside;
    this.generation = 0; this.disposed = false; this.activeVM = false; this.state = { state: 'preparing', mode };
    this.transportState = { sent: 0, received: 0, lastSent: null, lastReceived: null };
    this.panel = vscode.window.createWebviewPanel('wdos.preview', 'wdos Preview', this.column,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
    this.panel.onDidDispose(() => this.dispose());
    this.panel.onDidChangeViewState(event => {
      if (!event.webviewPanel.visible && !this.disposed) this.suspend();
    });
    this.panel.webview.onDidReceiveMessage(message => this.receive(message));
  }
  async start() {
    this.panel.webview.html = '<!doctype html><p>Preparing isolated wdos preview…</p>';
    try {
      const relative = path.relative(this.project.sourceRoot, this.entry).split(path.sep).join('/');
      if (relative.startsWith('../') || path.isAbsolute(relative)) throw new Error('Preview entry is outside sourceRoot');
      if (this.mode === 'development') {
        const bridge = diskBridge(this.project.sourceRoot);
        const info = await bridge.stat(relative);
        if (info.kind === 'dir' && (await bridge.stat((relative ? relative + '/' : '') + 'init.lisp')).kind !== 'file')
          throw new Error('Preview directory requires an init.lisp file');
        if (!['file', 'dir'].includes(info.kind)) throw new Error('Preview entry must be source or a directory');
      }
      this.snapshot = await snapshotRuntime(this.project.runtimeRoot);
      if (this.disposed) { await fsp.rm(this.snapshot.directory, { recursive: true, force: true }); return; }
      const args = [this.context.asAbsolutePath('dist/preview-server.mjs'), '--runtime-root', this.snapshot.directory,
        '--source-root', this.project.sourceRoot, '--mode', this.mode];
      if (this.mode === 'production') args.push('--project-root', this.project.workspace, '--bundle', this.application.bundle, '--entry', this.application.entry);
      this.child = cp.spawn(this.nodePath, args, { cwd: this.project.workspace, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const lines = this.lines = readline.createInterface({ input: this.child.stdout });
      lines.on('line', line => {
        try {
          if (Buffer.byteLength(line) > wire.LIMIT) throw new Error('Preview response exceeds its limit');
          const message = JSON.parse(line);
          this.transportState.received++; this.transportState.lastReceived = message.type;
          this.transportState.lastGeneration = message.generation ?? null;
          if (message.type === 'vm') {
            this.transportState.lastVmType = message.body?.type ?? null;
            this.transportState.lastFault = message.body?.type === 'fault' ? String(message.body.message).slice(0, 512) : null;
          }
          if (message.type === 'hello') { this.hello = message; this.initialize(); }
          else if (this.activeVM && message.generation === this.generation) this.panel.webview.postMessage(message);
          else if (message.type === 'error') this.fail(message.message);
        } catch (error) { this.fail(error.message); }
      });
      this.child.stderr.on('data', bytes => this.log(bytes.toString()));
      this.child.stdin.on('error', error => { if (!this.disposed) this.fail(error.message); });
      this.child.on('error', error => this.fail('Preview Node.js 24+ could not start: ' + error.message));
      this.child.on('exit', code => {
        if (!this.disposed) this.fail('Preview VM service stopped (status ' + code + ')');
      });
      this.configuration = { mode: this.mode, entry: relative || '.', runtimeBase: this.panel.webview.asWebviewUri(this.vscode.Uri.file(this.snapshot.directory)).toString() + '/',
        sourceLabel: this.project.sourceRoot, fingerprint: this.snapshot.toolchain.fingerprint };
      this.panel.webview.options = { enableScripts: true, localResourceRoots: [this.vscode.Uri.file(this.snapshot.directory), this.vscode.Uri.file(this.context.asAbsolutePath('dist'))] };
      if (this.panel.visible) this.showPage();
      else this.suspend();
    } catch (error) { this.fail(error.message); }
    return this;
  }
  showPage() {
    this.instance = null; this.activeVM = false; this.initialized = false;
    const nonce = crypto.randomBytes(16).toString('hex');
    this.expectedInstance = crypto.randomUUID();
    const script = this.panel.webview.asWebviewUri(this.vscode.Uri.file(this.context.asAbsolutePath('dist/preview-page.js')));
    const csp = this.panel.webview.cspSource;
    this.panel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' ${csp}; style-src 'nonce-${nonce}'; img-src ${csp} blob: data:; connect-src ${csp};">
      <style nonce="${nonce}">html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000;color:var(--vscode-foreground);font:12px sans-serif}canvas{position:absolute;top:0;left:0;outline:none}#toolbar{position:fixed;bottom:0;height:48px;box-sizing:border-box;left:0;right:0;background:var(--vscode-editor-background);display:flex;align-items:center;gap:6px;padding:4px;overflow:auto}button,input{font:inherit}#status{white-space:nowrap}#debug{position:fixed;right:8px;top:8px;max-height:45%;max-width:50%;overflow:auto;background:var(--vscode-editor-background);padding:8px}pre{white-space:pre-wrap}</style>
      </head><body data-instance="${this.expectedInstance}"><canvas id="screen" tabindex="0" aria-label="wdos application"></canvas>
      <div id="toolbar"><button id="restart">Restart</button><button id="pause">Interrupt</button><button id="audio">Enable sound</button><button id="host-key" disabled>Host: Right Ctrl</button><span id="status">Starting…</span></div>
      <section id="debug" hidden><div id="restarts"></div><form id="evaluate"><input id="expression" maxlength="3000" placeholder="Explicit debugger expression"><button>Evaluate</button></form><pre id="variables"></pre></section>
      <script nonce="${nonce}" src="${escape(script)}"></script></body></html>`;
  }
  initialize() {
    if (!this.instance || !this.hello || this.initialized || this.disposed) return;
    this.initialized = true;
    this.panel.webview.postMessage({ type: 'initialize', configuration: { ...this.configuration, generation: this.generation }, bundle: this.hello.bundle });
  }
  send(message) {
    if (!this.child?.stdin.writable || this.disposed) throw new Error('Preview VM service is unavailable');
    const text = wire.packet(message) + '\n';
    if (this.child.stdin.writableLength + Buffer.byteLength(text) > wire.LIMIT * 2) throw new Error('Preview request queue exceeds its limit');
    this.child.stdin.write(text);
    this.transportState.sent++; this.transportState.lastSent = message.type;
  }
  receive(message) {
    try {
      if (this.disposed || !message || typeof message !== 'object' || message.instance !== this.expectedInstance || !this.expectedInstance) return;
      if (message.type === 'ready') {
        if (this.instance && this.instance !== message.instance) this.send({ type: 'stop', generation: this.generation });
        this.instance = message.instance; this.activeVM = false; this.initialized = false; this.initialize(); return;
      }
      if (message.instance !== this.instance) return;
      if (message.type === 'cache-prepare' || message.type === 'cache') {
        void this.receiveCache(message); return;
      }
      if (message.type === 'state') {
        if (message.state?.generation !== this.generation) return;
        this.state = { ...message.state, mode: this.mode, fingerprint: this.snapshot?.toolchain.fingerprint,
          transport: this.transportState, ...(this.cache ? { cache: { ...this.cache } } : {}) }; return;
      }
      if (message.type === 'error') { this.log(message.message); return; }
      if (!['start', 'wake', 'sync', 'interrupt', 'stop', 'fs'].includes(message.type)) throw new Error('Unsupported preview request');
      if (message.type === 'start') {
        if (!Number.isSafeInteger(message.generation) || message.generation <= this.generation) throw new Error('Stale preview start');
        this.generation = message.generation; this.activeVM = true;
      } else if (message.generation !== this.generation || !this.activeVM) return;
      if (message.type === 'stop') this.stopCache();
      const body = wire.decode(message); delete body.instance;
      this.send(body);
    } catch (error) { this.fail(error.message); }
  }
  suspend() {
    this.stopCache();
    if (this.child?.stdin.writable) this.send({ type: 'stop', generation: this.generation });
    this.activeVM = false; this.instance = null; this.expectedInstance = null;
    this.state = { state: 'stopped-hidden', mode: this.mode };
    // Destroy the document as well as the VM: native AudioContexts must not
    // outlive a suspended webview script. Returning never restarts old voices.
    this.panel.webview.html = '<!doctype html><p>wdos preview stopped while hidden. Run “Restart wdos Preview” to start a fresh VM.</p>';
  }
  restart() {
    if (this.disposed || !this.snapshot) return;
    if (this.child?.stdin.writable) this.send({ type: 'stop', generation: this.generation });
    this.stopCache();
    this.showPage(); this.panel.reveal(this.column);
  }
  interrupt() { this.panel.webview.postMessage({ type: 'control', action: 'interrupt' }); }
  evaluate(line) { this.panel.webview.postMessage({ type: 'control', action: 'evaluate', line }); }
  invokeRestart(index) { this.panel.webview.postMessage({ type: 'control', action: 'restart', index }); }
  fail(message) {
    if (this.disposed) return;
    this.log(message); this.state = { state: 'failed', error: message, mode: this.mode };
    this.activeVM = false;
    this.stopCache();
    try { if (this.child?.stdin.writable) this.send({ type: 'stop', generation: this.generation }); } catch {}
    this.instance = null; this.expectedInstance = null;
    this.panel.webview.html = '<!doctype html><h3>wdos preview could not run</h3><pre>' + escape(message) + '</pre>';
  }
  async dispose() {
    if (this.disposed) return this.closing;
    this.disposed = true; this.activeVM = false;
    this.lines?.close(); this.child?.stdin.end(); this.child?.kill();
    this.onDispose?.(this);
    this.cacheReady = false;
    this.closing = (async () => {
      // Cancel immediately, then await preparation as well as actual cleanup.
      // stopCache() is unsuitable here because it deliberately swallows faults
      // for live preview status; a swallowed drain is not proof of release.
      const stopping = this.cacheManager?.stop(this, this.cacheGeneration);
      // Observe an early rejection while a pending preparation still drains.
      const drained = stopping?.then(() => null, error => error);
      try {
        await this.cacheSession?.catch(error => this.log(error.message));
        const failure = await drained;
        if (failure) throw failure;
        await this.cacheManager?.forget(this, this.cacheGeneration);
      } catch (error) { this.log(error.message); }
      finally {
        if (this.snapshot) await fsp.rm(this.snapshot.directory, { recursive: true, force: true });
      }
    })();
    this.panel.dispose();
    return this.closing;
  }
  stopCache() {
    this.cacheReady = false;
    const generation = this.cacheGeneration;
    return this.cacheManager?.stop(this, generation)?.then(() => {
      if (generation === this.cacheGeneration && this.cache)
        this.cache = this.cacheManager.status(this, generation);
    }).catch(error => this.log(error.message)) ?? Promise.resolve();
  }
  async status() {
    if (this.cacheReady && this.cacheManager) {
      try {
        const project = this.cacheProject?.() ?? this.project;
        this.cache = await this.cacheManager.refresh(this, this.cacheGeneration,
          { sourceRoot: project.sourceRoot, configuration: project.previewCache });
      } catch (error) {
        this.cacheManager.revokeLease(this, this.cacheGeneration);
        this.cache = this.cacheManager.status(this, this.cacheGeneration);
        this.log(error.message);
      }
    }
    return { ...this.state, ...(this.cache ? { cache: { ...this.cache } } : {}) };
  }
  async clearCache() {
    if (!this.cache?.enabled || !this.cacheManager) return { cleared: false, reason: this.cache?.reason ?? 'not-configured' };
    const target = this.cacheTarget;
    const generation = this.cacheGeneration;
    const answer = await this.vscode.window.showWarningMessage(
      `Clear private preview PNG cache for ${target.label} (${target.directory})? Source seeds and other projects remain unchanged.`,
      { modal: true }, 'Clear Private Cache');
    if (answer !== 'Clear Private Cache' || generation !== this.cacheGeneration) return { cleared: false };
    this.cache = await this.cacheManager.clear(this, generation);
    this.panel.webview.postMessage({ type: 'cache-status', generation: this.generation, cache: this.cache });
    return { cleared: true, cache: { ...this.cache } };
  }
  async receiveCache(message) {
    const instance = this.instance;
    if (!Number.isSafeInteger(message.id) || message.id < 1 || !this.cacheManager) return;
    let result, error, counted = false, outstanding;
    try {
      if (message.type === 'cache-prepare') {
        if (message.generation !== this.generation + 1) throw new Error('Stale cache preparation');
        this.cacheReady = false; this.cacheGeneration = message.generation;
        const project = this.cacheProject?.() ?? this.project;
        this.cacheTarget = { label: path.basename(project.sourceRoot), directory: project.previewCache?.directory ?? '' };
        this.cacheSession = this.cacheManager.start(this, {
          sourceRoot: project.sourceRoot, configuration: project.previewCache,
          mode: this.mode, trusted: this.vscode.workspace.isTrusted,
        }, message.generation);
        result = await this.cacheSession;
        result.directory = project.previewCache?.directory ?? null;
        this.cache = result.cache; this.cacheReady = true;
      } else {
        if (!this.cacheReady || message.generation !== this.generation || !this.activeVM)
          throw new Error('Preview cache generation unavailable');
        counted = true;
        if (++this.cachePending > 16) throw new Error('Preview cache request queue full');
        const raw = message.body;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
            Object.keys(raw).some(k => !['action', 'operation', 'path', 'token', 'ack', 'size', 'offset', 'count', 'bytes'].includes(k)) ||
            Object.entries(raw).some(([k, v]) => k !== 'bytes' && (typeof v !== 'string' && typeof v !== 'number' ||
              typeof v === 'string' && v.length > 1024)) ||
            raw.bytes !== undefined && raw.action !== 'append') throw new Error('Invalid cache request metadata');
        if (message.body?.action === 'append') {
          this.cacheManager.validateAppend(this, message.generation, message.body);
          const bytes = message.body.bytes;
          if (!bytes || Object.keys(bytes).length !== 1 || typeof bytes.$wdosBytes !== 'string' ||
              bytes.$wdosBytes.length > 87384) throw new Error('Cache byte payload exceeds 64 KiB');
        }
        if (raw.token && raw.action !== 'cancel') {
          if (this.cacheOutstanding.has(raw.token)) throw new Error('Cache request outstanding');
          outstanding = raw.token; this.cacheOutstanding.add(outstanding);
        }
        // Validate current metadata before admitting bytes or issuing publication.
        if (raw.action !== 'cancel') {
          const project = this.cacheProject?.() ?? this.project;
          await this.cacheManager.refresh(this, message.generation,
            { sourceRoot: project.sourceRoot, configuration: project.previewCache });
        }
        const body = wire.decode(message.body);
        if (body.bytes && (!(body.bytes instanceof Uint8Array) || body.bytes.length > 65536))
          throw new Error('Cache byte payload exceeds 64 KiB');
        result = await this.cacheManager.request(this, message.generation, body);
        if (body.action === 'listing' && result.result.pages) {
          for (const packet of wire.listingPackets(message.generation, message.id, result.result.pages)) {
            if (this.disposed || !this.activeVM || instance !== this.instance || message.generation !== this.cacheGeneration) return;
            await this.panel.webview.postMessage(wire.encode(packet));
          }
          return;
        }
        this.cache = this.cacheManager.status(this, message.generation);
      }
    } catch (failure) {
      if (message.type === 'cache') this.cacheManager.refusal(this, message.generation, failure);
      if (message.body?.action === 'listing') result = undefined;
      error = 'Preview cache request refused'; this.log(failure.message);
    }
    finally {
      if (counted) this.cachePending--;
      if (outstanding) this.cacheOutstanding.delete(outstanding);
    }
    if (!this.disposed && instance === this.instance && message.generation === this.cacheGeneration) {
      this.panel.webview.postMessage(wire.encode({ type: 'cache-result', generation: message.generation,
        id: message.id, result, error, cache: this.cache }));
    }
  }
}
module.exports = { PreviewPanel, snapshotRuntime };
