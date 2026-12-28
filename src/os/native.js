/**
 * Optional Tauri native host bridge.
 *
 * When running inside the Tauri desktop shell (with `withGlobalTauri: true`),
 * `globalThis.__TAURI__.core.invoke` provides async IPC into Rust commands.
 * In a browser or PWA, `isTauri()` is false and callers fall back to web APIs.
 */

/**
 * @typedef {object} HostInfo
 * @property {string} runtime `'tauri'` or `'browser'`
 * @property {string} os host operating system name
 * @property {string} arch host CPU architecture
 * @property {string} version host shell version
 */

/**
 * @typedef {object} FsEntry
 * @property {string} name entry name
 * @property {'file' | 'dir' | 'other'} kind entry kind
 * @property {number} size size in bytes
 */

/**
 * @typedef {object} FsStat
 * @property {string} name entry name
 * @property {'file' | 'dir' | 'other'} kind entry kind
 * @property {number} size size in bytes
 * @property {boolean} readonly whether the entry is read-only
 * @property {number | null} modified_ms modification time in ms since Unix epoch
 */

/**
 * @typedef {object} HttpRequestOptions
 * @property {string} url target URL
 * @property {string} [method] HTTP method (defaults to `'GET'`)
 * @property {Record<string, string> | [string, string][]} [headers] request headers: a map, or a list of pairs, which keeps their order and a name given twice
 * @property {string | Uint8Array} [body] request body, as text or bytes
 * @property {number} [timeout_ms] request timeout in milliseconds; the desktop's `http_request` gives up on it, and a plain `fetch` gets it as an abort signal; for `httpStream`, how long the head may take
 * @property {number} [idle_ms] for `httpStream`: how long the body may go quiet before the desktop gives the request up (five minutes unless said)
 * @property {'follow' | 'error'} [redirect] opt-in native redirect refusal; default retains following
 */

/**
 * @typedef {object} HttpResponse
 * @property {number} status HTTP status code
 * @property {boolean} ok true when status is 2xx
 * @property {Record<string, string>} headers lowercased response headers
 * @property {string} body response body as text
 */

/**
 * What the desktop rejects a request with: a message for a person, and whether
 * the wait is what ended the request.
 *
 * @typedef {object} HttpFailure
 * @property {boolean} [timed_out] true when the request ran out of time
 * @property {string} [message] what went wrong
 */

/**
 * A failure a caller can branch on without reading it.
 *
 * @typedef {Error & { timedOut: boolean }} HttpFailureError
 */

/**
 * One value of a row or a parameter, as `/dev/sql`'s bridge carries it
 * (src-tauri/src/sql.rs): tagged with its type, an integer and a real as their
 * digits, so a 64-bit integer arrives exact. A real may be `inf` or `-inf`.
 *
 * @typedef {'null' | { int: string } | { real: string } | { text: string } | { blob: number[] }} SqlValue
 */

/**
 * A statement's rows, a batch of them, as the bridge answers.
 *
 * @typedef {object} SqlBatch
 * @property {string[]} columns the statement's column names (from `sqlRun` only)
 * @property {SqlValue[][]} rows the rows, each its values in column order
 * @property {boolean} done whether the statement is over, no rows left
 * @property {number} changes the rows the statement and its triggers changed
 * @property {number} rowid the connection's last inserted row id
 */

/**
 * A failure of the database bridge, by its kind: `failed` for the statement's
 * own reason, `busy` for a lock held past the timeout, `interrupted` when the
 * connection closed under it, `gone` for a connection that is not open. The
 * message is SQLite's words, for `status`.
 *
 * @typedef {Error & { kind: string }} SqlFailureError
 */

