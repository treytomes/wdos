/** Immutable, owned CPU snapshots. Never serialize these IDs as session data. */
export const BITMAP = Object.freeze({ make: 200, size: 201, pixel: 202, region: 203, screenRegion: 204, release: 205, draw: 206 });
export const BITMAP_LIMITS = Object.freeze({ axis: 4096, pixels: 4194304, entries: 64, bytes: 33554432 });
// Separate from borrowed layer IDs, and never reused across Host bindings.
let nextBitmapId = 0x80000000;

/** @param {number} width width @param {number} height height */
export function bitmapSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > BITMAP_LIMITS.axis || height > BITMAP_LIMITS.axis || width * height > BITMAP_LIMITS.pixels)
    throw new Error('bitmap dimensions exceed limits');
}

export class Bitmaps {
  constructor() {
    /** @type {Map<number, {width: number, height: number, data: Uint8ClampedArray}>} */
    this.entries = new Map();
    /** Retained planes remain quota-counted after ownership release.
     * @type {Map<number, {width:number,height:number,data:Uint8ClampedArray}>} */
    this.retained = new Map();
    /** @type {Map<number, number>} */ this.references = new Map();
    this.bytes = 0;
    this.reservedEntries = 0;
    this.reservedBytes = 0;
  }
  /** @param {number} id opaque ID */
  get(id) {
    const image = this.entries.get(id);
    if (!image) throw new Error('stale or foreign image');
    return image;
  }
  /** Reserve/validate before allocation. @param {number} width width @param {number} height height */
  room(width, height) {
    bitmapSize(width, height);
    if (this.entries.size + this.retained.size + this.reservedEntries >= BITMAP_LIMITS.entries || this.bytes + this.reservedBytes + width * height * 4 > BITMAP_LIMITS.bytes ||
        nextBitmapId > 0xffffffff) throw new Error('bitmap quota exhausted');
  }
  /** Takes sole ownership of a fresh internal buffer.
   * @param {{width:number,height:number,data:Uint8ClampedArray}} image fresh snapshot */
  add(image) {
    this.room(image.width, image.height);
    return this.commit(image, this.reserveID());
  }
  reserveID() {
    if (nextBitmapId > 0xffffffff) throw new Error('bitmap IDs exhausted');
    return nextBitmapId++;
  }
  /** Commit a previously reserved, unpublished ID.
   * @param {{width:number,height:number,data:Uint8ClampedArray}} image fresh snapshot @param {number} id reserved ID */
  commit(image, id) {
    bitmapSize(image.width,image.height);
    if (this.entries.size + this.retained.size + this.reservedEntries >= BITMAP_LIMITS.entries ||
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
  reset() { this.entries.clear(); this.retained.clear(); this.references.clear(); this.bytes = 0; }
  /** Transparent padding outside source, no aliasing.
   * @param {{width:number,height:number,data:Uint8ClampedArray}} source source
   * @param {number} x origin @param {number} y origin @param {number} width width @param {number} height height */
  region(source, x, y, width, height) {
    this.room(width, height);
    const data = new Uint8ClampedArray(width * height * 4);
    const left = Math.max(0, x), right = Math.min(source.width, x + width);
    if (right > left) {
      for (let sy = Math.max(0, y); sy < Math.min(source.height, y + height); sy++) {
        const at = (sy * source.width + left) * 4;
        data.set(source.data.subarray(at, at + (right - left) * 4), ((sy - y) * width + left - x) * 4);
      }
    }
    return this.add({ width, height, data });
  }
}
