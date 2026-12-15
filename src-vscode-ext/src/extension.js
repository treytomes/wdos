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

let client = null;
let serverActive = false;
let repl = null;
let terminal = null;
let context;
let output;
let toolWatchers;
const processes = new Set();
const config = () => vscode.workspace.getConfiguration('wdos');
const serverPath = () => context.asAbsolutePath('dist/server.mjs');
function argumentsFor(mode, folder) {
  const args = [serverPath(), mode];
  const root = config().get('runtimeRoot');
  if (root) args.push('--runtime-root', root);
  if (folder) args.push('--workspace', folder);
  args.push('--timeout', String(config().get('checkTimeout', 10000)));
  args.push('--analysis-mode', config().get('analysisMode', 'source'));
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
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '?').replace(/\r?\n/g, '\r\n');
}
class Bridge {
  constructor(folder, onEvent) {
    this.folder = folder;
    this.next = 0;
    this.pending = new Map();
    this.child = cp.spawn(config().get('nodePath', 'node'), argumentsFor('--bridge', folder),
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
function createRepl(folder) {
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
  const pty = {
    onDidWrite: write.event,
    onDidClose: close.event,
    open(dimensions) {
      write.fire('wdos compiled WebAssembly REPL\r\n/home is ' + (folder || 'memory') + '.\r\n');
      bridge = new Bridge(folder, (event) => {
        if (event.type === 'output') {
          lastLine = (lastLine + event.text).split(/\r?\n/).at(-1);
          write.fire(terminalText(event.text));
        }
        if (event.type === 'ready') {
          waiting = true; inputKind = event.kind; prompt = lastLine; historyIndex = history.length;
          symbols = symbolSnapshot((event.symbols || []).filter((name) => [...name].every((char) => char.codePointAt(0) <= 255)));
        }
        if (event.type === 'toolchain') log('REPL runtime/compiler: ' + event.toolchain.fingerprint);
        if (event.type === 'busy') waiting = false;
        if (event.type === 'fault') write.fire('\r\nwdos: ' + terminalText(event.text) + '\r\n');
        if (event.type === 'halted') write.fire('\r\nVM halted; restart the REPL to start a fresh session.\r\n');
        if (event.type === 'stopped') close.fire();
      });
      bridge.request('wdos/start').then(() => {
        if (dimensions) bridge.notify('wdos/resize', dimensions);
      }).catch((error) => write.fire(terminalText(error.message) + '\r\n'));
    },
    close() { bridge?.dispose(); write.dispose(); close.dispose(); },
    setDimensions(dimensions) { bridge?.notify('wdos/resize', dimensions); },
    handleInput(data) {
      if (!bridge) return;
      // Terminal/RPC input may coalesce text and control sequences. Preserve
      // controls as tokens rather than silently dropping embedded Ctrl+Space.
      const parts = data.match(/\x1b\[[0-9;]*[A-Za-z~]|\r\n|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/g) || [];
      if (parts.length > 1) { for (const part of parts) pty.handleInput(part); return; }
      if (data === '\x03') {
        buffer = ''; cursor = 0; write.fire('^C\r\n'); bridge.notify('wdos/interrupt'); return;
      }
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
    pty, folder,
    async request(method, params) {
      // VS Code opens the pty asynchronously after createTerminal.
      for (let n = 0; !bridge && n < 100; n++) await new Promise((resolve) => setTimeout(resolve, 10));
      if (!bridge) throw new Error('wdos terminal did not open');
      waiting = false;
      buffer = ''; cursor = 0;
      return bridge.request(method, params);
    },
  };
}
function ensureRepl(uri) {
  if (!trusted()) return null;
  const folder = folderFor(uri);
  if (!repl) {
    repl = createRepl(folder);
    terminal = vscode.window.createTerminal({ name: 'wdos REPL', pty: repl.pty });
  } else if (folder && folder !== repl.folder) {
    throw new Error('This REPL belongs to another workspace folder. Restart it before running this file.');
  }
  terminal.show(true);
  return repl;
}
async function runFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !trusted()) return;
  const doc = editor.document;
  if (doc.isUntitled || doc.uri.scheme !== 'file') throw new Error('Save the Lisp file in a local workspace before running it.');
  if (doc.isDirty && !await doc.save()) return;
  const session = ensureRepl(doc.uri);
  if (!session) return;
  await session.request('wdos/run', { file: doc.uri.fsPath });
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
  context.subscriptions.push(
    vscode.languages.registerHoverProvider('wdos', {
      provideHover(doc, pos) {
        if (serverActive) return;
        const found = symbolAt(doc.lineAt(pos.line).text, pos.character);
        if (!found || !Object.hasOwn(builtins, found.name)) return;
        return new vscode.Hover(new vscode.MarkdownString(hoverMarkdown(found.name, builtins[found.name])));
      },
    }),
    vscode.languages.registerCompletionItemProvider('wdos', {
      provideCompletionItems(doc, pos) {
        if (serverActive) return;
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
    { command: config().get('nodePath', 'node'), args: argumentsFor('--lsp'), options: { windowsHide: true } },
    { documentSelector: [{ language: 'wdos', scheme: 'file' }, { language: 'wdos', scheme: 'untitled' }],
      synchronize: { fileEvents: watcher },
      outputChannelName: 'wdos language server',
      errorHandler: {
        error: () => ({ action: lc.ErrorAction.Continue }),
        closed: () => {
          if (client === owned) { serverActive = false; client = null; }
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
    log('Language tools runtime/compiler: ' + owned.initializeResult?.capabilities?.experimental?.wdos?.fingerprint);
  }
  catch (error) {
    toolWatchers.clearLanguage(watcher);
    if (client === owned) { client = null; serverActive = false; }
    try { await owned.stop(); } catch { /* startup may not have acquired a server */ }
    log('Language server could not start: ' + error.message);
  }
}
function watchRuntime() {
  toolWatchers.watchRuntime(config().get('runtimeRoot') || null);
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
      const folder = folderFor();
      const root = config().get('runtimeRoot') || context.asAbsolutePath('runtime');
      const info = readToolchain(root);
      const definition = new vscode.McpStdioServerDefinition('wdos Lisp tools', config().get('nodePath', 'node'),
        argumentsFor('--mcp', folder), {}, info.fingerprint);
      definition.cwd = vscode.Uri.file(folder || context.extensionPath);
      return [definition];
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
    }),
  );
}
async function debugRequest(method, args) {
  const session = vscode.debug.activeDebugSession;
  if (!trusted() || session?.type !== 'wdos') throw new Error('Start a wdos debug session first.');
  return session.customRequest(method, args);
}
const mcpChanged = new vscode.EventEmitter();
let refreshQueue = Promise.resolve();
function refreshTools() {
  refreshQueue = refreshQueue.catch((error) => log(error.message)).then(async () => {
    if (client) { await client.stop(); client = null; serverActive = false; }
    toolWatchers.clearLanguage();
    watchRuntime();
    await startLanguageServer(); mcpChanged.fire();
    if (repl) log('Runtime/settings changed. Restart the REPL explicitly to use the new toolchain.');
  });
  return refreshQueue;
}
function activate(extensionContext) {
  context = extensionContext;
  output = vscode.window.createOutputChannel('wdos');
  context.subscriptions.push(output);
  context.subscriptions.push(mcpChanged);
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
  const commands = {
    runFile, sendToRepl, restartRepl, expandMacro, rebuildRuntime,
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
    context.subscriptions.push(vscode.commands.registerCommand('wdos.' + name, async () => {
      try { return await command(); } catch (error) { vscode.window.showErrorMessage(error.message); }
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
    vscode.workspace.onDidGrantWorkspaceTrust(() => startLanguageServer()),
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
  toolWatchers?.dispose();
  repl?.pty.close();
  if (client) { try { await client.stop(); } catch { /* already stopped */ } }
  for (const child of processes) child.kill();
  processes.clear();
}
module.exports = { activate, deactivate };