/**
 * `/dev/sql`'s transport: SQLite in the desktop app (docs/fs.md).
 *
 * @typedef {object} SqlTransport
 * @property {(name: string) => Promise<number>} open open a named database as a new connection
 * @property {(id: number, sql: string, params: SqlValue[], busyMs: number, rows: number) => Promise<SqlBatch>} run run one statement, and its first rows
 * @property {(id: number, rows: number) => Promise<SqlBatch>} next the running statement's next rows
 * @property {(id: number) => Promise<void>} end end the running statement
 * @property {(id: number) => Promise<void>} close close the connection
 */

/**
 * A failure of the program bridge, by its kind (src-tauri/src/proc.rs):
 * `name` for a name no program can have, `refused` for one a person did not
 * allow, `missing` for one not on `PATH` or no longer where it was allowed,
 * `script` for a batch file or script only a shell can run, `folder` while
 * `/home` is not a folder on disk, `limit` past sixteen runs, `gone` for a run
 * that is not open, and `failed` for anything else. The message is for
 * `status`.
 *
 * @typedef {Error & { kind: string }} ProcFailureError
 */

/**
 * How a run stands: still running, exited with its code, or killed.
 *
 * @typedef {{ state: 'running' } | { state: 'exit', code: number } | { state: 'killed' }} ProcStatus
 */

/**
 * `/dev/proc`'s transport: native programs in the desktop app (docs/fs.md).
 *
 * @typedef {object} ProcTransport
 * @property {(program: string, args: string[], input: Uint8Array, closeInput: boolean) => Promise<number>} start start an allowed program in `/home`'s folder, give it `input` first and close its input after when asked; its number
 * @property {(id: number, bytes: Uint8Array) => Promise<void>} write write to its standard input, waiting while it does not read
 * @property {(id: number) => Promise<void>} closeInput close its standard input
 * @property {(id: number, stream: 'stdout' | 'stderr', max: number) => Promise<Uint8Array>} read up to `max` bytes of output once there are some; none at the end
 * @property {(id: number) => Promise<ProcStatus>} status how it stands
 * @property {(id: number) => Promise<ProcStatus>} wait how it stands once it has ended, waiting until it has
 * @property {(id: number) => Promise<void>} kill kill it and what it started
 * @property {(id: number) => Promise<void>} close let it go, killing it if it runs
 */

/**
 * Check whether the page is running inside a Tauri webview.
 *
 * @returns {boolean}
 */
export function isTauri() {
  return typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;
}

/** Actual Tauri window fullscreen, not WebKit's document-only fullscreen.
 * @type {import('./view-controls.js').NativeFullscreen} */
export const nativeFullscreen = {
  available:()=>isTauri() && typeof /** @type {any} */(globalThis).__TAURI__?.window?.getCurrentWindow === 'function',
  state:()=>/** @type {any} */(globalThis).__TAURI__.window.getCurrentWindow().isFullscreen(),
  set:value=>/** @type {any} */(globalThis).__TAURI__.window.getCurrentWindow().setFullscreen(value),
  onChange:listener=>/** @type {any} */(globalThis).__TAURI__.window.getCurrentWindow().onResized(listener),
};

/** Close this Tauri window through its normal close-request lifecycle. */
export async function closeWindow() {
  if(!isTauri())throw new Error('Native window close unavailable');
  const window=/** @type {any} */(globalThis).__TAURI__?.window?.getCurrentWindow?.();
  if(typeof window?.close!=='function')throw new Error('Native window close unavailable');
  await window.close();
}
/** Native app permissions, automatic availability, no enable/activation gate.
 * Commands acquire the OS service lazily on explicit access only.
 * @type {import('../fs/clipboard.js').ClipboardBackend} */
export const nativeClipboard = {
  available:true,
  read:()=>invokeNative('clipboard_read_text'),
  write:text=>invokeNative('clipboard_write_text',{text}),
};

/**
 * Invoke a Tauri backend command by name.
 *
 * @template T
 * @param {string} command Tauri command name
 * @param {Record<string, unknown>} [args] command arguments
 * @returns {Promise<T>}
 */
export async function invokeNative(command, args = {}) {
  const invoke = /** @type {any} */ (globalThis).__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') {
    throw new Error(`Tauri native bridge unavailable for command: ${command}`);
  }
  return invoke(command, args);
}

