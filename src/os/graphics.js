/** ABI 23's borrowed layer registry. No terminal control or JS object enters Lisp. */
import { STATUS } from '../fs/status.js';
import { SolidColorDisplay } from '../display/solid-color.js';
import { TextDisplay } from '../display/text.js';
import { PixelDisplay } from '../display/pixel.js';
import { preparePixel, PIXEL_MUTATIONS, PIXEL_QUERIES } from './pixel-control.js';
import { rgba } from '../display/color.js';
import { createTerminalControl } from './terminal-control.js';
import { BITMAP, Bitmaps, UPLOAD_CHUNK, bitmapSize } from './bitmap.js';
import { SpriteDisplay } from '../display/sprite.js';
import { SPRITE, SPRITE_MUTATIONS, Sprites } from './sprites.js';
import { TileDisplay } from '../display/tile.js';
import { TILE, TILE_MUTATIONS, Tiles } from './tiles.js';
import { Displays } from './displays.js';

export const GRAPHICS = Object.freeze({
  layer: 0, mode: 1, setMode: 2, alpha: 3, setAlpha: 4, color: 5, setColor: 6,
  backdrop: 7,
  defer: 8, batch: 9, flush: 10, reset: 11,
  text: 12, deferText: 13, batchText: 14, bitmapAllocation: 15, bitmapLimit: 16,
});
export const GRAPHICS_BATCH_BYTES = 3000;

