/** Immutable, owned CPU snapshots. Never serialize these IDs as session data. */
export const BITMAP = Object.freeze({ make: 200, size: 201, pixel: 202, region: 203, screenRegion: 204, release: 205, draw: 206,
  // rgba->image's staged upload (TODO.md, Track I, I5; docs/raster.md).
  begin: 209, append: 210, commit: 211, cancel: 212 });
/** Pixel bytes in one 210 chunk: the 2992-byte payload less its 8-byte header, whole pixels. */
export const UPLOAD_CHUNK = 2984;
export const BITMAP_LIMITS = Object.freeze({ axis: 4096, pixels: 4194304, entries: 64, bytes: 33554432 });
// Separate from borrowed layer IDs, and never reused across Host bindings.
let nextBitmapId = 0x80000000;

/** @param {number} width width @param {number} height height */
export function bitmapSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > BITMAP_LIMITS.axis || height > BITMAP_LIMITS.axis || width * height > BITMAP_LIMITS.pixels)
    throw new Error('bitmap dimensions exceed limits');
}

/** @param {{maxBitmapEntries?:unknown}} options */
export function bitmapMaximum(options) {
  const value = Object.hasOwn(options, 'maxBitmapEntries') ? options.maxBitmapEntries : undefined;
  if (value === undefined) return 256;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 256)
    throw new RangeError('maxBitmapEntries must be an integer from 1 to 256');
  return value;
}

export class Bitmaps {
  #maximum;
  get maximum() { return this.#maximum; }
  /** @param {number} [requested] session request, not host authority */
  effective(requested = 64) {
    if (!Number.isInteger(requested) || requested < 1 || requested > 256) throw new RangeError('invalid bitmap-limit');
    return Math.min(this.#maximum, requested);
  }
  constructor(maxBitmapEntries = 256) {
    this.#maximum = bitmapMaximum({maxBitmapEntries});
    /** @type {Map<number, {width: number, height: number, data: Uint8ClampedArray}>} */
    this.entries = new Map();
    /** Retained planes remain quota-counted after ownership release.
     * @type {Map<number, {width:number,height:number,data:Uint8ClampedArray}>} */
    this.retained = new Map();
    /** @type {Map<number, number>} */ this.references = new Map();
    this.bytes = 0;
    this.reservedEntries = 0;
    this.reservedBytes = 0;
    /** rgba->image's one open upload. @type {{id:number,width:number,height:number,data:Uint8ClampedArray,filled:number}|null} */
    this.upload = null;
  }
  /** @param {number} id opaque ID */
  get(id) {
    const image = this.entries.get(id);
    if (!image) throw new Error('stale or foreign image');
    return image;
  }
  /** Reserve/validate before allocation. @param {number} width width @param {number} height height */
  room(width, height, limit = 64) {
    bitmapSize(width, height);
    if (this.entries.size + this.retained.size + this.reservedEntries >= this.effective(limit) || this.bytes + this.reservedBytes + width * height * 4 > BITMAP_LIMITS.bytes ||
        nextBitmapId > 0xffffffff) throw new Error('bitmap quota exhausted');
  }
  /** Takes sole ownership of a fresh internal buffer.
   * @param {{width:number,height:number,data:Uint8ClampedArray}} image fresh snapshot */
  add(image, limit = 64) {
    this.room(image.width, image.height, limit);
    return this.commit(image, this.reserveID(), limit);
  }
  reserveID() {
    if (nextBitmapId > 0xffffffff) throw new Error('bitmap IDs exhausted');
    return nextBitmapId++;
  }
  /** Commit a previously reserved, unpublished ID.
   * @param {{width:number,height:number,data:Uint8ClampedArray}} image fresh snapshot @param {number} id reserved ID */
  commit(image, id, limit = 64) {
    bitmapSize(image.width,image.height);
    if (this.entries.size + this.retained.size + this.reservedEntries >= this.effective(limit) ||
        this.bytes + this.reservedBytes + image.data.length > BITMAP_LIMITS.bytes ||
        image.data.length !== image.width * image.height * 4 || this.entries.has(id)) throw new Error('invalid bitmap commit');
    this.entries.set(id, image);
    this.bytes += image.data.byteLength;
    return id;
  }
  /** @param {number} id owned ID */
  release(id) {
    const image = this.get(id);
    this.entries.delete(id);
    if (this.references.has(id)) this.retained.set(id, image);
    else this.bytes -= image.data.byteLength;
  }
  /** @param {number} id live owned source */
  retain(id) {
    const image = this.get(id);
    this.references.set(id, (this.references.get(id) ?? 0) + 1);
    return image;
  }
  /** @param {number} id dependency being removed */
  drop(id) {
    const count = this.references.get(id);
    if (!count) throw new Error('missing bitmap dependency');
    if (count > 1) this.references.set(id, count - 1);
    else {
      this.references.delete(id);
      const image = this.retained.get(id);
      if (image) { this.retained.delete(id); this.bytes -= image.data.byteLength; }
    }
  }
  reset() {
    this.entries.clear(); this.retained.clear(); this.references.clear(); this.bytes = 0;
    this.upload = null; this.reservedEntries = 0; this.reservedBytes = 0;
  }
  /** Begin rgba->image's upload: quota reserved now, the ID published only by commit.
   * At most one upload is open; another begin is refused until it commits or cancels.
   * @param {number} width width @param {number} height height @returns {number} the reserved ID */
  begin(width, height, limit = 64) {
    if (this.upload) throw new Error('an image upload is already open');
    this.room(width, height, limit);
    const id = this.reserveID();
    this.upload = { id, width, height, data: new Uint8ClampedArray(width * height * 4), filled: 0 };
    this.reservedEntries += 1; this.reservedBytes += width * height * 4;
    return id;
  }
  /** The open upload for id, or an error. @param {number} id reserved ID */
  open(id) {
    if (!this.upload || this.upload.id !== id) throw new Error('stale image upload');
    return this.upload;
  }
  /** End the open upload, publishing it when commit. @param {number} id reserved ID @param {boolean} commit publish */
  finish(id, commit) {
    const upload = this.open(id);
    this.upload = null; this.reservedEntries -= 1; this.reservedBytes -= upload.data.length;
    if (commit) this.commit({ width: upload.width, height: upload.height, data: upload.data }, id, this.maximum);
  }
  /** Transparent padding outside source, no aliasing.
   * @param {{width:number,height:number,data:Uint8ClampedArray}} source source
   * @param {number} x origin @param {number} y origin @param {number} width width @param {number} height height */
  region(source, x, y, width, height, limit = 64) {
    this.room(width, height, limit);
    const data = new Uint8ClampedArray(width * height * 4);
    const left = Math.max(0, x), right = Math.min(source.width, x + width);
    if (right > left) {
      for (let sy = Math.max(0, y); sy < Math.min(source.height, y + height); sy++) {
        const at = (sy * source.width + left) * 4;
        data.set(source.data.subarray(at, at + (right - left) * 4), ((sy - y) * width + left - x) * 4);
      }
    }
    return this.add({ width, height, data }, limit);
  }
}
