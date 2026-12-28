/** Private ls metadata. A row is a type byte followed by one literal component. */
import { STATUS } from './status.js';
import { MAX_COMPONENT_BYTES } from './path.js';
const encoder = new TextEncoder();

/** Split a local snapshot into compact JSON arrays, before any transport framing.
 * @param {readonly string[]} rows
 * @returns {string[][]}
 */
export function listingPages(rows) {
  if (!Array.isArray(rows)) throw new TypeError('expected listing');
  const seen = new Set();
  const pages = [];
  /** @type {string[]} */
  let page = [];
  let bytes = 2;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Object.hasOwn(rows, i) || typeof row !== 'string' || !/^[dfx]/u.test(row)) throw new TypeError('invalid row');
    const name = row.slice(1);
    if (!name || name === '.' || name === '..' || /[\x00-\x1f\x7f-\x9f/\u2028\u2029\ud800-\udfff]/u.test(name))
      throw new TypeError('invalid name');
    if (encoder.encode(name).length > MAX_COMPONENT_BYTES) throw new RangeError('name too long');
    if (seen.has(name)) throw new TypeError('duplicate name');
    seen.add(name);
    const size = encoder.encode(JSON.stringify(row)).length;
    if (page.length === 128 || bytes + size + 1 > 65536) {
      pages.push(page);
      page = [];
      bytes = 2;
    }
    bytes += size + Number(page.length > 0);
    page.push(row);
  }
  if (page.length) pages.push(page);
  return pages;
}

/** List clone-based virtual trees from existing IDs, without opening any leaf.
 * @param {string[]} parts @param {Iterable<number|string>} ids @param {readonly string[]} files
 */
export function deviceListing(parts, ids, files) {
  const names = Array.from(ids, String);
  if (!parts.length) return ['fclone', ...names.map(name => 'd' + name)];
  if (parts[0] === 'clone') return STATUS.notDirectory;
  if (!names.includes(parts[0] ?? '')) return STATUS.notFound;
  if (parts.length === 1) return files.map(name => 'f' + name);
  return files.includes(parts[1] ?? '') ? STATUS.notDirectory : STATUS.notFound;
}
