// LSP (Content-Length), MCP (JSON lines) and REPL bridge (JSON lines).
// Protocol stdout contains only frames; Lisp output is carried in messages.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { Language } from './language.mjs';
import { Runtime, analyzeSnapshot, defaultRoot, MAX_BYTES } from './runtime.mjs';
import { readToolchain } from './toolchain.mjs';
import projectModule from './project.js';
import { ProjectScript, PackagedExecution, hostCapabilities } from './project-execution.mjs';
const { loadProject, PROFILES } = projectModule;

const args = process.argv.slice(2);
const options = new Map(), modes = new Set();
const valueFlags = new Set(['--runtime-root', '--workspace', '--timeout', '--analysis-mode', '--project-file', '--profile', '--application']);
for (let i = 0; i < args.length; i++) {
  const flag = args[i];
  if (['--lsp', '--mcp', '--bridge'].includes(flag)) modes.add(flag);
  else if (valueFlags.has(flag) && i + 1 < args.length) options.set(flag, args[++i]);
  else throw new Error('Unknown or incomplete server option: ' + flag);
}
if (modes.size > 1) throw new Error('Choose one server protocol');
const option = (name, fallback) => options.get(name) ?? fallback;
const workspace = option('--workspace', null);
const project = workspace ? loadProject(workspace, resolve(option('--runtime-root', defaultRoot)), option('--project-file', 'wdos.project.json')) : null;
const root = project?.runtimeRoot ?? resolve(option('--runtime-root', defaultRoot));
const profile = option('--profile', 'interactive');
if (!Object.hasOwn(PROFILES, profile)) throw new Error('Unknown execution profile');
const application = project?.applications.find(app => app.name === option('--application', ''));
const timeout = Number(option('--timeout', '10000'));
if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 60000) throw new Error('Analysis timeout must be 1000–60000 milliseconds');
const mode = modes.has('--lsp') ? 'lsp' : modes.has('--mcp') ? 'mcp' : 'bridge';
const language = new Language({ root, workspaces: project ? [project.sourceRoot] : [], timeout, mode: option('--analysis-mode', 'source'),
  project: project?.configured ? project : undefined });
const requests = new Map();
let capabilities = null;
async function toolchainCapabilities() {
  if (!capabilities) capabilities = (async () => {
    const info = readToolchain(root);
    if (!info.files) {
      const uri = 'untitled:tooling-capability-probe';
      await analyzeSnapshot({ entry: uri, documents: [{ uri, source: '', imports: {} }] }, { root, timeout });
    }
    return info;
  })();
  return capabilities;
}
let runtime = null;
let starting = null;
let shutdown = false;
const timers = new Map();
let checkQueue = Promise.resolve();
let writeBlocked = false;
let pendingCount = 0;
let pendingBytes = 0;
function send(message) {
  if (writeBlocked) return;
  const text = JSON.stringify(message);
  const frame = mode === 'lsp' ? `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}` : text + '\n';
  // Bounded protocol output if a host stops reading.
  if (process.stdout.writableLength > MAX_BYTES * 2) {
    writeBlocked = true;
    runtime?.close();
    process.exitCode = 1;
    process.stdin.destroy();
    return;
  }
  process.stdout.write(frame);
}
async function ensureRuntime() {
  if (starting) return starting;
  if (runtime && (runtime.closed || runtime.machine?.status === 'halted'))
    throw new Error('wdos VM is stopped; explicitly restart the REPL to start a fresh session.');
  if (!runtime) {
    const onEvent = event => send({ jsonrpc: '2.0', method: 'wdos/event', params: event });
    const options = { root, workspace: project?.sourceRoot ?? workspace, onEvent };
    if (profile === 'packaged-application' && !application) throw new Error('Choose a configured packaged application');
    runtime = profile === 'interactive' ? new Runtime({ ...options, writable: true, interactive: true })
      : profile === 'clean-test' ? new ProjectScript({ ...options, args: application?.args ?? [] })
      : new PackagedExecution({ ...options, application, projectWorkspace: workspace });
    onEvent({ type: 'project', profile, policy: PROFILES[profile], host: hostCapabilities(profile), sourceRoot: options.workspace, toolchain: readToolchain(root) });
    starting = runtime.boot(timeout);
    try { await starting; }
    catch (error) { await runtime.close(); throw error; }
    finally { starting = null; }
  }
  return runtime;
}
function schedule(uri) {
  clearTimeout(timers.get(uri));
  timers.set(uri, setTimeout(() => {
    timers.delete(uri);
    const doc = language.documents.get(uri);
    if (!doc) return;
    const version = doc.version, revision = doc.revision;
    const controller = new AbortController();
    checkQueue = checkQueue.then(async () => {
      if (shutdown || language.documents.get(uri)?.revision !== revision) return;
      let diagnostics;
      try { diagnostics = await language.check(uri, { signal: controller.signal }); }
      catch (error) {
        if (error.name === 'AbortError') return;
        diagnostics = [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, severity: 2, source: 'wdos', message: error.message }];
      }
      if (!shutdown && language.documents.get(uri)?.revision === revision)
        send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, version, diagnostics } });
    }).catch((error) => console.error(error.message));
  }, 250));
}
const tools = ['lisp_check', 'lisp_hover', 'lisp_definition', 'lisp_completion', 'lisp_expand_macro', 'lisp_format',
  'lisp_references', 'lisp_rename', 'lisp_signature'];
