/**
 * Files and text that reach the installed web app from outside it
 * (TODO-TAURI.md, section 6): a `.lisp` or `.wdimg` file opened with wdos
 * from the computer (the manifest's `file_handlers`, read from `launchQueue`),
 * and text, a link or files another app shares with it (`share_target`,
 * which `sw.js` keeps for the page).
 *
 * This module decides where each one goes and what the prompt is given; the
 * page writes the files and types. Settled 2026-12-17:
 *
 * - **An opened file runs,** as it does in the desktop app, since a person
 *   chose to open it with wdos. The browser hands over the file but not its
 *   folder, so it is copied to `/tmp/opened/` rather than `/home` being pointed
 *   at its folder, and a script's neighbours are not there; `/home` is never
 *   written.
 * - **What is shared waits for Enter.** Another app sent it, not the person at
 *   the prompt, so it is put in the line editor and never entered: one line of
 *   text as it is, anything longer saved to `/tmp/shared/` with a `load` of it
 *   offered, a shared script saved there and its `load` offered.
 */

/** Where opened files are copied. */
export const OPENED = '/tmp/opened';

/** Where shared files, and shared text too long for a line, are saved. */
export const SHARED = '/tmp/shared';

/** The longest line offered as it is, rather than saved as a file. */
const LINE_MAX = 200;

/**
 * A file's name made safe as one path part: letters, digits, `.`, `-` and `_`
 * kept, anything else `_`, no leading dot, at most 64 characters.
 *
 * @param {string} name the name the browser gave
 * @param {string} [otherwise='file'] the name when nothing of it is left
 * @returns {string} the name to use
 */
export function safeName(name, otherwise = 'file') {
  const base = String(name).split(/[\\/]/u).pop() ?? '';
  const kept = base.replace(/[^A-Za-z0-9._-]/gu, '_').replace(/^\.+/u, '');
  if (kept === '' || /^_*$/u.test(kept.replace(/\..*$/u, ''))) {
    const extension = /\.[A-Za-z0-9]{1,8}$/u.exec(kept)?.[0] ?? '';
    return `${otherwise}${extension}`;
  }
  if (kept.length <= 64) return kept;
  const extension = /\.[A-Za-z0-9]{1,8}$/u.exec(kept)?.[0] ?? '';
  return kept.slice(0, 64 - extension.length) + extension;
}

/**
 * What a file is, by its name.
 *
 * @param {string} name the file's name
 * @returns {'script' | 'image' | 'other'} a Lisp script, a session image, or anything else
 */
export function kindOf(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.lisp')) return 'script';
  // Images were called `.img` before they were `.wdimg`.
  if (lower.endsWith('.wdimg') || lower.endsWith('.img')) return 'image';
  return 'other';
}

/**
 * A path as a Lisp string.
 *
 * @param {string} path the path
 * @returns {string} it, quoted
 */
export const lispString = (path) => `"${path.replace(/[\\"]/gu, (c) => `\\${c}`)}"`;

/**
 * The line that loads a script or restores an image at `path`.
 *
 * @param {string} path the file
 * @returns {string | null} the line, or null for a file that is neither
 */
function lineFor(path) {
  const kind = kindOf(path);
  if (kind === 'script') return `(load ${lispString(path)})`;
  if (kind === 'image') return `(restore ${lispString(path)})`;
  return null;
}

/**
 * A name not yet in `taken`, which it is added to: `a.lisp`, then
 * `a-2.lisp`, and so on.
 *
 * @param {string} name the safe name
 * @param {Set<string>} taken names used already
 * @returns {string} the name to use
 */
function unique(name, taken) {
  let chosen = name;
  for (let n = 2; taken.has(chosen.toLowerCase()); n += 1) {
    const dot = name.lastIndexOf('.');
    chosen = dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
  }
  taken.add(chosen.toLowerCase());
  return chosen;
}

/**
 * @typedef {object} Arrival
 * @property {string} name the name the browser gave
 * @property {Uint8Array} bytes what it holds
 */

/**
 * @typedef {object} Write
 * @property {string} path where the file goes
 * @property {Uint8Array} bytes what it holds
 */

/**
 * What to do with files opened with wdos: each copied to `/tmp/opened/` and,
 * one at a time in order, loaded or restored. A file that is neither is
 * copied and said, not run.
 *
 * @param {Arrival[]} files the files, in the order they were opened
 * @returns {{ path: string, bytes: Uint8Array, line: string | null }[]} each file's path, bytes and the line that runs it
 */
export function openedPlan(files) {
  const taken = new Set();
  return files.map((file) => {
    const path = `${OPENED}/${unique(safeName(file.name), taken)}`;
    return { path, bytes: file.bytes, line: lineFor(path) };
  });
}

/**
 * @typedef {object} Share
 * @property {string} [title] the shared item's title
 * @property {string} [text] its text
 * @property {string} [url] its link
 * @property {Arrival[]} [files] its files
 */

/**
 * What to do with what another app shared: the files to save and the line to
 * put in the line editor, never entered. A shared script or image is saved to
 * `/tmp/shared/` and its `load` or `restore` offered; text, with any link,
 * is offered as it is when it is one short line, and otherwise saved as
 * `/tmp/shared/text.lisp` with its `load` offered. One line is offered: the
 * first script or image, else the text; text not offered is saved, so nothing
 * shared is lost.
 *
 * @param {Share} share what was shared
 * @param {(line: string) => boolean} [fits] whether a line fits the prompt as it is
 * @returns {{ writes: Write[], offer: string | null }} the files to save and the line to offer
 */
export function sharedPlan(share, fits = () => true) {
  /** @type {Write[]} */
  const writes = [];
  /** @type {string | null} */
  let offer = null;
  const taken = new Set();
  for (const file of share.files ?? []) {
    const path = `${SHARED}/${unique(safeName(file.name), taken)}`;
    writes.push({ path, bytes: file.bytes });
    offer ??= lineFor(path);
  }
  const text = [share.text, share.url]
    .map((part) => (part ?? '').trim())
    .filter((part) => part !== '')
    .join(' ');
  const said = text !== '' ? text : (share.title ?? '').trim();
  if (said !== '') {
    const line = said.replace(/\r\n?/gu, '\n');
    const oneLine = !line.includes('\n') && line.length <= LINE_MAX && fits(line);
    // Text that cannot be the line offered, because it is long or a shared
    // file's line is offered instead, is saved, so nothing shared is lost.
    if (oneLine && offer === null) {
      offer = line;
    } else {
      const path = `${SHARED}/${unique('text.lisp', taken)}`;
      writes.push({ path, bytes: new TextEncoder().encode(line.endsWith('\n') ? line : `${line}\n`) });
      offer ??= `(load ${lispString(path)})`;
    }
  }
  return { writes, offer };
}

/** The cache `sw.js` keeps a share in until the page takes it. */
export const SHARE_CACHE = 'wdos-share';

/** The URL, under the app's scope, that a share is posted to. */
export const SHARE_ACTION = 'share';

/** The query the page is sent to with a share waiting. */
export const SHARE_WAITING = 'shared';
