/** Streaming host-side SHA-256. Fixed typed buffers; no retained input or WASM ABI. */
const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);
/** @param {number} n @param {number} bits */
const rotr = (n, bits) => (n >>> bits) | (n << (32 - bits));
export class Sha256 {
  #h = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  #w = new Uint32Array(64);
  #buffer = new Uint8Array(64);
  #fill = 0;
  #bytes = 0;
  /** @type {string | null} */ #digest = null;
  /** @param {Uint8Array} bytes */
  update(bytes) {
    if (this.#digest !== null) throw new Error('SHA-256 already sealed');
    this.#bytes += bytes.length;
    for (let at = 0; at < bytes.length;) {
      const n = Math.min(64 - this.#fill, bytes.length - at);
      this.#buffer.set(bytes.subarray(at, at + n), this.#fill);
      this.#fill += n; at += n;
      if (this.#fill === 64) { this.#block(); this.#fill = 0; }
    }
  }
  /** @returns {string} lowercase hexadecimal digest */
  digest() {
    if (this.#digest !== null) return this.#digest;
    this.#buffer[this.#fill++] = 128;
    if (this.#fill > 56) { this.#buffer.fill(0, this.#fill); this.#block(); this.#fill = 0; }
    this.#buffer.fill(0, this.#fill, 56);
    const view = new DataView(this.#buffer.buffer);
    view.setUint32(56, Math.floor(this.#bytes / 0x20000000), false);
    view.setUint32(60, (this.#bytes * 8) >>> 0, false);
    this.#block();
    this.#digest = Array.from(this.#h, word => word.toString(16).padStart(8, '0')).join('');
    return this.#digest;
  }
  #block() {
    const w = this.#w, h = this.#h, view = new DataView(this.#buffer.buffer);
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(i * 4, false);
    for (let i = 16; i < 64; i++) {
      const x = /** @type {number} */ (w[i - 15]), y = /** @type {number} */ (w[i - 2]);
      w[i] = ((rotr(x,7) ^ rotr(x,18) ^ (x >>> 3)) + (rotr(y,17) ^ rotr(y,19) ^ (y >>> 10)) +
        /** @type {number} */ (w[i - 16]) + /** @type {number} */ (w[i - 7])) >>> 0;
    }
    let [a,b,c,d,e,f,g,j] = /** @type {[number,number,number,number,number,number,number,number]} */ (Array.from(h));
    for (let i = 0; i < 64; i++) {
      const t1 = (j + (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) + ((e & f) ^ (~e & g)) +
        /** @type {number} */ (K[i]) + /** @type {number} */ (w[i])) >>> 0;
      const t2 = ((rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      j=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    const values = [a,b,c,d,e,f,g,j];
    for (let i = 0; i < 8; i++) h[i] = (/** @type {number} */ (h[i]) + /** @type {number} */ (values[i])) >>> 0;
  }
}
