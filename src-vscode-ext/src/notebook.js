'use strict';
const cp = require('node:child_process');
const { createHash } = require('node:crypto');
const { LIMITS, ID, newCellId, decodeNotebook, encodeNotebook } = require('./notebook-format');
const { IMAGE_LIMITS, NotebookImageReceiver } = require('./notebook-images.mjs');
const { symbolAt } = require('./builtins');
const digest = text => createHash('sha256').update(text).digest('hex');
const MAX_FRAME = 2 * 1024 * 1024;

class NotebookBridge {
  constructor({ node, server, root, workspace, notebook, onEvent, log }) {
    this.pending = new Map(); this.sequence = 0; this.closed = false;
    this.child = cp.spawn(node, [server], { cwd: workspace || require('node:path').dirname(server),
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let buffer = Buffer.alloc(0);
    this.child.stdout.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_FRAME) { this.dispose('Notebook protocol output exceeded its bound.'); return; }
      for (;;) {
        const end = buffer.indexOf(10);
        if (end < 0) break;
        const line = buffer.subarray(0, end); buffer = buffer.subarray(end + 1);
        try {
          const message = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(line));
          if (message.event) onEvent(message.event);
          else {
            const pending = this.pending.get(message.id);
            if (!pending) continue;
            this.pending.delete(message.id); clearTimeout(pending.timer);
            if (message.error) pending.reject(new Error(message.error)); else pending.resolve(message.result);
          }
        } catch { this.dispose('Invalid notebook protocol output.'); return; }
      }
    });
    this.child.stderr.on('data', chunk => log(chunk.toString().slice(0, 4096)));
    this.child.on('error', error => this.dispose('Could not launch notebook Node.js 24+: ' + error.message));
    this.child.on('exit', () => this.dispose('Notebook process stopped; restart the notebook.'));
    this.ready = this.request('start', { root, workspace, notebook });
  }
  request(method, params) {
    if (this.closed) return Promise.reject(new Error('Notebook is stopped; restart.'));
    const id = ++this.sequence;
    const frame = JSON.stringify({ id, method, params }) + '\n';
    if (Buffer.byteLength(frame) > MAX_FRAME) return Promise.reject(new Error('Notebook request exceeds its protocol bound.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.dispose('Notebook request timed out; restart.'), LIMITS.timeout + 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(frame, error => { if (error) this.dispose(error.message); });
    });
  }
  dispose(reason = 'Notebook cancelled; VM state was discarded. Restart explicitly.') {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(reason)); }
    this.pending.clear();
    this.child.stdin.destroy();
    this.child.kill();
    // A stuck worker must not outlive cancellation indefinitely.
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 1000);
    timer.unref(); this.child.once('exit', () => clearTimeout(timer));
  }
}

