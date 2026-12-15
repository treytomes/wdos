/** RFC1951 decoder with exact input consumption, 32KiB history and 4KiB output.
 * The generator suspends only for more input or an owned output chunk. No DOM,
 * Node codecs, whole-input buffering or permissive trailing-data behavior.
 */
const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let n = i;
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  CRC[i] = n >>> 0;
}
/** @typedef {{counts:Uint16Array, symbols:Uint16Array, longest:number}} Tree */
/** @param {Uint8Array} lengths @param {'literal'|'distance'|'codes'} kind @returns {Tree} */
function huffman(lengths, kind) {
  const counts = new Uint16Array(16);
  let used = 0, longest = 0;
  for (const n of lengths) {
    if (n > 15) throw new Error('invalid Huffman length');
    if (n) { counts[n] = (counts[n] ?? 0) + 1; used++; longest = Math.max(longest,n); }
  }
  if (kind === 'literal' && !lengths[256]) throw new Error('missing Huffman end-of-block symbol');
  if (!used && kind !== 'distance') throw new Error('empty Huffman alphabet');
  let left = 1;
  for (let n = 1; n <= 15; n++) {
    left = left * 2 - (counts[n] ?? 0);
    if (left < 0) throw new Error('oversubscribed Huffman tree');
  }
  if (left > 0 && used && (kind === 'codes' || used !== 1 || longest !== 1))
    throw new Error('incomplete Huffman tree');
  const offsets = new Uint16Array(16), symbols = new Uint16Array(used);
  for (let n = 1; n < 15; n++) offsets[n+1] = (offsets[n] ?? 0) + (counts[n] ?? 0);
  for (let i = 0; i < lengths.length; i++) {
    const n = lengths[i] ?? 0;
    if (n) { const at = offsets[n] ?? 0; symbols[at] = i; offsets[n] = at + 1; }
  }
  return {counts,symbols,longest};
}
const FIXED = new Uint8Array(288);
for (let i = 0; i < 288; i++) FIXED[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
const FIXED_TREES = [huffman(FIXED,'literal'),huffman(new Uint8Array(32).fill(5),'distance')];
const ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
const LENGTH = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LENGTH_BITS = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_BITS = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
export class Inflate {
  #input = new Uint8Array(0);
  #at = 0;
  #supplied = 0;
  #consumed = 0;
  #compressed;
  #expected;
  #crcExpected;
  #method;
  #bits = 0;
  #nbits = 0;
  #crc = 0xffffffff;
  #produced = 0;
  #history = new Uint8Array(32768);
  #chunk = new Uint8Array(4096);
  #fill = 0;
  #waiting = false;
  #done = false;
  /** @type {Generator<Uint8Array|null,void,unknown>} */ #decoder;
  /** @param {{compressed:number,expected:number,crc:number,limit:number,method:number}} config */
  constructor({compressed,expected,crc,limit,method}) {
    for (const n of [compressed,expected,limit])
      if (!Number.isSafeInteger(n) || n < 0 || n > 2147483647) throw new Error('invalid payload limit');
    if (expected > limit) throw new Error('expanded size exceeds output limit');
    if (!Number.isInteger(crc) || crc < 0 || crc > 0xffffffff) throw new Error('invalid CRC-32');
    if (method !== 0 && method !== 8) throw new Error('unsupported payload method');
    if (method === 0 && compressed !== expected) throw new Error('stored entry sizes differ');
    this.#compressed=compressed; this.#expected=expected; this.#crcExpected=crc; this.#method=method;
    this.#decoder = this.#decode();
  }
  get done() { return this.#done; }
  get canWrite() { return !this.#done && this.#input.length-this.#at<65536; }
  /** @param {Uint8Array} bytes */
  write(bytes) {
    if (this.#done) throw new Error('decoder already complete');
    const remaining=this.#input.length-this.#at;
    if (remaining+bytes.length > 65536) throw new Error('input chunk limit');
    if (this.#supplied + bytes.length > this.#compressed) throw new Error('excess bytes after DEFLATE stream');
    const queued=new Uint8Array(remaining+bytes.length);
    queued.set(this.#input.subarray(this.#at)); queued.set(bytes,remaining);
    this.#input = queued; this.#at=0; this.#supplied += bytes.length;
  }
  /** One output chunk, null when more input is needed or completion reached.
   * @returns {Uint8Array|null} */
  pull() {
    if (this.#done || (this.#waiting && this.#at === this.#input.length)) return null;
    const step = this.#decoder.next();
    this.#done = step.done === true;
    this.#waiting = !step.done && step.value === null;
    return step.done ? null : step.value;
  }
  /** @returns {Generator<null,number,unknown>} */
  *#byte() {
    while (this.#at === this.#input.length) {
      if (this.#consumed === this.#compressed) throw new Error('truncated DEFLATE stream');
      yield null;
    }
    this.#consumed++;
    return /** @type {number} */ (this.#input[this.#at++]);
  }
  /** @param {number} n @returns {Generator<null,number,unknown>} */
  *#take(n) {
    while (this.#nbits < n) {
      this.#bits |= (yield* this.#byte()) << this.#nbits;
      this.#nbits += 8;
    }
    const value = this.#bits & ((1 << n) - 1);
    this.#bits >>>= n; this.#nbits -= n;
    return value;
  }
  /** @param {Tree} tree @returns {Generator<null,number,unknown>} */
  *#symbol(tree) {
    if (!tree.longest) throw new Error('empty distance tree used');
    let code=0, first=0, index=0;
    for (let n=1; n<=tree.longest; n++) {
      code += yield* this.#take(1);
      const count=tree.counts[n] ?? 0, at=code-first;
      if (at>=0 && at<count) return /** @type {number} */ (tree.symbols[index+at]);
      code *= 2; first=(first+count)*2; index+=count;
    }
    throw new Error('invalid Huffman code');
  }
  /** @returns {Generator<null,Tree[],unknown>} */
  *#dynamic() {
    const nlit=257+(yield* this.#take(5)), ndist=1+(yield* this.#take(5)), ncode=4+(yield* this.#take(4));
    if (nlit>286) throw new Error('reserved literal alphabet size');
    const codes = new Uint8Array(19), lengths = new Uint8Array(nlit+ndist);
    for (let i=0; i<ncode; i++) codes[/** @type {number} */ (ORDER[i])] = yield* this.#take(3);
    const tree=huffman(codes,'codes');
    for (let at=0; at<lengths.length;) {
      const symbol=yield* this.#symbol(tree);
      let value=symbol, repeat=1;
      if (symbol===16) {
        if (!at) throw new Error('repeat before first code length');
        value=lengths[at-1] ?? 0; repeat=3+(yield* this.#take(2));
      } else if (symbol===17) { value=0; repeat=3+(yield* this.#take(3)); }
      else if (symbol===18) { value=0; repeat=11+(yield* this.#take(7)); }
      if (at+repeat>lengths.length) throw new Error('code-length repeat overrun');
      lengths.fill(value,at,at+repeat); at+=repeat;
    }
    return [huffman(lengths.subarray(0,nlit),'literal'),huffman(lengths.subarray(nlit),'distance')];
  }
  /** @param {number} byte @returns {Uint8Array|null} */
  #emit(byte) {
    if (this.#produced>=this.#expected) throw new Error('expanded size exceeds declared size or limit');
    this.#history[this.#produced++ & 32767]=byte;
    this.#crc=((this.#crc>>>8) ^ (CRC[(this.#crc ^ byte)&255] ?? 0)) >>> 0;
    this.#chunk[this.#fill++]=byte;
    if (this.#fill<4096) return null;
    const chunk=this.#chunk; this.#chunk=new Uint8Array(4096); this.#fill=0;
    return chunk;
  }
  /** @param {Tree[]} trees @returns {Generator<Uint8Array|null,void,unknown>} */
  *#coded(trees) {
    for (;;) {
      const symbol=yield* this.#symbol(/** @type {Tree} */ (trees[0]));
      if (symbol<256) { const chunk=this.#emit(symbol); if (chunk) yield chunk; }
      else if (symbol===256) return;
      else {
        if (symbol>285) throw new Error('reserved DEFLATE length symbol');
        const at=symbol-257, length=(LENGTH[at] ?? 0)+(yield* this.#take(LENGTH_BITS[at] ?? 0));
        const d=yield* this.#symbol(/** @type {Tree} */ (trees[1]));
        if (d>29) throw new Error('reserved DEFLATE distance symbol');
        const distance=(DIST[d] ?? 0)+(yield* this.#take(DIST_BITS[d] ?? 0));
        if (distance<1 || distance>Math.min(32768,this.#produced)) throw new Error('invalid DEFLATE distance');
        for (let i=0; i<length; i++) {
          const chunk=this.#emit(this.#history[(this.#produced-distance)&32767] ?? 0);
          if (chunk) yield chunk;
        }
      }
    }
  }
  /** @returns {Generator<Uint8Array|null,void,unknown>} */
  *#decode() {
    if (this.#method===0) {
      while (this.#consumed<this.#compressed) {
        const chunk=this.#emit(yield* this.#byte()); if (chunk) yield chunk;
      }
    } else {
      let final;
      do {
        final=yield* this.#take(1);
        const kind=yield* this.#take(2);
        if (kind===0) {
          this.#bits=0; this.#nbits=0;
          const length=yield* this.#take(16), inverse=yield* this.#take(16);
          if (length+inverse!==65535) throw new Error('invalid stored DEFLATE length');
          for (let i=0; i<length; i++) { const chunk=this.#emit(yield* this.#take(8)); if (chunk) yield chunk; }
        } else if (kind===1) yield* this.#coded(FIXED_TREES);
        else if (kind===2) yield* this.#coded(yield* this.#dynamic());
        else throw new Error('reserved DEFLATE block type');
      } while (!final);
      if (this.#consumed!==this.#compressed) throw new Error('excess bytes after DEFLATE stream');
    }
    if (this.#produced!==this.#expected) throw new Error('expanded size mismatch');
    if (((this.#crc ^ 0xffffffff) >>> 0)!==this.#crcExpected) throw new Error('payload CRC-32 mismatch');
    if (this.#fill) yield this.#chunk.slice(0,this.#fill);
  }
}
