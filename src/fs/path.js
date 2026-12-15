/**
 * Pure path parsing and normalization for the virtual filesystem.
 *
 * A path is a `/`-separated string in one absolute namespace. These rules are
 * shared by the VFS, its providers and the paces, so `CD`, `DIR` and a program's
 * `open` all resolve the same name the same way. Nothing here touches the DOM,
 * the display system or storage: the same module runs in Node for the paces and
 * in the page for the shell.
 */

/** Longest component the filesystem accepts, in UTF-8 bytes. */
export const MAX_COMPONENT_BYTES = 255;

/** @type {TextEncoder} reusable encoder for the byte-length check */
const encoder = new TextEncoder();

/**
 * Assert that a value is a string.
 *
 * @param {string} name argument name, for the error message
 * @param {unknown} value the value to check
 * @returns {string} the same value, now known to be a string
 * @throws {TypeError} when the value is not a string
 */
function requireString(name, value) {
  if (typeof value !== 'string') {
    throw new TypeError(`${name} must be a string, got ${typeof value}`);
  }
  return value;
}

/**
 * Split a path into components, dropping empty ones and validating the rest.
 *
 * @param {string} path the path to split
 * @returns {string[]} the non-empty components, in order
 * @throws {RangeError} when a component contains NUL or exceeds the byte limit
 */
function components(path) {
  /** @type {string[]} */
  const result = [];
  for (const part of path.split('/')) {
    if (part === '') continue;
    if (part.includes('\0')) {
      throw new RangeError('path component contains NUL');
    }
    if (encoder.encode(part).length > MAX_COMPONENT_BYTES) {
      throw new RangeError(`path component exceeds ${MAX_COMPONENT_BYTES} UTF-8 bytes`);
    }
    result.push(part);
  }
  return result;
}

/**
 * Whether a path is absolute (starts with `/`).
 *
 * @param {string} path the path to inspect
 * @returns {boolean} true when the path starts with `/`
 * @throws {TypeError} when the path is not a string
 */
export function isAbsolute(path) {
  return requireString('path', path).startsWith('/');
}

/**
 * Expand the exact leading home shorthand in a virtual filesystem path.
 * This precedes cwd/file-context resolution, not provider-local normalization:
 * `/tmp/~` and `~name` remain literal. Home is always the VM's `/home`, never
 * a native folder name or the host process's home directory.
 *
 * @param {string} path the user-facing virtual path
 * @returns {string} the path with only leading `~` or `~/` expanded
 * @throws {TypeError} when path is not a string
 */
export function expandHome(path) {
  requireString('path', path);
  return path === '~' || path.startsWith('~/') ? `/home${path.slice(1)}` : path;
}

/**
 * Normalize a path against a current directory.
 *
 * Absolute paths start at `root`; relative paths start at `cwd`. Empty
 * components and `.` are dropped, `..` pops one component but never climbs
 * above `root` — the global `/` by default, or a mount point when a provider
 * resolves a subpath handed to it by the VFS. The result has no trailing slash,
 * no doubled slashes, and case is preserved.
 *
 * @param {string} path an absolute or relative path
 * @param {string} [cwd='/'] a normalized absolute current directory
 * @param {string} [root='/'] a normalized absolute floor for `..`
 * @returns {string} the normalized absolute path
 * @throws {TypeError} when an argument is not a string
 * @throws {RangeError} when `cwd` or `root` is relative, or a component is invalid
 */
export function normalize(path, cwd = '/', root = '/') {
  requireString('path', path);
  requireString('cwd', cwd);
  requireString('root', root);

  if (!cwd.startsWith('/')) throw new RangeError('cwd must be an absolute path');
  if (!root.startsWith('/')) throw new RangeError('root must be an absolute path');

  const floor = components(root);
  const cwdParts = components(cwd);
  const inside = cwdParts.length >= floor.length && floor.every((part, index) => cwdParts[index] === part);

  // An absolute path is interpreted inside `root` when a provider resolves its
  // own subpath; a relative path starts at cwd only when cwd is inside root.
  /** @type {string[]} */
  const parts = path.startsWith('/') || !inside ? [...floor] : [...cwdParts];

  for (const part of components(path)) {
    if (part === '.') continue;
    if (part === '..') {
      if (parts.length > floor.length) parts.pop();
      continue;
    }
    parts.push(part);
  }

  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}