/**
 * Probe host runtime metadata, returning browser defaults outside Tauri.
 *
 * @returns {Promise<HostInfo>}
 */
export async function getHostInfo() {
  if (isTauri()) {
    return invokeNative('host_info');
  }
  return {
    runtime: 'browser',
    os: typeof navigator !== 'undefined' ? navigator.platform || 'web' : 'node',
    arch: 'wasm32',
    version: '0.1.2',
  };
}

/**
 * Return the active host filesystem root path.
 *
 * @returns {Promise<string>}
 */
export function fsGetRoot() {
  return invokeNative('fs_get_root');
}

/**
 * Change the active host filesystem root directory.
 *
 * @param {string} path directory path on the host
 * @returns {Promise<string>} resolved canonical root path
 */
export function fsSetRoot(path) {
  return invokeNative('fs_set_root', { path });
}

/**
 * Stat a file or directory relative to the scoped host root.
 *
 * @param {string} path path relative to the scoped root
 * @returns {Promise<FsStat>}
 */
export function fsStat(path) {
  return invokeNative('fs_stat', { path });
}

/**
 * List entries in a directory relative to the scoped host root.
 *
 * @param {string} [path] directory path relative to the scoped root
 * @returns {Promise<FsEntry[]>}
 */
export function fsList(path = '') {
  return invokeNative('fs_list', { path });
}

/**
 * Read a UTF-8 text file relative to the scoped host root.
 *
 * @param {string} path file path relative to the scoped root
 * @returns {Promise<string>}
 */
export function fsReadText(path) {
  return invokeNative('fs_read_text', { path });
}

/**
 * Write a UTF-8 text file relative to the scoped host root.
 *
 * @param {string} path file path relative to the scoped root
 * @param {string} contents text contents to write
 * @returns {Promise<void>}
 */
export function fsWriteText(path, contents) {
  return invokeNative('fs_write_text', { path, contents });
}

/**
 * Read a binary file relative to the scoped host root.
 *
 * @param {string} path file path relative to the scoped root
 * @returns {Promise<Uint8Array>}
 */
export async function fsReadBytes(path) {
  const bytes = await invokeNative('fs_read_bytes', { path });
  return new Uint8Array(/** @type {number[]} */ (bytes));
}

/**
 * Write a binary file relative to the scoped host root.
 *
 * @param {string} path file path relative to the scoped root
 * @param {Uint8Array | number[]} contents bytes to write
 * @returns {Promise<void>}
 */
export function fsWriteBytes(path, contents) {
  return invokeNative('fs_write_bytes', { path, contents: Array.from(contents) });
}

/**
 * Create a directory (and any missing parents) inside the scoped host root.
 *
 * @param {string} path directory path relative to the scoped root
 * @returns {Promise<void>}
 */
export function fsMkdir(path) {
  return invokeNative('fs_mkdir', { path });
}

/**
 * Remove a file or empty directory inside the scoped host root.
 *
 * @param {string} path path relative to the scoped root
 * @returns {Promise<void>}
 */
export function fsRemove(path) {
  return invokeNative('fs_remove', { path });
}

/**
 * The host's filesystem as a mount's bridge: every call answers a promise, and
 * every path is relative to the root of one of Rust's disks: `host`, the root
 * the desktop shell scoped itself to (`/mnt/host`), or `home`, the folder a
 * person chose for `/home` (`src/os/disk.js`).
 *
 * `src/fs/providers/host.js` is what turns these into a provider; this is only
 * the six commands, so a pace hands the provider its own set and nothing in
 * `src/fs/` has to know Tauri exists.
 *
 * @param {'host' | 'home'} [disk='host'] which of Rust's roots the paths are under
 * @returns {import('../fs/providers/host.js').HostBridge} the calls a host mount makes
 */
