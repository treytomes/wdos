// The compiler owns diagnostics, expansions and binding identities. This layer
// owns immutable source snapshots, file lifetimes and LSP coordinate conversion.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve, dirname, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { analyzeSnapshot, defaultRoot, diskBridge, inside, MAX_BYTES, expandHome, normalize } from './runtime.mjs';
import { SourcePool } from './source-pool.mjs';
import { AnalysisQueue } from './analysis-queue.mjs';
import * as semantics from './semantics.mjs';
const require = createRequire(import.meta.url);
const { format } = require('./forms.js');
const { hoverMarkdown } = require('./builtins.js');
const { roleFor, packageFor } = require('./project.js');
const hash = (text) => createHash('sha256').update(text).digest('hex');
const cancelled = () => Object.assign(new Error('analysis cancelled'), { name: 'AbortError' });
export function positionAt(text, offset) {
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines.at(-1).length };
}
export function offsetAt(text, position) {
  const lines = text.split('\n');
  const line = Math.max(0, Math.min(lines.length - 1, position.line));
  return lines.slice(0, line).reduce((sum, value) => sum + value.length + 1, 0) + Math.min(lines[line].length, Math.max(0, position.character));
}
export function rangeAt(text, start, end) { return { start: positionAt(text, start), end: positionAt(text, end) }; }
function flatten(nodes) {
  return nodes.flatMap((node) => node.head === 'begin' ? flatten(node.children.slice(1)) : [node]);
}
function allNodes(nodes) { return nodes.flatMap((node) => [node, ...allNodes(node.children)]); }

