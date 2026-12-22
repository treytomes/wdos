// Trusted preview-only codec: filter0 + one fixed-Huffman DEFLATE block.
// One candidate per hash, 32 KiB distances and 258-byte matches bound work.
// No native canvas, Blob, compressed chunk list or resizable output backing.
import { pngSize, pngChunk, pngCrc, decodePng } from '../../src/os/png.js';
export const PREVIEW_PNG_BYTES = 4 * 1024 * 1024;
const LENGTH_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LENGTH_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DISTANCE_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DISTANCE_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
function reversed(value, count) {
  let result = 0;
  for (let i = 0; i < count; i++) { result = (result << 1) | (value & 1); value >>>= 1; }
  return result;
}
export function createPreviewPngCodec(metrics = {}) {
  return {
    encode(plane) {
      pngSize(plane.width, plane.height);
      const stride = plane.width * 4;
      if (!(plane.data instanceof Uint8ClampedArray) || plane.data.length !== stride * plane.height)
        throw new Error('Invalid preview PNG plane');
      const raw = new Uint8Array((stride + 1) * plane.height);
      for (let y = 0; y < plane.height; y++)
        raw.set(plane.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
      const output = new Uint8Array(PREVIEW_PNG_BYTES), view = new DataView(output.buffer);
      output.set([137,80,78,71,13,10,26,10]);
      const header = new Uint8Array(13), headerView = new DataView(header.buffer);
      headerView.setUint32(0, plane.width); headerView.setUint32(4, plane.height);
      header[8] = 8; header[9] = 6;
      output.set(pngChunk('IHDR', header), 8);
      output.set([73,68,65,84], 37); output.set([0x78,0x01], 41);
      let at = 43, pending = 0, count = 0;
      const byte = value => {
        // Reserve Adler32, IDAT CRC and the complete IEND before writing.
        if (at >= PREVIEW_PNG_BYTES - 20) throw new Error('Preview PNG exceeds 4 MiB');
        output[at++] = value;
      };
      const bits = (value, width) => {
        pending |= value << count; count += width;
        while (count >= 8) { byte(pending & 255); pending >>>= 8; count -= 8; }
      };
      const symbol = value => {
        const width = value <= 143 ? 8 : value <= 255 ? 9 : value <= 279 ? 7 : 8;
        const code = value <= 143 ? value + 48 : value <= 255 ? value - 144 + 400 :
          value <= 279 ? value - 256 : value - 280 + 192;
        bits(reversed(code, width), width);
      };
      bits(1, 1); bits(1, 2); // BFINAL=1, BTYPE=01, LSB first.
      const positions = new Int32Array(65536); positions.fill(-1);
      const hash = i => ((raw[i] * 251 + raw[i + 1]) * 251 + raw[i + 2]) & 65535;
      let matches = 0;
      for (let i = 0; i < raw.length;) {
        let size = 0, previous = -1;
        if (i + 2 < raw.length) {
          previous = positions[hash(i)];
          if (previous >= 0 && i - previous <= 32768) {
            const maximum = Math.min(258, raw.length - i);
            while (size < maximum && raw[previous + size] === raw[i + size]) size++;
          }
        }
        if (size >= 3) {
          let length = LENGTH_BASE.length - 1;
          while (LENGTH_BASE[length] > size) length--;
          symbol(257 + length); bits(size - LENGTH_BASE[length], LENGTH_EXTRA[length]);
          const distance = i - previous;
          let code = DISTANCE_BASE.length - 1;
          while (DISTANCE_BASE[code] > distance) code--;
          bits(reversed(code, 5), 5);
          bits(distance - DISTANCE_BASE[code], DISTANCE_EXTRA[code]); matches++;
        } else { symbol(raw[i]); size = 1; }
        for (let j = i; j < i + size && j + 2 < raw.length; j++) positions[hash(j)] = j;
        i += size;
      }
      symbol(256); if (count) byte(pending & 255);
      let a = 1, b = 0;
      for (const value of raw) { a = (a + value) % 65521; b = (b + a) % 65521; }
      view.setUint32(at, ((b << 16) | a) >>> 0); at += 4;
      view.setUint32(33, at - 41);
      view.setUint32(at, pngCrc(output.subarray(37, at))); at += 4;
      output.set(pngChunk('IEND', new Uint8Array()), at); at += 12;
      Object.assign(metrics, { rawBytes: raw.length, encodedBytes: at,
        outputBackingBytes: output.byteLength,
        encoderExplicitBackingBytes: raw.byteLength + output.byteLength + positions.byteLength + 13 + 25 + 12,
        nativeCompressionAllocations: 0, matches });
      // Caller owns the fixed backing until the transaction/result is released.
      return output.subarray(0, at);
    },
    async decode(bytes, live = () => true) {
      if (!(bytes instanceof Uint8Array) || bytes.length > PREVIEW_PNG_BYTES)
        throw new Error('Preview PNG exceeds 4 MiB');
      if (!live()) throw new Error('cancelled preview PNG decode');
      const plane = await decodePng(bytes);
      if (!live()) throw new Error('cancelled preview PNG decode');
      return plane;
    },
  };
}
