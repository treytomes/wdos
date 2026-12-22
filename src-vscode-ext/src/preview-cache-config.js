'use strict';
const DEFAULT_BYTES = 32 * 1024 * 1024;
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
function component(value) {
  return !!value && value !== '.' && value !== '..' && !/[. ]$/.test(value) &&
    !/[\p{Cc}\\/:<>"|?*]/u.test(value) && !DEVICE.test(value) &&
    ![...value].some(c => c.codePointAt(0) >= 0xd800 && c.codePointAt(0) <= 0xdfff);
}
function cacheConfiguration(input) {
  if (input === undefined) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !['directory', 'maxBytes'].includes(k)))
    throw new Error('Invalid/unknown previewCache field');
  const directory = input.directory;
  if (typeof directory !== 'string' || Buffer.byteLength(directory) > 256 ||
      directory.split('/').length > 8 ||
      !directory.split('/').every(c => component(c) && Buffer.byteLength(c) <= 64))
    throw new Error('previewCache.directory must be a bounded canonical relative directory');
  const maxBytes = input.maxBytes === undefined ? DEFAULT_BYTES : input.maxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1048576 || maxBytes > 67108864)
    throw new Error('previewCache.maxBytes must be an integer from 1 MiB through 64 MiB');
  return { directory, maxBytes };
}
function cacheName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.png$/.test(name) ||
      !component(name)) throw new Error('Invalid preview cache PNG name');
  return name;
}
module.exports = { cacheConfiguration, cacheName };
