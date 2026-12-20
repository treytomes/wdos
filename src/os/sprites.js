/** Host-owned sprite authority; native Sprite owns geometry and rendering. */
import { Sprite, SpriteDisplay } from '../display/sprite.js';
import { rgba } from '../display/color.js';

export const SPRITE = Object.freeze({
  make:300, state:301, x:302, y:303, scale:304, rotation:305, tint:306,
  visible:307, image:308, position:309, bounds:310, overlap:311,
  add:312, remove:313, sort:314, setSort:315, release:316, clear:317,
});
export const SPRITE_MUTATIONS = [302,303,304,305,306,307,308,309,315];
export const SPRITE_LIMITS = Object.freeze({ entries:256, coordinate:1048576, scale:1024, rotation:1048576 });
let nextId = 0x40000000;
/** @typedef {{sprite:Sprite,imageId:number,owned:boolean}} Entry */
export class Sprites {
  /** @param {import('./bitmap.js').Bitmaps} bitmaps sources */
  constructor(bitmaps) {
    this.bitmaps = bitmaps;
    /** @type {Map<number,Entry>} */ this.entries = new Map();
  }
  /** @param {number} id authority */
  get(id) {
    const entry = this.entries.get(id);
    if (!entry?.owned) throw new Error('stale or foreign sprite');
    return entry;
  }
  /** @param {Entry} entry orphan candidate @param {number} id ID */
  collect(entry,id) {
    if (!entry.owned && !entry.sprite._display) {
      this.bitmaps.drop(entry.imageId);
      entry.sprite.image = null;
      this.entries.delete(id);
    }
  }
  reset() {
    for (const entry of this.entries.values()) {
      entry.sprite._display?.remove(entry.sprite);
      this.bitmaps.drop(entry.imageId);
      entry.sprite.image = null;
    }
    this.entries.clear();
  }
  /** Complete scalar and ownership preflight; never allocates a canvas.
   * @param {number} target ID @param {number} op operation @param {Uint8Array} bytes payload
   * @param {SpriteDisplay|null} display layer for layer operations @returns {()=>void} effect */
  prepare(target,op,bytes,display=null) {
    const v = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    /** @param {number} size exact payload size */
    const size = size => { if(bytes.length!==size) throw new Error('invalid sprite packet'); };
    /** @param {number} at offset @param {number} limit magnitude */
    const number = (at,limit) => {
      const n=v.getFloat64(at,true);
      if(!Number.isFinite(n)||Math.abs(n)>limit) throw new Error('sprite scalar exceeds limits');
      return n;
    };
    /** @param {number} at offset */
    const bool = at => { const n=v.getUint32(at,true);if(n>1)throw new Error('invalid sprite boolean');return n===1; };
    if(op===SPRITE.make) {
      size(8);
      if(target!==1||v.getUint32(4,true)!==0||this.entries.size>=SPRITE_LIMITS.entries||nextId>0x7fffffff)
        throw new Error('sprite quota or creation packet');
      const imageId=v.getUint32(0,true);this.bitmaps.get(imageId);
      return ()=>{
        const image=this.bitmaps.retain(imageId),id=nextId++;
        this.entries.set(id,{sprite:new Sprite({image}),imageId,owned:true});v.setUint32(4,id,true);
      };
    }
    if([312,313,314,315,317].includes(op)) {
      if(!display)throw new Error('not a sprite display');
      if(op===SPRITE.sort) {size(4);return ()=>v.setUint32(0,display.sortByY?1:0,true);}
      if(op===SPRITE.setSort) {size(4);const value=bool(0);return ()=>{display.sortByY=value;};}
      if(op===SPRITE.clear) {
        size(0);
        return ()=>{
          display.clear();display.clearAssets();
          for(const [id,entry] of this.entries)this.collect(entry,id);
        };
      }
      size(op===SPRITE.add?4:8);
      const id=v.getUint32(0,true),entry=this.get(id),sprite=entry.sprite;
      if(sprite._display && sprite._display!==display)throw new Error('sprite belongs to another display');
      return ()=>{
        if(op===SPRITE.add) display.add(sprite);
        else {v.setUint32(4,display.remove(sprite)?1:0,true);display.clearAssets();}
      };
    }
    const entry=this.get(target),s=entry.sprite;
    if(op===SPRITE.state) {
      size(48);
      return ()=>{
        [s.x,s.y,s.scale,s.rotation].forEach((n,i)=>v.setFloat64(i*8,n,true));
        v.setUint32(32,entry.imageId,true);v.setUint32(36,s.visible?1:0,true);
        v.setUint32(40,s.tint?1:0,true);
        bytes.set(s.tint?[s.tint.r,s.tint.g,s.tint.b,s.tint.a]:[0,0,0,0],44);
      };
    }
    if(op===SPRITE.bounds) {
      size(32);return ()=>{const b=s.bounds;[b.left,b.top,b.right,b.bottom].forEach((n,i)=>v.setFloat64(i*8,n,true));};
    }
    if(op===SPRITE.overlap) {
      size(8);const other=this.get(v.getUint32(0,true)).sprite;
      return ()=>v.setUint32(4,s.overlap(other)?1:0,true);
    }
    if(op===SPRITE.release) {
      size(0);return ()=>{entry.owned=false;this.collect(entry,target);};
    }
    if([302,303,304,305].includes(op)) {
      size(8);const n=number(0,op===SPRITE.scale?SPRITE_LIMITS.scale:SPRITE_LIMITS.coordinate);
      if(op===SPRITE.scale&&n<=0)throw new Error('sprite scale must be positive');
      return ()=>{if(op===SPRITE.x)s.x=n;else if(op===SPRITE.y)s.y=n;else if(op===SPRITE.scale)s.scale=n;else s.rotation=n;};
    }
    if(op===SPRITE.position) {size(16);const x=number(0,SPRITE_LIMITS.coordinate),y=number(8,SPRITE_LIMITS.coordinate);return ()=>{s.x=x;s.y=y;};}
    if(op===SPRITE.visible) {size(4);const value=bool(0);return ()=>{s.visible=value;};}
    if(op===SPRITE.tint) {
      size(8);const present=bool(0);
      if(!present&&bytes.subarray(4).some(n=>n!==0))throw new Error('invalid absent tint');
      const tint=present?rgba(bytes[4]??0,bytes[5]??0,bytes[6]??0,bytes[7]??0):null;
      return ()=>{s.tint=tint;};
    }
    if(op===SPRITE.image) {
      size(4);const imageId=v.getUint32(0,true);this.bitmaps.get(imageId);
      return ()=>{
        const image=this.bitmaps.retain(imageId),old=entry.imageId;
        // Immutable bitmap conversions are keyed by source image; changing one
        // sprite must not invalidate unrelated (or previously used) frames.
        s.image=image;entry.imageId=imageId;this.bitmaps.drop(old);
      };
    }
    throw new Error('unknown sprite operation');
  }
}
