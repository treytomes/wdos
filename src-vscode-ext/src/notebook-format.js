'use strict';
const { randomUUID } = require('node:crypto');
const LIMITS = Object.freeze({ document: 4 * 1024 * 1024, source: 256 * 1024, cells: 512,
  output: 256 * 1024, executions: 256, timeout: 30000 });
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
function textBytes(text) {
  if (typeof text !== 'string' || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text))
    throw new Error('Notebook source must be valid Unicode text.');
  return Buffer.byteLength(text, 'utf8');
}
function validateNotebook(value) {
  if (!value || value.format !== 1 || Object.keys(value).some(key => !['format', 'cells'].includes(key))
    || !Array.isArray(value.cells) || value.cells.length > LIMITS.cells)
    throw new Error('Expected a format-1 Lisp notebook with at most 512 cells.');
  const ids = new Set();
  let bytes = 0;
  const cells = value.cells.map(cell => {
    if (!cell || typeof cell.id !== 'string' || !ID.test(cell.id) || ids.has(cell.id)
      || !['markdown', 'code'].includes(cell.kind)
      || Object.keys(cell).some(key => !['id', 'kind', 'language', 'source'].includes(key))
      || (cell.kind === 'code' ? cell.language !== 'wdos' : cell.language !== undefined))
      throw new Error('Notebook cells need unique stable IDs and Markdown or wdos Lisp source.');
    ids.add(cell.id);
    const size = textBytes(cell.source);
    if (size > LIMITS.source || cell.source.includes('\0')) throw new Error('Notebook cell exceeds 256 KiB or contains NUL.');
    bytes += size;
    return { id: cell.id, kind: cell.kind, ...(cell.kind === 'code' ? { language: 'wdos' } : {}), source: cell.source };
  });
  if (bytes > LIMITS.document) throw new Error('Notebook source exceeds 4 MiB.');
  return { format: 1, cells };
}
function decodeNotebook(bytes) {
  if (bytes.byteLength > LIMITS.document) throw new Error('Notebook file exceeds 4 MiB.');
  return validateNotebook(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
}
function encodeNotebook(value) {
  const bytes = Buffer.from(JSON.stringify(validateNotebook(value), null, 2) + '\n');
  if (bytes.length > LIMITS.document) throw new Error('Notebook file exceeds 4 MiB.');
  return bytes;
}
module.exports = { LIMITS, ID, textBytes, validateNotebook, decodeNotebook, encodeNotebook, newCellId: randomUUID };