export function fsBridge(disk = 'host') {
  return {
    safeExtraction: true,
    stat: (path, picker) => invokeNative('fs_stat', picker ? { disk, path, picker } : { disk, path }),
    list: (path = '') => invokeNative('fs_list', { disk, path }),
    async *listPages(path, signal) {
      const Channel = /** @type {any} */ (globalThis).__TAURI__?.core?.Channel;
      if (typeof Channel !== 'function') throw new Error('listing channel unavailable');
      const ls = new Channel();
      /** @type {string[][]} */
      const pages = [];
      let ended = false, failed = false;
      /** @type {() => void} */
      let finish = () => {};
      const complete = new Promise(resolve => { finish = () => resolve(true); });
      ls.onmessage = (/** @type {unknown} */ value) => {
        if (failed) return;
        if (ended || !Array.isArray(value) || value.length !== 2 || value[0] !== pages.length ||
            !Array.isArray(value[1]) || value[1].length > 128 ||
            new TextEncoder().encode(JSON.stringify(value)).length > 65536) {
          failed = true;
          finish();
        } else if (value[1].length === 0) {
          ended = true;
          finish();
        } else pages.push(value[1]);
      };
      const abort = () => { failed = true; pages.length = 0; finish(); };
      signal?.throwIfAborted();
      signal?.addEventListener('abort', abort, { once: true });
      let timer;
      try {
        const reply = await invokeNative('fs_list', { disk, path, ls });
        if (!Array.isArray(reply) || reply.length) throw new Error('unexpected listing reply');
        // Invoke completion may precede queued channel delivery.
        // A completed native command cannot legitimately be producing more
        // work. Bound the wait for its already queued terminal message.
        if (!ended && !failed) timer = setTimeout(abort, 30000);
        await complete;
        if (failed || !ended) throw new Error('invalid listing page');
        yield* pages;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        abort();
      }
    },
    pickerList: async path => {
      const entries = /** @type {{name:string,kind:string}[]} */ (await invokeNative('fs_list', { disk, path, picker: true }));
      if (entries.length > 256) throw new RangeError('too many picker entries');
      return entries;
    },
    read: async (path) => new Uint8Array(/** @type {number[]} */ (await invokeNative('fs_read_bytes', { disk, path }))),
    write: (path, contents) => invokeNative('fs_write_bytes', { disk, path, contents: Array.from(contents) }),
    mkdir: (path) => invokeNative('fs_mkdir', { disk, path }),
    remove: (path) => invokeNative('fs_remove', { disk, path }),
  };
}

/**
 * The desktop's folders for `/home`, as `desktopFolders` in `src/os/disk.js`
 * takes them: Rust opens the native dialog and keeps the path, so the page
 * sees the folder's label and optional actual native path (display metadata,
 * never authority for file access).
 *
 * @returns {{ choose: () => Promise<{ name: string, path?: string } | null>, current: () => Promise<{ name: string, path?: string } | null>, release: () => Promise<void>, bridge: import('../fs/providers/host.js').HostBridge }} the calls
 */
export function homeFolders() {
  return {
    choose: () => invokeNative('home_choose'),
    current: () => invokeNative('home_current'),
    release: () => invokeNative('home_release'),
    bridge: fsBridge('home'),
  };
}

/**
 * Open the user manual in a window of its own, as the desktop app does: its
 * single window has no tabs, so a `target="_blank"` link there opens nothing.
 * A window already showing the manual is brought to the front.
 *
 * @returns {Promise<void>} resolves once the window is there
 */
export function openManual() {
  return invokeNative('open_manual');
}

/**
 * A file a person opened with wdos: `/home` now shows `folder`, and the file
 * is `/home/<file>`. `source` is loaded and `image` restored.
 *
 * @typedef {object} OpenedFile
 * @property {{ name: string, path?: string }} folder the folder `/home` shows now
 * @property {string} file the file's name in it
 * @property {'source' | 'image'} kind what to do with it
 */

