/**
 * The compiled REPL as a kernel image whose machine runs in a worker: TODO.md,
 * E7, "The machine in a worker". This is the page's half; `repl-worker.js` is
 * the worker's, and says what the two send each other.
 *
 * The page keeps what only it can reach: the console and the machine's files,
 * through the host's numbered calls. The worker blocks while the page makes a
 * call. When the
 * machine answers a file call late (`-1`), the page makes the same call again
 * each tick, which joins the request in flight, until the answer comes. Only
 * then is the worker woken. So reading a file from the browser's store simply
 * takes longer, and no line has to be run again.
 *
 * It needs `SharedArrayBuffer`, which a browser page gets when it is
 * cross-origin isolated (`public/sw.js`, and the desktop app's own headers).
 * The desktop window on Linux is the one exception, and only there: WebKitGTK
 * does not honour those headers on `tauri://localhost`, so the app turns the
 * buffer on itself (`src-tauri/src/main.rs`). `canRunInWorker` says whether the
 * page has it, and stays strict for every page that is not the window.
 *
 * `interrupt` is Host+C on the page: while a line runs, it sets a flag the worker's
 * compiled code polls (`interrupted`, 24), and the line enters the top level
 * where it stands.
 */

import { bannerLine } from '../config.js';
import { ARENA_BASE, ARENA_SIZE } from '../cog/system.js';
import { CARET_ORIGIN, READ_LINE, SYSCALL } from '../os/abi.js';
import { IMAGE_FILES_ROOM } from '../os/image-files.js';
import { STATUS } from '../fs/status.js';
import { CONSOLE_CONTROL } from '../fs/control.js';
import { CONSOLE_BATCH_BYTES } from '../fs/console-batch.js';
import { CONSOLE_KEY_WORDS } from '../input/console.js';
import { symbolSnapshot } from '../input/editor-tokens.js';
import { presentationSnapshot } from '../input/presentation.js';

/** Where `read_line` writes a typed line, in the machine's memory. */
const LINE_AT = 0x1000;

/** The longest line `read_line` hands over. */
const LINE_CAPACITY = 0x1000;

/** Where output is staged for `write_cells`, in the machine's memory. */
const OUT_AT = 0x3000;

/** How many cells one `write_cells` call prints. */
const OUT_CAPACITY = 0x1000;

/** Room for a path, NUL included, at the start of the file arena. */
const PATH_ROOM = 256;

/** Where file bytes are staged, in the machine's memory, and how many fit. */
const DATA_AT = ARENA_BASE + PATH_ROOM;
const DATA_ROOM = ARENA_SIZE - PATH_ROOM;

/** A call the machine has not answered yet. */
const PENDING = Symbol('pending');

/**
 * The worker, as the kernel uses it: the page's `Worker`, or a test's stand-in.
 *
 * @typedef {object} WorkerPort
 * @property {(message: unknown) => void} post send it a message
 * @property {(handler: (message: any) => void) => void} listen take what it sends
 * @property {() => void} terminate stop it
 */

