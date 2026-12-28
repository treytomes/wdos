'use strict';
const LIMIT = 8 * 1024 * 1024;
function encode(value, depth = 0) {
  if (depth > 32) throw new Error('Preview packet depth exceeds its limit');
  if (value instanceof Uint8Array) {
    if (value.length > 4 * 1024 * 1024) throw new Error('Preview byte payload exceeds 4 MiB');
    let text;
    if (typeof Buffer !== 'undefined') text = Buffer.from(value).toString('base64');
    else {
      const chunks = [];
      for (let i = 0; i < value.length; i += 8192) chunks.push(String.fromCharCode(...value.subarray(i, i + 8192)));
      text = btoa(chunks.join(''));
    }
    return { $wdosBytes: text };
  }
  if (value instanceof BigInt64Array) return Array.from(value, String);
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (Array.isArray(value)) return value.map(item => encode(item, depth + 1));
  if (value && typeof value === 'object') {
    const out = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__') throw new Error('Invalid preview object key');
      out[key] = encode(item, depth + 1);
    }
    return out;
  }
  if (typeof value === 'bigint' || typeof value === 'function') throw new Error('Invalid preview value');
  return value;
}
function decode(value, depth = 0) {
  if (depth > 32) throw new Error('Preview packet depth exceeds its limit');
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, '$wdosBytes')) {
    const text = value.$wdosBytes;
    if (Object.keys(value).length !== 1 || typeof text !== 'string' || text.length > 5592408 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) throw new Error('Invalid preview byte payload');
    const bytes = typeof Buffer !== 'undefined' ? Uint8Array.from(Buffer.from(text, 'base64')) : Uint8Array.from(atob(text), c => c.charCodeAt(0));
    if (bytes.length > 4 * 1024 * 1024) throw new Error('Preview byte payload exceeds 4 MiB');
    return bytes;
  }
  if (Array.isArray(value)) {
    if (value.length > 65536) throw new Error('Preview array exceeds its limit');
    return value.map(item => decode(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__') throw new Error('Invalid preview object key');
      out[key] = decode(item, depth + 1);
    }
    return out;
  }
  return value;
}
function packet(value) {
  const text = JSON.stringify(encode(value));
  if (new TextEncoder().encode(text).length > LIMIT) throw new Error('Preview packet exceeds 8 MiB');
  return text;
}
// Reserve room for the complete envelope even with maximally escaped names.
function* listingPackets(generation, id, pages) {
  let index = 0;
  for (const page of pages) {
    for (let offset = 0; offset < page.length; offset += 120) {
      const message = { type: 'ls-page', generation, id, index: index++, done: false, rows: page.slice(offset, offset + 120) };
      if (new TextEncoder().encode(packet(message)).length > 65536) throw new Error('Listing envelope too large');
      yield message;
    }
  }
  yield { type: 'ls-page', generation, id, index, done: true, rows: [] };
}
module.exports = { encode, decode, packet, LIMIT, listingPackets };
