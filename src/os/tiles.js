/** F6 authority and bounded map transactions; TileDisplay remains the renderer. */
import { TileDisplay } from '../display/tile.js';
import { PixelDisplay } from '../display/pixel.js';
import { bitmapSize } from './bitmap.js';

export const TILE = Object.freeze({
  make:400, state:401, release:402, attach:403, attached:404,
  cellSize:405, setCellSize:406, offsets:407, rowOffset:408, colOffset:409,
  overlap:410, setOverlap:411, cell:412, setCell:413, clear:414,
  scrollX:415, scrollY:416, dimensions:417,
  begin:420, append:421, commit:422, cancel:423, compose:429,
  origin:430, setOrigin:431, patch:432,
});
export const TILE_MUTATIONS = [408,409,411,413,415,416,431];
export const TILE_LIMITS = Object.freeze({ entries:64, cells:16384, axis:4096, offset:1024, chunk:700 });
let nextSet = 0x20000000, nextTransaction = 0x30000000;
/** @typedef {{imageId:number,image:import('../display/tile.js').TileImage,width:number,height:number,owned:boolean,displays:Set<TileDisplay>}} Entry */
export class Tiles {
  /** @param {import('./bitmap.js').Bitmaps} bitmaps backing registry */
  constructor(bitmaps) {
    this.bitmaps = bitmaps;
    /** @type {Map<number,Entry>} */ this.entries = new Map();
    /** @type {Map<TileDisplay,number>} */ this.attachments = new Map();
    /** @type {{id:number,display:TileDisplay,width:number,height:number,values:number[]}|null} */ this.transaction = null;
    /** @type {Map<TileDisplay,Map<string,number>>|null} */ this.shadow = null;
  }
  /** @param {number} id owned set */
  get(id) {
    const entry = this.entries.get(id);
    if (!entry?.owned) throw new Error('stale or foreign tile set');
    return entry;
  }
  /** @param {number} id candidate */
  collect(id) {
    const entry = this.entries.get(id);
    if (entry && !entry.owned && !entry.displays.size) {
      this.bitmaps.drop(entry.imageId);
      this.entries.delete(id);
    }
  }
  /** @param {TileDisplay} display reserve */
  detach(display) {
    const id = this.attachments.get(display);
    display.image = null;
    if (id !== undefined) {
      this.attachments.delete(display);
      this.entries.get(id)?.displays.delete(display);
      this.collect(id);
    }
  }
  reset() {
    this.transaction = null;
    for (const display of this.attachments.keys()) this.detach(display);
    for (const entry of this.entries.values()) this.bitmaps.drop(entry.imageId);
    this.entries.clear();
    this.shadow = null;
  }
  /** Complete packet/source preflight, no canvas allocation.
   * @param {number} target ID @param {number} op operation @param {Uint8Array} bytes payload
   * @param {TileDisplay|null} display current layer @returns {()=>void} effect */
  prepare(target, op, bytes, display, limit = 64) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    /** @param {number} n length */ const size = n => { if (bytes.length !== n) throw new Error('invalid tile packet'); };
    /** @param {number} at offset */ const bool = at => {
      const n = v.getUint32(at,true); if (n > 1) throw new Error('invalid tile boolean'); return n === 1;
    };
    /** @param {number} at offset */ const offset = at => {
      const n = v.getFloat64(at,true);
      if (!Number.isFinite(n) || Math.abs(n) > TILE_LIMITS.offset) throw new Error('tile offset exceeds limits');
      return n;
    };
    if (op === TILE.make) {
      size(16);
      const imageId = v.getUint32(0,true), width = v.getUint32(4,true), height = v.getUint32(8,true);
      bitmapSize(width,height); this.bitmaps.get(imageId);
      if (target !== 1 || v.getUint32(12,true) !== 0 || this.entries.size >= TILE_LIMITS.entries || nextSet >= 0x30000000)
        throw new Error('tile set quota or creation packet');
      return () => {
        const image = this.bitmaps.retain(imageId), id = nextSet++;
        this.entries.set(id,{imageId,image,width,height,owned:true,displays:new Set()});
        v.setUint32(12,id,true);
      };
    }
    if (op === TILE.state || op === TILE.release) {
      const entry = this.get(target);
      if (op === TILE.release) {
        size(0); return () => { entry.owned = false; this.collect(target); };
      }
      size(20); return () => {
        [entry.imageId,entry.width,entry.height,
          Math.max(1,Math.floor(entry.image.width/entry.width)),Math.max(1,Math.floor(entry.image.height/entry.height))]
          .forEach((n,i)=>v.setUint32(i*4,n,true));
      };
    }
    if (op === TILE.compose) return this.compose(target,bytes,limit);
    if (!display) throw new Error('not a tile display');
    if (op === TILE.attach) {
      size(4); const id = v.getUint32(0,true), entry = id === 0 ? null : this.get(id);
      return () => {
        // Validate/retain the new set before dropping the old reserve reference.
        if (entry) entry.displays.add(display);
        const old = this.attachments.get(display);
        if (old !== undefined && old !== id) { this.entries.get(old)?.displays.delete(display); this.collect(old); }
        if (entry) {
          this.attachments.set(display,id);
          display.image = entry.image;
          display.tileSize = {width:entry.width,height:entry.height};
        } else { this.attachments.delete(display); display.image = null; }
      };
    }
    if (op === TILE.attached) { size(4); return () => v.setUint32(0,this.attachments.get(display) ?? 0,true); }
    if (op === TILE.cellSize || op === TILE.dimensions) {
      size(8); return () => {
        v.setUint32(0,op === TILE.cellSize ? display.cellWidth : display.cols,true);
        v.setUint32(4,op === TILE.cellSize ? display.cellHeight : display.rows,true);
      };
    }
    if (op === TILE.setCellSize) {
      size(8); const width = v.getUint32(0,true), height = v.getUint32(4,true);
      bitmapSize(width,height); return () => { display.cellSize = {width,height}; };
    }
    if (op === TILE.offsets) {
      size(16); return () => { v.setFloat64(0,display.oddRowOffset,true); v.setFloat64(8,display.oddColOffset,true); };
    }
    if (op === TILE.origin) {
      size(16); return () => { v.setFloat64(0,display.originX,true); v.setFloat64(8,display.originY,true); };
    }
    if (op === TILE.setOrigin) {
      size(16); const x=v.getFloat64(0,true),y=v.getFloat64(8,true);
      if (!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>1048576||Math.abs(y)>1048576)
        throw new Error('tile origin exceeds finite CSS pixel limits');
      return () => { display.setOrigin(x,y); };
    }
    if (op === TILE.rowOffset || op === TILE.colOffset) {
      size(8); const n = offset(0); return () => { if (op === TILE.rowOffset) display.oddRowOffset = n; else display.oddColOffset = n; };
    }
    if (op === TILE.overlap) { size(4); return () => v.setUint32(0,display.overlap ? 1 : 0,true); }
    if (op === TILE.setOverlap) { size(4); const n = bool(0); return () => { display.overlap = n; }; }
    if (op === TILE.patch) {
      if (bytes.length < 4) throw new Error('invalid world tile patch');
      const count = v.getUint32(0,true);
      if (count > 240 || bytes.length !== 4+count*12) throw new Error('world tile patch bound');
      /** @type {Array<{x:number,y:number,index:number}>} */ const changes = [];
      const seen = new Set();
      for (let i=0;i<count;i++) {
        const at=4+i*12,x=v.getInt32(at,true),y=v.getInt32(at+4,true),index=v.getInt32(at+8,true);
        const k=`${x},${y}`;
        if (x<0||y<0||x>=display._mapWidth||y>=display._mapHeight||index< -1||seen.has(k))
          throw new Error('world tile patch coordinate/index');
        seen.add(k); changes.push({x,y,index});
      }
      // No writes happen until the entire packet has passed validation.
      return () => display.patchMap(changes);
    }
    if (op === TILE.clear) {
      size(0);
      if (this.shadow) this.shadow.set(display,new Map());
      return () => { display.clear(); };
    }
    if (op === TILE.cell) {
      size(12); const x = v.getInt32(0,true), y = v.getInt32(4,true);
      return () => v.setInt32(8,display.cell(x,y) ?? -1,true);
    }
    let cells = display._cells;
    if (this.shadow) {
      if (!this.shadow.has(display)) this.shadow.set(display,new Map(cells));
      cells = /** @type {Map<string,number>} */ (this.shadow.get(display));
    }
    if (op === TILE.setCell) {
      size(12); const x = v.getInt32(0,true), y = v.getInt32(4,true), index = v.getInt32(8,true);
      if (x < 0 || y < 0 || x >= display.cols || y >= display.rows || index < -1) throw new Error('tile cell outside grid or invalid index');
      const key = `${x},${y}`;
      if (index >= 0 && !cells.has(key) && cells.size >= TILE_LIMITS.cells) throw new Error('tile map quota');
      if (this.shadow) { if (index < 0) cells.delete(key); else cells.set(key,index); }
      return () => {
        if (index < 0) display.patchMap([{x,y,index}]);
        else display.setCell(x,y,index);
      };
    }
    if (op === TILE.scrollX || op === TILE.scrollY) {
      size(4); const shift = v.getInt32(0,true);
      for (const key of cells.keys()) {
        const p = key.split(',').map(Number), n = (p[op === TILE.scrollX ? 0 : 1] ?? 0) + shift;
        if (n > 2147483647) throw new Error('tile scroll coordinate overflow');
      }
      if (this.shadow) {
        const moved = new Map();
        for (const [key,index] of cells) {
          const p = key.split(',').map(Number);
          const at = op === TILE.scrollX ? 0 : 1; p[at] = (p[at] ?? 0) + shift;
          if ((p[at] ?? -1) >= 0) moved.set(p.join(','),index);
        }
        this.shadow.set(display,moved);
      }
      return () => { if (op === TILE.scrollX) display.scrollX(shift); else display.scrollY(shift); };
    }
    if (op === TILE.begin) {
      size(12); const width = v.getUint32(0,true), height = v.getUint32(4,true);
      if (target < 1 || v.getUint32(8,true) !== 0 || width > TILE_LIMITS.axis || height > TILE_LIMITS.axis ||
          width*height > TILE_LIMITS.cells || this.transaction || nextTransaction >= 0x40000000) throw new Error('tile map staging quota');
      return () => { const id = nextTransaction++; this.transaction = {id,display,width,height,values:[]}; v.setUint32(8,id,true); };
    }
    const t = this.transaction;
    if (!t || t.display !== display || bytes.length < 4 || v.getUint32(0,true) !== t.id) throw new Error('stale tile map transaction');
    if (op === TILE.append) {
      if (bytes.length < 12 || (bytes.length-8)%4 || bytes.length > 8+TILE_LIMITS.chunk*4 ||
          v.getUint32(4,true) !== t.values.length || t.values.length+(bytes.length-8)/4 > t.width*t.height)
        throw new Error('invalid tile map chunk');
      /** @type {number[]} */ const values = [];
      for (let at = 8; at < bytes.length; at += 4) { const n = v.getInt32(at,true); if (n < -1) throw new Error('invalid tile map index'); values.push(n); }
      return () => { t.values.push(...values); };
    }
    if (op === TILE.cancel) { size(4); return () => { this.transaction = null; }; }
    if (op === TILE.commit) {
      size(4); if (t.values.length !== t.width*t.height) throw new Error('incomplete tile map');
      const replacement = new Map();
      t.values.forEach((n,i) => { if (n >= 0) replacement.set(`${i%t.width},${Math.floor(i/t.width)}`,n); });
      return () => { display.replaceMap(replacement,t.width,t.height); this.transaction = null; };
    }
    throw new Error('unknown tile operation');
  }
  /** Narrow CPU-only composition: final plane is fresh, generic F7 displays are not exposed.
   * @param {number} target sentinel @param {Uint8Array} bytes payload @returns {()=>void} effect */
  compose(target, bytes, limit = 64) {
    const v = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    if (target !== 1 || bytes.length < 16 || v.getUint32(12,true) !== 0) throw new Error('invalid composition');
    const width = v.getUint32(0,true), height = v.getUint32(4,true), count = v.getUint32(8,true);
    this.bitmaps.room(width,height,limit);
    if (count > 64 || bytes.length !== 16+count*36) throw new Error('composition part limit');
    /** @type {{image:ReturnType<import('./bitmap.js').Bitmaps['get']>,p:number[]}[]} */ const parts = [];
    for (let i = 0; i < count; i++) {
      const at = 16+i*36, image = this.bitmaps.get(v.getUint32(at,true));
      const p = Array.from({length:8},(_,j)=>v.getInt32(at+4+j*4,true));
      bitmapSize(p[2] ?? 0,p[3] ?? 0); bitmapSize(p[6] ?? 0,p[7] ?? 0);
      if ((p[4] ?? -1) < 0 || (p[5] ?? -1) < 0) throw new Error('negative composition source');
      parts.push({image,p});
    }
    return () => {
      const buffer = new PixelDisplay({createCanvas:()=>null});
      buffer.layout(/** @type {import('../display/page.js').PageLike} */ ({width,height}));
      for (const {image,p} of parts) buffer.drawImage(image,p[0] ?? 0,p[1] ?? 0,p[2],p[3],p[4],p[5],p[6],p[7]);
      v.setUint32(12,this.bitmaps.add({width,height,data:buffer._data},limit),true);
    };
  }
}
