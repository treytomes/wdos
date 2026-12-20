/** Mouse/wheel ingress for the single ConsoleInput owner. No layer listeners. */
export class PointerInput {
  /** @param {import('./console.js').ConsoleInput} owner shared owner */
  constructor(owner) {
    this.owner = owner;
    /** @type {HTMLCanvasElement|null} */ this.surface = null;
    /** @type {number|null} native capture id, never a public identity */ this.capture = null;
    this.buttons = 0;
    this.lastModifiers = 0;
    /** @type {{x:number,y:number}|null} */ this.position = null;
    /** @type {{at:number}|null} One secondary gesture across up/menu ordering. */
    this.secondaryMenu = null;
    this.menu = (/** @type {MouseEvent} */ e) => {
      const token = this.secondaryMenu;
      if (token === null || e.button !== 2 || e.timeStamp < token.at ||
          e.timeStamp - token.at > 1500 || (this.owner.mask & 4) === 0 ||
          this.accept(e, true) === null) return;
      this.secondaryMenu = null;
      if (e.cancelable) e.preventDefault();
    };
    this.motion = (/** @type {PointerEvent} */ e) => this.pointer(e, 1);
    this.down = (/** @type {PointerEvent} */ e) => this.pointer(e, 2);
    this.up = (/** @type {PointerEvent} */ e) => this.pointer(e, 3);
    this.cancel = (/** @type {PointerEvent} */ e) => {
      if (e.pointerType === 'mouse' && e.pointerId === this.capture) this.clear(true,this.modifiers(e));
    };
    this.lost = (/** @type {PointerEvent} */ e) => {
      if (e.pointerId === this.capture && !this.surface?.hasPointerCapture(e.pointerId)) this.clear(true);
    };
    this.wheel = (/** @type {WheelEvent} */ e) => {
      const point = this.accept(e, false);
      if (point === null || ![e.deltaX,e.deltaY].every(Number.isFinite) ||
          !Number.isInteger(e.deltaMode) || e.deltaMode < 0 || e.deltaMode > 2) return;
      this.position = point;
      if ((this.owner.mask & 8) === 0) return;
      const scale = e.deltaMode === 0 ? this.owner.presentationScale : 1;
      this.owner.admitDevice({kind:'wheel', ...point, dx:e.deltaX/scale, dy:e.deltaY/scale,
        unit:e.deltaMode+1, modifiers:this.modifiers(e)});
      if (e.cancelable) e.preventDefault();
    };
  }
  /** @returns {Array<[string,EventListener]>} surface-only listeners */
  listeners() {
    return [['pointermove', /** @type {EventListener} */ (this.motion)],
      ['pointerdown', /** @type {EventListener} */ (this.down)],
      ['pointerup', /** @type {EventListener} */ (this.up)],
      ['pointercancel', /** @type {EventListener} */ (this.cancel)],
      ['lostpointercapture', /** @type {EventListener} */ (this.lost)],
      ['contextmenu', /** @type {EventListener} */ (this.menu)],
      ['wheel', /** @type {EventListener} */ (this.wheel)]];
  }
  /** @param {HTMLCanvasElement|null} surface actual drawable canvas */
  bind(surface) {
    if (surface === this.surface) return;
    this.clear(false);
    for (const [name,fn] of this.listeners()) this.surface?.removeEventListener(name,fn);
    this.surface = surface;
    for (const [name,fn] of this.listeners()) surface?.addEventListener(name,fn,{passive:false});
  }
  /** @param {MouseEvent} e native event @returns {number} stable snapshot */
  modifiers(e) {
    return (e.shiftKey?1:0)|(e.ctrlKey?2:0)|(e.altKey?4:0)|(e.metaKey?8:0);
  }
  /** Native rect is read only at ingress to resolve the actual CSS origin.
   * Page extent/cell geometry are committed by layout, never inferred here.
   * @param {MouseEvent} e native event @param {boolean} captured allow outside
    * @returns {{x:number,y:number}|null} drawable logical position (CSS at zoom1) */
  accept(e,captured) {
    const o = this.owner, surface = this.surface;
    if (o.selection !== 2 || e.defaultPrevented || surface === null || e.target !== surface ||
        o.excluded(e.target) || o.width === 0 || o.height === 0) return null;
    o.syncFocus(e.target);
    if (!o.appFocused) return null;
    const rect = surface.getBoundingClientRect();
    const scale = o.presentationScale;
    const x = (e.clientX-rect.left)/scale, y = (e.clientY-rect.top)/scale;
    if (![x,y].every(Number.isFinite) || (!captured && (x<0 || y<0 || x>=o.width || y>=o.height))) return null;
    return {x,y};
  }
  /** @param {PointerEvent} e native event @param {number} action move/down/up */
  pointer(e,action) {
    if (e.pointerType !== 'mouse' || !Number.isInteger(e.pointerId) ||
        !Number.isInteger(e.buttons) || e.buttons<0 || e.buttons>31) return;
    const captured = this.capture === e.pointerId;
    if (this.capture !== null && !captured) return;
    const point = this.accept(e,captured);
    if (point === null) return;
    const next = (e.buttons&1)|((e.buttons&4)>>1)|((e.buttons&2)<<1)|(e.buttons&24);
    // A held mouse from outside/previous scope must press afresh on our surface.
    if (!captured && action !== 2 && next !== 0) return;
    if (!captured && action === 3) return;
    const button = [1,2,3,4,5][e.button] ?? 0;
    if (action !== 1 && button === 0) return;
    if ((action===2 && (next&(1<<(button-1)))===0) ||
        (action===3 && (next&(1<<(button-1)))!==0)) return;
    const previous = this.buttons;
    this.position = point;
    this.buttons = next;
    const selected = (this.owner.mask&4)!==0;
    // Arm from a secondary edge, never keyboard Menu/Shift+F10. A different
    // down invalidates a completed gesture's after-up token.
    if (action === 2) this.secondaryMenu = selected && button === 3 ? {at:e.timeStamp} : null;
    if (action === 1 && selected && (previous & 4) === 0 && (next & 4) !== 0)
      this.secondaryMenu = {at:e.timeStamp};
    // A general scope owns state even if pointer delivery was omitted.
    // Capture makes omitted outside releases update that state too; omission
    // still never queues an event or suppresses its native default.
    if (action === 2 && !captured) {
      if (next === 0) return;
      try { this.surface?.setPointerCapture(e.pointerId); this.capture = e.pointerId; }
      catch { this.buttons=0; return; }
    }
    const modifiers = this.modifiers(e);
    this.lastModifiers = modifiers;
    // Pointer Events report additional mouse-button edges as pointermove.
    // Preserve those edges, in native order, rather than coalescing them away.
    if (action === 1 && captured && previous !== next) {
      let held = previous;
      for (let b=1;b<=5;b++) {
        const bit=1<<(b-1);
        if ((previous&bit)===(next&bit)) continue;
        held = (held&~bit)|(next&bit);
        if (selected) this.owner.admitDevice({kind:'pointer',...point,id:1,pointerType:1,
          action:(next&bit)!==0?2:3,button:b,buttons:held,modifiers});
      }
    } else if (selected) this.owner.admitDevice({kind:'pointer',...point,id:1,pointerType:1,
      action,button:action===1?0:button,buttons:next,modifiers});
    if (next === 0 && captured) this.release();
    if (selected && e.cancelable) e.preventDefault();
  }
  release() {
    const id = this.capture;
    this.capture = null;
    if (id !== null) {
      try { if (this.surface?.hasPointerCapture(id)) this.surface.releasePointerCapture(id); } catch { /* detached native target */ }
    }
  }
  /** @param {boolean} notify pointer cancel, not synthetic button ups @param {number} [modifiers] boundary modifiers */
  clear(notify,modifiers=this.lastModifiers) {
    const active = this.capture !== null || this.buttons !== 0;
    this.secondaryMenu = null;
    this.release(); this.buttons=0;
    if (notify && active && this.position !== null && this.owner.selection===2 && (this.owner.mask&4)!==0)
      this.owner.admitDevice({kind:'pointer',...this.position,id:1,pointerType:1,action:4,button:0,buttons:0,modifiers});
  }
}
