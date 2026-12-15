/** Extend a logical byte view with amortized growth, keeping spare capacity hidden.
 * Callers own the backing buffer and discard it on truncate; bridge writes must
 * use the returned view's byteLength, not its underlying buffer's byteLength.
 * @param {Uint8Array} data logical contents
 * @param {number} length new logical length
 * @returns {Uint8Array} logical view, never exposing unused capacity
 */
export function extendBytes(data, length) {
  if (!Number.isSafeInteger(length) || length < data.length) throw new RangeError('invalid byte length');
  const capacity = data.buffer.byteLength - data.byteOffset;
  let storage;
  if (length > capacity) {
    storage = new Uint8Array(Math.max(length, Math.min(2147483647, Math.max(4096, capacity * 2))));
    storage.set(data);
  } else storage = new Uint8Array(data.buffer, data.byteOffset, capacity);
  storage.fill(0, data.length, length);
  return storage.subarray(0, length);
}