/**
 * The next file a person opened with the desktop app, from its command line
 * or a second launch, with `/home` already pointed at its folder; null when
 * none waits. A file wdos does not open rejects with `{ kind, message }`, and
 * the next call takes the next file.
 *
 * @returns {Promise<OpenedFile | null>} the file
 */
export function openNext() {
  return invokeNative('open_next');
}

/**
 * Call `listener` whenever a second launch hands this window a file.
 *
 * @param {() => void} listener what to do: take the files with `openNext`
 * @returns {Promise<void>} resolves once it listens
 */
export async function onOpened(listener) {
  const listen = /** @type {any} */ (globalThis).__TAURI__?.event?.listen;
  if (typeof listen !== 'function') return;
  await listen('wdos://opened', () => listener());
}

/**
 * A transport's rejection as one error with a flag on it.
 *
 * The desktop rejects a request with `{ timed_out, message }`, because
 * `reqwest::Error` knows the answer and a sentence does not, and `fetch` gives up
 * on its abort signal with a `TimeoutError`. Both mean the same thing, so both
 * become an `Error` whose `timedOut` a device branches on: nothing above this
 * line has to match a word.
 *
 * @param {unknown} error what a transport rejected with
 * @returns {HttpFailureError} the failure, saying what kind it was
 */
export function httpFailure(error) {
  const shaped = typeof error === 'object' && error !== null ? /** @type {HttpFailure} */ (error) : null;
  const failure = /** @type {HttpFailureError} */ (
    new Error(shaped?.message ?? (error instanceof Error ? error.message : String(error)))
  );
  failure.timedOut = shaped?.timed_out === true || (error instanceof Error && error.name === 'TimeoutError');
  return failure;
}

/**
 * A request as it crosses to Rust: the IPC is JSON, which has no bytes, so a
 * body of bytes goes as a list of numbers, which Rust reads as `Vec<u8>`.
 *
 * @param {HttpRequestOptions} request the request
 * @returns {object} the same request, ready for `invoke`
 */
function wire(request) {
  // Redirect policy selects a native command; do not send an option an old
  // serde request could silently ignore.
  const { redirect: _redirect, ...nativeRequest } = request;
  return nativeRequest.body instanceof Uint8Array
    ? { ...nativeRequest, body: Array.from(nativeRequest.body) } : nativeRequest;
}

/**
 * Perform an HTTP/HTTPS request. Inside Tauri this routes through the native
 * Rust client (bypassing browser CORS); in a browser it falls back to `fetch`.
 *
 * A request that produced no response rejects with an error whose `timedOut`
 * says whether the wait is what ended it, so a caller can answer `busy` for one
 * and its own failure for the other without reading either's words.
 *
 * @param {HttpRequestOptions} request request options
 * @returns {Promise<HttpResponse>}
 * @throws {HttpFailureError} when the request produced no response
 */
export async function httpRequest(request) {
  if (request.redirect !== undefined && request.redirect !== 'follow' && request.redirect !== 'error') {
    throw httpFailure(new Error('invalid HTTP redirect mode'));
  }
  if (isTauri()) {
    try {
      // Separate command names fail closed on an older native backend: never
      // retry the ordinary command, which could follow before we inspect it.
      return await invokeNative(request.redirect === 'error' ? 'http_request_no_redirect' : 'http_request',
        { request: wire(request) });
    } catch (error) {
      throw httpFailure(error);
    }
  }

  try {
    const response = await fetch(request.url, {
      method: request.method ?? 'GET',
      headers: request.headers,
      body: /** @type {BodyInit | undefined} */ (request.body),
      signal: request.timeout_ms === undefined ? undefined : AbortSignal.timeout(request.timeout_ms),
      ...(request.redirect === 'error' ? { redirect: 'error' } : {}),
    });
    /** @type {Record<string, string>} */
    const headers = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return {
      status: response.status,
      ok: response.ok,
      headers,
      body: await response.text(),
    };
  } catch (error) {
    throw httpFailure(error);
  }
}