/**
 * Options for the kernel.
 *
 * @typedef {object} ReplWorkerKernelOptions
 * @property {Uint8Array<ArrayBuffer>} runtime the runtime's module
 * @property {Uint8Array<ArrayBuffer>} compiler lib/compiler/ as a line of the runtime's own code
 * @property {string | null} [init] a file to load at boot, when it is there:
 *   `/etc/init.lisp` unless a caller says otherwise; null loads nothing
 * @property {() => WorkerPort} [spawn] how to start the worker; the page's
 *   module worker by default
 * @property {boolean} [interactive] whether a person types the lines, so an
 *   error opens the break loop: true by default, false for typed transcripts,
 *   which then print what a piped session does
 * @property {string} [homeSource] cached mounted source, neutral "home" by default
 * @property {import('../config.js').AppConfig} [config] the app's name and version,
 *   which the boot header prints
 * @property {(state: 'prompt' | 'continuation' | 'application-input' | 'debugger-input' | 'complete' | 'failed') => void} [onReplState] host-only lifecycle notifications
 * @property {(symbols: readonly string[]) => void} [onPromptSymbols] copied trusted prompt metadata, never application input
 * @property {(snapshot: unknown) => void} [onDebuggerSnapshot] bounded protected runtime metadata, never session evaluation
 * @property {Uint8Array} [script] fresh batch-entry data; no banner or REPL
 * @property {(message: string) => void} [onFault] batch host diagnostic sink
 * @property {(status:number)=>void} [onExit] explicit exit only, after Host cleanup; never reboot/fault
 * @property {{buffer:(size:number)=>ArrayBufferLike,
 * wake:(state:{answer:number,identity:number,data:Uint8Array})=>void,
 * sync:(state:{keys:Int32Array,clock:BigInt64Array})=>void,
 * interrupt:()=>void}} [transport] host-owned relay for an external compiled worker;
 * ordinary browser/Node workers retain the existing shared-buffer path
 */

/**
 * Whether this page can run the machine in a worker.
 *
 * A browser page is strict: it must be cross-origin isolated, and its engine
 * must then have a `SharedArrayBuffer`, which is the memory the worker blocks
 * on (`Atomics.wait`). Both are required, because an engine can isolate a page
 * and still hand it no buffer (WebKitGTK 2.52 does exactly that), and a page
 * that fails either says so rather than booting.
 *
 * The desktop window is relaxed, and only it: on Linux WebKitGTK ignores the
 * COOP and COEP headers on `tauri://localhost`, so the window's page is never
 * cross-origin isolated, and `src-tauri/src/main.rs` turns the buffer on with
 * JavaScriptCore's `JSC_useSharedArrayBuffer` instead. There the engine's own
 * answer decides: the buffer either constructs or it does not, and a worker
 * then takes it and blocks on it as it does in a browser.
 *
 * @param {{ desktop?: boolean }} [options] `desktop` says this is the Tauri
 *   window, the one shell that runs the page without isolation
 * @returns {boolean} whether it has workers and a shared buffer to hand one
 */
export function canRunInWorker({ desktop = false } = {}) {
  if (typeof Worker !== 'function' || typeof SharedArrayBuffer !== 'function') return false;
  if (globalThis.crossOriginIsolated === true) return true;
  if (!desktop) return false;
  try {
    return new SharedArrayBuffer(4).byteLength === 4;
  } catch {
    return false;
  }
}

/**
 * The page's module worker running `repl-worker.js`.
 *
 * @returns {WorkerPort} it
 */
function spawnPageWorker() {
  const worker = new Worker(new URL('./repl-worker.js', import.meta.url), { type: 'module' });
  return {
    post: (message) => worker.postMessage(message),
    listen: (handler) => {
      worker.onmessage = (event) => handler(event.data);
      worker.onerror = (event) => {
        event.preventDefault();
        handler({ type: 'fault', message: event.message || 'the worker failed to start' });
      };
    },
    terminate: () => worker.terminate(),
  };
}

/**
 * Print text at the console's caret, a cell per character.
 *
 * @param {import('../os/host.js').Host} host the machine's syscall surface
 * @param {string} text the text
 * @returns {void}
 */
function print(host, text) {
  const codes = Array.from(text, (c) => /** @type {number} */ (c.codePointAt(0)));
  for (let at = 0; at < codes.length; at += OUT_CAPACITY) {
    const chunk = codes.slice(at, at + OUT_CAPACITY);
    chunk.forEach((code, i) => host.memory.writeU8(OUT_AT + i, code > 0xff ? 0x3f : code));
    host.syscall(SYSCALL.write_cells, OUT_AT, chunk.length);
  }
}

/**
 * The compiled REPL, its machine in a worker, as a kernel image.
 *
 * @param {ReplWorkerKernelOptions} options its runtime and its compiler
 * @returns {import('../os/index.js').KernelImage} the kernel
 */