function registerNotebooks({ vscode, context, projectFor, nodePath, runtimeRoot, trusted, log }) {
  const type = 'wdos-lisp-notebook';
  const states = new Map(), records = new Map(), retainedImages = new Map();
  const changed = new vscode.EventEmitter();
  function cellId(cell) {
    return typeof cell.metadata?.id === 'string' && ID.test(cell.metadata.id) ? cell.metadata.id : newCellId();
  }
  function snapshot(document) {
    const used = new Set();
    return { format: 1, cells: document.getCells().map(cell => {
      let id = cellId(cell);
      if (used.has(id)) id = newCellId();
      used.add(id);
      return { id, kind: cell.kind === vscode.NotebookCellKind.Markup ? 'markdown' : 'code',
        ...(cell.kind === vscode.NotebookCellKind.Code ? { language: cell.document.languageId } : {}),
        source: cell.document.getText() };
    }) };
  }
  const serializer = {
    deserializeNotebook(bytes) {
      // VS Code supplies zero bytes for untitled creation/revert. Saving always
      // writes explicit format1 JSON, including a deliberately empty notebook.
      if (bytes.byteLength === 0) return new vscode.NotebookData([]);
      const value = decodeNotebook(bytes);
      return new vscode.NotebookData(value.cells.map(cell => {
        const data = new vscode.NotebookCellData(cell.kind === 'markdown' ? vscode.NotebookCellKind.Markup : vscode.NotebookCellKind.Code,
          cell.source, cell.kind === 'code' ? 'wdos' : 'markdown');
        data.metadata = { id: cell.id }; return data;
      }));
    },
    serializeNotebook(data) {
      const used = new Set();
      return encodeNotebook({ format: 1, cells: data.cells.map(cell => {
        let id = typeof cell.metadata?.id === 'string' && ID.test(cell.metadata.id) ? cell.metadata.id : newCellId();
        if (used.has(id)) id = newCellId();
        used.add(id);
        return { id, kind: cell.kind === vscode.NotebookCellKind.Markup ? 'markdown' : 'code',
          ...(cell.kind === vscode.NotebookCellKind.Code ? { language: cell.languageId } : {}), source: cell.value };
      }) });
    },
  };
  const controller = vscode.notebooks.createNotebookController('wdos-lisp', type, 'wdos Lisp (isolated compiled VM)');
  controller.supportedLanguages = ['wdos']; controller.supportsExecutionOrder = true;
  controller.description = 'Text, values and explicit PNG snapshots; no personal init, replay or live canvas.';
  function stateFor(document) {
    let state = states.get(document);
    if (!state) {
      state = { generation: 1, queue: [], active: null, bridge: null, stopped: false, order: 0 };
      states.set(document, state);
    }
    return state;
  }
  function status(document) {
    const state = states.get(document);
    return { state: !state ? 'not-started' : state.stopped ? 'stopped' : state.active ? 'running' : 'idle',
      generation: state?.generation || 1, order: state?.order || 0, queued: state?.queue.length || 0,
      fingerprint: state?.fingerprint,
      cells: document.getCells().map(cell => {
        const record = records.get(cell);
        return { id: cell.metadata?.id, ...(record ? { order: record.order, success: record.success,
          sourceHash: record.hash, generation: record.generation,
          sourcePath: record.sourcePath, fingerprint: record.fingerprint,
          images: record.images,
          stale: Boolean(state?.stopped) || cell.document.languageId !== 'wdos' || record.id !== cell.metadata.id
            || record.hash !== digest(cell.document.getText()) || record.generation !== (state?.generation || 1) } : {}) };
      }) };
  }
  function stop(document, reason) {
    const state = states.get(document);
    if (!state) return;
    state.stopped = true;
    state.bridge?.dispose(reason); state.bridge = null;
    for (const job of state.queue.splice(0)) {
      job.cancelled = true; job.listener.dispose(); job.execution.end(undefined); job.done();
    }
    changed.fire();
  }
  async function drain(document, state) {
    if (state.active) return;
    while (state.queue.length && !state.stopped) {
      const job = state.queue.shift(); state.active = job;
      const { cell, source, generation, execution } = job;
      let text = '', bytes = 0, timer, dirty = false, painting = Promise.resolve();
      const imageReceiver = new NotebookImageReceiver(), imageOutputs = [];
      const flush = () => {
        clearTimeout(timer); timer = null;
        if (!dirty || job.ended) return painting;
        dirty = false;
        const outputs = [...(text ? [new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text(text)])] : []), ...imageOutputs];
        painting = painting.then(() => execution.replaceOutput(outputs));
        painting.catch(error => log(error.message));
        return painting;
      };
      const append = part => {
        bytes += Buffer.byteLength(part);
        if (bytes > LIMITS.output + 4096) throw new Error('Notebook output exceeded its display bound.');
        text += part; dirty = true;
        if (!timer) timer = setTimeout(flush, 50);
      };
      const onEvent = event => {
        if (state.stopped || state.active !== job || job.ended || generation !== state.generation) return;
        if (event.type === 'output' && typeof event.text === 'string' && document.getCells().includes(cell)) {
          try { append(event.text); } catch (error) { stop(document, error.message); }
        }
        if (event.type === 'stopped') { state.stopped = true; changed.fire(); }
        if (typeof event.type === 'string' && event.type.startsWith('image-') && document.getCells().includes(cell)) {
          try {
            const otherBytes = [...retainedImages].reduce((sum, [other, count]) => sum + (other.notebook === document && other !== cell ? count : 0), 0);
            if (event.type === 'image-start' && otherBytes + imageReceiver.total + event.bytes > IMAGE_LIMITS.retained)
              throw new Error('Notebook retained PNG outputs exceed 16 MiB; clear or delete image cells.');
            const image = imageReceiver.accept(event);
            if (image) {
              retainedImages.set(cell, imageReceiver.total);
              imageOutputs.push(new vscode.NotebookCellOutput([new vscode.NotebookCellOutputItem(new Uint8Array(image.data), 'image/png')],
                { wdos: { kind: 'snapshot', ordinal: image.ordinal, width: image.width, height: image.height,
                  sha256: image.sha256, sourceHash: digest(source), generation } }));
              dirty = true;
            }
          } catch (error) { stop(document, error.message); }
        }
      };
      state.onEvent = onEvent;
      try {
        if (job.cancelled || generation !== state.generation || document.isClosed
          || !document.getCells().includes(cell) || cell.document.getText() !== source || cell.document.languageId !== 'wdos') {
          execution.end(undefined); job.ended = true; continue;
        }
        execution.start(Date.now()); await execution.clearOutput();
        retainedImages.delete(cell);
        if (!trusted()) throw new Error('Trust the workspace before executing notebook Lisp.');
        if (!state.bridge) {
          if ([...states.values()].filter(item => item.bridge).length >= 4) throw new Error('At most four notebook VMs may be live; close or restart another notebook.');
          const project = projectFor(document.uri);
          if (document.uri.scheme !== 'file' && document.uri.scheme !== 'untitled') throw new Error('Notebooks require local or untitled documents.');
          state.bridge = new NotebookBridge({ node: nodePath(document.uri), server: context.asAbsolutePath('dist/notebook-server.mjs'),
            root: project?.runtimeRoot || runtimeRoot?.(document.uri) || context.asAbsolutePath('runtime'),
            workspace: project?.sourceRoot || (document.uri.scheme === 'file' ? require('node:path').dirname(document.uri.fsPath) : null),
            notebook: document.uri.scheme === 'file' ? document.uri.fsPath : null, log,
            onEvent: event => state.onEvent?.(event) });
          state.fingerprint = (await state.bridge.ready).fingerprint;
        }
        const result = await state.bridge.request('execute', { cell: { id: job.id, kind: 'code', language: 'wdos', source } });
        if (!result || typeof result.success !== 'boolean' || typeof result.value !== 'string' || result.value.length > LIMITS.output
          || result.sourceHash !== digest(source) || result.cellId !== job.id)
          throw new Error('Invalid notebook execution receipt.');
        imageReceiver.finish(result.images);
        if (generation === state.generation) state.order = result.order;
        execution.executionOrder = result.order;
        if (document.isClosed || !document.getCells().includes(cell)) {
          execution.end(undefined, Date.now()); job.ended = true; continue;
        }
        records.set(cell, { id: job.id, order: result.order, hash: digest(source), success: result.success, generation,
          sourcePath: result.sourcePath, fingerprint: result.fingerprint, images: result.images });
        if (result.value) append((text && !text.endsWith('\n') ? '\n' : '') + result.value);
        if (!result.success) append('\nError: ' + (result.error || 'Lisp cell failed.'));
        const stale = cell.document.getText() !== source || cell.document.languageId !== 'wdos' || cell.metadata.id !== job.id
          || !document.getCells().includes(cell) || generation !== state.generation;
        if (stale) append('\n[Stale result: source changed or session restarted; prior effects were not rolled back.]');
        await flush();
        execution.end(result.success && !stale, Date.now()); job.ended = true;
      } catch (error) {
        if (!document.isClosed && document.getCells().includes(cell)) {
          text += '\n' + error.message; dirty = true;
          try { await flush(); } catch (paintError) { log(paintError.message); }
        }
        execution.end(false, Date.now()); job.ended = true;
        if (generation === state.generation) stop(document, error.message);
      } finally {
        clearTimeout(timer); job.listener.dispose(); job.done(); state.active = null;
        if (state.onEvent === onEvent) state.onEvent = null;
        changed.fire();
      }
    }
    if (state.stopped) stop(document);
  }
  controller.executeHandler = async (cells, document) => {
    if (!trusted()) return;
    const state = stateFor(document);
    if (state.stopped) { vscode.window.showWarningMessage('Notebook stopped; use wdos: Restart Lisp Notebook. No cells were replayed.'); return; }
    // Validate the complete document before executing any requested source.
    const model = snapshot(document); encodeNotebook(model);
    const ordered = document.getCells().filter(cell => cells.includes(cell) && cell.kind === vscode.NotebookCellKind.Code);
    if (ordered.some(cell => state.active?.cell === cell || state.queue.some(job => job.cell === cell)))
      throw new Error('A selected notebook cell is already queued or running.');
    if (state.queue.length + ordered.length > LIMITS.cells) throw new Error('Notebook execution queue exceeds 512 cells.');
    const waits = ordered.map(cell => new Promise(done => {
      const execution = controller.createNotebookCellExecution(cell);
      const job = { cell, source: cell.document.getText(), id: model.cells[cell.index].id,
        generation: state.generation, execution, done, ended: false, cancelled: false };
      job.listener = execution.token.onCancellationRequested(() => {
        job.cancelled = true;
        if (state.active === job) stop(document, 'Notebook cancelled; VM state discarded. Restart explicitly.');
        else {
          const index = state.queue.indexOf(job);
          if (index >= 0) state.queue.splice(index, 1);
          job.listener.dispose(); execution.end(undefined); job.ended = true; done();
        }
      });
      state.queue.push(job);
    }));
    void drain(document, state).catch(error => { log(error.message); stop(document, error.message); });
    await Promise.all(waits);
  };
  function selected(document) { return document?.notebookType === type ? document : vscode.window.activeNotebookEditor?.notebook; }
  function ensureIds(document) {
    if (document.notebookType !== type) return;
    const model = snapshot(document), edit = new vscode.WorkspaceEdit();
    const edits = document.getCells().flatMap((cell, index) => cell.metadata.id === model.cells[index].id ? []
      : [vscode.NotebookEdit.updateCellMetadata(index, { ...cell.metadata, id: model.cells[index].id })]);
    if (edits.length) { edit.set(document.uri, edits); void vscode.workspace.applyEdit(edit); }
  }
  context.subscriptions.push(controller, changed,
    vscode.languages.registerHoverProvider({ language: 'wdos', scheme: 'vscode-notebook-cell' }, {
      provideHover(document, position) {
        if (!vscode.workspace.notebookDocuments.some(book => book.notebookType === type
          && book.getCells().some(cell => cell.document === document))) return;
        const symbol = symbolAt(document.lineAt(position.line).text, position.character);
        if (symbol?.name !== 'notebook-image!') return;
        return new vscode.Hover(new vscode.MarkdownString('`(notebook-image! source)` — notebook-only explicit PNG snapshot of an image or capturable owned display. Uses wdos `save-image`; does not release the source. Up to eight snapshots / 4 MiB per cell, 262144 pixels each. No automatic rendering or saved outputs.'));
      },
    }),
    vscode.languages.registerCompletionItemProvider({ language: 'wdos', scheme: 'vscode-notebook-cell' }, {
      provideCompletionItems(document) {
        if (!vscode.workspace.notebookDocuments.some(book => book.notebookType === type
          && book.getCells().some(cell => cell.document === document))) return [];
        const item = new vscode.CompletionItem('notebook-image!', vscode.CompletionItemKind.Function);
        item.detail = '(notebook-image! source) — explicit wdos PNG snapshot (notebook only)';
        return [item];
      },
    }),
    vscode.workspace.registerNotebookSerializer(type, serializer, { transientOutputs: true,
      transientCellMetadata: { stale: true }, transientDocumentMetadata: {} }),
    vscode.notebooks.registerNotebookCellStatusBarItemProvider(type, {
      onDidChangeCellStatusBarItems: changed.event,
      provideCellStatusBarItems(cell) {
        const record = records.get(cell), state = states.get(cell.notebook);
        if (!record) return [];
        const stale = Boolean(state?.stopped) || cell.document.languageId !== 'wdos' || record.id !== cell.metadata.id
          || record.hash !== digest(cell.document.getText()) || record.generation !== (state?.generation || 1);
        return [{ text: stale ? '$(warning) Stale result' : `Execution ${record.order}`,
          alignment: vscode.NotebookCellStatusBarAlignment.Right,
          tooltip: stale ? 'Source or VM generation changed. Editing is not rollback; re-run explicitly.'
            : 'Result of explicitly executed source; notebook order is not execution history.' }];
      },
    }),
    vscode.workspace.onDidChangeNotebookDocument(event => {
      if (event.notebook.notebookType !== type) return;
      // Persist missing/duplicated IDs independently of execution (including new cells).
      ensureIds(event.notebook);
      for (const cell of records.keys()) if (cell.notebook === event.notebook && !event.notebook.getCells().includes(cell)) records.delete(cell);
      for (const cell of retainedImages.keys()) if (cell.notebook === event.notebook && (!event.notebook.getCells().includes(cell)
        || states.get(event.notebook)?.active?.cell !== cell && !cell.outputs.some(output => output.items.some(item => item.mime === 'image/png')))) retainedImages.delete(cell);
      changed.fire();
    }),
    vscode.workspace.onDidOpenNotebookDocument(ensureIds),
    vscode.workspace.onDidCloseNotebookDocument(document => {
      stop(document, 'Notebook closed.'); states.delete(document);
      for (const cell of records.keys()) if (cell.notebook === document) records.delete(cell);
      for (const cell of retainedImages.keys()) if (cell.notebook === document) retainedImages.delete(cell);
    }),
    vscode.commands.registerCommand('wdos.restartNotebook', document => {
      document = selected(document); if (!document || document.notebookType !== type) return;
      stop(document, 'Notebook restarted; VM state discarded.');
      const state = stateFor(document); state.generation++; state.stopped = false; state.order = 0; state.fingerprint = undefined;
      changed.fire(); return status(document);
    }),
    vscode.commands.registerCommand('wdos.notebookStatus', document => {
      document = selected(document); return document?.notebookType === type ? status(document) : { state: 'no-notebook' };
    }),
    vscode.commands.registerCommand('wdos.stopNotebook', document => {
      document = selected(document); if (document?.notebookType !== type) return;
      stop(document, 'Notebook stopped by user; VM state discarded. Restart explicitly.');
      return status(document);
    }),
    vscode.commands.registerCommand('wdos.newNotebook', async () => {
      const narrative = new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '# Lisp notebook\n\nRun cells explicitly; restart discards definitions without replay.', 'markdown');
      const code = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '(+ 1 2)', 'wdos');
      narrative.metadata = { id: newCellId() }; code.metadata = { id: newCellId() };
      const document = await vscode.workspace.openNotebookDocument(type, new vscode.NotebookData([narrative, code]));
      await vscode.window.showNotebookDocument(document);
    }),
    { dispose() { for (const document of states.keys()) stop(document, 'Extension disposed.'); states.clear(); records.clear(); retainedImages.clear(); } });
  return { serializer, controller, status };
}
module.exports = { registerNotebooks, NotebookBridge };
