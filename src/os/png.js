/** PNG-only bitmap codec. No filesystem, browser fetch or Node imports. */
export const PNG_LIMITS = Object.freeze({ encoded: 8388608, pixels: 1048576, axis: 4096, chunks: 256, blocks:4096, staging: 67108864 });
const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const channels = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let n = i;
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
/** @param {Uint8Array} bytes bytes */
export function pngCrc(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crcTable[(crc ^ byte) & 255] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
/** @param {number} width width @param {number} height height */
export function pngSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > PNG_LIMITS.axis || height > PNG_LIMITS.axis || width * height > PNG_LIMITS.pixels)
    throw new Error('PNG dimensions exceed 4096/axis or 1048576 pixels');
}
/** Validate encoded structure and CRC BEFORE inflation/native decode.
 * @param {Uint8Array} bytes owned encoded PNG */
export function inspectPng(bytes) {
  if (bytes.length > PNG_LIMITS.encoded || bytes.length < 45 || !SIGNATURE.every((b, i) => bytes[i] === b))
    throw new Error('not a bounded PNG');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let at = 8, count = 0, width = 0, height = 0, type = -1, bpp = 0, ended = false, idatEnded = false;
  /** @type {Uint8Array[]} */ const data = [];
  /** @type {Uint8Array | null} */ let palette = null, alpha = null;
  while (at < bytes.length) {
    if (++count > PNG_LIMITS.chunks || at + 12 > bytes.length) throw new Error('PNG chunk limit/truncation');
    const size = view.getUint32(at), end = at + 12 + size;
    if (end > bytes.length) throw new Error('truncated PNG chunk');
    const nameBytes = bytes.subarray(at + 4, at + 8);
    if (!nameBytes.every(b => (b >= 65 && b <= 90) || (b >= 97 && b <= 122)) || ((nameBytes[2] ?? 0) & 32))
      throw new Error('invalid PNG chunk name');
    const name = String.fromCharCode(...nameBytes), body = bytes.subarray(at + 8, end - 4);
    if (pngCrc(bytes.subarray(at + 4, end - 4)) !== view.getUint32(end - 4)) throw new Error('PNG CRC mismatch');
    if (count === 1 && name !== 'IHDR') throw new Error('PNG must start with IHDR');
    if (data.length && name !== 'IDAT') idatEnded = true;
    if (name === 'IHDR') {
      if (count !== 1 || size !== 13) throw new Error('invalid PNG IHDR');
      const header = new DataView(body.buffer, body.byteOffset, body.length);
      width = header.getUint32(0); height = header.getUint32(4); type = body[9] ?? -1; bpp = channels.get(type) ?? 0;
      pngSize(width, height);
      if (body[8] !== 8 || !bpp || body[10] !== 0 || body[11] !== 0 || body[12] !== 0)
        throw new Error('PNG supports only 8-bit noninterlaced gray/RGB/indexed/gray-alpha/RGBA');
    } else if (name === 'PLTE') {
      if (palette || data.length || !size || size % 3 || size > 768 || type === 0 || type === 4) throw new Error('invalid PNG palette');
      palette = body;
    } else if (name === 'tRNS') {
      if (alpha || data.length || (type === 3 ? !palette || !size || size > palette.length / 3 :
          type === 0 ? size !== 2 || body[0] !== 0 : type === 2 ? size !== 6 || body[0] !== 0 || body[2] !== 0 || body[4] !== 0 : true))
        throw new Error('invalid PNG transparency');
      alpha = body;
    } else if (name === 'IDAT') {
      if (idatEnded || (type === 3 && !palette)) throw new Error('invalid PNG IDAT order');
      data.push(body);
    } else if (name === 'IEND') {
      if (size || !data.length || end !== bytes.length) throw new Error('invalid PNG end');
      ended = true; at = end; break;
    } else {
      // No compressed profiles/text or APNG: native decoders must not inflate
      // unbounded auxiliary payloads after our bounded IDAT preflight.
      const lengths = new Map([['gAMA', 4], ['cHRM', 32], ['sRGB', 1], ['pHYs', 9]]);
      if (!((lengths.has(name) && size === lengths.get(name)) || (name === 'tEXt' && size <= 4096)))
        throw new Error('unsupported PNG ancillary/critical chunk');
    }
    at = end;
  }
  if (!ended) throw new Error('PNG has no IEND');
  return { width, height, type, bpp, palette, alpha, data, rawBytes: (width * bpp + 1) * height };
}
/** @param {Uint8Array} encoded zlib stream @param {number} expected exact output size */
export function inflatePng(encoded, expected) {
  if (!Number.isInteger(expected) || expected < 1 || expected > PNG_LIMITS.pixels * 4 + PNG_LIMITS.axis ||
      encoded.length < 6 || encoded.length > PNG_LIMITS.encoded) throw new Error('invalid PNG zlib bounds');
  const cmf=encoded[0]??0,flg=encoded[1]??0;
  if ((cmf&15)!==8 || cmf>>>4>7 || ((cmf<<8)|flg)%31 || flg&32) throw new Error('unsupported PNG zlib header');
  const end=encoded.length-4,raw=new Uint8Array(expected);
  let bit=16,at=0;
  /** @param {number} n bit count */
  const bits=n=>{
    if(bit+n>end*8)throw new Error('truncated PNG deflate');
    let v=0;
    for(let k=0;k<n;k++,bit++)v|=((encoded[bit>>>3]??0) >>> (bit&7)&1)<<k;
    return v;
  };
  /** Canonical Huffman codes; tables bounded by the DEFLATE alphabets.
   * @param {number[]} lengths code lengths */
  const tree=lengths=>{
    const counts=new Array(16).fill(0),next=new Array(16).fill(0);
    /** @type {Map<number,number>} */const codes=new Map();
    for(const n of lengths){if(n<0||n>15)throw new Error('invalid PNG Huffman length');if(n)counts[n]++;}
    let code=0,left=1;
    for(let n=1;n<=15;n++){left=left*2-counts[n];if(left<0)throw new Error('oversubscribed PNG Huffman tree');code=(code+counts[n-1])<<1;next[n]=code;}
    lengths.forEach((n,symbol)=>{if(n)codes.set((1<<n)|next[n]++,symbol);});
    return ()=>{
      let code=0;
      for(let n=1;n<=15;n++){code=code*2+bits(1);const value=codes.get((1<<n)|code);if(value!==undefined)return value;}
      throw new Error('invalid PNG Huffman code');
    };
  };
  const lengthBase=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const lengthExtra=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const distanceBase=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const distanceExtra=[0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  let final=0,blocks=0;
  do {
    if(++blocks>PNG_LIMITS.blocks)throw new Error('PNG DEFLATE block limit');
    final=bits(1);const type=bits(2);
    if(type===0) {
      bit=(bit+7)&~7;const size=bits(16),inverse=bits(16);
      if((size^inverse)!==65535 || size>expected-at || bit+size*8>end*8)throw new Error('invalid/bomb PNG stored block');
      raw.set(encoded.subarray(bit>>>3,(bit>>>3)+size),at);at+=size;bit+=size*8;continue;
    }
    /** @type {number[]} */let literalLengths,distLengths;
    if(type===1) {
      literalLengths=Array.from({length:288},(_,n)=>n<144?8:n<256?9:n<280?7:8);
      distLengths=new Array(32).fill(5);
    } else if(type===2) {
      const literals=bits(5)+257,distances=bits(5)+1,count=bits(4)+4;
      if(literals>286)throw new Error('invalid PNG literal alphabet');
      const canonical=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
      const codeLengths=new Array(19).fill(0);
      for(let n=0;n<count;n++)codeLengths[canonical[n]??0]=bits(3);
      const readLength=tree(codeLengths);
      /** @type {number[]} */ const lengths=[];
      while(lengths.length<literals+distances) {
        const n=readLength();
        if(n<=15)lengths.push(n);
        else {
          const repeat=n===16?bits(2)+3:n===17?bits(3)+3:n===18?bits(7)+11:0;
          if(!repeat || (n===16&&!lengths.length) || repeat>literals+distances-lengths.length)throw new Error('invalid PNG code repeat');
          const value=n===16?lengths[lengths.length-1]??0:0;
          for(let k=0;k<repeat;k++)lengths.push(value);
        }
      }
      literalLengths=lengths.slice(0,literals);distLengths=lengths.slice(literals);
      if(!literalLengths[256])throw new Error('PNG deflate has no end code');
    } else throw new Error('invalid PNG deflate block');
    const literal=tree(literalLengths),distance=tree(distLengths);
    for(;;) {
      const n=literal();
      if(n<256){if(at>=expected)throw new Error('PNG inflation exceeds plane');raw[at++]=n;continue;}
      if(n===256)break;
      if(n>285)throw new Error('invalid PNG length code');
      const size=(lengthBase[n-257]??0)+bits(lengthExtra[n-257]??0),d=distance();
      if(d>29)throw new Error('invalid PNG distance code');
      const back=(distanceBase[d]??0)+bits(distanceExtra[d]??0);
      if(back>at || back>32768 || size>expected-at)throw new Error('invalid/bomb PNG match');
      for(let k=0;k<size;k++){raw[at]=raw[at-back]??0;at++;}
    }
  } while(!final);
  if(at!==expected || Math.ceil(bit/8)!==end)throw new Error('PNG deflate length/trailing data mismatch');
  let a=1,b=0;for(const byte of raw){a=(a+byte)%65521;b=(b+a)%65521;}
  if(new DataView(encoded.buffer,encoded.byteOffset,encoded.length).getUint32(end)!==(((b<<16)|a)>>>0))
    throw new Error('PNG zlib checksum mismatch');
  return raw;
}
/** @typedef {{width:number,height:number,data:Uint8ClampedArray}} BitmapPlane */
/** @typedef {{decode:(bytes:Uint8Array,live?:()=>boolean)=>Promise<BitmapPlane>,encode:(image:BitmapPlane)=>Uint8Array|Promise<Uint8Array>}} PngCodec */
/** @param {Uint8Array} bytes owned PNG
 * @param {(bytes:Uint8Array, expected:number)=>Uint8Array|Promise<Uint8Array>} [inflate] bounded inflater */
export async function decodePng(bytes, inflate = inflatePng) {
  const png = inspectPng(bytes);
  const encoded = new Uint8Array(png.data.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const chunk of png.data) { encoded.set(chunk, at); at += chunk.length; }
  const filtered = await inflate(encoded, png.rawBytes);
  if (filtered.length !== png.rawBytes) throw new Error('PNG inflation size mismatch');
  const stride = png.width * png.bpp, raw = new Uint8Array(stride * png.height);
  for (let y = 0; y < png.height; y++) {
    const filter = filtered[y * (stride + 1)] ?? 255;
    if (filter > 4) throw new Error('invalid PNG filter');
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x, left = x >= png.bpp ? raw[i - png.bpp] ?? 0 : 0;
      const up = y ? raw[i - stride] ?? 0 : 0, corner = y && x >= png.bpp ? raw[i - stride - png.bpp] ?? 0 : 0;
      const estimate = left + up - corner, a = Math.abs(estimate - left), b = Math.abs(estimate - up), c = Math.abs(estimate - corner);
      const prediction = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ?
        Math.floor((left + up) / 2) : a <= b && a <= c ? left : b <= c ? up : corner;
      raw[i] = ((filtered[y * (stride + 1) + x + 1] ?? 0) + prediction) & 255;
    }
  }
  const data = new Uint8ClampedArray(png.width * png.height * 4);
  for (let p = 0; p < png.width * png.height; p++) {
    const i = p * png.bpp, out = p * 4;
    let r = 0, g = 0, b = 0, a = 255;
    if (png.type === 3) {
      const index = raw[i] ?? 0;
      if (!png.palette || index * 3 + 2 >= png.palette.length) throw new Error('PNG palette index out of range');
      r = png.palette[index * 3] ?? 0; g = png.palette[index * 3 + 1] ?? 0; b = png.palette[index * 3 + 2] ?? 0;
      a = png.alpha?.[index] ?? 255;
    } else if (png.type === 0 || png.type === 4) {
      r = g = b = raw[i] ?? 0;
      if (png.type === 4) a = raw[i + 1] ?? 0;
      else if (png.alpha && r === png.alpha[1]) a = 0;
    } else {
      r = raw[i] ?? 0; g = raw[i + 1] ?? 0; b = raw[i + 2] ?? 0;
      if (png.type === 6) a = raw[i + 3] ?? 0;
      else if (png.alpha && r === png.alpha[1] && g === png.alpha[3] && b === png.alpha[5]) a = 0;
    }
    data.set([r, g, b, a], out);
  }
  return { width: png.width, height: png.height, data };
}
/** @param {string} name chunk name @param {Uint8Array} body data */
export function pngChunk(name, body) {
  const bytes = new Uint8Array(body.length + 12), view = new DataView(bytes.buffer);
  view.setUint32(0, body.length);
  bytes.set([...name].map(c => c.charCodeAt(0)), 4); bytes.set(body, 8);
  view.setUint32(bytes.length - 4, pngCrc(bytes.subarray(4, bytes.length - 4)));
  return bytes;
}
/** Deterministic filter0, RGBA8, stored-DEFLATE PNG, preserving hidden RGB.
 * @param {BitmapPlane} image immutable snapshot */
