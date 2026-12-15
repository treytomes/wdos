/**
 * The integers the filesystem speaks across the syscall boundary.
 *
 * A result at or above zero is success and means what the call says it means.
 * The negatives are shared by providers, the VFS and the host so a "not found"
 * from OPFS is the same number a memory provider returns in a pace. The ABI
 * reserves `-1` for "pending", which an asynchronous provider returns while the
 * host keeps polling a call that has not settled yet.
 */

/** Call results. */
export const STATUS = Object.freeze({
  ok: 0,
  /** The call is still in flight; ask again next tick with the same arguments. */
  pending: -1,
  notFound: -2,
  notDirectory: -3,
  isDirectory: -4,
  noSpace: -5,
  badHandle: -6,
  invalid: -7,
  /**
   * The file is locked or owned by another machine, or a device was asked for
   * something it is still waiting on — a URL that has not answered in time.
   */
  busy: -8,
  /** The VM may read this path, but may not change it. */
  readOnly: -9,
});

/**
 * What each negative status is called when a Lisp program is handed one, the
 * words a file error says (`src/cog/system.js`) where it has none of its own.
 */
/** @type {Readonly<Record<number, string>>} */
export const ERRNO = Object.freeze({
  [STATUS.pending]: 'pending',
  [STATUS.notFound]: 'not-found',
  [STATUS.notDirectory]: 'not-a-directory',
  [STATUS.isDirectory]: 'is-a-directory',
  [STATUS.noSpace]: 'no-space',
  [STATUS.badHandle]: 'bad-handle',
  [STATUS.invalid]: 'invalid',
  [STATUS.busy]: 'busy',
  [STATUS.readOnly]: 'read-only-filesystem',
});

/** Bits for the `flags` argument of `open`. */
export const OPEN = Object.freeze({
  read: 1,
  write: 2,
  create: 4,
  truncate: 8,
});

/** Values for the `whence` argument of `seek`. */
export const SEEK = Object.freeze({
  start: 0,
  current: 1,
  end: 2,
});
