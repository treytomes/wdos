// Transport/validation only. PNG encoding and display capture belong to wdos.
import { createHash } from 'node:crypto';
import { inspectPng } from '../../src/os/png.js';

export const IMAGE_LIMITS = Object.freeze({ count: 8, bytes: 2 * 1024 * 1024,
  total: 4 * 1024 * 1024, retained: 16 * 1024 * 1024, pixels: 262144, axis: 2048, chunk: 49152 });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function dimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > IMAGE_LIMITS.axis || height > IMAGE_LIMITS.axis || width * height > IMAGE_LIMITS.pixels)
    throw new Error('Notebook image exceeds 2048/axis or 262144 pixels.');
}
export function inspectNotebookImage(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > IMAGE_LIMITS.bytes)
    throw new Error('Notebook PNG exceeds 2 MiB.');
  const { width, height } = inspectPng(bytes);
  dimensions(width, height);
  return { width, height, bytes: bytes.length, sha256: hash(bytes) };
}
export function* imageMessages(bytes, ordinal) {
  const info = inspectNotebookImage(bytes);
  yield { type: 'image-start', ordinal, ...info };
  for (let offset = 0; offset < bytes.length; offset += IMAGE_LIMITS.chunk)
    yield { type: 'image-chunk', ordinal, offset, base64: Buffer.from(bytes.subarray(offset, offset + IMAGE_LIMITS.chunk)).toString('base64') };
  yield { type: 'image-end', ordinal };
}

export class NotebookImageReceiver {
  constructor() { this.total = 0; this.count = 0; this.current = null; this.receipts = []; }
  accept(event) {
    if (!event || !Number.isInteger(event.ordinal) || event.ordinal < 1 || event.ordinal > IMAGE_LIMITS.count)
      throw new Error('Invalid notebook image ordinal.');
    if (event.type === 'image-start') {
      if (this.current || event.ordinal !== this.count + 1 || !Number.isInteger(event.bytes) || event.bytes < 1
        || event.bytes > IMAGE_LIMITS.bytes || this.total + event.bytes > IMAGE_LIMITS.total
        || typeof event.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(event.sha256))
        throw new Error('Notebook image count/byte limit or invalid receipt.');
      dimensions(event.width, event.height);
      this.current = { info: { ordinal: event.ordinal, width: event.width, height: event.height,
        bytes: event.bytes, sha256: event.sha256 }, data: Buffer.alloc(event.bytes), offset: 0 };
      return null;
    }
    const current = this.current;
    if (!current || current.info.ordinal !== event.ordinal) throw new Error('No matching notebook image.');
    if (event.type === 'image-chunk') {
      if (event.offset !== current.offset || typeof event.base64 !== 'string'
        || !event.base64.length || event.base64.length > IMAGE_LIMITS.chunk * 4 / 3
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(event.base64))
        throw new Error('Invalid notebook image chunk.');
      const bytes = Buffer.from(event.base64, 'base64');
      if (!bytes.length || bytes.toString('base64') !== event.base64 || current.offset + bytes.length > current.data.length)
        throw new Error('Notebook image chunk exceeds its receipt.');
      current.data.set(bytes, current.offset); current.offset += bytes.length;
      return null;
    }
    if (event.type !== 'image-end' || current.offset !== current.data.length) throw new Error('Incomplete notebook image.');
    const verified = inspectNotebookImage(current.data);
    if (verified.sha256 !== current.info.sha256 || verified.width !== current.info.width || verified.height !== current.info.height)
      throw new Error('Notebook PNG does not match its receipt.');
    this.total += verified.bytes; this.count++; this.current = null;
    this.receipts.push(current.info);
    return { ...current.info, data: current.data };
  }
  finish(receipts) {
    if (this.current || !Array.isArray(receipts) || receipts.length !== this.count)
      throw new Error('Notebook images have no matching completion receipt.');
    for (let index = 0; index < receipts.length; index++)
      for (const field of ['ordinal', 'width', 'height', 'bytes', 'sha256'])
        if (receipts[index]?.[field] !== this.receipts[index][field]) throw new Error('Notebook image completion receipt changed.');
  }
}
