/**
 * The machine's linear memory: one growable `ArrayBuffer` addressed by byte
 * offset, read and written through a `DataView`.
 *
 * This is the memory a WASM kernel will bring with it. Keeping the API on a
 * `DataView` means every read and write is bounds-checked by the platform and
 * every value comes back as a plain number, so a kernel bug lands as a
 * `RangeError` at the address that caused it instead of as `undefined` slipping
 * into the maths.
 *
 * Pages are `PAGE_SIZE` bytes and values are little-endian, as WASM mandates.
 * The ABI page is smaller than WebAssembly's own 64 KiB page: a JS kernel sizes
 * its heap in ABI pages, while a compiled kernel brings its memory with it and
 * the loader adopts that image instead (`adopt`).
 */

import { INITIAL_PAGES, PAGE_SIZE } from './abi.js';

/** One WebAssembly page, in bytes. An adopted module memory grows in these. */
const WASM_PAGE = 65536;

/** @type {TextEncoder | null} */
let encoder = null;
/** @type {TextDecoder | null} */
let decoder = null;

/**
 * Encode text as the UTF-8 bytes a kernel would place in memory.
 *
 * @param {string} text the text to encode
 * @returns {Uint8Array} its UTF-8 bytes
 */
function encode(text) {
  encoder ??= new TextEncoder();
  return encoder.encode(text);
}

/**
 * Decode UTF-8 bytes read out of memory.
 *
 * @param {Uint8Array} bytes the bytes to decode
 * @returns {string} the decoded text
 */
function decode(bytes) {
  decoder ??= new TextDecoder('utf-8', { fatal: false });
  return decoder.decode(bytes);
}

/**
 * A paged linear-memory image with typed accessors and UTF-8 string helpers.
 */
export class Memory {
  /**
   * @param {object} [options] the starting size
   * @param {number} [options.pages=INITIAL_PAGES] pages to allocate, at least 1
   * @throws {RangeError} when the page count is not a positive integer
   */
  constructor({ pages = INITIAL_PAGES } = {}) {
    if (!Number.isInteger(pages) || pages < 1) {
      throw new RangeError(`pages must be a positive integer, got ${String(pages)}`);
    }
    /** @type {ArrayBuffer | null} the bytes this memory owns, or null once adopted */
    this._buffer = new ArrayBuffer(pages * PAGE_SIZE);
    /** @type {WebAssembly.Memory | null} a module's memory to read instead */
    this._wasm = null;
  }

  /**
   * Adopt the memory a compiled kernel exports. The module owns the bytes and
   * may grow them; this view reads whatever the module has now.
   *
   * @param {WebAssembly.Memory} wasmMemory the kernel's exported memory
   * @returns {Memory} a view over it, counted in ABI pages
   */
  static adopt(wasmMemory) {
    const memory = new Memory({ pages: 1 });
    memory._buffer = null;
    memory._wasm = wasmMemory;
    return memory;
  }

  /** @returns {ArrayBuffer} the bytes as they are now */
  get _current() {
    if (this._buffer) return this._buffer;
    if (this._wasm) return this._wasm.buffer;
    throw new Error('memory has neither its own buffer nor an adopted module');
  }

  /** @returns {Uint8Array} a view over the bytes as they are now */
  get _bytes() {
    return new Uint8Array(this._current);
  }

  /** @returns {DataView} a view over the bytes as they are now */
  get _view() {
    return new DataView(this._current);
  }

  /** @returns {number} how many pages are allocated */
  get pages() {
    return this.byteLength / PAGE_SIZE;
  }

  /** @returns {number} the addressable size in bytes */
  get byteLength() {
    return this._current.byteLength;
  }