export class Language {
  constructor({ root = defaultRoot, workspaces = [], builtins, timeout = 10000, mode = 'source', project } = {}) {
    this.root = root;
    this.workspaces = workspaces.map((root) => resolve(root));
    this.builtins = builtins ?? JSON.parse(readFileSync(new URL('../builtins.json', import.meta.url), 'utf8'));
    this.customBuiltins = Boolean(builtins);
    this.documentationHash = null;
    this.timeout = Math.max(1000, Math.min(60000, timeout));
    this.mode = mode;
    this.documents = new Map();
    this.libraries = new Map();
    this.cache = new Map();
    this.pending = new Map();
    this.dependants = new Map();
    this.reader = new SourcePool(root);
    this.jobs = new AnalysisQueue();
    this.revision = 0;
    this.definitions = [];
    this.notebookContexts = new Map();
    this.project = project;
    this.catalog = new Map();
    this.coverageReasons = [];
    this.maxDocuments = project ? 512 : 200;
  }
  allowed(uri) {
    try { return uri.startsWith('untitled:') || this.workspaces.some((root) => inside(root, this.sourceFile(uri))); }
    catch { return false; }
  }
  notebookContext(uri, notebook) {
    if (!uri.startsWith('vscode-notebook-cell:') || typeof notebook !== 'string') throw new Error('Invalid notebook source context.');
    const file = notebook.startsWith('untitled:') ? this.workspaces[0] && resolve(this.workspaces[0], 'untitled.lispnb') : fileURLToPath(notebook);
    if (!file || !file.endsWith('.lispnb') || !this.workspaces.some(root => inside(root, file))) throw new Error('Notebook is outside indexed source roots.');
    if (!this.notebookContexts.has(uri) && this.notebookContexts.size >= 512) throw new Error('Notebook source context limit exceeded.');
    this.notebookContexts.set(uri, file);
    this.invalidate(uri);
  }
  sourceFile(uri) {
    if (uri.startsWith('vscode-notebook-cell:') && !this.notebookContexts.has(uri)) throw new Error('Notebook source context is not registered.');
    return this.notebookContexts.get(uri) ?? fileURLToPath(uri);
  }
  invalidate(uri) {
    const affected = new Set([uri]);
    const visit = (key) => {
      for (const entry of this.dependants.get(key) ?? []) if (!affected.has(entry)) { affected.add(entry); visit(entry); }
    };
    visit(uri);
    for (const key of affected) { this.cache.delete(key); this.pending.get(key)?.controller.abort(); }
    for (const job of this.pending.values()) if (job.dependencies.has(uri)) job.controller.abort();
  }
  forget(uri) {
    this.invalidate(uri); this.documents.delete(uri); this.cache.delete(uri);
    for (const [key, users] of this.dependants) { users.delete(uri); if (!users.size) this.dependants.delete(key); }
  }
  async builtinDocs() {
    if (this.customBuiltins) return this.builtins;
    const text = readFileSync(resolve(this.root, 'lib/documentation.lisp'), 'utf8'), digest = hash(text);
    if (digest === this.documentationHash) return this.builtins;
    const parsed = await this.reader.parse(text);
    if (parsed.error) throw new Error('runtime documentation is malformed: ' + parsed.error.message);
    const entries = Object.create(null);
    for (const node of parsed.nodes) {
      const fields = node.children;
      if (node.head === 'categories' || fields.length !== 5 || !fields[1].text || !fields[2].name || !fields[3].text || fields[4].kind !== 'string') continue;
      entries[node.head] = { category: fields[1].text, kind: fields[2].name, call: fields[3].text, description: fields[4].text };
    }
    this.builtins = entries; this.documentationHash = digest;
    return entries;
  }
  async store(uri, text, version, open, collection = this.documents, signal) {
    const old = collection.get(uri);
    const digest = hash(text);
    if (old?.hash === digest) { old.version = version; old.open = open; return old; }
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('source exceeds 4 MiB');
    const checkQuota = () => {
      const current = collection.get(uri);
      const size = [...collection.values()].reduce((total, doc) => total + Buffer.byteLength(doc.text), 0)
        - (current ? Buffer.byteLength(current.text) : 0);
      if ((!current && collection.size >= this.maxDocuments) || size + Buffer.byteLength(text) > MAX_BYTES)
        throw new Error(`source index exceeds ${this.maxDocuments} files or 4 MiB`);
    };
    checkQuota();
    const parsed = await this.reader.parse(text, { signal });
    if (!open && collection.get(uri)?.open) return collection.get(uri);
    // Parsing yields: other requests may have filled the index meanwhile.
    checkQuota();
    const doc = { text, version, open, hash: digest, parsed, revision: ++this.revision };
    collection.set(uri, doc);
    this.invalidate(uri);
    return doc;
  }
  async open(uri, text, version = 0, signal) {
    if (!this.allowed(uri)) throw new Error('document is outside the indexed workspace');
    if (typeof text !== 'string') throw new Error('document text must be a string');
    return this.store(uri, text, version, true, this.documents, signal);
  }
  async closeDocument(uri) {
    this.forget(uri);
    this.notebookContexts.delete(uri);
    await this.scan();
  }
  async scan(signal) {
    const seen = new Set([...this.documents].filter(([, doc]) => doc.open).map(([uri]) => uri));
    let count = seen.size;
    let bytes = [...seen].reduce((sum, uri) => sum + Buffer.byteLength(this.documents.get(uri).text), 0);
    let complete = true;
    const catalog = new Map();
    const reasons = new Set();
    for (const root of this.workspaces) {
      const bridge = diskBridge(root);
      const visit = async (folder, depth) => {
        if (signal?.aborted) throw cancelled();
        if (depth > 8) { complete = false; reasons.add('directory depth limit'); return; }
        let entries;
        try { entries = await bridge.list(folder); } catch { complete = false; reasons.add('unreadable directory'); return; }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
          if ((!this.project && (count >= this.maxDocuments || bytes >= MAX_BYTES)) || catalog.size >= 512) {
            complete = false; reasons.add('source index limit'); break;
          }
          if (entry.name.startsWith('.') || ['node_modules', 'dist', 'build', 'out', 'target', 'runtime'].includes(entry.name)) continue;
          const name = folder ? folder + '/' + entry.name : entry.name;
          if (entry.kind === 'dir') await visit(name, depth + 1);
          else if (entry.name.endsWith('.lisp')) {
            const uri = pathToFileURL(resolve(root, name)).href;
            catalog.set(uri, { path: name, role: this.project ? roleFor(this.project, name) : 'code',
              package: this.project ? packageFor(this.project, name) : name.split('/')[0] });
            if (this.project) continue; // Metadata catalog only; opening/analysis acquires source.
            if (seen.has(uri)) continue;
            try {
              const source = (await bridge.read(name, { signal })).toString('utf8');
              bytes += Buffer.byteLength(source);
              if (bytes > MAX_BYTES) { complete = false; break; }
              await this.store(uri, source, -1, false, this.documents, signal);
              seen.add(uri); count++;
            } catch (error) { if (error.name === 'AbortError') throw error; complete = false; reasons.add('unreadable/oversized source'); }
          }
        }
      };
      await visit('', 0);
    }
    if (complete) for (const [uri, doc] of this.documents) if (!doc.open && !(this.project ? catalog.has(uri) : seen.has(uri))) this.forget(uri);
    this.catalog = catalog;
    this.coverageReasons = [...reasons];
    this.scanComplete = complete;
  }
  async materialize(signal) {
    if (!this.project) return;
    for (const uri of this.catalog.keys()) {
      if (signal?.aborted) throw cancelled();
      if (this.documents.get(uri)?.open) continue;
      const file = fileURLToPath(uri), root = this.workspaces.find(root => inside(root, file));
      try {
        const text = (await diskBridge(root).read(relative(root, file).split(sep).join('/'), { signal })).toString('utf8');
        await this.store(uri, text, -1, false, this.documents, signal);
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        this.scanComplete = false;
        this.coverageReasons = [...new Set([...this.coverageReasons, 'unreadable/oversized source or parsed-source budget'])];
        throw new Error('Workspace source coverage is incomplete: ' + error.message);
      }
    }
  }
  indexStatus() {
    const roles = { code: 0, fixtures: 0, data: 0, other: 0 };
    for (const entry of this.catalog.values()) roles[entry.role]++;
    return { complete: this.scanComplete === true, reasons: this.coverageReasons, catalogued: this.catalog.size,
      parsed: this.documents.size, roles, lazy: Boolean(this.project), sourceRoots: this.workspaces,
      limits: { catalogueFiles: this.project ? 512 : 200, parsedBytes: MAX_BYTES, dependencyFiles: 200, dependencyBytes: MAX_BYTES } };
  }
  document(uri) {
    const doc = this.documents.get(uri) ?? this.libraries.get(uri);
    if (!doc) throw new Error('document is not open or indexed');
    return doc;
  }
  async dependency(from, target, signal, homeRoot) {
    let file, root, collection = this.documents;
    if (target.kind === 'library') {
      if (!/^[a-zA-Z0-9_-]+$/.test(target.name)) throw new Error('invalid library name');
      root = resolve(this.root, 'lib'); file = resolve(root, target.name + '.lisp'); collection = this.libraries;
    } else {
      const parent = from.startsWith('untitled:') && this.workspaces.length
        ? resolve(this.workspaces[0], 'untitled.lisp') : this.sourceFile(from);
      const library = resolve(this.root, 'lib');
      const sourceRoot = this.workspaces.find((value) => inside(value, parent)) ?? (inside(library, parent) ? library : null);
      if (!sourceRoot) throw new Error('dependency has no source workspace');
      if (!target.name || target.name.includes('://')) throw new Error('dependency needs a non-empty virtual file path');
      const prefix = sourceRoot === library ? '/lib' : '/home';
      const cwd = prefix + '/' + relative(sourceRoot, dirname(parent)).split(sep).join('/');
      const virtual = normalize(expandHome(target.name), cwd);
      if (virtual === '/home' || virtual.startsWith('/home/')) {
        root = homeRoot ?? (sourceRoot !== library ? sourceRoot : null);
        if (!root) throw new Error('dependency has no source home');
        file = resolve(root, virtual.slice(6));
      } else if (virtual === '/lib' || virtual.startsWith('/lib/')) {
        root = library; file = resolve(root, virtual.slice(5)); collection = this.libraries;
      } else throw new Error('dependency escapes indexed /home and /lib source roots');
      if (!inside(root, file)) throw new Error('dependency escapes its source root');
    }
    let uri = pathToFileURL(file).href;
    // A runtime checkout can also be the editable project (wdos itself).
    // Its library imports must see workspace overlays, not a second readonly
    // copy. Libraries outside source roots retain their protected classification.
    if (collection === this.libraries && this.allowed(uri)) collection = this.documents;
    const old = collection.get(uri);
    if (old?.open) return uri;
    const bridge = diskBridge(root);
    let name = relative(root, file).split(sep).join('/');
    const info = await bridge.stat(name);
    if (info.kind === 'dir' && target.operation === 'load') {
      file = resolve(file, 'init.lisp');
      name = relative(root, file).split(sep).join('/');
      uri = pathToFileURL(file).href;
      if (collection === this.libraries && this.allowed(uri)) collection = this.documents;
      if ((await bridge.stat(name)).kind !== 'file') throw new Error('directory entry init.lisp must be a file');
      if (collection.get(uri)?.open) return uri;
    } else if (info.kind !== 'file') throw new Error('dependency must be a file; only load selects a directory initializer');
    const source = (await bridge.read(name, { signal })).toString('utf8');
    await this.store(uri, source, -1, false, collection, signal);
    return uri;
  }
  async snapshot(uri, signal) {
    const documents = [];
    const dependencies = new Set();
    const errors = [];
    let bytes = 0;
    const homeRoot = uri.startsWith('untitled:') ? this.workspaces[0]
        : this.workspaces.find((root) => inside(root, this.sourceFile(uri)));
    const visit = async (key) => {
      if (dependencies.has(key)) return;
      if (signal?.aborted) throw cancelled();
      dependencies.add(key);
      const doc = this.document(key);
      bytes += Buffer.byteLength(doc.text);
      if (documents.length >= 200 || bytes > MAX_BYTES) throw new Error('dependency snapshot exceeds its source limit');
      const imports = {};
      documents.push({ uri: key, source: doc.text, imports });
      for (const node of flatten(doc.parsed.nodes)) if (node.import) {
        try {
          const target = await this.dependency(key, node.import, signal, homeRoot);
          imports[node.import.form] = target;
          await visit(target);
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          errors.push({ uri: key, range: rangeAt(doc.text, node.start, node.end), severity: 2, source: 'wdos dependency', message: error.message });
        }
      }
    };
    await visit(uri);
    for (const dependency of dependencies) {
      if (!this.dependants.has(dependency)) this.dependants.set(dependency, new Set());
      this.dependants.get(dependency).add(uri);
    }
    const fingerprint = hash(Buffer.concat([
      readFileSync(resolve(this.root, 'assets/wasm/wdos-runtime.wasm')), readFileSync(resolve(this.root, 'assets/wasm/wdos-compiler.wasm')),
    ]));
    return { request: { entry: uri, mode: this.mode, documents }, dependencies, errors,
      key: hash(JSON.stringify({ documents, errors }) + this.mode + fingerprint) };
  }
  normalize(result) {
    const offsets = new Map();
    const convert = (entry, scope = false) => {
      const doc = this.document(entry.uri);
      if (!offsets.has(entry.uri)) {
        const positions = [0]; for (const char of doc.text) positions.push(positions.at(-1) + char.length);
        offsets.set(entry.uri, positions);
      }
      const positions = offsets.get(entry.uri);
      const original = scope ? entry.scope : entry.range;
      return rangeAt(doc.text, positions[original[0]] ?? doc.text.length, positions[original[1]] ?? doc.text.length);
    };
    return {
      ...result,
      diagnostics: result.diagnostics.map((entry) => ({ ...entry, range: convert(entry), source: 'wdos compiler',
        relatedInformation: (() => {
          const origin = entry.related || result.expansions.find((expansion) => expansion.uri === entry.uri
            && expansion.range[0] <= entry.range[0] && entry.range[1] <= expansion.range[1] && expansion.definition)?.definition;
          return origin ? [{ location: { uri: origin.uri, range: convert(origin) }, message: 'Macro defined here' }] : undefined;
        })() })),
      definitions: result.definitions.map((entry) => ({ ...entry, range: convert(entry), scope: convert(entry, true) })),
      references: result.references.map((entry) => ({ ...entry, range: convert(entry) })),
      expansions: result.expansions.map((entry) => ({ ...entry, range: convert(entry),
        definition: entry.definition ? { ...entry.definition, range: convert(entry.definition) } : null })),
      scopes: (result.scopes ?? []).map((entry) => ({ ...entry, range: convert(entry) })),
    };
  }
  async analysis(uri, { signal } = {}) {
    const snapshot = await this.snapshot(uri, signal);
    if (signal?.aborted) throw cancelled();
    const cached = this.cache.get(uri);
    if (cached?.key === snapshot.key) return cached.result;
    let job = this.pending.get(uri);
    if (!job || job.key !== snapshot.key || job.controller.signal.aborted) {
      job?.controller.abort();
      const controller = new AbortController();
      job = { ...snapshot, controller, waiters: 0 };
      const owned = job;
      job.promise = this.jobs.run(() => analyzeSnapshot(snapshot.request, { root: this.root, timeout: this.timeout, signal: controller.signal }), controller.signal)
        .then((result) => {
          if (controller.signal.aborted) throw cancelled();
          const normalized = this.normalize(result);
          normalized.diagnostics.push(...snapshot.errors);
          if (!controller.signal.aborted && this.pending.get(uri) === owned) {
            this.cache.set(uri, { key: snapshot.key, result: normalized });
            this.definitions = normalized.definitions;
          }
          return normalized;
        }).finally(() => { if (this.pending.get(uri) === owned) this.pending.delete(uri); });
      this.pending.set(uri, job);
    }
    job.waiters++;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (error, value) => {
        if (done) return; done = true;
        signal?.removeEventListener('abort', abort);
        if (--job.waiters === 0 && error?.name === 'AbortError') job.controller.abort();
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(cancelled());
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener('abort', abort, { once: true });
      job.promise.then((value) => finish(null, value), (error) => finish(error));
    });
  }
  async definition(uri, position, options) {
    const result = await this.analysis(uri, options);
    const offset = offsetAt(this.document(uri).text, position);
    const reference = result.references.find((entry) => entry.uri === uri &&
      offsetAt(this.document(uri).text, entry.range.start) <= offset && offset <= offsetAt(this.document(uri).text, entry.range.end));
    const definition = reference && result.definitions.filter((entry) => entry.id === reference.binding).at(-1);
    return definition ? { uri: definition.uri, range: definition.range } : null;
  }
  async hover(uri, position, options) {
    const result = await this.analysis(uri, options);
    const doc = this.document(uri);
    const offset = offsetAt(doc.text, position);
    const reference = result.references.find((entry) => entry.uri === uri && offsetAt(doc.text, entry.range.start) <= offset && offset <= offsetAt(doc.text, entry.range.end));
    const definition = reference && result.definitions.filter((entry) => entry.id === reference.binding).at(-1)
      || result.definitions.find((entry) => !entry.generated && entry.uri === uri && offsetAt(doc.text, entry.range.start) <= offset && offset <= offsetAt(doc.text, entry.range.end));
    if (definition) return { contents: { kind: 'markdown', value: `\`\`\`wdos\n${definition.source || definition.signature || definition.name}\n\`\`\`\n\n${definition.documentation}` } };
    await this.builtinDocs();
    const symbol = allNodes(doc.parsed.nodes).find((entry) => entry.kind === 'symbol' && entry.start <= offset && offset <= entry.end);
    const entry = symbol && Object.hasOwn(this.builtins, symbol.name) && this.builtins[symbol.name];
    return entry ? { contents: { kind: 'markdown', value: hoverMarkdown(symbol.name, entry) } } : null;
  }
  async completion(uri, position, options) {
    const result = await this.analysis(uri, options);
    await this.builtinDocs();
    const doc = this.document(uri);
    const offset = offsetAt(doc.text, position);
    const symbol = allNodes(doc.parsed.nodes).find((node) => node.kind === 'symbol' && node.start <= offset && offset <= node.end);
    const prefix = symbol ? doc.text.slice(symbol.start, offset) : '';
    const scope = result.scopes.filter((entry) => entry.uri === uri && offsetAt(doc.text, entry.range.start) <= offset && offset <= offsetAt(doc.text, entry.range.end))
      .sort((a, b) => offsetAt(doc.text, a.range.end) - offsetAt(doc.text, a.range.start) - (offsetAt(doc.text, b.range.end) - offsetAt(doc.text, b.range.start)))[0];
    const visible = result.definitions.filter((entry) => entry.id.startsWith('global:') || scope?.bindings.includes(entry.id));
    return [...new Set([...Object.keys(this.builtins), ...visible.map((entry) => entry.name)])]
      .filter((name) => name.startsWith(prefix)).sort().map((name) => {
        const entry = this.builtins[name];
        return { label: name, kind: entry?.kind === 'procedure' ? 3 : 14, detail: entry?.call,
          documentation: entry ? { kind: 'markdown', value: entry.description } : undefined };
      });
  }
  async check(uri, options) { return (await this.analysis(uri, options)).diagnostics.filter((entry) => entry.uri === uri); }
  async expandMacro(uri, position, options) {
    const result = await this.analysis(uri, options);
    const doc = this.document(uri); const offset = offsetAt(doc.text, position);
    return result.expansions.filter((entry) => entry.uri === uri && offsetAt(doc.text, entry.range.start) <= offset && offset <= offsetAt(doc.text, entry.range.end))
      .sort((a, b) => offsetAt(doc.text, a.range.end) - offsetAt(doc.text, a.range.start) - (offsetAt(doc.text, b.range.end) - offsetAt(doc.text, b.range.start)))[0] ?? null;
  }
  async formatting(uri, options) {
    const doc = this.document(uri);
    if (doc.parsed.error) return [];
    const changed = format(doc.text, options);
    return changed === doc.text ? [] : [{ range: rangeAt(doc.text, 0, doc.text.length), newText: changed }];
  }
  references(uri, position, options) { return semantics.references(this, uri, position, options); }
  prepareRename(uri, position, options) { return semantics.prepareRename(this, uri, position, options); }
  rename(uri, position, newName, options) { return semantics.rename(this, uri, position, newName, options); }
  signatureHelp(uri, position, options) { return semantics.signatureHelp(this, uri, position, options); }
  close() {
    for (const job of this.pending.values()) job.controller.abort();
    this.jobs.close(); this.reader.close();
    this.documents.clear(); this.libraries.clear(); this.cache.clear(); this.dependants.clear();
    this.catalog.clear();
  }
}
