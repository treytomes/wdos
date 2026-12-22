// wdos for VS Code. Adapted from cog-lisp/vscode, MIT, Trey Tomes.
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const readline = require('readline');
const lc = require('vscode-languageclient/node');
const { topLevelFormAt } = require('./forms');
const { loadBuiltins, symbolAt, hoverMarkdown, completions } = require('./builtins');
const { registerSpelling } = require('./spelling');
const { tokenCursor, completeSymbol, symbolSnapshot } = require('../../src/input/editor-tokens.js');
const { readToolchain } = require('./toolchain.mjs');
const { ToolWatchers } = require('./tool-watchers');
const { loadProject, inside } = require('./project');
const { PreviewPanel } = require('./preview');
const { PreviewCacheManager } = require('./preview-cache-manager.mjs');
const { registerTestExplorer } = require('./test-explorer');
const { benchmarkSummary } = require('./benchmark-evidence');
const { PackageManager, packageSummary } = require('./package');
const { PublisherManager, publisherSummary } = require('./publisher');
const { confirmPublisher } = require('./publisher-confirm');
const { registerNotebooks } = require('./notebook');

let client = null;
let serverActive = false;
let repl = null;
let terminal = null;
let context;
let output;
let toolWatchers;
let status;
let projectWatcher;
let testExplorer;
let packageManager;
let publisherManager;
const previews = new Set();
let previewCacheManager;
function previewCache(context) {
  return previewCacheManager ??= new PreviewCacheManager(
    context.storageUri?.scheme === 'file' ? context.storageUri.fsPath : null);
}
const processes = new Set();
const config = (uri) => vscode.workspace.getConfiguration('wdos', uri);
const serverPath = () => context.asAbsolutePath('dist/server.mjs');
function projectFor(uri) {
  const folder = folderFor(uri);
  if (!folder) return null;
  const settings = config(vscode.Uri.file(folder));
  return loadProject(folder, settings.get('runtimeRoot') || context.asAbsolutePath('runtime'), settings.get('projectFile', 'wdos.project.json'));
}
function argumentsFor(mode, folder, profile = 'interactive', application) {
  const args = [serverPath(), mode];
  const settings = config(folder ? vscode.Uri.file(folder) : undefined);
  const root = settings.get('runtimeRoot');
  if (root) args.push('--runtime-root', path.resolve(folder || context.extensionPath, root));
  if (folder) args.push('--workspace', folder);
  args.push('--project-file', settings.get('projectFile', 'wdos.project.json'));
  if (mode === '--bridge') {
    args.push('--profile', profile);
    if (application) args.push('--application', application);
  }
  args.push('--timeout', String(settings.get('checkTimeout', 10000)));
  args.push('--analysis-mode', settings.get('analysisMode', 'source'));
  return args;
}
function folderFor(uri) {
  return (uri && vscode.workspace.getWorkspaceFolder(uri) || vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;
}
function trusted() {
  if (vscode.workspace.isTrusted) return true;
  vscode.window.showWarningMessage('wdos: trust this workspace to run Lisp or compiler macros. Offline documentation remains available.');
  return false;
}
function log(text) { output.appendLine(text); }
function terminalText(text) {
  // Lisp output is data, never arbitrary terminal escape instructions.
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '?').replace(/\r?\n/g, '\r\n');
}
class Bridge {
  constructor(folder, onEvent, profile, application) {
    this.folder = folder;
    this.next = 0;
    this.pending = new Map();
    this.child = cp.spawn(config(folder ? vscode.Uri.file(folder) : undefined).get('nodePath', 'node'), argumentsFor('--bridge', folder, profile, application),
      { cwd: folder || context.extensionPath, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    processes.add(this.child);
    const lines = readline.createInterface({ input: this.child.stdout });
    lines.on('line', (line) => {
      try {
        const message = JSON.parse(line);
        if (message.method === 'wdos/event') onEvent(message.params);
        else {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
        }
      } catch (error) { log('bridge: ' + error.message); }
    });
    this.child.stderr.on('data', (data) => log(data.toString()));
    this.child.on('error', (error) => {
      this.fail(new Error('wdos: could not start Node.js 24+: ' + error.message));
      onEvent({ type: 'fault', text: error.message });
    });
    this.child.on('exit', (code) => {
      processes.delete(this.child);
      lines.close();
      this.fail(new Error('wdos runtime stopped (status ' + code + ')'));
      onEvent({ type: 'stopped' });
    });
  }
  fail(error) { for (const pending of this.pending.values()) pending.reject(error); this.pending.clear(); }
  request(method, params = {}) {
    if (!this.child.stdin.writable) return Promise.reject(new Error('wdos runtime is stopped'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (error) => {
        if (error) { this.pending.delete(id); reject(error); }
      });
    });
  }
  notify(method, params = {}) {
    if (this.child.stdin.writable) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  dispose() { this.fail(new Error('wdos REPL closed')); this.child.stdin.end(); this.child.kill(); }
}
function createRepl(folder, profile = 'interactive', application) {
  const project = folder ? projectFor(vscode.Uri.file(folder)) : null;
  const write = new vscode.EventEmitter();
  const close = new vscode.EventEmitter();
  let buffer = '';
  let cursor = 0;
  let prompt = '> ';
  let lastLine = '';
  const history = [];
  let historyIndex = 0;
  const redraw = () => {
    write.fire('\r\x1b[2K' + terminalText(prompt + buffer));
    const back = Array.from(buffer.slice(cursor)).length;
    if (back) write.fire('\x1b[' + back + 'D');
  };
  let waiting = false;
  let inputKind = 'prompt';
  let symbols = [];
  let bridge;
  let closed = false, didOpen;
  const opened = new Promise(resolve => { didOpen = resolve; });
  const pty = {
    onDidWrite: write.event,
    onDidClose: close.event,
    open(dimensions) {
      if (closed) return;
      write.fire(terminalText(`wdos ${profile} — Node text host\r\nSource root: ${project?.sourceRoot || 'memory'}.\r\n`));
      bridge = new Bridge(folder, (event) => {
        if (closed) return;
        if (event.type === 'output') {
          lastLine = (lastLine + event.text).split(/\r?\n/).at(-1);
          write.fire(terminalText(event.text));
        }
        if (event.type === 'ready') {
          waiting = true; inputKind = event.kind; prompt = lastLine; historyIndex = history.length;
          symbols = symbolSnapshot((event.symbols || []).filter((name) => [...name].every((char) => char.codePointAt(0) <= 255)));
        }
        if (event.type === 'toolchain') log('REPL runtime/compiler: ' + event.toolchain.fingerprint);
        if (event.type === 'project') {
          log(JSON.stringify(event));
          write.fire(`Policy: ${event.policy.initialization} init, ${event.policy.writableHome ? 'writable' : 'read-only'} source, ${event.policy.lifetime} VM.\r\n`);
        }
        if (event.type === 'profile-complete') { waiting = false; write.fire(`\r\nFresh run finished (status ${event.exit ?? 1}). Close this terminal or launch another fresh run.\r\n`); }
        if (event.type === 'busy') waiting = false;
        if (event.type === 'fault') write.fire('\r\nwdos: ' + terminalText(event.text) + '\r\n');
        if (event.type === 'halted') write.fire('\r\nVM halted; restart the REPL to start a fresh session.\r\n');
        if (event.type === 'stopped') close.fire();
      }, profile, application);
      didOpen(bridge);
      bridge.request('wdos/start').then(() => {
        if (dimensions) bridge.notify('wdos/resize', dimensions);
      }).catch((error) => write.fire(terminalText(error.message) + '\r\n'));
    },
    close() {
      if (closed) return;
      closed = true; didOpen(null);
      bridge?.dispose(); write.dispose(); close.dispose();
    },
    setDimensions(dimensions) { bridge?.notify('wdos/resize', dimensions); },
    handleInput(data) {
      if (!bridge || closed) return;
      // Terminal/RPC input may coalesce text and control sequences. Preserve
      // controls as tokens rather than silently dropping embedded Ctrl+Space.
      const parts = data.match(/\x1b\[[0-9;]*[A-Za-z~]|\r\n|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/g) || [];
      if (parts.length > 1) { for (const part of parts) pty.handleInput(part); return; }
      if (data === '\x03') {
        buffer = ''; cursor = 0; write.fire('^C\r\n'); bridge.notify('wdos/interrupt'); return;
      }
      if (data === '\x04' && profile === 'clean-test') { bridge.notify('wdos/eof'); return; }
      // Terminal emulators do not supply physical key releases. General raw
      // events are synthesized down/up; browser held-key behavior is not claimed.
      if (!waiting) {
        const arrows = { '\x1b[A': 'ArrowUp', '\x1b[B': 'ArrowDown', '\x1b[C': 'ArrowRight', '\x1b[D': 'ArrowLeft', '\x1b': 'Escape' };
        let key = arrows[data] || (data === '\r' ? 'Enter' : data), ctrl = false;
        if (data === '\x00') { key = ' '; ctrl = true; }
        else if (data.length === 1 && data.charCodeAt(0) >= 1 && data.charCodeAt(0) <= 26) {
          key = String.fromCharCode(96 + data.charCodeAt(0)); ctrl = true;
        }
        bridge.notify('wdos/key', { key, ctrl, action: 'down' });
        bridge.notify('wdos/key', { key, ctrl, action: 'up' });
        return;
      }
      if (data === '\x00' && ['prompt', 'debugger-input'].includes(inputKind)) {
        const chars = [...buffer], scalar = [...buffer.slice(0, cursor)].length;
        const completed = completeSymbol(chars, scalar, symbols);
        if (completed) { buffer = completed.text.join(''); cursor = completed.text.slice(0, completed.cursor).join('').length; redraw(); }
        return;
      }
      if (data === '\x1b[1;5D' || data === '\x1b[1;5C') {
        const chars = [...buffer], scalar = [...buffer.slice(0, cursor)].length;
        const next = tokenCursor(chars, scalar, data.endsWith('D') ? -1 : 1);
        cursor = chars.slice(0, next).join('').length; redraw(); return;
      }
      if (data === '\x1b[A' || data === '\x1b[B') {
        historyIndex = Math.max(0, Math.min(history.length, historyIndex + (data === '\x1b[A' ? -1 : 1)));
        buffer = history[historyIndex] || ''; cursor = buffer.length; redraw(); return;
      }
      if (data === '\x1b[D' || data === '\x1b[C') {
        if (data === '\x1b[D') cursor = Math.max(0, cursor - (buffer.codePointAt(cursor - 2) > 0xffff ? 2 : 1));
        else cursor = Math.min(buffer.length, cursor + (buffer.codePointAt(cursor) > 0xffff ? 2 : 1));
        redraw(); return;
      }
      if (['\x1b[H', '\x1b[1~', '\x01'].includes(data)) { cursor = 0; redraw(); return; }
      if (['\x1b[F', '\x1b[4~', '\x05'].includes(data)) { cursor = buffer.length; redraw(); return; }
      if (data === '\x1b[3~') { buffer = buffer.slice(0, cursor) + buffer.slice(cursor + (buffer.codePointAt(cursor) > 0xffff ? 2 : 1)); redraw(); return; }
      // Do not insert fragments of unknown terminal escape sequences as Lisp.
      if (data.startsWith('\x1b') && data !== '\x1b') return;
      for (const char of data.replace(/\r\n/g, '\r')) {
        if (char === '\r' || char === '\n') {
          write.fire('\r\n');
          waiting = false;
          bridge.notify('wdos/line', { text: buffer });
          if (buffer) { history.push(buffer); if (history.length > 64) history.shift(); }
          buffer = ''; cursor = 0;
        } else if (char === '\x7f' || char === '\b') {
          if (cursor) {
            const size = buffer.codePointAt(cursor - 2) > 0xffff ? 2 : 1;
            buffer = buffer.slice(0, cursor - size) + buffer.slice(cursor); cursor -= size; redraw();
          }
        } else if (char === '\x1b') {
          buffer = ''; cursor = 0; redraw();
        } else if (char === '\t' || char >= ' ') {
          if (Buffer.byteLength(buffer + char) < 4096) {
            buffer = buffer.slice(0, cursor) + char + buffer.slice(cursor); cursor += char.length; redraw();
          }
        }
      }
    },
  };
  return {
    pty, folder, projectKey: JSON.stringify([project?.sourceRoot, project?.runtimeRoot, project?.fingerprint]),
    async request(method, params) {
      // Join the actual PTY open callback, not a fixed-delay polling window.
      // Slow window/extension-host scheduling must not lose a selected run.
      let timer;
      try {
        const ready = await Promise.race([opened, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('wdos terminal did not open within 10 seconds')), 10000);
        })]);
        if (!ready || closed) throw new Error('wdos terminal was closed before the request');
      } catch (error) {
        close.fire(); pty.close(); throw error;
      } finally { clearTimeout(timer); }
      waiting = false;
      buffer = ''; cursor = 0;
      return bridge.request(method, params);
    },
  };
}
function ensureRepl(uri) {
  if (!trusted()) return null;
  const folder = folderFor(uri);
  const project = projectFor(uri);
  if (uri?.scheme === 'file' && project && !inside(project.sourceRoot, uri.fsPath))
    throw new Error('This file is outside the configured project sourceRoot.');
  if (!repl) {
    repl = createRepl(folder);
    terminal = vscode.window.createTerminal({ name: 'wdos REPL', pty: repl.pty });
  } else if (folder && folder !== repl.folder) {
    throw new Error('This REPL belongs to another workspace folder. Restart it before running this file.');
  }
  terminal.show(true);
  if (repl.projectKey !== JSON.stringify([project?.sourceRoot, project?.runtimeRoot, project?.fingerprint]))
    throw new Error('Project settings changed. Restart the REPL explicitly before using the new configuration.');
  return repl;
}
async function runFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !trusted()) return;
  const doc = editor.document;
  if (doc.isUntitled || doc.uri.scheme !== 'file') throw new Error('Save the Lisp file in a local workspace before running it.');
  const project = projectFor(doc.uri);
  if (!project || !inside(project.sourceRoot, doc.uri.fsPath)) throw new Error('Open a workspace with this file inside its configured sourceRoot.');
  if (doc.isDirty && !await doc.save()) return;
  const profile = config(doc.uri).get('executionProfile', 'interactive');
  const session = profile === 'interactive' ? ensureRepl(doc.uri) : freshSession(doc.uri, profile);
  if (!session) return;
  return session.request('wdos/run', { file: doc.uri.fsPath });
}
function freshSession(uri, profile, application) {
  const folder = folderFor(uri), project = projectFor(uri);
  if (!project || uri?.scheme === 'file' && !inside(project.sourceRoot, uri.fsPath))
    throw new Error('Fresh execution requires a file inside the configured sourceRoot.');
  const session = createRepl(folder, profile, application);
  vscode.window.createTerminal({ name: 'wdos ' + (application || profile), pty: session.pty }).show(true);
  return session;
}
async function runProject(name) {
  if (!trusted()) return;
  const project = projectFor(vscode.window.activeTextEditor?.document.uri);
  if (!project?.applications.length) throw new Error('Declare applications in wdos.project.json first.');
  if (name !== undefined && typeof name !== 'string') throw new Error('Application name must be a string');
  const selected = name === undefined ? await vscode.window.showQuickPick(project.applications.map(app => ({ label: app.name, description: `${app.profile}: ${app.entry}`, app })),
    { placeHolder: 'Run a configured wdos application (Node text host)' }) : { app: project.applications.find(app => app.name === name) };
  if (!selected) return;
  if (!selected.app) throw new Error('Unknown configured application: ' + name);
  const dirty = vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file' && doc.isDirty && inside(project.sourceRoot, doc.uri.fsPath));
  log(`Project run: ${selected.app.name}; ${selected.app.profile}; ${dirty.length} modified source documents.`);
  if (dirty.length) {
    if (name !== undefined) throw new Error('Save modified project documents before a programmatic application run.');
    const choice = await vscode.window.showWarningMessage('Application runs use saved files. Save modified project files first?', 'Save and Run', 'Run Saved Files');
    if (!choice) return;
    if (choice === 'Save and Run') for (const doc of dirty) if (!await doc.save()) return;
  }
  const current = projectFor(vscode.Uri.file(project.workspace));
  if (JSON.stringify([current.sourceRoot, current.runtimeRoot, current.fingerprint]) !==
      JSON.stringify([project.sourceRoot, project.runtimeRoot, project.fingerprint]))
    throw new Error('Project configuration changed while choosing/saving. Choose the application again.');
  const app = selected.app, source = vscode.Uri.file(path.join(project.sourceRoot, app.entry));
  const session = app.profile === 'interactive' ? ensureRepl(source) : freshSession(source, app.profile, app.name);
  return session.request('wdos/run', { file: source.fsPath });
}
async function showProjectInfo() {
  if (!trusted()) return;
  if (!client || !serverActive) throw new Error('Start the language server to inspect project status.');
  const info = await client.sendRequest('wdos/projectInfo');
  log(JSON.stringify(info, null, 2)); output.show(true);
  return info;
}
async function runPreview(options = {}) {
  if (!trusted()) return;
  if (!options || typeof options !== 'object') throw new Error('Preview options must be data');
  const editor = vscode.window.activeTextEditor;
  const project = projectFor(editor?.document.uri);
  if (!project) throw new Error('Open a local workspace with a configured source root first');
  let application, entry, mode = options.mode || 'development';
  if (!['development', 'production'].includes(mode)) throw new Error('Unknown preview mode');
  if (typeof options.application === 'string') application = project.applications.find(app => app.name === options.application);
  else if ((!editor && !options.file) || mode === 'production') {
    const choices = project.applications.filter(app => mode !== 'production' || app.profile === 'packaged-application');
    const selected = await vscode.window.showQuickPick(choices.map(app => ({ label: app.name, description: app.entry, app })),
      { placeHolder: mode === 'production' ? 'Preview an existing exact application bundle' : 'Run an application in the real wdos canvas' });
    if (!selected) return;
    application = selected.app;
  }
  if (options.application && !application) throw new Error('Unknown configured preview application');
  if (mode === 'production' && (!application || application.profile !== 'packaged-application'))
    throw new Error('Production preview requires a configured existing application.json bundle');
  if (mode === 'development' && application?.args.length) throw new Error('Development run-file is path-only; use a packaged bundle for argument-driven startup');
  entry = application ? path.join(project.sourceRoot, application.entry) : options.file || editor.document.uri.fsPath;
  entry = path.resolve(entry);
  if (!inside(project.sourceRoot, entry)) throw new Error('Preview entry is outside sourceRoot');
  const dirty = vscode.workspace.textDocuments.filter(doc => doc.isDirty && doc.uri.scheme === 'file' && inside(project.sourceRoot, doc.uri.fsPath));
  if (dirty.length) {
    const choice = await vscode.window.showWarningMessage('Preview uses saved source. Save modified project files first?', 'Save and Preview', 'Preview Saved Files');
    if (!choice) return;
    if (choice === 'Save and Preview') for (const doc of dirty) if (!await doc.save()) return;
  }
  const current = projectFor(vscode.Uri.file(project.workspace));
  if (JSON.stringify([current.sourceRoot, current.runtimeRoot, current.fingerprint]) !== JSON.stringify([project.sourceRoot, project.runtimeRoot, project.fingerprint]))
    throw new Error('Project configuration changed; choose the preview again');
  const preview = new PreviewPanel({ vscode, context, project, entry, mode, application,
    nodePath: config(vscode.Uri.file(project.workspace)).get('nodePath', 'node'), log,
    cacheManager: previewCache(context), cacheProject: () => projectFor(vscode.Uri.file(project.workspace)),
    onDispose: value => previews.delete(value) });
  previews.add(preview);
  await preview.start();
  return { mode, entry, writableSource: false };
}
function selectedPreview() {
  return [...previews].find(preview => preview.panel.active) || [...previews].at(-1);
}
async function choosePackage(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !['package', 'file', 'allowWarnings'].includes(key)))
    throw new Error('Package options must be explicit data');
  const uri = options.file && path.isAbsolute(options.file) ? vscode.Uri.file(options.file) : vscode.window.activeTextEditor?.document.uri;
  const project = projectFor(uri);
  if (!project) throw new Error('Open a trusted local workspace first');
  let entry;
  if (options.package !== undefined) {
    entry = project.packages.find(entry => entry.name === options.package);
    if (!entry) throw new Error('Unknown configured package');
  } else if (options.file || vscode.window.activeTextEditor?.document.uri.scheme === 'file' &&
      vscode.window.activeTextEditor.document.uri.fsPath.endsWith('.app.json')) {
    const file = path.resolve(project.workspace, options.file || vscode.window.activeTextEditor.document.uri.fsPath);
    if (!inside(project.workspace, file)) throw new Error('Manifest must be in the workspace; configure manifestBase: runtime for runtime examples');
    entry = { name: path.basename(file), manifest: path.relative(project.workspace, file).split(path.sep).join('/'),
      manifestBase: 'workspace', outputRoot: 'build/apps' };
  } else {
    const selected = await vscode.window.showQuickPick(project.packages.map(entry => ({ label: entry.name, detail: entry.manifest, entry })),
      { placeHolder: 'Choose an exact application manifest (no automatic publishing)' });
    if (!selected) return;
    entry = selected.entry;
  }
  const dirty = vscode.workspace.textDocuments.filter(doc => doc.isDirty && doc.uri.scheme === 'file' &&
    (inside(project.sourceRoot, doc.uri.fsPath) || doc.uri.fsPath === path.resolve(entry.manifestBase === 'runtime' ? project.runtimeRoot : project.workspace, entry.manifest)));
  if (dirty.length) {
    const choice = await vscode.window.showWarningMessage('Packaging uses saved files. Save modified sources first?', 'Save Selected Files', 'Use Saved Files');
    if (!choice) return;
    if (choice === 'Save Selected Files') for (const doc of dirty) if (!await doc.save()) return;
  }
  if (projectFor(vscode.Uri.file(project.workspace)).fingerprint !== project.fingerprint)
    throw new Error('Project configuration changed; choose the package again');
  return { project, entry };
}
async function showPackageRecord(record) {
  const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: packageSummary(record) });
  await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.One });
}
async function packageJob(mode, options = {}) {
  if (!trusted()) return;
  const selected = await choosePackage(options);
  if (!selected) return;
  const { project, entry } = selected;
  const key = require('node:crypto').createHash('sha256').update(project.workspace).digest('hex').slice(0, 16);
  const parameters = { project, entry, nodePath: config(vscode.Uri.file(project.workspace)).get('nodePath', 'node'),
    storage: path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'package-runs', key) };
  const inspected = await packageManager.run({ ...parameters, mode: 'inspect' });
  if (mode === 'inspect' || inspected.outcome !== 'passed') { await showPackageRecord(inspected); return inspected; }
  if (inspected.result.warnings.length && options.allowWarnings !== true) {
    await showPackageRecord(inspected);
    const choice = await vscode.window.showWarningMessage('Literal analysis has advisory warnings. Review the report; no files will be added automatically.',
      { modal: true }, 'Build Exact Allowlist');
    if (choice !== 'Build Exact Allowlist') return inspected;
  }
  const built = await packageManager.run({ ...parameters, mode: 'build', expected: inspected });
  await showPackageRecord(built);
  return built;
}
async function previewBuiltPackage(name) {
  if (!trusted()) return;
  const lease = packageManager.leaseBuilt(name);
  try {
    const { record, project } = lease;
    const { diskBridge } = require('../../src/node/disk.mjs');
    const bytes = await diskBridge(record.directory).read('accepted-application.json');
    if (require('node:crypto').createHash('sha256').update(bytes).digest('hex') !== record.bundleSha256)
      throw new Error('Accepted preview bundle snapshot was modified');
    const application = { name: record.result.name, entry: record.result.entry, args: [], profile: 'packaged-application',
      bundle: 'accepted-application.json' };
    const preview = new PreviewPanel({ vscode, context, project: { ...project, workspace: record.directory, runtimeRoot: lease.runtime.directory },
      entry: path.join(project.sourceRoot, application.entry), mode: 'production', application,
      column: vscode.ViewColumn.Two,
      nodePath: config(vscode.Uri.file(project.workspace)).get('nodePath', 'node'), log,
      cacheManager: previewCache(context), cacheProject: () => project,
      onDispose: value => previews.delete(value) });
    previews.add(preview); await preview.start();
    return { state: preview.state, bundle: application.bundle };
  } finally { await lease.release(); }
}
async function choosePublisher(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'publisher'))
    throw new Error('Publisher options select only an explicitly configured publisher');
  const built = packageManager.built;
  if (!built) throw new Error('Build the configured package explicitly before preparing publication');
  const project = projectFor(vscode.Uri.file(built.project.workspace));
  if (!project || project.workspace !== built.project.workspace) throw new Error('The accepted build workspace is no longer selected');
  if (!project.publishers.length) throw new Error('Configure publishers with an explicit runner, package, repository and appName; no default deployment exists');
  let publisher;
  if (options.publisher !== undefined) publisher = project.publishers.find(item => item.name === options.publisher);
  else {
    const choice = await vscode.window.showQuickPick(project.publishers.map(item => ({
      label: item.name, detail: item.repository + '/' + item.slug + ' — ' + item.package, publisher: item,
    })), { placeHolder: 'Choose an explicit publisher; dry-run uses GitHub and a fresh clone' });
    if (!choice) return;
    publisher = choice.publisher;
  }
  if (!publisher) throw new Error('Unknown configured publisher');
  const entry = project.packages.find(item => item.name === publisher.package);
  if (built.record.package !== publisher.package || built.project.sourceRoot !== project.sourceRoot ||
      built.project.runtimeRoot !== project.runtimeRoot || built.record.manifest !== entry.manifest ||
      built.record.manifestBase !== entry.manifestBase)
    throw new Error('The last accepted build does not match this publisher/package configuration');
  return { project, publisher, built: built.record };
}
async function showPublisherPlan(plan, record) {
  const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: publisherSummary(plan, record) });
  await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.One });
}
async function publisherDryRun(options = {}) {
  if (!trusted()) return;
  const selected = await choosePublisher(options);
  if (!selected) return;
  const { project, publisher, built } = selected;
  const key = require('node:crypto').createHash('sha256').update(project.workspace).digest('hex').slice(0, 16);
  const plan = await publisherManager.prepare({ project, publisher, built,
    storage: path.join((context.storageUri ?? context.globalStorageUri).fsPath, 'publisher-plans', key) });
  await showPublisherPlan(plan);
  if (plan.outcome !== 'prepared') return JSON.parse(JSON.stringify({ plan }));
  if (!await confirmPublisher(vscode, plan, 'dry-run')) return { cancelled: true, directory: plan.directory };
  if (projectFor(vscode.Uri.file(project.workspace)).fingerprint !== project.fingerprint || packageManager.built?.record.directory !== built.directory)
    throw new Error('Build or project changed while confirming; prepare the publisher again');
  const result = await publisherManager.run({ plan, mode: 'dry-run', nodePath: config(vscode.Uri.file(project.workspace)).get('nodePath', 'node') });
  await showPublisherPlan(result.plan, result.record);
  return JSON.parse(JSON.stringify(result));
}
async function publisherLive(options = {}) {
  if (!trusted()) return;
  const selected = await choosePublisher(options);
  if (!selected) return;
  const { project, publisher, built } = selected;
  const plan = publisherManager.ready(project, publisher, built);
  await showPublisherPlan(plan);
  if (!await confirmPublisher(vscode, plan, 'live')) return { cancelled: true, directory: plan.directory };
  if (projectFor(vscode.Uri.file(project.workspace)).fingerprint !== project.fingerprint || packageManager.built?.record.directory !== built.directory)
    throw new Error('Build or project changed while confirming; run a new publisher dry-run');
  const grant = publisherManager.authorize(plan);
  const result = await publisherManager.run({ plan, mode: 'live', grant, nodePath: config(vscode.Uri.file(project.workspace)).get('nodePath', 'node') });
  await showPublisherPlan(result.plan, result.record);
  return JSON.parse(JSON.stringify(result));
}
async function showPublisherReport() {
  const plan = publisherManager.status().plans.at(-1);
  if (!plan) throw new Error('No retained publisher plan; choose a configured dry-run explicitly first');
  await showPublisherPlan(plan); return plan;
}
async function evaluatePreview(line) {
  if (!trusted()) return;
  const preview = selectedPreview();
  if (!preview || preview.state.state !== 'debugger-input') throw new Error('Pause a development preview at its debugger first');
  if (line === undefined) line = await vscode.window.showInputBox({ prompt: 'Explicit Lisp evaluation in the paused wdos preview' });
  if (line === undefined) return;
  if (typeof line !== 'string' || Buffer.byteLength(line) >= 4096) throw new Error('Preview debugger input must fit one line');
  preview.evaluate(line);
}
function restartPreviewComputation(name) {
  if (!trusted()) return;
  const preview = selectedPreview();
  const index = preview?.state.restarts?.indexOf(name) ?? -1;
  if (!preview || preview.state.state !== 'debugger-input' || index < 0) throw new Error('No active preview restart named ' + name);
  preview.invokeRestart(index);
}
async function sendToRepl() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !trusted()) return;
  const doc = editor.document;
  let source = doc.getText(editor.selection);
  if (editor.selection.isEmpty) {
    const range = topLevelFormAt(doc.getText(), doc.offsetAt(editor.selection.active));
    if (!range) return;
    source = doc.getText().slice(...range);
  }
  const session = ensureRepl(doc.uri);
  if (session) await session.request('wdos/eval', { source });
}
async function restartRepl() {
  if (!trusted()) return;
  if (repl) {
    const choice = await vscode.window.showWarningMessage('Restarting discards unsaved definitions and /tmp files. /home files remain.', { modal: true }, 'Restart');
    if (choice !== 'Restart') return;
    terminal.dispose(); terminal = null; repl = null;
  }
  ensureRepl(vscode.window.activeTextEditor?.document.uri);
}
function registerBuiltins() {
  const builtins = loadBuiltins(context.asAbsolutePath('builtins.json'));
  const serverOwns = uri => {
    if (!serverActive) return false;
    try { const project = projectFor(uri); return !project || uri.scheme === 'file' && inside(project.sourceRoot, uri.fsPath); }
    catch { return false; }
  };
  context.subscriptions.push(
    vscode.languages.registerHoverProvider('wdos', {
      provideHover(doc, pos) {
        if (serverOwns(doc.uri)) return;
        const found = symbolAt(doc.lineAt(pos.line).text, pos.character);
        if (!found || !Object.hasOwn(builtins, found.name)) return;
        return new vscode.Hover(new vscode.MarkdownString(hoverMarkdown(found.name, builtins[found.name])));
      },
    }),
    vscode.languages.registerCompletionItemProvider('wdos', {
      provideCompletionItems(doc, pos) {
        if (serverOwns(doc.uri)) return;
        const line = doc.lineAt(pos.line).text;
        const found = symbolAt(line, pos.character);
        return completions(builtins, found ? line.slice(found.start, pos.character) : '').map((name) => {
          const entry = builtins[name];
          const item = new vscode.CompletionItem(name, entry.kind === 'procedure' ? vscode.CompletionItemKind.Function : vscode.CompletionItemKind.Keyword);
          item.detail = entry.call;
          item.documentation = new vscode.MarkdownString(entry.description);
          return item;
        });
      },
    }),
  );
}
async function startLanguageServer() {
  if (client || toolWatchers.closed || !vscode.workspace.isTrusted || !config().get('languageServer', true)) return;
  const watcher = toolWatchers.startLanguage();
  const owned = new lc.LanguageClient('wdos', 'wdos language server',
    { command: config().get('nodePath', 'node'), args: argumentsFor('--lsp', folderFor()), options: { windowsHide: true } },
     { documentSelector: [{ language: 'wdos', scheme: 'file' }, { language: 'wdos', scheme: 'untitled' },
         { language: 'wdos', scheme: 'vscode-notebook-cell' }],
       middleware: {
         async didOpen(document, next) {
           if (document.uri.scheme === 'vscode-notebook-cell') {
             const owns = book => book.notebookType === 'wdos-lisp-notebook'
               && book.getCells().some(cell => cell.document.uri.toString() === document.uri.toString());
             let notebook = vscode.workspace.notebookDocuments.find(owns);
             // VS Code can open a cell's TextDocument before publishing its owner.
             // Wait for that explicit event, not a guessed URI-to-file conversion.
             if (!notebook && document.uri.path.endsWith('.lispnb')) notebook = await new Promise(resolve => {
               const listener = vscode.workspace.onDidOpenNotebookDocument(book => {
                 if (owns(book)) { clearTimeout(timer); listener.dispose(); resolve(book); }
               });
               const timer = setTimeout(() => { listener.dispose(); resolve(null); }, 1000);
             });
             if (!notebook) return;
             await owned.sendRequest('wdos/notebookContext', { uri: document.uri.toString(), notebook: notebook.uri.toString() });
           }
           return next(document);
         },
       },
      synchronize: { fileEvents: watcher },
      outputChannelName: 'wdos language server',
      errorHandler: {
        error: () => ({ action: lc.ErrorAction.Continue }),
        closed: () => {
          if (client === owned) { serverActive = false; client = null; if (status) status.text = 'wdos: offline'; }
          toolWatchers.clearLanguage(watcher);
          log('Language server stopped. Offline built-in help remains available.');
          return { action: lc.CloseAction.DoNotRestart, handled: true };
        },
      },
    });
  client = owned;
  try {
    await owned.start();
    if (client === owned) serverActive = true;
    const update = info => {
      status.text = `wdos ${info.parsed}/${info.catalogued}${info.complete ? '' : ' ⚠'}`;
      status.tooltip = `Parsed/catalogued source files. ${info.lazy ? 'Lazy project index' : 'Legacy index'}.\n`
        + `Coverage: ${info.complete ? 'complete eligible-source catalog' : info.reasons.join(', ') || 'not scanned'}.\n`
        + `Runtime: ${owned.initializeResult?.capabilities?.experimental?.wdos?.fingerprint || 'unknown'}.\nNode text host: no canvas, native networking or audible backend.`;
    };
    owned.onNotification('wdos/indexStatus', update);
    update(await owned.sendRequest('wdos/indexStatus'));
    log('Language tools runtime/compiler: ' + owned.initializeResult?.capabilities?.experimental?.wdos?.fingerprint);
  }
  catch (error) {
    toolWatchers.clearLanguage(watcher);
    if (client === owned) { client = null; serverActive = false; }
    if (status) { status.text = 'wdos: project/server error'; status.tooltip = error.message; }
    try { await owned.stop(); } catch { /* startup may not have acquired a server */ }
    log('Language server could not start: ' + error.message);
  }
}
function watchRuntime() {
  try { toolWatchers.watchRuntime(vscode.workspace.isTrusted ? projectFor()?.runtimeRoot || config().get('runtimeRoot') || null : null); }
  catch (error) { toolWatchers.watchRuntime(null); status.text = 'wdos: project error'; status.tooltip = error.message; log(error.message); }
}
async function expandMacro() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !trusted()) return;
  if (!client || !serverActive) throw new Error('Enable wdos.languageServer to expand macros.');
  const answer = await client.sendRequest('wdos/expand', {
    textDocument: { uri: editor.document.uri.toString() }, position: editor.selection.active,
  });
  if (!answer) return;
  const doc = await vscode.workspace.openTextDocument({ language: 'wdos',
    content: ';; ' + answer.form.replace(/\n/g, '\n;; ') + '\n;; expands to\n' + answer.expansion + '\n' });
  await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
}
async function rebuildRuntime() {
  if (!trusted()) return;
  const root = config().get('runtimeRoot');
  if (!root || !fs.existsSync(path.join(root, 'tools', 'build-compiler.mjs')))
    throw new Error('Set wdos.runtimeRoot to a wdos checkout to rebuild its compiler. Packaged runtimes are read-only.');
  const task = new vscode.Task({ type: 'wdos', task: 'compiler' }, vscode.TaskScope.Workspace, 'rebuild compiled runtime', 'wdos',
    new vscode.ProcessExecution(config().get('nodePath', 'node'), [path.join(root, 'tools', 'build-compiler.mjs')], { cwd: root }), []);
  await vscode.tasks.executeTask(task);
}
function registerMcp() {
  if (!vscode.lm?.registerMcpServerDefinitionProvider) return;
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('wdos.mcp', {
    provideMcpServerDefinitions() {
      if (!vscode.workspace.isTrusted) return [];
      return (vscode.workspace.workspaceFolders || []).map(folder => {
        const project = projectFor(folder.uri), info = readToolchain(project.runtimeRoot);
        const definition = new vscode.McpStdioServerDefinition('wdos Lisp tools: ' + folder.name, config(folder.uri).get('nodePath', 'node'),
          argumentsFor('--mcp', folder.uri.fsPath), {}, info.fingerprint + '-' + project.fingerprint);
        definition.cwd = folder.uri; return definition;
      });
    },
    onDidChangeMcpServerDefinitions: mcpChanged.event,
  }));
}
class DebugBridge {
  constructor(folder) {
    this.messages = new vscode.EventEmitter();
    this.onDidSendMessage = this.messages.event;
    this.buffer = Buffer.alloc(0);
    this.disposed = false;
    this.terminated = false;
    this.child = cp.spawn(config().get('nodePath', 'node'),
      [context.asAbsolutePath('dist/debug-server.mjs')],
      { cwd: folder || context.extensionPath, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    processes.add(this.child);
    this.child.stdout.on('data', (data) => {
      if (this.disposed) return;
      this.buffer = Buffer.concat([this.buffer, data]);
      if (this.buffer.length > 8 * 1024 * 1024) return this.fail('Debugger output exceeds the transport limit.');
      for (;;) {
        const end = this.buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const match = /^Content-Length:\s*(\d+)$/im.exec(this.buffer.subarray(0, end).toString());
        if (!match || Number(match[1]) > 4 * 1024 * 1024) return this.fail('Invalid debugger frame.');
        const length = Number(match[1]);
        if (this.buffer.length < end + 4 + length) return;
        const body = this.buffer.subarray(end + 4, end + 4 + length);
        this.buffer = this.buffer.subarray(end + 4 + length);
        try {
          const message = JSON.parse(body.toString('utf8'));
          if (message.event === 'terminated') this.terminated = true;
          this.messages.fire(message);
        } catch (error) { return this.fail('Invalid debugger JSON: ' + error.message); }
      }
    });
    this.child.stderr.on('data', (data) => log(data.toString()));
    this.child.stdin.on('error', (error) => this.fail(error.message));
    this.child.on('error', (error) => this.fail('Could not start Node.js 24+: ' + error.message));
    this.child.on('exit', () => {
      processes.delete(this.child);
      if (!this.disposed && !this.terminated) {
        this.terminated = true;
        this.messages.fire({ seq: 0, type: 'event', event: 'terminated' });
      }
    });
  }
  fail(text) {
    if (this.disposed) return;
    log(text);
    this.messages.fire({ seq: 0, type: 'event', event: 'output', body: { category: 'stderr', output: text + '\n' } });
    if (!this.terminated) this.messages.fire({ seq: 0, type: 'event', event: 'terminated' });
    this.terminated = true;
    this.dispose();
  }
  handleMessage(message) {
    if (this.disposed || !this.child.stdin.writable) return;
    const text = JSON.stringify(message);
    if (Buffer.byteLength(text) > 4 * 1024 * 1024 || this.child.stdin.writableLength > 8 * 1024 * 1024)
      return this.fail('Debugger input exceeds the transport limit.');
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.child.stdin.end();
    this.child.kill();
    this.messages.dispose();
  }
}
function registerDebug() {
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory('wdos', {
      createDebugAdapterDescriptor(session) {
        if (!trusted()) throw new Error('Trust the workspace before debugging Lisp.');
        // Own teardown here: older VS Code hosts can report a stale executable
        // adapter exit after a terminated event has already disposed the session.
        return new vscode.DebugAdapterInlineImplementation(new DebugBridge(session.workspaceFolder?.uri.fsPath));
      },
    }),
    vscode.debug.registerDebugConfigurationProvider('wdos', {
      resolveDebugConfiguration(folder, settings) {
        if (!trusted()) return undefined;
        return { type: 'wdos', request: 'launch', name: 'Debug wdos File',
          program: '${file}', ...settings,
          workspace: settings.workspace || folder?.uri.fsPath,
          runtimeRoot: config().get('runtimeRoot') || context.asAbsolutePath('runtime') };
      },
      resolveDebugConfigurationWithSubstitutedVariables(folder, settings) {
        if (!trusted()) return undefined;
        if (settings.profile && settings.profile !== 'interactive') throw new Error('Fresh profiles have no DAP debugger; use Run Project Application.');
        const project = projectFor(vscode.Uri.file(settings.program));
        if (project && !inside(project.sourceRoot, settings.program)) throw new Error('Debug program is outside sourceRoot.');
        return { ...settings, workspace: project?.sourceRoot || settings.workspace,
          runtimeRoot: project?.runtimeRoot || settings.runtimeRoot };
      },
    }),
  );
}
async function debugRequest(method, args) {
  const session = vscode.debug.activeDebugSession;
  if (!trusted() || session?.type !== 'wdos') throw new Error('Start a wdos debug session first.');
  return session.customRequest(method, args);
}
const mcpChanged = new vscode.EventEmitter();
async function runBenchmarks(names) {
  if (!trusted()) return;
  if (names === undefined) {
    await testExplorer.refresh();
    const choice = await vscode.window.showQuickPick(testExplorer.status().benchmarks.map(suite => ({
      label: suite.name, detail: suite.vm + ' — ' + suite.workload,
    })), { placeHolder: 'Choose an explicit benchmark (no automatic comparisons or retries)' });
    if (!choice) return;
    names = [choice.label];
  }
  const info = await testExplorer.runBenchmarks(names, ({ category, text }) => log('[' + category + '] ' + terminalText(text)));
  const record = info.benchmarkRecords.at(-1);
  if (record) {
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: benchmarkSummary(record) });
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  }
  return info;
}
async function showBenchmarkReport(name) {
  const records = testExplorer.status().benchmarkRecords;
  let record = name === undefined ? records.at(-1) : records.find(record => record.suite === name);
  if (!record) throw new Error('No retained benchmark record; run a configured benchmark explicitly first');
  const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: benchmarkSummary(record) });
  await vscode.window.showTextDocument(document, { preview: true });
  return record;
}
let refreshQueue = Promise.resolve();
function refreshTools() {
  refreshQueue = refreshQueue.catch((error) => log(error.message)).then(async () => {
    if (client) { await client.stop(); client = null; serverActive = false; }
    toolWatchers.clearLanguage();
    watchRuntime();
    await startLanguageServer(); mcpChanged.fire();
    await testExplorer?.refresh();
    if (repl) log('Runtime/settings changed. Restart the REPL explicitly to use the new toolchain.');
  });
  return refreshQueue;
}
function activate(extensionContext) {
  context = extensionContext;
  output = vscode.window.createOutputChannel('wdos');
  context.subscriptions.push(output);
  context.subscriptions.push(mcpChanged);
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  status.text = 'wdos: offline'; status.command = 'wdos.showProjectInfo'; status.show();
  context.subscriptions.push(status);
  projectWatcher = vscode.workspace.createFileSystemWatcher('**/*.json');
  const changedProject = uri => {
    const file = config(uri).get('projectFile', 'wdos.project.json').split('/').join(path.sep);
    if (uri.fsPath.endsWith(path.sep + file) && vscode.workspace.isTrusted)
      refreshTools().catch(error => log(error.message));
  };
  projectWatcher.onDidChange(changedProject); projectWatcher.onDidCreate(changedProject); projectWatcher.onDidDelete(changedProject);
  context.subscriptions.push(projectWatcher);
  toolWatchers = new ToolWatchers({
    createLanguage: () => vscode.workspace.createFileSystemWatcher('**/*.lisp'),
    createRuntime: (root) => vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, 'assets/wasm/*.wasm')),
    refresh: refreshTools, onError: (error) => log(error.message),
  });
  context.subscriptions.push(toolWatchers);
  registerBuiltins();
  registerSpelling(context, vscode, log);
  registerMcp();
  registerDebug();
  registerNotebooks({ vscode, context, projectFor, nodePath: uri => config(uri).get('nodePath', 'node'),
    runtimeRoot: uri => config(uri).get('runtimeRoot'), trusted, log });
  publisherManager = new PublisherManager({ busy: () => Boolean(packageManager?.active || testExplorer?.status().active) });
  context.subscriptions.push({ dispose: () => { void publisherManager.dispose(); } });
  packageManager = new PackageManager({ server: context.asAbsolutePath('dist/package-server.mjs'),
    busy: () => Boolean(testExplorer?.status().active || publisherManager.active) });
  context.subscriptions.push({ dispose: () => { void packageManager.dispose(); } });
  testExplorer = registerTestExplorer({ vscode, context, projectFor,
    nodePath: uri => config(uri).get('nodePath', 'node'), trusted, log, busy: () => packageManager.active || publisherManager.active });
  const commands = {
    runFile, runProject, runPreview, showProjectInfo, reloadProject: refreshTools, sendToRepl, restartRepl, expandMacro, rebuildRuntime,
    previewPackaged: () => runPreview({ mode: 'production' }),
    restartPreview: () => selectedPreview()?.restart(),
    interruptPreview: () => selectedPreview()?.interrupt(),
    evaluatePreview,
    abortPreview: () => restartPreviewComputation('abort'),
    continuePreview: () => restartPreviewComputation('continue'),
    previewStatus: () => selectedPreview()?.status() || { state: 'closed' },
    clearPreviewCache: () => selectedPreview()?.clearCache() || { cleared: false, reason: 'not-configured' },
    closePreview: () => selectedPreview()?.dispose(),
    refreshTests: () => testExplorer.refresh(),
    testStatus: () => testExplorer.status(),
    runConfiguredTests: names => testExplorer.runConfigured(names),
    cancelTests: () => testExplorer.cancel(),
    runBenchmarks, showBenchmarkReport,
    inspectPackage: options => packageJob('inspect', options),
    buildPackage: options => packageJob('build', options),
    previewBuiltPackage,
    cancelPackaging: () => packageManager.cancel(),
    packageStatus: () => packageManager.status(),
    publisherDryRun, publishPackage: publisherLive, showPublisherReport,
    publisherStatus: () => publisherManager.status(),
    cancelPublisher: () => publisherManager.cancel(),
    debugAbort: () => debugRequest('wdos/invokeRestart', { name: 'abort' }),
    debugInput: async () => {
      const text = await vscode.window.showInputBox({ prompt: 'Application input line (not debugger evaluation)' });
      if (text !== undefined) return debugRequest('wdos/input', { text });
    },
    startRepl: () => ensureRepl(vscode.window.activeTextEditor?.document.uri),
    interrupt: () => repl?.request('wdos/interrupt'),
    openManual: () => vscode.commands.executeCommand('markdown.showPreview', vscode.Uri.file(context.asAbsolutePath('manual/README.md'))),
  };
  for (const [name, command] of Object.entries(commands))
    context.subscriptions.push(vscode.commands.registerCommand('wdos.' + name, async (...args) => {
      try { return await command(...args); }
      catch (error) { log(error.message); vscode.window.showErrorMessage(error.message); return { error: error.message }; }
    }));
  context.subscriptions.push(
    vscode.window.onDidCloseTerminal((closed) => { if (closed === terminal) { terminal = null; repl = null; } }),
    vscode.window.registerTerminalProfileProvider('wdos.repl', {
      provideTerminalProfile() {
        if (!trusted()) return;
        const session = createRepl(folderFor());
        return new vscode.TerminalProfile({ name: 'wdos REPL', pty: session.pty });
      },
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => { void startLanguageServer(); void testExplorer.refresh(); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => testExplorer.refresh()),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (!event.affectsConfiguration('wdos')) return;
      await refreshTools();
    }),
    vscode.tasks.onDidEndTaskProcess(async (event) => {
      if (event.execution.task.definition.type === 'wdos' && event.execution.task.definition.task === 'compiler' && event.exitCode === 0) await refreshTools();
    }),
  );
  startLanguageServer();
  watchRuntime();
  log('wdos Lisp extension ' + context.extension.packageJSON.version + '; compiler tooling API 1; external Node.js 24+.');
}
async function deactivate() {
  await publisherManager?.dispose();
  await testExplorer?.dispose();
  await Promise.all([...previews].map(preview => preview.dispose()));
  await previewCacheManager?.close(); previewCacheManager = undefined;
  await packageManager?.dispose();
  toolWatchers?.dispose();
  repl?.pty.close();
  if (client) { try { await client.stop(); } catch { /* already stopped */ } }
  for (const child of processes) child.kill();
  processes.clear();
}
module.exports = { activate, deactivate };