/**
 * A chunk as a channel hands it over: raw bytes arrive as an `ArrayBuffer`,
 * though a typed array or a list of numbers is taken too.
 *
 * @param {unknown} message what the channel delivered
 * @returns {Uint8Array | null} the bytes, or null when it was an event
 */
function bytesOf(message) {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (ArrayBuffer.isView(message)) return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  if (Array.isArray(message)) return Uint8Array.from(message);
  return null;
}

/**
 * Make an HTTP request on the desktop and read its body as it arrives
 * (TODO-TAURI.md, section 4): the desktop's `http_stream` sends the head, then
 * each chunk of the body, down a channel, so a program reads a local model's
 * tokens as they come rather than once the response has ended. It answers at
 * once; the head and each chunk are promises.
 *
 * - `head` resolves with the status once the head arrives, and rejects with an
 *   {@link HttpFailureError} when no head came.
 * - `next()` resolves with the next chunk, waiting for one when none is here
 *   yet, or with null once the body is over; it rejects when the body broke off.
 * - `cancel()` stops the request, for a program that closed the file early.
 *
 * Only the desktop has it: a browser's `fetch` cannot reach most URLs a
 * program would name, so `/dev/net` is not mounted there (`src/fs/root.js`).
 *
 * @param {HttpRequestOptions} request the request
 * @returns {import('../fs/providers/net.js').BodyStream} the response, as it comes
 */
export function httpStream(request) {
  const Channel = /** @type {any} */ (globalThis).__TAURI__?.core?.Channel;
  /** @type {Uint8Array[]} */
  const chunks = [];
  let ended = false;
  /** @type {HttpFailureError | null} */
  let failure = null;
  /** @type {(() => void) | null} */
  let wake = null;
  const stir = () => {
    const woken = wake;
    wake = null;
    woken?.();
  };

  /** @type {(head: { status: number, ok: boolean, headers: [string, string][] }) => void} */
  let started = () => {};
  /** @type {(error: HttpFailureError) => void} */
  let refused = () => {};
  /** @type {Promise<{ status: number, ok: boolean, headers: [string, string][] }>} */
  const head = new Promise((resolve, reject) => {
    started = resolve;
    refused = reject;
  });
  // A head nobody awaits must not be an unhandled rejection.
  head.catch(() => {});

  /** @param {HttpFailureError} error */
  const fail = (error) => {
    if (ended || failure !== null) return;
    failure = error;
    refused(error);
    stir();
  };

  const id = globalThis.crypto.randomUUID();
  if (request.redirect !== undefined && request.redirect !== 'follow' && request.redirect !== 'error') {
    fail(httpFailure(new Error('invalid HTTP redirect mode')));
  } else if (typeof Channel !== 'function') {
    fail(httpFailure(new Error('this shell has no desktop channel')));
  } else {
    const channel = new Channel();
    channel.onmessage = (/** @type {unknown} */ message) => {
      const bytes = bytesOf(message);
      if (bytes !== null) {
        if (!ended && failure === null) chunks.push(bytes);
      } else {
        const event = /** @type {{ event?: string, status?: number, ok?: boolean, headers?: [string, string][] }} */ (message);
        if (event.event === 'start') {
          // The headers are a list of pairs, so one that came twice survives.
          started({ status: Number(event.status), ok: event.ok === true, headers: Array.isArray(event.headers) ? event.headers : [] });
        }
        else if (event.event === 'end') ended = true;
        else if (event.event === 'failed') fail(httpFailure(message));
      }
      stir();
    };
    invokeNative(request.redirect === 'error' ? 'http_stream_no_redirect' : 'http_stream',
      { id, request: wire(request), channel }).catch((/** @type {unknown} */ error) => fail(httpFailure(error)));
  }

  return {
    head,
    async next() {
      for (;;) {
        const chunk = chunks.shift();
        if (chunk !== undefined) return chunk;
        if (failure !== null) throw failure;
        if (ended) return null;
        await new Promise((resolve) => {
          wake = () => resolve(undefined);
        });
      }
    },
    cancel() {
      if (ended || failure !== null) return;
      ended = true;
      chunks.length = 0;
      invokeNative('http_cancel', { id }).catch(() => {});
      refused(httpFailure(new Error('cancelled')));
      stir();
    },
  };
}

