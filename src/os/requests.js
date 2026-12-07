/**
 * Non-blocking async request queue for polled syscalls.
 *
 * `Host#syscall` is synchronous, while both browser APIs (OPFS, `fetch`) and
 * Tauri IPC (`invoke`) return Promises. Callers start a request to obtain a
 * positive integer handle and poll it on subsequent `tick()` frames until it
 * settles.
 */

/**
 * @typedef {'pending' | 'done' | 'error' | 'unknown'} RequestStatus
 */

/**
 * @template T
 * @typedef {object} PollResult
 * @property {RequestStatus} status current state of the request
 * @property {T} [value] resolved value when `status === 'done'`
 * @property {string} [error] error message when `status === 'error'`
 */

export class RequestQueue {
  constructor() {
    this._nextId = 1;
    /** @type {Map<number, { status: RequestStatus, value?: unknown, error?: string, cancelled?: boolean }>} */
    this._entries = new Map();
  }

  /**
   * Track an async operation and return its integer handle.
   *
   * @template T
   * @param {Promise<T>} promise async operation to track
   * @returns {number} positive request handle
   */
  start(promise) {
    const id = this._nextId++;
    /** @type {{ status: RequestStatus, value?: unknown, error?: string, cancelled?: boolean }} */
    const entry = { status: 'pending' };
    this._entries.set(id, entry);

    Promise.resolve(promise).then(
      (value) => {
        if (!entry.cancelled) {
          entry.status = 'done';
          entry.value = value;
        }
      },
      (err) => {
        if (!entry.cancelled) {
          entry.status = 'error';
          entry.error = err instanceof Error ? err.message : String(err);
        }
      },
    );

    return id;
  }

  /**
   * Poll a request handle. Settled entries (`done` or `error`) are removed once
   * read so handles do not leak.
   *
   * @template T
   * @param {number} id request handle returned by `start()`
   * @returns {PollResult<T>}
   */
  poll(id) {
    const entry = this._entries.get(id);
    if (!entry) {
      return { status: 'unknown' };
    }
    if (entry.status === 'pending') {
      return { status: 'pending' };
    }
    this._entries.delete(id);
    if (entry.status === 'done') {
      return { status: 'done', value: /** @type {T} */ (entry.value) };
    }
    return { status: 'error', error: entry.error };
  }

  /**
   * Cancel and discard an in-flight or settled request handle.
   *
   * @param {number} id request handle
   * @returns {boolean} true if the handle existed
   */
  cancel(id) {
    const entry = this._entries.get(id);
    if (!entry) return false;
    entry.cancelled = true;
    this._entries.delete(id);
    return true;
  }

  /** @returns {number} number of tracked requests */
  get size() {
    return this._entries.size;
  }
}
