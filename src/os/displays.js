/** Owned displays are separate from generation-bound borrowed layer handles. */
import { Display } from '../display/display.js';
import { PixelDisplay } from '../display/pixel.js';
import { TextDisplay } from '../display/text.js';
import { SpriteDisplay } from '../display/sprite.js';
import { TileDisplay } from '../display/tile.js';
import { prepareCapture, captureSize } from '../display/capture.js';

export const OWNED_DISPLAY = Object.freeze({ make:500,size:501,resize:502,install:503,uninstall:504,release:505,sourceStatus:506,unusedSlot:507 });
export const DISPLAY_LIMITS = Object.freeze({ entries:16,cpu:33554432,backing:134217728,textCells:65536 });
let nextId=0x10000000;
/** Weak identity stamps carry no Host/resource references and never grant liveness.
 * @type {WeakMap<Display,symbol>} */
const owners=new WeakMap();
/** @typedef {{display:Display,owned:boolean,width:number,height:number,cpu:number,backing:number,layout:(page:import('../display/page.js').PageLike)=>void}} Entry */
export class Displays {
  /** @param {import('./graphics.js').Graphics} graphics host binding */
  constructor(graphics){
    this.graphics=graphics;
    this.token=Symbol('owned display binding');
    /** @type {Map<number,Entry>} */this.entries=new Map();
  }
  /** @param {number} id ID */
  get(id){
    const entry=this.entries.get(id);
    if(!entry?.owned)throw new Error('stale or foreign owned display');
    return entry;
  }
  /** @param {Display} display native object */
  foreign(display){const owner=owners.get(display);return owner!==undefined&&owner!==this.token;}
  /** @param {Display} display object */
  reserved(display){return this.graphics.manager?._slots.some(s=>[...s.reserve.values()].includes(display))??false;}
  /** @param {Display} display object @param {number} width width @param {number} height height */
  cost(display,width,height){
    let cpu=0,backing=0;
    if(display instanceof PixelDisplay){cpu=Math.max(1,width)*Math.max(1,height)*4;backing=cpu*3;}
    else if(display instanceof TextDisplay){
      const cols=Math.max(display._backingCols,Math.max(1,Math.floor(width/8)));
      const rows=Math.max(display._backingRows,Math.max(1,Math.floor(height/12)));
      if(cols*rows>DISPLAY_LIMITS.textCells)throw new Error('owned text backing quota');
      cpu=cols*rows*64;backing=cpu+16777216;
    }else if(display instanceof TileDisplay){cpu=16384*64;backing=cpu+16777216;}
    else if(display instanceof SpriteDisplay){cpu=256*256;backing=cpu+16777216;}
    return {cpu,backing};
  }
  /** @param {Entry|null} omit replacement @param {{cpu:number,backing:number}} cost new cost */
  room(omit,cost){
    let cpu=cost.cpu,backing=cost.backing;
    for(const entry of this.entries.values())if(entry!==omit){cpu+=entry.cpu;backing+=entry.backing;}
    if(cpu>DISPLAY_LIMITS.cpu||backing>DISPLAY_LIMITS.backing)throw new Error('owned display backing quota');
  }
  /** @param {Entry} entry display @param {import('../display/page.js').PageLike} page layout */
  layout(entry,page){
    const width=Math.round(page.width),height=Math.round(page.height);
    if(width<0||height<0||!Number.isFinite(width)||!Number.isFinite(height))throw new Error('invalid owned display layout');
    captureSize(Math.max(1,width),Math.max(1,height));
    const cost=this.cost(entry.display,width,height);this.room(entry,cost);
    const d=entry.display;
    // Native allocators replace their backing; preserve the previous committed
    // plane/grid if a trusted injected layout throws after partially changing it.
    const keys=['_width','_height','_data','_surface','_pageSize','_cols','_rows',
      '_backingCols','_backingRows','_cells','_fg','_bg','_column','_row'];
    const object=/** @type {Record<string,any>} */(/** @type {unknown} */(d));
    const saved=keys.map(key=>object[key]);
    try{entry.layout(page);}
    catch(error){
      const oldSurface=saved[3];
      if(d instanceof PixelDisplay&&d._surface&&d._surface!==oldSurface)
        d._surface.canvas.width=d._surface.canvas.height=0;
      keys.forEach((key,i)=>{if(key in object)object[key]=saved[i];});
      // A native pixel resize may already have discarded the old presentation
      // cache. Do not resurrect its zero-sized canvas: CPU backing is restored
      // above, and the next render can build a fresh cache at that committed size.
      if(d instanceof PixelDisplay&&oldSurface&&
          (oldSurface.canvas.width!==d.width||oldSurface.canvas.height!==d.height))d._surface=null;
      throw error;
    }
    entry.width=width;entry.height=height;entry.cpu=cost.cpu;entry.backing=cost.backing;
  }
  /** @param {number} id owned source */
  capture(id){
    const e=this.get(id);
    return prepareCapture(e.display,e.width,e.height);
  }
  /** @param {Entry} entry orphan */
  dispose(entry){
    this.graphics.discard(entry.display);
  }
  collect(){
    for(const [id,e] of this.entries)if(!e.owned&&!this.reserved(e.display)){this.dispose(e);this.entries.delete(id);}
  }
  reset(){for(const e of this.entries.values())this.dispose(e);this.entries.clear();}
  /** @param {number} target ID @param {number} op operation @param {Uint8Array} bytes packet */
  prepare(target,op,bytes){
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    /** @param {number} n length */const size=n=>{if(bytes.length!==n)throw new Error('invalid owned display packet');};
    const manager=this.graphics.manager;
    if(op===507){
      size(8);const index=v.getUint32(0,true);
      if(target!==1||!manager||index>=manager.layerCount||index===3||v.getUint32(4,true)!==0)
        throw new Error('invalid unused slot query');
      const slot=manager._slots[index];
      const unused=slot?.mode===0&&slot.reserve.size===1&&slot.reserve.has(0)&&!owners.has(slot.display);
      return ()=>v.setUint32(4,unused?1:0,true);
    }
    if(op===500){
      size(8);const mode=v.getUint32(0,true);
      if(target!==1||mode>5||v.getUint32(4,true)!==0||!manager||this.entries.size>=16||nextId>=0x20000000)
        throw new Error('owned display unavailable/quota');
      // Factory creates no attachment. Do not publish until fully accepted.
      return ()=>{
        const display=manager.create(mode,{dataOnly:true});
        if(!(display instanceof Display)||display.mode!==mode||display._manager!==manager||
            display.index!==-1||display===this.graphics.console||this.reserved(display)||owners.has(display))
          throw new Error('invalid owned display factory result');
        const cost=this.cost(display,0,0);
        try{
          this.room(null,cost);
          const entry={display,owned:true,width:0,height:0,...cost,layout:display.layout.bind(display)};
          display.layout=page=>this.layout(entry,page);
          if(display instanceof TextDisplay&&!display.dataOnly)display.consoleInput.attach(null);
          const id=nextId++;owners.set(display,this.token);this.entries.set(id,entry);v.setUint32(4,id,true);
        }catch(error){
          if(display instanceof TextDisplay){display.clearAssets();if(!display.dataOnly)display.consoleInput.attach(null);}
          throw error;
        }
      };
    }
    const e=this.get(target),d=e.display;
    if(op===501){size(8);return ()=>{v.setUint32(0,e.width,true);v.setUint32(4,e.height,true);};}
    if(op===506){
      size(4);if(v.getUint32(0,true)!==0)throw new Error('invalid source status packet');
      let status=0;
      if(e.width===0||e.height===0)status=1;
      else try{this.capture(target);}catch{status=d instanceof TextDisplay?2:3;}
      // Preflight only: no raster output, bitmap allocation or source capture.
      return ()=>v.setUint32(0,status,true);
    }
    if(op===502){
      size(8);const width=v.getUint32(0,true),height=v.getUint32(4,true);captureSize(width,height);
      if(this.reserved(d)||d.attached)throw new Error('uninstall display before independent resize');
      this.room(e,this.cost(d,width,height));
      return ()=>this.layout(e,{width,height,dpr:1});
    }
    if(op===503){
      size(4);const index=v.getUint32(0,true);
      if(!manager||index>=manager.layerCount||index===3||manager.display(index)===this.graphics.console||
          d._manager!==manager||d.attached||this.reserved(d))throw new Error('invalid display installation');
      const displaced=manager._slots[index]?.reserve.get(d.mode);
      if(this.foreign(manager.display(index))||(displaced&&this.foreign(displaced)))
        throw new Error('foreign owned display destination');
      if(manager._page){
        captureSize(Math.max(1,Math.round(manager._page.width)),Math.max(1,Math.round(manager._page.height)));
        this.room(e,this.cost(d,Math.round(manager._page.width),Math.round(manager._page.height)));
      }
      if(displaced===this.graphics.console)throw new Error('protected reserved console object');
      return ()=>{
        manager.install(index,d);
        // A displaced live owned object keeps its independent backing. A
        // borrowed reserve has no ownership reference left: remove its model
        // dependencies/caches, not just its page attachment.
        if(displaced&&![...this.entries.values()].some(e=>e.display===displaced))
          this.graphics.discard(displaced);
        this.collect();
      };
    }
    if(op===504){
      size(0);if(!manager)throw new Error('display manager unavailable');
      return ()=>{
        for(const slot of manager._slots){
          if(slot.index===3)continue;
          if(slot.display===d){
            if(d.mode===0){
              const replacement=new Display({manager,index:slot.index});
              slot.display=replacement;slot.reserve.set(0,replacement);slot.generation++;
              manager._dirty=true;manager._noteDirty();
            }else manager.setMode(slot.index,0);
          }
          if(slot.reserve.get(d.mode)===d)slot.reserve.delete(d.mode);
        }
        d._detach();
      };
    }
    if(op===505){size(0);return ()=>{
      e.owned=false;
      if(d instanceof TileDisplay&&this.graphics.tiles.transaction?.display===d)this.graphics.tiles.transaction=null;
      this.collect();
    };}
    throw new Error('unknown owned display operation');
  }
}