// Trusted transport capability. Older bridges have no marker, so an upgraded
// device refuses `redirect error` before transmission rather than trusting an
// implementation that may silently ignore it.
httpRequest.redirectError = true;
httpStream.redirectError = true;

/**
 * A database bridge's rejection as one error with its kind on it, so the
 * device branches on the kind and shows the words.
 *
 * @param {unknown} error what the bridge rejected with
 * @returns {SqlFailureError} the failure
 */
export function sqlFailure(error) {
  const shaped = typeof error === 'object' && error !== null ? /** @type {{ kind?: string, message?: string }} */ (error) : null;
  const failure = /** @type {SqlFailureError} */ (
    new Error(shaped?.message ?? (error instanceof Error ? error.message : String(error)))
  );
  failure.kind = typeof shaped?.kind === 'string' ? shaped.kind : 'failed';
  return failure;
}

/**
 * Invoke one of the `sql_*` commands, its rejection a {@link SqlFailureError}.
 *
 * @template T
 * @param {string} command the command
 * @param {Record<string, unknown>} args its arguments
 * @returns {Promise<T>} its answer
 */
async function invokeSql(command, args) {
  try {
    return await invokeNative(command, args);
  } catch (error) {
    throw sqlFailure(error);
  }
}

/**
 * The desktop's SQLite, for `/dev/sql` (src-tauri/src/sql.rs). Only the
 * desktop has it: the browser has no `/dev/sql`.
 *
 * @type {SqlTransport}
 */
export const nativeSql = {
  open: (name) => invokeSql('sql_open', { name }),
  run: (id, sql, params, busyMs, rows) => invokeSql('sql_run', { id, sql, params, busyMs, rows }),
  next: (id, rows) => invokeSql('sql_next', { id, rows }),
  end: (id) => invokeSql('sql_end', { id }),
  close: (id) => invokeSql('sql_close', { id }),
};

/**
 * A program bridge's rejection as one error with its kind on it, shaped as a
 * database bridge's is.
 *
 * @param {unknown} error what the bridge rejected with
 * @returns {ProcFailureError} the failure
 */
export function procFailure(error) {
  return sqlFailure(error);
}

/**
 * Invoke one of the `proc_*` commands, its rejection a {@link ProcFailureError}.
 *
 * @template T
 * @param {string} command the command
 * @param {Record<string, unknown>} args its arguments
 * @returns {Promise<T>} its answer
 */
async function invokeProc(command, args) {
  try {
    return await invokeNative(command, args);
  } catch (error) {
    throw procFailure(error);
  }
}

/**
 * The desktop's native programs, for `/dev/proc` (src-tauri/src/proc.rs).
 * Only the desktop has them: the browser has no `/dev/proc`. A read answers
 * raw bytes, which arrive as an `ArrayBuffer`.
 *
 * @type {ProcTransport}
 */
export const nativeProc = {
  start: (program, args, input, closeInput) =>
    invokeProc('proc_start', { program, args, input: Array.from(input), closeInput }),
  write: (id, bytes) => invokeProc('proc_write', { id, bytes: Array.from(bytes) }),
  closeInput: (id) => invokeProc('proc_close_input', { id }),
  read: async (id, stream, max) => new Uint8Array(/** @type {ArrayBuffer} */ (await invokeProc('proc_read', { id, stream, max }))),
  status: (id) => invokeProc('proc_status', { id }),
  wait: (id) => invokeProc('proc_wait', { id }),
  kill: (id) => invokeProc('proc_kill', { id }),
  close: (id) => invokeProc('proc_close', { id }),
};