export function encodePng(image) {
  pngSize(image.width, image.height);
  if (!(image.data instanceof Uint8ClampedArray) || image.data.length !== image.width * image.height * 4) throw new Error('invalid PNG source plane');
  const stride = image.width * 4, raw = new Uint8Array((stride + 1) * image.height);
  for (let y = 0; y < image.height; y++) raw.set(image.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const blocks = Math.ceil(raw.length / 65535), zlib = new Uint8Array(raw.length + blocks * 5 + 6);
  zlib.set([0x78, 0x01]); let at = 2, a = 1, b = 0;
  for (let i = 0; i < raw.length; i += 65535) {
    const size = Math.min(65535, raw.length - i);
    zlib[at++] = i + size === raw.length ? 1 : 0;
    const view = new DataView(zlib.buffer); view.setUint16(at, size, true); view.setUint16(at + 2, size ^ 65535, true); at += 4;
    zlib.set(raw.subarray(i, i + size), at); at += size;
  }
  for (const byte of raw) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  new DataView(zlib.buffer).setUint32(at, ((b << 16) | a) >>> 0);
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, image.width); view.setUint32(4, image.height); header[8] = 8; header[9] = 6;
  const parts = [SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', zlib), pngChunk('IEND', new Uint8Array())];
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.length; }
  if (bytes.length > PNG_LIMITS.encoded) throw new Error('encoded PNG exceeds limit');
  return bytes;
}
/** @param {number} width width @param {number} height height */
function canvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = width; c.height = height; return c; }
  throw new Error('PNG native readback canvas unavailable');
}
/** Native decode is preceded by full bounded portable inflation/filter validation.
 * @param {{inflate?:(bytes:Uint8Array,expected:number)=>Uint8Array|Promise<Uint8Array>,
 * bitmap?:typeof createImageBitmap|null, canvas?:typeof canvas}} [options] trusted codec injection
 * @returns {PngCodec} codec */
export function createPngCodec(options = {}) {
  const bitmap = options.bitmap === undefined ? (typeof createImageBitmap === 'function' ? createImageBitmap : null) : options.bitmap;
  return {
    encode: encodePng,
    async decode(bytes, live = () => true) {
      const portable = await decodePng(bytes, options.inflate);
      if(!live())throw new Error('cancelled PNG decode');
      if (!bitmap) return portable;
      const native = await bitmap(new Blob([bytes.slice().buffer], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      let surface;
      try {
        if(!live())throw new Error('cancelled native PNG decode');
        if (native.width !== portable.width || native.height !== portable.height) throw new Error('PNG native size mismatch');
        surface = (options.canvas ?? canvas)(native.width, native.height);
        const context = surface.getContext('2d');
        if (!context || !('getImageData' in context)) throw new Error('PNG readback unavailable');
        context.drawImage(native, 0, 0);
        const data = context.getImageData(0, 0, native.width, native.height).data.slice();
        return { width: native.width, height: native.height, data };
      } finally { native.close(); if (surface) { surface.width = 0; surface.height = 0; } }
    },
  };
}