export class Graphics {
  /** @param {import('../display/manager.js').DisplayManager | null} manager binding
   * @param {import('../display/display.js').Display | null} [console=null] protected terminal object */
  constructor(manager, console = null, maxBitmapEntries = 256) {
    this.manager = manager;
    this.console = console;
    this.nextId = 1;
    this.bitmaps = new Bitmaps(maxBitmapEntries);
    this.sprites = new Sprites(this.bitmaps);
    this.tiles = new Tiles(this.bitmaps);
    this.displays = new Displays(this);
    /** @type {() => void} */ this.onReset = () => {};
    /** @type {Map<number, { index: number, generation: number }>} */
    this.handles = new Map();
    /** @type {Uint8Array[]} */ this.pending = [];
    /** @type {Uint8Array[]} */ this.pendingText = [];
    this.pendingTextBytes = 0;
    this.failure = 0;
  }
  /** @param {number} request operation @param {Uint8Array} packet owned payload @returns {number} status */
  call(request, packet) {
    if (request === GRAPHICS.deferText) {
      if (packet.length < 8 || packet.length + 4 > GRAPHICS_BATCH_BYTES) return STATUS.invalid;
      if (this.pending.length !== 0) this.submit();
      if (this.pendingTextBytes + packet.length + 4 > GRAPHICS_BATCH_BYTES) {
        this.submit();
        if (this.failure !== 0) { const status = this.failure; this.failure = 0; return status; }
      }
      this.pendingText.push(packet.slice());
      this.pendingTextBytes += packet.length + 4;
      return 0;
    }
    if (request === GRAPHICS.batchText) {
      if (packet.length > GRAPHICS_BATCH_BYTES) return STATUS.invalid;
      /** @type {(() => void)[]} */ const effects = [];
      this.tiles.shadow = new Map();
      try {
        for (let at = 0; at < packet.length;) {
          if (packet.length - at < 4) return STATUS.invalid;
          const size = new DataView(packet.buffer, packet.byteOffset + at, 4).getUint32(0, true);
          if (size < 8 || size > packet.length - at - 4) return STATUS.invalid;
          const bytes = packet.subarray(at + 4, at + 4 + size);
          const op = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(4, true);
          if (![0, 5, 7, 15, 16, 17, 19, ...PIXEL_MUTATIONS, BITMAP.draw, ...SPRITE_MUTATIONS, ...TILE_MUTATIONS].includes(op)) return STATUS.invalid;
          effects.push(this.prepare(GRAPHICS.text, bytes));
          at += 4 + size;
        }
        for (const effect of effects) effect();
        return 0;
      } catch { return STATUS.invalid; }
      finally { this.tiles.shadow = null; }
    }
    if (request === GRAPHICS.reset) {
      if (packet.length !== 0) return STATUS.invalid;
      this.reset(true);
      return 0;
    }
    if (request === GRAPHICS.flush) {
      if (packet.length !== 0) return STATUS.invalid;
      this.submit();
      const status = this.failure;
      this.failure = 0;
      return status;
    }
    if (request === GRAPHICS.defer) {
      if (packet.length !== 20 || ![4, 6].includes(new DataView(packet.buffer, packet.byteOffset, 20).getUint32(0, true))) return STATUS.invalid;
      if (this.pendingText.length !== 0) this.submit();
      if ((this.pending.length + 1) * 20 > GRAPHICS_BATCH_BYTES) {
        this.submit();
        if (this.failure !== 0) { const status = this.failure; this.failure = 0; return status; }
      }
      this.pending.push(packet.slice());
      return 0;
    }
    if (request === GRAPHICS.batch) {
      if (packet.length > GRAPHICS_BATCH_BYTES || packet.length % 20 !== 0) return STATUS.invalid;
      /** @type {(() => void)[]} */ const effects = [];
      try {
        for (let at = 0; at < packet.length; at += 20) {
          const op = new DataView(packet.buffer, packet.byteOffset + at, 20).getUint32(0, true);
          if (![4, 6].includes(op)) return STATUS.invalid;
          effects.push(this.prepare(op, packet.subarray(at + 4, at + 20)));
        }
        for (const effect of effects) effect();
        return 0;
      } catch { return STATUS.invalid; }
    }
    this.submit();
    if (this.failure !== 0) { const status = this.failure; this.failure = 0; return status; }
    try {
      if (request === GRAPHICS.bitmapLimit || request === GRAPHICS.bitmapAllocation) {
        if (packet.length < 4 || packet.length > GRAPHICS_BATCH_BYTES) return STATUS.invalid;
        const view = new DataView(packet.buffer, packet.byteOffset, packet.length);
        const limit = this.bitmaps.effective(view.getUint32(0,true));
        if (request === GRAPHICS.bitmapLimit) {
          if (packet.length !== 4) return STATUS.invalid;
          view.setUint32(0,limit,true);
        } else {
          if (packet.length < 12 || ![200,203,204,209,429].includes(view.getUint32(8,true))) return STATUS.invalid;
          this.prepare(GRAPHICS.text, packet.subarray(4), limit)();
        }
        return packet.length;
      }
      const effect = this.prepare(request, packet);
      effect();
      if (request === GRAPHICS.text) {
        const op = new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(4, true);
        return [1, 4, 6, 18, 20, ...PIXEL_QUERIES, 200, 201, 202, 203, 204, 205, 209, 210, 211, 212,
          300,301,310,311,312,313,314,316,317,
          400,401,402,403,404,405,406,407,410,412,414,417,420,421,422,423,429,430,432,
          500,501,502,503,504,505,506,507].includes(op) ? packet.length : 0;
      }
      return [0, 1, 3, 5, 7].includes(request) ? 16 : 0;
    } catch { return STATUS.invalid; }
  }
  /** Validate everything before creating an effect.
   * @param {number} request operation @param {Uint8Array} packet payload @returns {() => void} effect */
  prepare(request, packet, limit = 64) {
    if (request === GRAPHICS.text) {
      if (packet.length < 8) throw new Error('graphics unavailable');
      const view = new DataView(packet.buffer, packet.byteOffset, packet.length);
      const op = view.getUint32(4, true);
      const target = view.getUint32(0, true);
      if(op>=500&&op<=507)return this.displays.prepare(target,op,packet.subarray(8));
      if (op >= TILE.make && op <= TILE.patch) {
        let display = null;
        if (![400,401,402,429].includes(op)) {
          const layer = this.resolve(target);
          if (!(layer instanceof TileDisplay) || layer === this.console) throw new Error('not a tile display');
          display = layer;
        }
        return this.tiles.prepare(target,op,packet.subarray(8),display,limit);
      }
      if (op >= SPRITE.make && op <= SPRITE.clear) {
        if (this.manager === null) throw new Error('sprite renderer unavailable');
        let display = null;
        if ([312,313,314,315,317].includes(op)) {
          const layer = this.resolve(target);
          if (!(layer instanceof SpriteDisplay) || layer === this.console) throw new Error('not a sprite display');
          display = layer;
        }
        return this.sprites.prepare(target, op, packet.subarray(8), display);
      }
      if ((op >= BITMAP.make && op <= BITMAP.release) || (op >= BITMAP.begin && op <= BITMAP.cancel))
        return this.prepareBitmap(target, op, packet.subarray(8), limit);
      if (this.manager === null) throw new Error('graphics unavailable');
      const display = this.resolve(target);
      if (display instanceof TileDisplay && [100,113,114].includes(op)) {
        if (op === 100 && (packet.length !== 16 || packet.subarray(8).some(n=>n!==0)))
          throw new Error('tile clear takes no color');
        return this.tiles.prepare(target,op === 100 ? TILE.clear : op === 113 ? TILE.scrollX : TILE.scrollY,
          op === 100 ? packet.subarray(8,8) : packet.subarray(8),display);
      }
      if (op === BITMAP.draw) {
        if (!(display instanceof PixelDisplay) || display === this.console || packet.length !== 44) throw new Error('invalid image draw');
        if(target>=0x10000000&&(display.width===0||display.height===0))throw new Error('size owned pixel display before drawing');
        const image = this.bitmaps.get(view.getUint32(8, true));
        const x = view.getInt32(12, true), y = view.getInt32(16, true);
        const width = view.getInt32(20, true), height = view.getInt32(24, true);
        const sx = view.getInt32(28, true), sy = view.getInt32(32, true);
        const sw = view.getInt32(36, true), sh = view.getInt32(40, true);
        bitmapSize(width, height); bitmapSize(sw, sh);
        if (sx < 0 || sy < 0) throw new Error('negative image source origin');
        return () => { display.drawImage(image, x, y, width, height, sx, sy, sw, sh); };
      }
      if (op >= 100) {
        if (!(display instanceof PixelDisplay) || display === this.console) throw new Error('not a program pixel layer');
        if(target>=0x10000000&&PIXEL_MUTATIONS.includes(op)&&op!==103&&(display.width===0||display.height===0))
          throw new Error('size owned pixel display before drawing');
        return preparePixel(display, op, packet.subarray(8));
      }
      if (!(display instanceof TextDisplay) || display === this.console) throw new Error('not a program text layer');
      if (![0, 1, 4, 5, 6, 7, 15, 16, 17, 18, 19, 20].includes(op)) throw new Error('invalid text operation');
      if (op === 20) {
        if (packet.length !== 16) throw new Error('invalid tab query');
        const tab = this.console instanceof TextDisplay ? this.console.tabWidth : display.tabWidth;
        if (!Number.isSafeInteger(tab) || tab < 1) throw new Error('invalid tab interval');
        return () => view.setBigUint64(8, BigInt(tab), true);
      }
      if (op === 0) {
        if (packet.length !== 8) throw new Error('invalid clear packet');
        const region = new Uint8Array(16);
        const dimensions = new DataView(region.buffer);
        dimensions.setUint32(8, display.cols, true);
        dimensions.setUint32(12, display.rows, true);
        const clear = createTerminalControl(display).prepare(15, region);
        return () => { clear(); display.column = 0; display.row = 0; };
      }
      const effect = createTerminalControl(display).prepare(op, packet.subarray(8));
      return () => { effect(); };
    }
    if (![0, 1, 2, 3, 4, 5, 6, 7].includes(request) || packet.length !== 16 || this.manager === null) throw new Error('graphics unavailable');
    const manager = this.manager;
    const view = new DataView(packet.buffer, packet.byteOffset, 16);
    const target = view.getUint32(0, true);
    if (request === GRAPHICS.backdrop) {
      if (target !== 0) throw new Error('invalid backdrop target');
      const value = manager.focusedBackdropColor();
      return () => packet.set([value.r, value.g, value.b, value.a], 8);
    }
    if (request <= 2) {
      if (target >= manager.layerCount || (target === 3 && request !== 1)) throw new Error('protected console or invalid layer');
      if (request !== 1 && manager.display(target) === this.console) throw new Error('protected console object');
      if (request === 1) return () => view.setUint32(4, manager.display(target).mode, true);
      if (request === 2) {
        const mode = view.getUint32(4, true);
        if (mode > 5) throw new Error('mode is not implemented');
        // Factory/layout errors occur before manager attachment changes.
        return () => {
          const display = manager.setMode(target, mode);
          this.displays.collect();
          // Generic text layers do not compete with the console's keyboard owner.
          if (display instanceof TextDisplay&&!display.dataOnly) display.consoleInput.attach(null);
        };
      }
      const generation = manager.generation(target);
      let id = [...this.handles].find(([, entry]) => entry.index === target && entry.generation === generation)?.[0];
      if (id === undefined) {
        if (this.nextId >= 0x10000000) throw new Error('graphics IDs exhausted');
        for (const [oldId, old] of this.handles) if (old.index === target) this.handles.delete(oldId);
        id = this.nextId++;
        this.handles.set(id, { index: target, generation });
      }
      return () => view.setUint32(4, /** @type {number} */ (id), true);
    }
    const display = this.resolve(target);
    if (display === this.console) throw new Error('protected console object');
    if (request === 3) return () => view.setFloat64(8, display.alpha, true);
    if (request === 4) {
      const alpha = view.getFloat64(8, true);
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new Error('invalid alpha');
      return () => { display.alpha = alpha; };
    }
    if (!(display instanceof SolidColorDisplay)) throw new Error('not a solid-color display');
    if (request === 5) return () => packet.set([display.color.r, display.color.g, display.color.b, display.color.a], 8);
    if (request === 6) {
      const value = rgba(/** @type {number} */ (packet[8]), /** @type {number} */ (packet[9]), /** @type {number} */ (packet[10]), /** @type {number} */ (packet[11]));
      return () => { display.color = value; };
    }
    throw new Error('unknown graphics request');
  }
  /** Small synchronous replies are journaled by the existing graphics boundary.
   * @param {number} target ID (make uses sentinel 1) @param {number} op operation
   * @param {Uint8Array} packet payload @returns {() => void} effect */
  prepareBitmap(target, op, packet, limit = 64) {
    const view = new DataView(packet.buffer, packet.byteOffset, packet.length);
    if (op === BITMAP.make) {
      if (target !== 1 || packet.length !== 16 || view.getUint32(12, true) !== 0) throw new Error('invalid image creation');
      const width = view.getUint32(0, true), height = view.getUint32(4, true);
      this.bitmaps.room(width, height, limit);
      const color = packet.slice(8, 12);
      return () => {
        const data = new Uint8ClampedArray(width * height * 4);
        for (let at = 0; at < data.length; at += 4) data.set(color, at);
        view.setUint32(12, this.bitmaps.add({ width, height, data }, limit), true);
      };
    }
    if (op === BITMAP.begin) {
      if (target !== 1 || packet.length !== 12 || view.getUint32(8, true) !== 0) throw new Error('invalid image upload');
      const width = view.getUint32(0, true), height = view.getUint32(4, true);
      this.bitmaps.room(width, height, limit);
      if (this.bitmaps.upload) throw new Error('an image upload is already open');
      return () => { view.setUint32(8, this.bitmaps.begin(width, height, limit), true); };
    }
    if (op === BITMAP.append) {
      if (target !== 1 || packet.length < 12 || (packet.length - 8) % 4 !== 0 || packet.length - 8 > UPLOAD_CHUNK)
        throw new Error('invalid image upload chunk');
      const upload = this.bitmaps.open(view.getUint32(0, true));
      const at = view.getUint32(4, true), bytes = packet.slice(8);
      if (at !== upload.filled || at + bytes.length > upload.data.length) throw new Error('image upload chunk out of order');
      return () => { upload.data.set(bytes, at); upload.filled += bytes.length; };
    }
    if (op === BITMAP.commit || op === BITMAP.cancel) {
      if (target !== 1 || packet.length !== 4) throw new Error('invalid image upload end');
      const id = view.getUint32(0, true), upload = this.bitmaps.open(id);
      if (op === BITMAP.commit && upload.filled !== upload.data.length) throw new Error('incomplete image upload');
      return () => { this.bitmaps.finish(id, op === BITMAP.commit); };
    }
    if (op === BITMAP.screenRegion || op === BITMAP.region) {
      if (packet.length !== 20 || view.getUint32(16, true) !== 0) throw new Error('invalid image region');
      const x = view.getInt32(0, true), y = view.getInt32(4, true);
      const width = view.getInt32(8, true), height = view.getInt32(12, true);
      this.bitmaps.room(width, height, limit);
      let source;
      if (op === BITMAP.region) source = this.bitmaps.get(target);
      else if(target>=0x10000000&&target<0x20000000){
        const capture=this.displays.capture(target);
        return ()=>{view.setUint32(16,this.bitmaps.region(capture(),x,y,width,height,limit),true);};
      } else {
        const entry = this.handles.get(target);
        if (!entry || !this.manager || entry.index === 3 || this.manager.generation(entry.index) !== entry.generation)
          throw new Error('stale pixel display');
        const display = this.manager.display(entry.index);
        if (!(display instanceof PixelDisplay) || display === this.console) throw new Error('not a pixel display');
        bitmapSize(display.width, display.height);
        source = { width: display.width, height: display.height, data: display._data };
      }
      return () => { view.setUint32(16, this.bitmaps.region(source, x, y, width, height, limit), true); };
    }
    const image = this.bitmaps.get(target);
    if (op === BITMAP.size && packet.length === 8)
      return () => { view.setUint32(0, image.width, true); view.setUint32(4, image.height, true); };
    if (op === BITMAP.pixel && packet.length === 16) {
      const x = view.getInt32(0, true), y = view.getInt32(4, true);
      const present = x >= 0 && y >= 0 && x < image.width && y < image.height;
      return () => {
        view.setUint32(8, present ? 1 : 0, true);
        packet.fill(0, 12);
        if (present) packet.set(image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4), 12);
      };
    }
    if (op === BITMAP.release && packet.length === 4 && view.getUint32(0, true) === 0)
      return () => { this.bitmaps.release(target); };
    throw new Error('invalid bitmap operation');
  }
  submit() {
    if (this.pendingText.length !== 0) {
      const packet = new Uint8Array(this.pendingTextBytes);
      const view = new DataView(packet.buffer);
      let at = 0;
      for (const bytes of this.pendingText) {
        view.setUint32(at, bytes.length, true);
        packet.set(bytes, at + 4);
        at += 4 + bytes.length;
      }
      this.pendingText = [];
      this.pendingTextBytes = 0;
      const status = this.call(GRAPHICS.batchText, packet);
      if (status !== 0 && this.failure === 0) this.failure = status;
    }
    if (this.pending.length === 0) return;
    const packet = new Uint8Array(this.pending.length * 20);
    this.pending.forEach((bytes, index) => packet.set(bytes, index * 20));
    this.pending = [];
    const status = this.call(GRAPHICS.batch, packet);
    if (status !== 0 && this.failure === 0) this.failure = status;
  }
  /** Resolve ownership without confusing it with a borrowed attachment generation.
   * @param {number} target ID @returns {import('../display/display.js').Display} native display */
  resolve(target){
    if(target>=0x10000000&&target<0x20000000)return this.displays.get(target).display;
    const entry=this.handles.get(target),manager=this.manager;
    if(!entry||!manager||entry.index===3||manager.generation(entry.index)!==entry.generation)
      throw new Error('stale display handle');
    const display=manager.display(entry.index);
    if(display===this.console)throw new Error('protected console object');
    return display;
  }
  /** Last backing reference removed; never dispose the separately owned console.
   * @param {import('../display/display.js').Display} display orphan */
  discard(display){
    if(display===this.console)throw new Error('protected console backing');
    if(this.displays.foreign(display))throw new Error('foreign owned display backing');
    if(display instanceof SpriteDisplay){
      display.clear();
      for(const [id,entry] of this.sprites.entries)this.sprites.collect(entry,id);
    }
    if(display instanceof TileDisplay){
      if(this.tiles.transaction?.display===display)this.tiles.transaction=null;
      this.tiles.detach(display);display.clear();
    }
    if(display instanceof PixelDisplay){
      if(display._surface)display._surface.canvas.width=display._surface.canvas.height=0;
      display._surface=null;display._data=new Uint8ClampedArray(0);display._width=display._height=0;
    }
    if(display instanceof TextDisplay){
      display.clearAssets();if(!display.dataOnly)display.consoleInput.dispose();
      display._cells=new Uint8Array(0);display._fg=[];display._bg=[];
    }
    display._detach();
  }
  /** @param {boolean} [preserveBackdrop=false] restore retains current solid backdrop; shutdown does not */
  reset(preserveBackdrop = false) {
    this.onReset();
    this.pending = [];
    this.pendingText = [];
    this.pendingTextBytes = 0;
    this.failure = 0;
    this.handles.clear(); // nextId deliberately never rewinds
    this.displays.reset();
    this.sprites.reset();
    this.tiles.reset();
    if (this.manager) for (const slot of this.manager._slots)
      for (const display of slot.reserve.values())
        if (display instanceof SpriteDisplay || display instanceof TileDisplay) display.clearAssets();
    this.bitmaps.reset();
    if (this.manager !== null) {
      const backdrop = this.manager.layerCount > 7 ? this.manager.display(7) : null;
      const saved = preserveBackdrop && backdrop instanceof SolidColorDisplay ?
        { color: backdrop.color, alpha: backdrop.alpha } : null;
      for (let index = 0; index < this.manager.layerCount; index += 1) {
        if (index !== 3 && this.manager.display(index) !== this.console) this.manager.resetLayer(index, index === 7 && this.manager._types.has(1) ? 1 : 0);
      }
      if (saved !== null) {
        const next = this.manager.display(7);
        if (next instanceof SolidColorDisplay) { next.color = saved.color; next.alpha = saved.alpha; }
      }
    }
  }
}