async function tool(name, params, signal) {
  if (!tools.includes(name)) throw new Error('unknown tool');
  if (typeof params.uri !== 'string' || typeof params.text !== 'string') throw new Error('uri and text are required');
  await language.open(params.uri, params.text, 0, signal);
  const position = params.position ?? { line: 0, character: 0 };
  switch (name) {
    case 'lisp_check': return language.check(params.uri, { signal });
    case 'lisp_hover': return language.hover(params.uri, position, { signal });
    case 'lisp_definition': return language.definition(params.uri, position, { signal });
    case 'lisp_completion': return language.completion(params.uri, position, { signal });
    case 'lisp_expand_macro': return language.expandMacro(params.uri, position, { signal });
    case 'lisp_format': return language.formatting(params.uri, params.options ?? { tabSize: 2, insertSpaces: true });
    case 'lisp_references': return language.references(params.uri, position, { signal, includeDeclaration: true });
    case 'lisp_rename': return language.rename(params.uri, position, params.newName, { signal });
    case 'lisp_signature': return language.signatureHelp(params.uri, position, { signal });
  }
}
async function handle(message, signal) {
  const params = message.params ?? {};
  switch (message.method) {
    case 'initialize':
      await toolchainCapabilities();
      if (mode === 'mcp') return { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'wdos', version: readToolchain(root).version }, _meta: { 'wdos/toolchain': readToolchain(root).fingerprint } };
      if (mode === 'bridge') return { runtime: 'compiled WebAssembly', toolchain: readToolchain(root) };
      language.workspaces = project?.configured ? [project.sourceRoot] : (params.workspaceFolders ?? (params.rootUri ? [{ uri: params.rootUri }] : project ? [{ uri: pathToFileURL(project.sourceRoot).href }] : [])).map((folder) => fileURLToPath(folder.uri));
      return { capabilities: { textDocumentSync: 1, hoverProvider: true, completionProvider: {}, definitionProvider: true, documentFormattingProvider: true,
        referencesProvider: true, renameProvider: { prepareProvider: true }, signatureHelpProvider: { triggerCharacters: ['(', ' '] },
        experimental: { wdos: readToolchain(root) } }, serverInfo: { name: 'wdos', version: readToolchain(root).version } };
    case 'initialized': language.scan().then(() => send({ jsonrpc: '2.0', method: 'wdos/indexStatus', params: language.indexStatus() })).catch((error) => console.error(error.message)); return null;
    case 'notifications/initialized': return null;
    case 'shutdown': shutdown = true; return null;
    case 'exit': await runtime?.close(); process.exit(shutdown ? 0 : 1); break;
    case 'textDocument/didOpen':
      await language.open(params.textDocument.uri, params.textDocument.text, params.textDocument.version);
      schedule(params.textDocument.uri); return null;
    case 'wdos/notebookContext':
      language.notebookContext(params.uri, params.notebook); return null;
    case 'textDocument/didChange':
      if (params.contentChanges.some((change) => change.range)) throw new Error('server negotiated full document synchronization');
      await language.open(params.textDocument.uri, params.contentChanges.at(-1).text, params.textDocument.version);
      schedule(params.textDocument.uri); return null;
    case 'textDocument/didClose':
      clearTimeout(timers.get(params.textDocument.uri));
      timers.delete(params.textDocument.uri);
      await language.closeDocument(params.textDocument.uri);
      send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: params.textDocument.uri, diagnostics: [] } });
      return null;
    case 'workspace/didChangeWatchedFiles':
      for (const change of params.changes ?? []) {
        language.invalidate(change.uri);
        if (change.type === 3 && !language.documents.get(change.uri)?.open) language.forget(change.uri);
      }
      await language.scan();
      for (const [uri, doc] of language.documents) if (doc.open) schedule(uri);
      return null;
    case 'textDocument/hover': return language.hover(params.textDocument.uri, params.position, { signal });
    case 'textDocument/completion': return language.completion(params.textDocument.uri, params.position, { signal });
    case 'textDocument/definition': return language.definition(params.textDocument.uri, params.position, { signal });
    case 'textDocument/formatting': return language.formatting(params.textDocument.uri, params.options);
    case 'textDocument/references': return language.references(params.textDocument.uri, params.position, { signal, includeDeclaration: params.context?.includeDeclaration });
    case 'textDocument/prepareRename': return language.prepareRename(params.textDocument.uri, params.position, { signal });
    case 'textDocument/rename': return language.rename(params.textDocument.uri, params.position, params.newName, { signal });
    case 'textDocument/signatureHelp': return language.signatureHelp(params.textDocument.uri, params.position, { signal });
    case 'wdos/expand': return language.expandMacro(params.textDocument.uri, params.position, { signal });
    case 'wdos/projectInfo':
      return { project, profile, profiles: PROFILES, host: hostCapabilities(profile), toolchain: readToolchain(root), index: language.indexStatus() };
    case 'wdos/indexStatus': await language.scan(signal); return language.indexStatus();
    case 'wdos/start': await ensureRuntime(); return true;
    case 'wdos/eval': return (await ensureRuntime()).evaluate(params.source, 0);
    case 'wdos/run': {
      const result = await (await ensureRuntime()).runFile(params.file, 0);
      if (profile !== 'interactive') send({ jsonrpc: '2.0', method: 'wdos/event', params: { type: 'profile-complete', exit: result.exit } });
      return result;
    }
    case 'wdos/eof': (await ensureRuntime()).eof?.(); return true;
    case 'wdos/line': (await ensureRuntime()).line(params.text); return true;
    case 'wdos/key': (await ensureRuntime()).key(params.key, params); return true;
    case 'wdos/resize': (await ensureRuntime()).resize(params.columns, params.rows); return true;
    case 'wdos/interrupt': return runtime?.interrupt() ?? false;
    case 'wdos/restart': await runtime?.close(); runtime = null; await ensureRuntime(); return true;
    case 'tools/list': return { tools: tools.map((name) => ({
      name, description: `${name}: wdos Lisp editor tool. Compilation and expansion run macros in an isolated, bounded VM; no program execution or host writes.`,
      inputSchema: { type: 'object', properties: { uri: { type: 'string' }, text: { type: 'string' },
        position: { type: 'object', properties: { line: { type: 'integer', minimum: 0 }, character: { type: 'integer', minimum: 0 } }, required: ['line', 'character'] },
        newName: { type: 'string' },
        options: { type: 'object', properties: { tabSize: { type: 'integer' }, insertSpaces: { type: 'boolean' } } } }, required: ['uri', 'text', ...(name === 'lisp_rename' ? ['newName'] : [])], additionalProperties: false },
    })) };
    case 'tools/call':
      try { return { content: [{ type: 'text', text: JSON.stringify(await tool(params.name, params.arguments ?? {}, signal)) }] }; }
      catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
    case 'ping': return {};
    default: if (message.id === undefined) return null; throw Object.assign(new Error('Method not found'), { code: -32601 });
  }
}
// Serialize LSP/MCP operations (especially didOpen/didChange before hover).
// Bridge requests must be concurrent so input/interrupt can service a running eval.
let mutations = Promise.resolve();
function dispatch(message, bytes) {
  if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
    send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  if (message.method === '$/cancelRequest') { requests.get(message.params?.id)?.abort(); return; }
  if (message.method === 'notifications/cancelled') { requests.get(message.params?.requestId)?.abort(); return; }
  if (message.id !== undefined && requests.has(message.id)) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32600, message: 'Duplicate pending request ID' } });
    return;
  }
  const control = mode === 'bridge' && ['wdos/line', 'wdos/interrupt', 'wdos/key'].includes(message.method);
  if (pendingCount >= (control ? 40 : 32) || pendingBytes + bytes > MAX_BYTES * 2) {
    if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Editor request queue exceeds its request/byte limit' } });
    else {
      // Dropping a document mutation silently would corrupt future analysis.
      console.error('Editor notification queue exceeded its limit');
      close().then(() => process.exit(1));
    }
    return;
  }
  pendingCount++; pendingBytes += bytes;
  const controller = new AbortController();
  if (message.id !== undefined) requests.set(message.id, controller);
  const execute = async () => {
    try {
      if (mode !== 'bridge' && message.method?.startsWith('wdos/') && !['wdos/expand', 'wdos/projectInfo', 'wdos/indexStatus', 'wdos/notebookContext'].includes(message.method)) throw new Error('execution is not exposed by the editor-tools server');
      const result = await handle(message, controller.signal);
      if (mode === 'lsp' && message.method.startsWith('textDocument/'))
        send({ jsonrpc: '2.0', method: 'wdos/indexStatus', params: language.indexStatus() });
      if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, result: result ?? null });
    } catch (error) {
      if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: error.name === 'AbortError' ? -32800 : error.code ?? -32603, message: error.message } });
      else console.error(error.message);
    } finally {
      pendingCount--; pendingBytes -= bytes;
      if (requests.get(message.id) === controller) requests.delete(message.id);
    }
  };
  if (mode === 'bridge') execute();
  else if (['initialize', 'initialized', 'wdos/notebookContext', 'textDocument/didOpen', 'textDocument/didChange', 'textDocument/didClose', 'workspace/didChangeWatchedFiles'].includes(message.method))
    mutations = mutations.then(execute);
  else mutations.then(execute);
}
if (mode === 'lsp') {
  let buffer = Buffer.alloc(0);
  process.stdin.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    if (buffer.length > MAX_BYTES * 2) { console.error('LSP frame exceeds limit'); process.exit(1); }
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) break;
      const header = buffer.subarray(0, end).toString();
      const match = /^Content-Length:\s*(\d+)$/im.exec(header);
      if (!match || Number(match[1]) > MAX_BYTES) { console.error('Invalid LSP frame'); process.exit(1); }
      const length = Number(match[1]);
      if (buffer.length < end + 4 + length) break;
      const body = buffer.subarray(end + 4, end + 4 + length);
      buffer = buffer.subarray(end + 4 + length);
      try { dispatch(JSON.parse(body.toString('utf8')), length); }
      catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    }
  });
} else {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (text) => {
    buffer += text;
    if (Buffer.byteLength(buffer) > MAX_BYTES) { console.error('JSON line exceeds limit'); process.exit(1); }
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      try { dispatch(JSON.parse(line), Buffer.byteLength(line)); }
      catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    }
  });
}
async function close() {
  shutdown = true;
  for (const timer of timers.values()) clearTimeout(timer);
  for (const controller of requests.values()) controller.abort();
  language.close();
  await runtime?.close();
}
process.stdin.on('end', () => close().then(() => process.exit(0)));
process.on('SIGTERM', () => close().then(() => process.exit(0)));