  /**
   * Grow the image by whole pages, keeping everything already written. Addresses
   * stay valid because the bytes are copied into the new buffer.
   *
   * @param {number} [pages=1] pages to add, at least 1
   * @returns {number} the addressable size after growing
   * @throws {RangeError} when the page count is not a positive integer
   */
  grow(pages = 1) {
    if (!Number.isInteger(pages) || pages < 1) {
      throw new RangeError(`pages must be a positive integer, got ${String(pages)}`);
    }
    const current = this.byteLength;
    const wanted = current + pages * PAGE_SIZE;
    if (this._wasm) {
      // A module's memory grows in WebAssembly's 64 KiB pages, so an adopted
      // image grows in those steps and can end up larger than the ABI pages asked for.
      const added = Math.ceil(wanted / WASM_PAGE) * WASM_PAGE - current;
      this._wasm.grow(added / WASM_PAGE);
      return this.byteLength;
    }

    const next = new ArrayBuffer(wanted);
    new Uint8Array(next).set(this._bytes);
    this._buffer = next;
    return this.byteLength;
  }

  /**
   * @param {number} address byte offset
   * @returns {number} one unsigned byte
   * @throws {RangeError} when the address is outside the image
   */
  readU8(address) {
    return this._view.getUint8(address);
  }

  /**
   * @param {number} address byte offset
   * @param {number} value a byte, 0-255
   * @returns {void}
   * @throws {RangeError} when the address is outside the image
   */
  writeU8(address, value) {
    this._view.setUint8(address, value);
  }

  /**
   * @param {number} address byte offset
   * @returns {number} four little-endian bytes as an unsigned integer
   * @throws {RangeError} when the address is outside the image
   */
  readU32(address) {
    return this._view.getUint32(address, true);
  }

  /**
   * @param {number} address byte offset
   * @param {number} value a 32-bit unsigned integer
   * @returns {void}
   * @throws {RangeError} when the address is outside the image
   */
  writeU32(address, value) {
    this._view.setUint32(address, value, true);
  }

  /**
   * A copy of a run of bytes, so the caller cannot reach back into the image.
   *
   * @param {number} address byte offset
   * @param {number} length how many bytes to copy
   * @returns {Uint8Array} the copied bytes
   * @throws {RangeError} when the run is not entirely inside the image
   */
  readBytes(address, length) {
    this._checkRange(address, length);
    return this._bytes.slice(address, address + length);
  }

  /**
   * Copy bytes into the image.
   *
   * @param {number} address byte offset
   * @param {Uint8Array | number[]} data the bytes to write
   * @returns {number} how many bytes were written
   * @throws {RangeError} when the run would leave the image
   */
  writeBytes(address, data) {
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
    this._checkRange(address, bytes.length);
    this._bytes.set(bytes, address);
    return bytes.length;
  }

  /**
   * Stage a UTF-8 string in memory the way a data segment would.
   *
   * @param {number} address byte offset
   * @param {string} text the text to encode
   * @returns {number} the number of bytes written, which is the length a `write`
   *   syscall needs
   * @throws {RangeError} when the encoded text would leave the image
   */
  writeString(address, text) {
    return this.writeBytes(address, encode(text));
  }

  /**
   * Decode UTF-8 bytes that are already in memory.
   *
   * @param {number} address byte offset
   * @param {number} length how many bytes to read
   * @returns {string} the decoded text; invalid sequences become U+FFFD
   * @throws {RangeError} when the run is not entirely inside the image
   */
  readString(address, length) {
    return decode(this.readBytes(address, length));
  }

  /**
   * Reject a run that is not entirely inside the image, with the run in the
   * message so the failing address is obvious.
   *
   * @param {number} address byte offset
   * @param {number} length how many bytes
   * @returns {void}
   * @throws {RangeError} when the run leaves the image
   */
  _checkRange(address, length) {
    if (!Number.isInteger(address) || !Number.isInteger(length) || length < 0) {
      throw new RangeError(`bad memory range ${String(address)}+${String(length)}`);
    }
    if (address < 0 || address + length > this.byteLength) {
      throw new RangeError(
        `memory range ${address}+${length} is outside the ${this.byteLength}-byte image`,
      );
    }
  }
}