export function createReplWorkerKernel(options) {
  if (options.config === undefined) {
    throw new Error("createReplWorkerKernel needs options.config: the app's name and version");
  }
  const header = bannerLine(options.config);
  // 0: an answer is ready; 1: the answer; 2: an interrupt was requested.
  const buffer = options.transport?.buffer ?? (size => new SharedArrayBuffer(size));
  const control = new Int32Array(buffer(16));
  const data = new Uint8Array(buffer(Math.max(LINE_CAPACITY, DATA_ROOM)));
  const keys = new Int32Array(buffer(CONSOLE_KEY_WORDS * 4));
  const clock = new BigInt64Array(buffer(8));
  const synchronize = () => options.transport?.sync({ keys, clock });
  const wake = () => {
    if (options.transport) {
      options.transport.wake({ answer: control[1] ?? 0, identity: control[3] ?? 0, data: data.slice() });
      Atomics.store(control, 0, 0);
    } else Atomics.notify(control, 0);
  };
  let releaseKeys = () => {};
  const output = new TextDecoder();
  let consoleFailure = 0;
  let graphicsFailure = 0;
  /** @type {WorkerPort | null} */
  let worker = null;
  /** @type {import('../os/host.js').Host | null} */
  let machine = null;
  /** @type {{ number: number, args: number[], payload?: Uint8Array } | null} */
  let waiting = null;
  /** @type {readonly string[]} transient VM snapshot; never an image payload */
  let promptNames = [];
  /** @type {unknown} acquisition-only Lisp presentation metadata */
  let promptPresentation;
  // An image's files, which cross the staging room a piece at a time: the
  // section being handed to the worker, or gathered from it, and the tree's
  // answer to one being put back.
  /** @type {Uint8Array | null} */
  let section = null;
  /** @type {Promise<void> | null} */
  let gathering = null;
  /** @type {Uint8Array | null} */
  let applying = null;
  /** @type {{ status: number | null } | null} */
  let applied = null;

  let homeInitPending = false;
  let homeSource = options.homeSource ?? 'home';
  /** One immutable UTF-8 delivery snapshot; later mount requests cannot replace its pieces. */
  let homeSourceBytes = new Uint8Array(0);
  const stageHomeSource = () => {
    homeSourceBytes = new TextEncoder().encode(homeSource);
    new DataView(data.buffer, data.byteOffset, data.byteLength).setUint32(0, homeSourceBytes.length, true);
    data.set(homeSourceBytes.subarray(0, DATA_ROOM - 4), 4);
    return -1048576;
  };

  /**
   * Make a call the worker asked for, once.
   *
   * @param {import('../os/host.js').Host} host the machine
   * @param {{ number: number, args: number[], payload?: Uint8Array }} request the call
   * @returns {number | typeof PENDING} the answer, or PENDING when there is none yet
   */
  const attempt = (host, request) => {
    const { number, args, payload } = request;
    /** @param {number} answer @returns {number | typeof PENDING} */
    const unlessPending = (answer) => (answer === -1 ? PENDING : answer);
    /** @param {number} count @returns {number} */
    const deliver = (count) => {
      if (count > 0) data.set(host.memory.readBytes(DATA_AT, count));
      return count;
    };
    switch (number) {
      case SYSCALL.graphics: {
        const length = args[1] ?? 0;
        if (length < 0 || length > 3000 || payload === undefined || payload.length !== length) return STATUS.invalid;
        host.memory.writeBytes(DATA_AT, payload);
        const result = host.syscall(number, args[0] ?? 0, DATA_AT, length);
        if (result === STATUS.pending) return PENDING;
        if (args[0] === 10) {
          const failure = graphicsFailure;
          graphicsFailure = 0;
          if (failure !== 0) return failure;
        }
        return result > length ? STATUS.invalid : deliver(result);
      }
      case SYSCALL.wait_frame:
        return unlessPending(host.syscall(SYSCALL.wait_frame));
      case SYSCALL.display_size: {
        if (args[0] !== 8) return STATUS.invalid;
        const result = host.syscall(SYSCALL.display_size, DATA_AT, 8);
        return result > 8 ? STATUS.invalid : deliver(result);
      }
      case SYSCALL.read_line: {
        // Private metadata reads never arm an editor or consume a typed line.
        if (args[0] === -2) {
          homeInitPending = false;
          return stageHomeSource();
        }
        if (args[0] === -3) {
          const offset = args[1] ?? 0;
          if (offset < 0 || offset > homeSourceBytes.length) return STATUS.invalid;
          const piece = homeSourceBytes.subarray(offset, offset + DATA_ROOM);
          data.set(piece);
          return piece.length;
        }
        if (args[0] === -4) {
          if (!homeInitPending) return 0;
          homeInitPending = false;
          return stageHomeSource();
        }
        if (homeInitPending && args.length === 0 && host.suspendEmptyPrompt()) {
          homeInitPending = false;
          return stageHomeSource(); // private worker protocol, not an ABI syscall
        }
        const trustedPrompt = args.length === 0 || args[0] === -1 || args[1] === 0;
        // Recording/minimal hosts may implement only the syscall surface.
        // They get ordinary line input, never an invented completion owner.
        const count = trustedPrompt && typeof host.readPromptLine === 'function'
          ? host.readPromptLine(LINE_AT, LINE_CAPACITY, CARET_ORIGIN, promptNames, promptPresentation,
            args.length === 0 || args[0] === -1)
          : host.syscall(SYSCALL.read_line, LINE_AT, LINE_CAPACITY, CARET_ORIGIN);
        if (count === READ_LINE.waiting) return PENDING;
        if (count > 0) data.set(host.memory.readBytes(LINE_AT, count));
        return count;
      }
      case SYSCALL.open:
        host.memory.writeBytes(ARENA_BASE, /** @type {Uint8Array} */ (payload));
        return unlessPending(host.syscall(number, ARENA_BASE, args[0] ?? 0));
      case SYSCALL.unlink:
      case SYSCALL.mkdir:
        host.memory.writeBytes(ARENA_BASE, /** @type {Uint8Array} */ (payload));
        return unlessPending(host.syscall(number, ARENA_BASE));
      case SYSCALL.read: {
        const answer = unlessPending(host.syscall(number, args[0] ?? 0, DATA_AT, Math.min(args[1] ?? 0, DATA_ROOM)));
        return answer === PENDING ? answer : deliver(answer);
      }
      case SYSCALL.write_file: {
        if (payload === undefined || payload.length > DATA_ROOM) return STATUS.invalid;
        const piece = payload;
        host.memory.writeBytes(DATA_AT, piece);
        return unlessPending(host.syscall(number, args[0] ?? 0, DATA_AT, piece.length));
      }
      case SYSCALL.control: {
        const length = args[2] ?? 0;
        if (length < 0 || length > DATA_ROOM || payload === undefined || payload.length !== length) return STATUS.invalid;
        host.memory.writeBytes(DATA_AT, payload);
        const result = unlessPending(host.syscall(number, args[0] ?? 0, args[1] ?? 0, DATA_AT, length));
        if (host.fdDeviceIdentity(args[0] ?? -1) === 'terminal' && args[1] === CONSOLE_CONTROL.flush && result !== PENDING) {
          const failure = consoleFailure;
          consoleFailure = 0;
          return failure !== 0 ? failure : result;
        }
        return result === PENDING ? result : result > length ? STATUS.invalid : deliver(result);
      }
      case SYSCALL.scan: {
        const answer = unlessPending(
          host.syscall(number, args[0] ?? 0, args[1] ?? 0, DATA_AT, Math.min(args[2] ?? 0, DATA_ROOM)),
        );
        return answer === PENDING ? answer : deliver(answer);
      }
      case SYSCALL.close:
        return unlessPending(host.syscall(number, args[0] ?? 0));
      case SYSCALL.image_files: {
        // [capacity]: gather the section, answer its length and hand over
        // its first piece; [capacity, offset]: the piece from there.
        if (args.length > 1) {
          const from = args[1] ?? 0;
          const piece = (section ?? new Uint8Array(0)).subarray(from, from + DATA_ROOM);
          data.set(piece);
          if (section !== null && from + piece.length >= section.length) section = null;
          return piece.length;
        }
        if (gathering !== null) return PENDING;
        if (section === null) {
          const path = payload !== undefined && payload.length > 1 ? new TextDecoder().decode(payload.subarray(0, payload.length - 1)) : null;
          const room = Math.min(args[0] ?? 0, IMAGE_FILES_ROOM);
          const gathered = host.imageFiles(path, room);
          if (gathered instanceof Promise) {
            gathering = gathered.then(
              (bytes) => {
                section = bytes;
                gathering = null;
              },
              () => {
                section = new Uint8Array(0);
                gathering = null;
              },
            );
            return PENDING;
          }
          section = gathered;
        }
        const total = section.length;
        data.set(section.subarray(0, DATA_ROOM));
        if (total <= DATA_ROOM) section = null;
        return total;
      }
      case SYSCALL.image_apply: {
        // [length, offset] and a piece: gathered until the last, then put
        // back into the tree, whose answer is the last piece's.
        if (applied !== null) {
          if (applied.status === null) return PENDING;
          const status = applied.status;
          applied = null;
          applying = null;
          return status;
        }
        const total = args[0] ?? 0;
        const from = args[1] ?? 0;
        const piece = payload ?? new Uint8Array(0);
        if (from === 0 || applying === null) applying = new Uint8Array(total);
        applying.set(piece, from);
        if (from + piece.length < total) return 0;
        const state = { status: /** @type {number | null} */ (null) };
        applied = state;
        host.imageApply(applying).then(
          (status) => {
            state.status = status;
          },
          () => {
            state.status = STATUS.invalid;
          },
        );
        return PENDING;
      }
      default:
        return -1;
    }
  };

  /**
   * Try the call the worker waits on, and wake it when it has an answer.
   *
   * @param {import('../os/host.js').Host} host the machine
   * @returns {boolean} whether it was answered
   */
  const settle = (host) => {
    if (waiting === null || host.halted) return false;
    let answer = attempt(host, waiting);
    if (answer === PENDING) {
      // Host+C can arrive after the worker posts a read but before we receive
      // it. A sleeping worker cannot poll the flag until we answer. Leave the
      // flag for its normal interrupt handler, just as for an existing wait.
      if (options.transport || waiting.number !== SYSCALL.control ||
          (waiting.args[1] !== CONSOLE_CONTROL.readEvent && waiting.args[1] !== CONSOLE_CONTROL.readInputEvent) ||
          Atomics.load(control, 2) === 0 || host.fdDeviceIdentity(waiting.args[0] ?? -1) !== 'terminal' ||
          !host.cancelConsoleEventRead()) return false;
      answer = STATUS.busy;
    }
    const identity = waiting.number === SYSCALL.open && answer >= 0 ? host.fdDeviceIdentity(answer) : null;
    Atomics.store(control, 3, identity === 'terminal' ? 1 : identity === 'audio' ? 2 : 0);
    waiting = null;
    Atomics.store(control, 1, answer);
    Atomics.store(control, 0, 1);
    wake();
    return true;
  };

  /**
   * Stop the machine with a status, and the worker with it.
   *
   * @param {import('../os/host.js').Host} host the machine
   * @param {number} status the exit status
   * @returns {void}
   */
  const halt = (host, status) => {
    releaseKeys();
    worker?.terminate();
    worker = null;
    if (!host.halted) host.syscall(SYSCALL.exit, status);
  };

  /**
   * Take a message from the worker.
   *
   * @param {any} message what it sent
   * @returns {void}
   */
  const receive = (message) => {
    const host = machine;
    if (host === null || host.halted) return;
    Atomics.store(clock, 0, host.realTime());
    synchronize();
    if (message.type === 'prompt-symbols') {
      promptNames = symbolSnapshot(message.symbols);
      options.onPromptSymbols?.(promptNames);
    } else if (message.type === 'prompt-presentation') {
      promptPresentation = presentationSnapshot(message.presentation) === null ? undefined : message.presentation;
    } else if (message.type === 'debugger-snapshot') {
      options.onDebuggerSnapshot?.(message.snapshot);
    } else if (message.type === 'repl-state') {
      if (['prompt', 'complete', 'failed'].includes(message.state)) {
        host.cancelBitmapFiles();
        host.finishClipboard();
        // A native trap may skip Lisp unwind. Retain committed F4/F5/F6
        // resources, but never strand an unfinished private map transaction.
        host._graphics.tiles.transaction = null;
      }
      if (['prompt', 'continuation', 'application-input', 'debugger-input', 'complete', 'failed'].includes(message.state))
        options.onReplState?.(message.state);
    } else if (message.type === 'graphics-batch' || message.type === 'graphics-text-batch') {
      /** @type {number} */
      let status = STATUS.invalid;
      try {
        if (message.bytes instanceof Uint8Array && message.bytes.length <= 3000) {
          host.memory.writeBytes(DATA_AT, message.bytes);
          status = host.syscall(SYSCALL.graphics, message.type === 'graphics-batch' ? 9 : 14, DATA_AT, message.bytes.length);
        }
      } catch { status = STATUS.invalid; }
      if (status !== 0 && graphicsFailure === 0) graphicsFailure = status;
    } else if (message.type === 'console-batch') {
      /** @type {number} */
      let status = STATUS.invalid;
      try {
        if (host.fdDeviceIdentity(message.fd) === 'terminal' && message.bytes instanceof Uint8Array && message.bytes.length <= CONSOLE_BATCH_BYTES) {
          host.memory.writeBytes(DATA_AT, message.bytes);
          status = host.syscall(SYSCALL.control, message.fd, CONSOLE_CONTROL.batch, DATA_AT, message.bytes.length);
          if (status === 0) status = host.syscall(SYSCALL.control, message.fd, CONSOLE_CONTROL.flush, DATA_AT, 0);
        }
      } catch { status = STATUS.invalid; }
      if (status !== 0 && consoleFailure === 0) consoleFailure = status === STATUS.pending ? STATUS.invalid : status;
    } else if (message.type === 'environment') {
      host.syscall(SYSCALL.console_env, message.tabWidth);
    } else if (message.type === 'write') {
      // Streamed, as the runtime flushes where its buffer fills, which can be
      // inside a character's UTF-8 bytes.
      const text = output.decode(message.bytes, { stream: true });
      if (text !== '') print(host, text);
    } else if (message.type === 'call') {
      waiting = message;
      settle(host);
    } else if (message.type === 'reboot') {
      // `(reboot)`: this machine stops for the page to boot a fresh one, and the
      // worker running it goes with it.
      worker?.terminate();
      releaseKeys();
      worker = null;
      host.syscall(SYSCALL.reboot);
    } else if (message.type === 'exit') {
      halt(host, message.status);
      options.onExit?.(message.status);
    } else if (message.type === 'fault') {
      if (options.onFault) options.onFault(message.message);
      else if (typeof host.reportWorkerFault === 'function')
        host.reportWorkerFault('error: ', `the machine stopped: ${message.message}\n`, promptPresentation);
      else print(host, `error: the machine stopped: ${message.message}\n`);
      halt(host, 1);
    }
  };

  return {
    name: 'cog-lisp (compiled, in a worker)',
    requestHomeInit(source) {
      if (source !== undefined) homeSource = source;
      homeInitPending = true;
    },
    boot(host) {
      machine = host;
      Atomics.store(clock, 0, host.realTime());
      synchronize();
      releaseKeys = host.mirrorConsoleKeys(keys);
      host.syscall(SYSCALL.clear);
      // The app's header, from its config: the runtime names no app.
      if (options.script === undefined) print(host, `${header}\n`);
      worker = (options.spawn ?? spawnPageWorker)();
      worker.listen(receive);
      worker.post({
        type: 'start',
        runtime: options.runtime,
        compiler: options.compiler,
        init: options.init === undefined ? '/etc/init.lisp' : options.init,
        homeSource,
        control,
        keys,
        clock,
        data,
        room: DATA_ROOM,
        interactive: options.interactive ?? true,
        script: options.script,
      });
    },
    tick(host) {
      if (host.halted) {
        worker?.terminate();
        worker = null;
        return 0;
      }
      Atomics.store(clock, 0, host.realTime());
      synchronize();
      return settle(host) ? 1 : 0;
    },
    interrupt(host) {
      if (worker === null || host.halted) return false;
      // The prompt's own read is made with no arguments, and at its prompt
      // there is nothing running to interrupt. A program's read says Host+C may
      // leave it, and then the line it was waiting for goes: the editor closes
      // where it stands, as Escape leaves a line.
      const stoppingRead = waiting?.number === SYSCALL.read_line && (waiting.args?.[1] ?? 0) === 1;
      if (waiting?.number === SYSCALL.read_line && !stoppingRead) return false;
      Atomics.store(control, 2, 1);
      if (options.transport) { options.transport.interrupt(); Atomics.store(control, 2, 0); }
      // A read waiting on a file that answers late, such as a `/dev/net` body
      // whose server is still thinking, would hold the worker until it
      // answered, and the flag above is polled only while code runs. So the
      // read is answered now, `busy`, and the runtime, seeing a failed read
      // with the flag set, enters the break loop; its `continue` reads again,
      // and the device still has the body coming. An open waiting on a head
      // is answered the same way: a local model may load for a minute before
      // it answers, and the host still has the open in flight, so the
      // `continue` joins it rather than opening twice.
       if (waiting?.number === SYSCALL.read || waiting?.number === SYSCALL.open || waiting?.number === SYSCALL.graphics ||
           (waiting?.number===SYSCALL.control && host.fdDeviceIdentity(waiting.args[0] ?? -1)==='clipboard')) {
        if (waiting.number === SYSCALL.open && waiting.args[0] === 65537) host.cancelListings();
        if (waiting.number === SYSCALL.read) host.cancelTerminalRead();
        waiting = null;
        Atomics.store(control, 1, STATUS.busy);
        Atomics.store(control, 0, 1);
        wake();
      } else if (waiting?.number === SYSCALL.wait_frame) {
        waiting = null;
        host.cancelFrameWait();
        Atomics.store(control, 1, STATUS.busy);
        Atomics.store(control, 0, 1);
        wake();
      } else if (waiting?.number === SYSCALL.control && host.fdDeviceIdentity(waiting.args[0] ?? -1) === 'terminal' &&
          (waiting.args[1] === CONSOLE_CONTROL.readEvent || waiting.args[1] === CONSOLE_CONTROL.readInputEvent)) {
        waiting = null;
        host.cancelConsoleEventRead();
        Atomics.store(control, 1, STATUS.busy);
        Atomics.store(control, 0, 1);
        wake();
      } else if (stoppingRead) {
        // The waiting read is answered `busy`, which no line ever is: the
        // runtime, seeing a failed read with the flag set, enters the break
        // loop, and its `continue` reads the line again.
        waiting = null;
        host.cancelRead();
        Atomics.store(control, 1, STATUS.busy);
        Atomics.store(control, 0, 1);
        wake();
      }
      return true;
    },
  };
}
