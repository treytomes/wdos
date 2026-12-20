// One isolated compiled VM; JSON results and stdout bytes are separate channels.
import { dirname, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { Runtime, defaultRoot, inside, lispString } from './runtime.mjs';
import format from './notebook-format.js';
import { quotaMemory } from './memory-quota.mjs';
import { IMAGE_LIMITS, inspectNotebookImage, imageMessages } from './notebook-images.mjs';
const { LIMITS, validateNotebook } = format;

export class NotebookSession {
  constructor({ root = defaultRoot, workspace = null, notebook = null, onEvent = () => {} } = {}) {
    this.root = root;
    this.workspace = workspace && resolve(workspace);
    this.notebook = notebook && resolve(notebook);
    if (this.notebook && (!this.workspace || !inside(this.workspace, this.notebook))) throw new Error('Notebook is outside its source root.');
    this.onEvent = onEvent;
    this.order = 0;
    this.stopped = false;
    this.busy = false;
    this.helper = '%wdos-notebook-' + randomUUID();
    this.imageHelper = this.helper + '-images';
    this.mounts = new Set();
  }
  async boot() {
    this.runtime = new Runtime({ root: this.root, workspace: this.workspace, writable: false, interactive: false,
      onEvent: event => {
        if (event.type === 'toolchain') this.onEvent(event);
        if (event.type === 'state' && event.state === 'complete') this.completed = true;
        if (event.type === 'fault') this.stop(event.text);
        // v1 never opens an input UI or leaves a break loop pending.
        if (event.type === 'ready' && !['prompt'].includes(event.kind) && this.busy)
          this.stop('Notebook v1 does not support application input or debugger requests; restart the notebook.');
      } });
    await this.runtime.boot();
    if (this.stopped) throw new Error('Notebook session stopped during startup.');
    const input = this.runtime.text.input;
    this.runtime.text.input = (...args) => {
      // Live terminal-port reads use syscall6 rather than the worker's read_line
      // state message. They are not a completed cell or another prompt.
      if (this.busy && !this.completed) {
        void this.stop('Notebook v1 does not support application input or debugger requests; restart the notebook.');
        return new Promise(() => {});
      }
      return input(...args);
    };
    const { MemoryProvider } = await import(pathToFileURL(resolve(this.root, 'src/fs/providers/memory.js')).href);
    const { STATUS } = await import(pathToFileURL(resolve(this.root, 'src/fs/status.js')).href);
    this.MemoryProvider = MemoryProvider;
    this.STATUS = STATUS;
    // Register the real off-screen models. No page canvas, compositor or second
    // renderer: save-image uses the existing portable source-capture pipeline.
    const load = name => import(pathToFileURL(resolve(this.root, name)).href);
    const [{ PixelDisplay }, { TileDisplay }, { SpriteDisplay }, png] = await Promise.all([
      'src/display/pixel.js', 'src/display/tile.js', 'src/display/sprite.js', 'src/os/png.js'].map(load));
    this.decodePng = png.decodePng;
    this.runtime.manager.registerType(3, options => new PixelDisplay(options));
    this.runtime.manager.registerType(4, options => new TileDisplay(options));
    this.runtime.manager.registerType(5, options => new SpriteDisplay(options));
    const temporary = quotaMemory(MemoryProvider, { bytes: 8 * 1024 * 1024, providers: [] }, STATUS.noSpace, IMAGE_LIMITS.bytes);
    // Source needs a larger bound than stdout/result files (begin adds bytes).
    const originalWrite = temporary.write.bind(temporary);
    const originalOpen = temporary.open.bind(temporary);
    const originalClose = temporary.close.bind(temporary);
    const handles = new Map();
    temporary.open = (path, flags) => {
      const handle = originalOpen(path, flags);
      if (handle >= 0) handles.set(handle, path);
      return handle;
    };
    temporary.close = handle => { handles.delete(handle); return originalClose(handle); };
    temporary.write = (handle, bytes) => {
      const path = handles.get(handle);
      const open = temporary._handles.get(handle);
      const imageRoot = this.active?.images.slice(4) + '/';
      const image = this.active && path?.startsWith(imageRoot) && /^[1-8]\.png$/.test(path.slice(imageRoot.length));
      if (image) {
        if (this.active.imageBytes + bytes.length > IMAGE_LIMITS.total) return STATUS.noSpace;
      }
      if (this.active && ['/stdout', '/stderr', '/value'].some(suffix => path?.endsWith(suffix))) {
        if (this.active.bytes + bytes.length > LIMITS.output) {
          this.stop('Notebook output exceeded 256 KiB; restart the notebook.');
          return STATUS.noSpace;
        }
        this.active.bytes += bytes.length;
      }
      if (!image && open && open.offset + bytes.length > LIMITS.source + 16) return STATUS.noSpace;
      const count = originalWrite(handle, bytes);
      if (count > 0 && image) this.active.imageBytes += count;
      if (count > 0 && this.active && (path === this.active.stdout.slice(4) || path === this.active.stderr.slice(4))) {
        const kind = path === this.active.stdout.slice(4) ? 'stdout' : 'stderr';
        const text = this.active[kind + 'Decoder'].write(Buffer.from(bytes.subarray(0, count)));
        if (text) this.onEvent({ type: 'output', kind, text, order: this.order });
      }
      return count;
    };
    this.runtime.vfs.remount('/tmp', temporary);
    // Explicit notebook-only presentation API. Its closure contains no source
    // handles, and becomes inactive again on every normal/caught unwind.
    await this.runtime.evaluate(`(define ${this.imageHelper}
      (let ((directory #f) (count 0) (save save-image) (width image-width) (height image-height)
            (bitmap? image?) (owned? owned-display?))
        (vector
          (lambda (source)
            (if (not directory) (error "notebook-image!: only available during cell execution"))
            (if (not (or (bitmap? source) (owned? source))) (error "notebook-image!: expected an image or owned display"))
            (if (>= count ${IMAGE_LIMITS.count}) (error "notebook-image!: at most eight snapshots per cell"))
            (let ((w (width source)) (h (height source)))
              (if (or (< w 1) (< h 1) (> w ${IMAGE_LIMITS.axis}) (> h ${IMAGE_LIMITS.axis}) (> (* w h) ${IMAGE_LIMITS.pixels}))
                (error "notebook-image!: exceeds 2048/axis or 262144 pixels"))
              (save source (string-append directory "/" (number->string (+ count 1)) ".png"))
              (set! count (+ count 1)))
            (if #f #f))
          (lambda (path) (set! directory path) (if path (set! count 0)))
          (lambda () count))))
      (define notebook-image! (vector-ref ${this.imageHelper} 0))`);
    // Capture ordinary runtime procedures before cells can redefine public names.
    // This is not a hostile-code sandbox: cells still have ordinary Lisp authority.
    await this.runtime.evaluate(`(define ${this.helper}
      (let ((evaluate (lambda (form) (eval form))) (reader read) (writer write) (json json-write)
            (object alist->hash-table) (report condition-report) (same? eq?)
            (unspecified (if #f #f)) (with-in call-with-input-file) (with-out call-with-output-file)
            (redirect with-output-to-file) (image-context (vector-ref ${this.imageHelper} 1))
            (image-count (vector-ref ${this.imageHelper} 2)))
        (lambda (source stdout stderr value status images)
          (dynamic-wind
            (lambda () (image-context images))
            (lambda () (redirect stdout (lambda ()
                (guard (e (#t (with-out status (lambda (p)
                  (json (object (list (cons "success" #f) (cons "error" (report e)) (cons "images" (image-count)))) p)))))
                  (let ((answer (evaluate (with-in source reader))))
                    (if (not (same? answer unspecified)) (with-out value (lambda (p) (writer answer p))))
                    (with-out status (lambda (p) (json (object (list (cons "success" #t) (cons "images" (image-count)))) p))))))))
            (lambda () (image-context #f))))))`);
    // Missing/invalid helper installation must fail before accepting any cell.
    await this.runtime.evaluate(`(call-with-output-file "/tmp/helper-ready" (lambda (p) (json-write (procedure? ${this.helper}) p)))`);
    if (JSON.parse(await this.runtime.readVirtual('/tmp/helper-ready')) !== true) {
      await this.stop('Notebook runtime helper could not be installed.'); throw new Error(this.reason);
    }
    await this.runtime.vfs.remove('/tmp/helper-ready');
    return this;
  }
  async execute(cell) {
    validateNotebook({ format: 1, cells: [cell] });
    if (cell.kind !== 'code') throw new Error('Only Lisp code cells execute.');
    if (this.stopped || !this.runtime) throw new Error('Notebook session stopped; explicitly restart.');
    if (this.busy) throw new Error('Notebook already has a running cell.');
    if (this.order >= LIMITS.executions) { await this.stop('Notebook reached 256 executions; restart.'); throw new Error(this.reason); }
    this.busy = true;
    this.completed = false;
    const order = ++this.order;
    const base = '/tmp/notebook-' + order;
    const paths = { source: base + '/source.lisp', stdout: base + '/stdout', stderr: base + '/stderr',
      value: base + '/value', status: base + '/status', images: base + '/images' };
    this.active = { ...paths, bytes: 0, imageBytes: 0, stdoutDecoder: new StringDecoder('utf8'), stderrDecoder: new StringDecoder('utf8') };
    let timer;
    try {
      timer = setTimeout(() => this.stop('Notebook cell timed out after 30 seconds; restart.'), LIMITS.timeout);
      await this.runtime.vfs.mkdir(base);
      await this.runtime.vfs.mkdir(paths.images);
      await this.runtime.writeVirtual(paths.source, `(begin\n${cell.source}\n)`);
      const folder = this.notebook ? relative(this.workspace, dirname(this.notebook)).split(sep).join('/') : '';
      const entry = '/home/' + (folder ? folder + '/' : '') + '.wdos-notebook-' + this.helper.slice(15) + '-' + cell.id + '.lisp';
      const provider = new this.MemoryProvider();
      const fd = provider.open('/cell.lisp', 2 | 4 | 8);
      const wrapper = `(${this.helper} ${Object.values(paths).map(lispString).join(' ')})`;
      provider.write(fd, new TextEncoder().encode(wrapper)); provider.close(fd);
      // A single-file mount preserves the notebook's directory for nested imports,
      // without writing a synthetic file into the read-only native source tree.
      const single = {};
      single.open = (path, flags) => flags & 2 ? this.STATUS.readOnly : provider.open(path === '/' ? '/cell.lisp' : '/missing', 1);
      single.remove = single.mkdir = () => this.STATUS.readOnly;
      for (const method of ['read', 'seek', 'close', 'scan']) single[method] = (...args) => provider[method](...args);
      single.write = () => this.STATUS.readOnly;
      if (this.mounts.has(entry)) this.runtime.vfs.remount(entry, single);
      else { this.runtime.vfs.mount(entry, single); this.mounts.add(entry); }
      const result = await this.runtime.submit(`(begin (load ${lispString(entry)}) (if #f #f))`, 0);
      if (this.stopped) throw new Error(this.reason);
      if (result.halted || result.suspended) { await this.stop('Notebook halted or suspended; restart.'); throw new Error(this.reason); }
      const status = JSON.parse(await this.runtime.readVirtual(paths.status));
      if (typeof status.success !== 'boolean' || (status.error !== undefined && typeof status.error !== 'string')
        || !Number.isInteger(status.images) || status.images < 0 || status.images > IMAGE_LIMITS.count)
        throw new Error('Invalid notebook result receipt.');
      const images = [];
      for (let ordinal = 1; ordinal <= status.images; ordinal++) {
        const bytes = await this.readImageBytes(paths.images + '/' + ordinal + '.png');
        const info = inspectNotebookImage(bytes);
        if (images.reduce((sum, image) => sum + image.bytes, 0) + info.bytes > IMAGE_LIMITS.total)
          throw new Error('Notebook images exceed 4 MiB per cell.');
        // Reuse the core decoder too: CRC/header-only inspection is not proof of
        // a valid bounded DEFLATE stream. Never hand invalid PNGs to VS Code.
        await this.decodePng(bytes);
        if (this.stopped) throw new Error(this.reason);
        images.push({ ordinal, ...info });
        for (const event of imageMessages(bytes, ordinal)) {
          if (this.stopped) throw new Error(this.reason);
          await this.onEvent(event);
        }
      }
      let value = '';
      if (status.success) {
        const fd = await this.runtime.vfs.open(paths.value, 1);
        if (fd >= 0) { await this.runtime.vfs.close(fd); value = await this.runtime.readVirtual(paths.value); }
      }
      return { ...status, images, value, order, cellId: cell.id, sourceHash: createHash('sha256').update(cell.source).digest('hex'),
        sourcePath: entry, fingerprint: this.runtime.toolchain.fingerprint };
    } catch (error) {
      if (!this.stopped) await this.stop('Notebook execution failed: ' + error.message + '; restart.');
      throw new Error(this.reason || error.message);
    } finally {
      clearTimeout(timer);
      for (const kind of ['stdout', 'stderr']) {
        const text = this.active?.[kind + 'Decoder'].end();
        if (text) this.onEvent({ type: 'output', kind, text, order });
      }
      this.active = null;
      this.busy = false;
      if (!this.runtime.closed) {
        for (let ordinal = 1; ordinal <= IMAGE_LIMITS.count; ordinal++) await this.runtime.vfs.remove(paths.images + '/' + ordinal + '.png');
        for (const path of Object.values(paths)) await this.runtime.vfs.remove(path);
        await this.runtime.vfs.remove(base);
      }
    }
  }
  async readImageBytes(path) {
    const fd = await this.runtime.vfs.open(path, 1);
    if (fd < 0) throw new Error('Missing notebook PNG receipt.');
    const parts = []; let size = 0;
    try {
      for (;;) {
        const buffer = new Uint8Array(8192), count = await this.runtime.vfs.read(fd, buffer);
        if (count < 0) throw new Error('Notebook PNG read failed.');
        if (!count) break;
        size += count;
        if (size > IMAGE_LIMITS.bytes) throw new Error('Notebook PNG exceeds 2 MiB.');
        parts.push(buffer.slice(0, count));
      }
      return Buffer.concat(parts, size);
    } finally { await this.runtime.vfs.close(fd); }
  }
  async stop(reason = 'Notebook session closed.') {
    if (this.stopped) return;
    this.stopped = true;
    this.reason = reason;
    this.onEvent({ type: 'stopped', reason });
    await this.runtime?.close();
    // Reuse the Host's teardown, including provisional/late PNG cancellation.
    // Worker termination is not Lisp unwind cleanup and must not retain media.
    this.runtime?.machine?.host.closeFiles();
  }
}
