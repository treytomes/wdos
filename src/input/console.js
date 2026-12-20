/** One device owner for line input, ordered raw events and mirrored held keys. */
import { INPUT_MASK, INPUT_MAX_BYTES, INPUT_TEXT_LIMIT, INPUT_ORDINARY_LIMIT, INPUT_U64_MAX, encodeInputEvent, scalarText } from './events.js';
import { TextCapture } from './text.js';
import { PointerInput } from './pointer.js';
import { PromptClipboard } from './prompt-clipboard.js';
export const CONSOLE_KEY_WORDS = 10;
export const CONSOLE_EVENT_BYTES = 32;
export const CONSOLE_EVENT_LIMIT = 256;

/** Stable names, independent of browser key strings. */
export const CONSOLE_NAMED_KEYS = Object.freeze({
  backspace: 8, tab: 9, enter: 13, escape: 27, space: 32,
  left: 256, right: 257, up: 258, down: 259, home: 260, end: 261,
  delete: 262, insert: 263, 'page-up': 264, 'page-down': 265,
  shift: 266, ctrl: 267, alt: 268, meta: 269, 'caps-lock': 270,
  'num-lock': 271, 'scroll-lock': 272, 'print-screen': 273, pause: 274, menu: 275,
  unknown: 0,
  f1: 288, f2: 289, f3: 290, f4: 291, f5: 292, f6: 293,
  f7: 294, f8: 295, f9: 296, f10: 297, f11: 298, f12: 299,
});
/** @param {number} index stable key code @returns {string | null} public symbol spelling */
export function consoleKeyName(index) {
  const named = Object.entries(CONSOLE_NAMED_KEYS).find(([, code]) => code === index);
  if (named !== undefined) return named[0];
  return index >= 33 && index <= 126 && !(index >= 65 && index <= 90) ? String.fromCharCode(index) : null;
}
/** @param {string} name public symbol spelling @returns {number | null} stable key code */
export function consoleKeyIndex(name) {
  const named = /** @type {Record<string, number>} */ (CONSOLE_NAMED_KEYS)[name];
  if (typeof named === 'number') return named;
  const code = name.length === 1 ? name.charCodeAt(0) : -1;
  return code >= 33 && code <= 126 && !(code >= 65 && code <= 90) ? code : null;
}
const browserNames = /** @type {Record<string, string>} */ ({
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  Backspace: 'backspace', Tab: 'tab', Enter: 'enter', Escape: 'escape',
  Home: 'home', End: 'end', Delete: 'delete', Insert: 'insert',
  PageUp: 'page-up', PageDown: 'page-down', Shift: 'shift', Control: 'ctrl',
  Alt: 'alt', Meta: 'meta', CapsLock: 'caps-lock', NumLock: 'num-lock',
  ScrollLock: 'scroll-lock', PrintScreen: 'print-screen', Pause: 'pause',
  ContextMenu: 'menu', ' ': 'space',
});
const punctuation = /** @type {Record<string, string>} */ ({
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Backquote: '`', Comma: ',', Period: '.', Slash: '/',
});
/** @param {KeyboardEvent} event key @returns {number} physical key where available, stable fallback otherwise */
function keyOf(event) {
  const letter = /^Key([A-Z])$/u.exec(event.code ?? '');
  if (letter) return /** @type {string} */ (letter[1]).toLowerCase().charCodeAt(0);
  const digit = /^(?:Digit|Numpad)([0-9])$/u.exec(event.code ?? '');
  if (digit) return /** @type {string} */ (digit[1]).charCodeAt(0);
  const punct = punctuation[event.code];
  if (typeof punct === 'string') return punct.charCodeAt(0);
  const modifier = /^(Shift|Control|Alt|Meta|OS)(?:Left|Right)$/u.exec(event.code ?? '');
  if (modifier !== null) {
    const name = /** @type {Record<string, string>} */ ({ Shift: 'shift', Control: 'ctrl', Alt: 'alt', Meta: 'meta', OS: 'meta' })[/** @type {string} */ (modifier[1])];
    return consoleKeyIndex(/** @type {string} */ (name)) ?? 0;
  }
  const physicalName = event.code === 'Space' ? 'space' : event.code === 'NumpadEnter' ? 'enter' : browserNames[event.code];
  if (typeof physicalName === 'string') return consoleKeyIndex(physicalName) ?? 0;
  if (/^F(?:[1-9]|1[0-2])$/u.test(event.code ?? '')) return consoleKeyIndex(event.code.toLowerCase()) ?? 0;
  const name = browserNames[event.key];
  return consoleKeyIndex(typeof name === 'string' ? name : event.key.toLowerCase()) ?? 0;
}
/** @typedef {{ kind: 'key' | 'resize', key: number, action: number, char: number | null, modifiers: number, cols: number, rows: number }} ConsoleEvent */
/** @typedef {{ kind: 'legacy', resolve: (event: ConsoleEvent | null) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> | null }} LegacyRead */
/** @typedef {{ kind: 'general', resolve: (event: import('./events.js').InputEvent | null) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> | null, capacity: number }} GeneralRead */

export class ConsoleInput {
  /** @param {Window | null} [target] keyboard target */
  constructor(target = null) {
    this.mode = 'line';
    this.selection = 0;
    this.seenGeneral = false;
    this.carriedDropped = 0n;
    this.appFocused = true;
    this.windowFocused = true;
    /** @type {object | null} one bounded deferred focusout check */
    this.focusCheck = null;
    this.mask = 0;
    this.epoch = 0n;
    this.sequence = 0n;
    this.textSequence = 0n;
    this.text = new TextCapture(this);
    this.promptClipboard = new PromptClipboard(this);
    this.pointer = new PointerInput(this);
    this.presentationScale = 1;
    /** @type {{width:number,height:number}|null} actual measured glyph geometry */
    this.cell = null;
    this.width = 0;
    this.height = 0;
    this.cols = 0;
    this.rows = 0;
    /** @type {import('./events.js').InputEvent[]} */ this.general = [];
    /** @type {import('./events.js').InputEvent | null} */ this.recovery = null;
    /** @type {Window | null} */ this.target = null;
    /** @type {((event: KeyboardEvent) => void) | null} */ this.line = null;
    /** @type {ConsoleEvent[]} */ this.events = [];
    this.held = new Set();
    /** @type {Map<string, number>} physical presses, so releasing one Shift does not release both */
    this.pressed = new Map();
    /** @type {Set<() => void>} */ this.observers = new Set();
    /** @type {LegacyRead | GeneralRead | null} */
    this.pending = null;
    this.down = (/** @type {KeyboardEvent} */ event) => this.key(event, false);
    this.up = (/** @type {KeyboardEvent} */ event) => this.key(event, true);
    this.blur = () => { this.windowFocused = false; this.loseFocus(); };
    this.focus = () => { this.windowFocused = true; this.syncFocus(); };
    this.focusIn = (/** @type {FocusEvent} */ event) => this.syncFocus(event.target);
    this.focusOut = () => {
      if (this.focusCheck !== null) return;
      const token = {};
      this.focusCheck = token;
      // activeElement can temporarily be body between two focusable targets.
      // A non-focusable canvas click may produce focusout but no focusin at all.
      queueMicrotask(() => {
        if (this.focusCheck !== token) return;
        this.focusCheck = null;
        this.syncFocus();
      });
    };
    this.attach(target);
  }
  /** @param {Window | null} target keyboard window */
  attach(target) {
    if (this.target === target) return;
    if (this.target !== null) {
      this.target.removeEventListener('keydown', this.down);
      this.target.removeEventListener('keyup', this.up);
      this.target.removeEventListener('blur', this.blur);
      this.target.removeEventListener('focus', this.focus);
      this.target.removeEventListener('focusin', this.focusIn);
      this.target.removeEventListener('focusout', this.focusOut);
    }
    this.text.close();
    this.promptClipboard.close();
    this.pointer.clear(false);
    this.target = target;
    this.focusCheck = null;
    this.blur();
    this.windowFocused = target !== null;
    this.syncFocus();
    target?.addEventListener('keydown', this.down);
    target?.addEventListener('keyup', this.up);
    target?.addEventListener('blur', this.blur);
    target?.addEventListener('focus', this.focus);
    target?.addEventListener('focusin', this.focusIn);
    target?.addEventListener('focusout', this.focusOut);
  }
  /** @param {EventTarget | null} target native focus target @returns {boolean} browser UI */
  excluded(target) {
    if (target !== null && (target === this.text.proxy || target === this.promptClipboard.proxy)) return false;
    return Boolean(/** @type {Element | null} */ (target)?.closest?.(
      'input, textarea, select, button, a, [contenteditable], [role="dialog"], dialog, #toolbar, .toolbar'));
  }
  loseFocus() {
    this.text.cancel();
    this.pointer.clear(false);
    this.appFocused = false;
    this.pressed.clear();
    this.held.clear();
    this.events = [];
    this.changed();
    if (this.selection === 2) this.recover(2);
  }
  /** @param {EventTarget | null} [hint] current native target, in addition to activeElement */
  syncFocus(hint = null) {
    const doc = this.target?.document;
    const focused = this.windowFocused && !(doc?.hasFocus && !doc.hasFocus()) &&
      !this.excluded(doc?.activeElement ?? null) && !this.excluded(hint);
    if (focused === this.appFocused) return;
    if (!focused) this.loseFocus();
    else {
      this.appFocused = true;
      if (this.selection === 2) this.recover(3);
      this.text.focus();
      this.promptClipboard.focus();
    }
  }
  /** @param {KeyboardEvent} event browser event @param {boolean} release keyup */
  key(event, release) {
    if (event.defaultPrevented || (event.isComposing && !this.text.active())) return;
    // Window listeners are shared with the editor, never with browser UI.
    // Keyboard ingress is also a settled focus observation, covering a missing
    // focusin or a key arriving before the deferred focusout check.
    const doc = this.target?.document;
    this.windowFocused = doc?.hasFocus ? doc.hasFocus() : true;
    this.syncFocus(event.target);
    if (!this.appFocused) return;
    const physical = event.code || event.key.toLowerCase();
    const previous = this.pressed.get(physical);
    const key = release && previous !== undefined ? previous : keyOf(event);
    const wasDown = previous !== undefined;
    if (release) this.pressed.delete(physical); else this.pressed.set(physical, key);
    this.held.clear();
    for (const value of this.pressed.values()) this.held.add(value);
    this.changed();
    // Text capture may omit composing key edges, but the genuine physical
    // modifier mirror must still reflect presses/releases during IME ownership.
    if(event.isComposing) return;
    if (this.mode === 'line') { if (!release) this.line?.(event); return; }
    if (release && !wasDown) return;
    const chars = Array.from(event.key);
    const char = this.selection === 2 && (this.mask & 32) !== 0 ? null :
      chars.length === 1 ? event.key.codePointAt(0) ?? null : null;
    if (char !== null && char >= 0xd800 && char <= 0xdfff) return;
    if (!release) this.text.key();
    // Printable/editing native defaults must reach the internal proxy to produce
    // beforeinput. Shortcuts remain key events; legacy suppression is unchanged.
    const nativeText = this.text.active() && event.target === this.text.proxy &&
      ((!event.ctrlKey && !event.metaKey) || (event.altKey && event.ctrlKey));
    const nativeEdit = this.text.active() && event.target === this.text.proxy &&
      ((this.mask & 128) !== 0 || this.text.context !== null);
    const textKey = (nativeText && (chars.length === 1 || ['Enter','Dead','Process','Unidentified'].includes(event.key))) ||
      (nativeEdit && (event.key === 'Backspace' || event.key === 'Delete'));
    const history = this.text.active() && (this.mask & 128) !== 0 &&
      event.target === this.text.proxy && (event.ctrlKey || event.metaKey) && ['z','y'].includes(event.key.toLowerCase());
    // Paste remains ClipboardEvent-owned; the key is data, not insertion.
    // Host chords have already been captured before this listener.
    const nativePaste = this.text.active() && event.target === this.text.proxy &&
      ((!event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v' &&
        (Boolean(event.ctrlKey) !== Boolean(event.metaKey))) ||
       (event.key === 'Insert' && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey));
    if(this.text.context !== null && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) event.preventDefault?.();
    if ((this.selection === 1 || (this.mask & 1) !== 0) && !textKey && !history && !nativePaste) event.preventDefault?.();
    this.push({ kind: 'key', key, action: release ? 2 : event.repeat ? 3 : 1, char,
      modifiers: (event.shiftKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.altKey ? 4 : 0) | (event.metaKey ? 8 : 0),
      cols: 0, rows: 0 });
  }
  /** @param {'line' | 'raw'} mode input owner */
  setMode(mode) {
    if (mode !== 'line' && mode !== 'raw') throw new TypeError('input mode must be line or raw');
    this.setSubscription(mode === 'raw' ? 1 : 0, mode === 'raw' ? 3 : 0);
  }
  /** @param {number} selection 0 line, 1 legacy, 2 general @param {number} mask admitted kinds */
  setSubscription(selection, mask) {
    if (!Number.isInteger(selection) || selection < 0 || selection > 2 ||
        !Number.isInteger(mask) || mask < 0 || mask > INPUT_MASK || (mask & ~INPUT_MASK) !== 0 ||
        (selection === 0 && mask !== 0) || (selection === 1 && mask !== 3) ||
        (selection === 2 && ((mask & 16) === 0 || ((mask & 448) !== 0 && (mask & 32) === 0)))) throw new TypeError('invalid input subscription');
    if (selection === this.selection && mask === this.mask) return;
    if (selection !== 0 && (this.target === null || this.line !== null)) throw new Error('raw input is unavailable or a line is active');
    this.promptClipboard.close();
    this.cancel();
    this.pointer.clear(false);
    this.text.close();
    this.text.context = null;
    if (this.selection === 2) this.carriedDropped += (this.recovery?.dropped ?? 0n) + BigInt(this.general.length);
    if (this.carriedDropped > INPUT_U64_MAX) { this.reset(); throw new Error('input dropped count exhausted'); }
    this.events = [];
    this.general = []; this.recovery = null;
    this.advanceEpoch();
    this.selection = selection; this.mask = mask;
    this.mode = selection === 0 ? 'line' : 'raw';
    if (selection === 2) {
      if (this.seenGeneral) this.recover(4);
      this.seenGeneral = true;
    }
    if (this.text.active()) this.text.open();
  }
  advanceEpoch() {
    if (this.epoch === INPUT_U64_MAX) { this.reset(); throw new Error('input epoch exhausted'); }
    this.epoch++;
  }
  ordinal() {
    if (this.sequence === INPUT_U64_MAX) { this.reset(); throw new Error('input sequence exhausted'); }
    return ++this.sequence;
  }
  textOrdinal() {
    if (this.textSequence === INPUT_U64_MAX) { this.reset(); throw new Error('input text identity exhausted'); }
    return ++this.textSequence;
  }
  /** Reserve an entire native transaction before waking a reader.
   * @param {Array<Omit<import('./events.js').InputEvent, 'epoch'|'sequence'|'width'|'height'|'cols'|'rows'>>} events transaction */
  admitText(events) {
    if (!this.text.active() || events.length === 0) return;
    if (this.general.length + events.length > INPUT_ORDINARY_LIMIT) {
      this.text.cancel(); this.recover(1, BigInt(events.length)); return;
    }
    if (BigInt(events.length) > INPUT_U64_MAX - this.sequence) { this.reset(); throw new Error('input sequence exhausted'); }
    for (const event of events) this.general.push(Object.freeze({...event, epoch:this.epoch, sequence:this.ordinal(),
      width:this.width, height:this.height, cols:this.cols, rows:this.rows}));
    this.deliverGeneral();
  }
  /** @param {string} text scalar Unicode @param {number} source native origin */
  commitText(text, source) {
    if (!this.text.active() || !this.appFocused) return;
    if (typeof text !== 'string' || text.length > INPUT_TEXT_LIMIT || !scalarText(text) ||
        ![1,2,3].includes(source)) { this.text.refuse(); return; }
    const data = new TextEncoder().encode(text);
    if (data.length > INPUT_TEXT_LIMIT) { this.text.refuse(); return; }
    if (data.length === 0) return;
    const id = this.textOrdinal(), decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
    /** @type {Array<Omit<import('./events.js').InputEvent, 'epoch'|'sequence'|'width'|'height'|'cols'|'rows'>>} */
    const events = [];
    for (let at = 0; at < data.length;) {
      let end = Math.min(data.length, at + INPUT_MAX_BYTES - 56);
      while (end < data.length && ((data[end] ?? 0) & 0xc0) === 0x80) end--;
      events.push({kind:'text', id, source, part:events.length, final:end === data.length,
        text:decoder.decode(data.subarray(at,end))});
      at = end;
    }
    this.admitText(events);
  }
  /** Revision-tagged window-relative replacement, never a second text/edit event.
   * @param {import('./context.js').TextContext} context owned snapshot
   * @param {number} start scalar index @param {number} end scalar index
   * @param {string} text committed Unicode @param {number} source native source */
  replaceText(context,start,end,text,source) {
    if(!this.text.active() || !this.appFocused || (this.mask & 256)===0) return;
    if(!Number.isInteger(start) || !Number.isInteger(end) || start<0 || end<start ||
        end>Array.from(context.text).length || ![1,2,3].includes(source) ||
        text.length>INPUT_TEXT_LIMIT || !scalarText(text)) {this.text.refuse();return;}
    const data=new TextEncoder().encode(text);
    if(data.length>INPUT_TEXT_LIMIT) {this.text.refuse();return;}
    const id=this.textOrdinal(), decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    /** @type {Array<Omit<import('./events.js').InputEvent,'epoch'|'sequence'|'width'|'height'|'cols'|'rows'>>} */
    const events=[];
    let at=0;
    do {
      let endByte=Math.min(data.length,at+INPUT_MAX_BYTES-72);
      while(endByte<data.length && ((data[endByte] ?? 0)&0xc0)===0x80) endByte--;
      events.push({kind:'replacement',id,revision:context.revision,start,end,source,part:events.length,
        final:endByte===data.length,text:decoder.decode(data.subarray(at,endByte))});
      at=endByte;
    } while(at<data.length);
    this.admitText(events);
  }
  /** @param {bigint} id native composition @param {number} action phase @param {string} text bounded draft */
  preview(id, action, text) {
    if ((this.mask & 64) !== 0) this.admitText([{kind:'composition', id, action, text}]);
  }
  /** @param {bigint} id native operation @param {number} action native intention */
  edit(id, action) {
    if ((this.mask & 128) !== 0) this.admitText([{kind:'edit', id, action}]);
  }
  /** @param {number} reason supported recovery reason @param {bigint} [extra] triggering loss */
  recover(reason, extra = 0n) {
    // Replace the native target as well as clearing drafts. Late browser input
    // from a cancelled transaction must not become a fresh insertText commit.
    this.text.close();
    const dropped = this.carriedDropped + (this.recovery?.dropped ?? 0n) + BigInt(this.general.length) + extra;
    if (dropped > INPUT_U64_MAX) { this.reset(); throw new Error('input dropped count exhausted'); }
    this.general = [];
    this.carriedDropped = 0n;
    this.advanceEpoch();
    this.recovery = Object.freeze({kind:'recovery', epoch:this.epoch, sequence:this.ordinal(), reason, dropped,
      keys:Object.freeze([...this.held]), buttons:this.pointer.buttons,
      position:this.pointer.position === null ? null : Object.freeze({...this.pointer.position}),
      width:this.width, height:this.height, cols:this.cols, rows:this.rows});
    this.deliverGeneral();
    if (this.text.active() && this.appFocused) this.text.open();
  }
  deliverGeneral() {
    if (this.pending?.kind !== 'general' || this.selection !== 2) return;
    const event = this.recovery ?? this.general[0];
    if (event === undefined || event === null) return;
    const pending = this.pending; this.pending = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    if (encodeInputEvent(event).length > pending.capacity) { pending.reject(new RangeError('input reply capacity')); return; }
    if (this.recovery !== null) this.recovery = null; else this.general.shift();
    pending.resolve(event);
  }
  /** @param {Omit<import('./events.js').InputEvent,'epoch'|'sequence'|'width'|'height'|'cols'|'rows'>} data owned device sample */
  admitDevice(data) {
    if (this.selection !== 2 || (this.mask & (data.kind==='pointer'?4:8))===0) return;
    const tail = this.general[this.general.length-1];
    const merge = data.kind==='pointer' && data.action===1 && tail?.kind==='pointer' &&
      tail.action===1 && tail.epoch===this.epoch && tail.id===data.id && tail.pointerType===data.pointerType &&
      tail.buttons===data.buttons && tail.modifiers===data.modifiers;
    if (!merge && this.general.length===INPUT_ORDINARY_LIMIT) {this.recover(1,1n);return;}
    const event=Object.freeze({...data,epoch:this.epoch,sequence:this.ordinal(),
      width:this.width,height:this.height,cols:this.cols,rows:this.rows});
    if (merge) this.general[this.general.length-1]=event; else this.general.push(event);
    this.deliverGeneral();
  }
  /** @param {number} x CSS coordinate @param {number} y CSS coordinate @returns {number[]|null} complete current cell */
  positionToCell(x,y) {
    if (![x,y].every(Number.isFinite)) throw new TypeError('finite coordinates required');
    if (this.cell===null) throw new Error('console cell geometry unavailable');
    const {width,height}=this.cell, column=Math.floor(x/width), row=Math.floor(y/height);
    return x>=0 && y>=0 && x<this.width && y<this.height &&
      (column+1)*width<=this.width && (row+1)*height<=this.height &&
      column<this.cols && row<this.rows ? [column,row] : null;
  }
  /** Place a native candidate caret using this owner's actual measured cells.
   * @param {number} column console column @param {number} row console row */
  setTextCellCaret(column,row) {
    if(!Number.isInteger(column)||!Number.isInteger(row)||column<0||row<0) throw new TypeError('invalid text cell caret');
    if(this.cell===null) throw new Error('console cell geometry unavailable');
    const {width,height}=this.cell;
    if(![width,height].every(n=>Number.isFinite(n)&&n>0)) throw new TypeError('invalid measured cell geometry');
    if(column>=this.cols||row>=this.rows||(column+1)*width>this.width||(row+1)*height>this.height) throw new TypeError('text cell caret is outside complete cells');
    this.text.setCaret(column*width,row*height,height);
  }
  /** @param {ConsoleEvent} event queued immutable data */
  push(event) {
    if (this.selection === 2) {
      if ((this.mask & (event.kind === 'key' ? 1 : 2)) === 0) return;
      if (this.general.length === INPUT_ORDINARY_LIMIT) { this.recover(1, 1n); return; }
      this.general.push(Object.freeze({kind:event.kind, epoch:this.epoch, sequence:this.ordinal(), console:Object.freeze({...event}),
        width:this.width, height:this.height, cols:this.cols, rows:this.rows}));
      this.deliverGeneral();
      return;
    }
    if (this.pending?.kind === 'legacy') {
      const pending = this.pending;
      this.pending = null;
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.resolve(Object.freeze(event));
    } else {
      if (this.events.length === CONSOLE_EVENT_LIMIT) this.events.shift();
      this.events.push(Object.freeze(event));
    }
  }
  /** @param {number} cols live columns @param {number} rows live rows @param {number} [width] CSS width @param {number} [height] CSS height */
  resize(cols, rows, width = this.width, height = this.height) {
    if (![cols, rows].every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff) ||
        ![width, height].every(n => Number.isFinite(n) && n >= 0 && Math.round(n) <= 0xffffffff)) return;
    this.cols = cols; this.rows = rows; this.width = Math.round(width); this.height = Math.round(height);
    if (this.width===0 || this.height===0) this.pointer.clear(true);
    this.text.place();
    if (this.text.active()) {
      if (this.width === 0 || this.height === 0) this.text.close();
      else if (this.appFocused) this.text.open();
    }
    if (this.mode === 'raw') this.push({ kind: 'resize', key: 0, action: 0, char: null, modifiers: 0, cols, rows });
  }
  /** @param {number} timeout -1 waits, 0 polls, positive bounds wait @returns {ConsoleEvent | null | Promise<ConsoleEvent | null>} event */
  read(timeout) {
    if (!Number.isInteger(timeout) || timeout < -1 || timeout > 2147483647) throw new RangeError('invalid event timeout');
    if (this.selection !== 1 || this.pending !== null) throw new Error('legacy event input is unavailable or already owned');
    const event = this.events.shift();
    if (event !== undefined) return event;
    if (timeout === 0) return null;
    return new Promise((resolve, reject) => {
      const pending = { kind:/** @type {const} */ ('legacy'), resolve, reject, timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null) };
      this.pending = pending;
      if (timeout > 0) pending.timer = setTimeout(() => {
        if (this.pending !== pending) return;
        this.pending = null;
        resolve(null);
      }, timeout);
    });
  }
  /** @param {number} timeout internal timeout @param {number} capacity reply capacity @returns {import('./events.js').InputEvent | null | Promise<import('./events.js').InputEvent | null>} next */
  readGeneral(timeout, capacity) {
    if (!Number.isInteger(timeout) || timeout < -1 || timeout > 2147483647) throw new RangeError('invalid event timeout');
    if (this.selection !== 2 || this.pending !== null) throw new Error('general event input is unavailable or already owned');
    const event = this.recovery ?? this.general[0];
    if (event !== undefined && event !== null) {
      if (encodeInputEvent(event).length > capacity) throw new RangeError('input reply capacity');
      if (this.recovery !== null) this.recovery = null; else this.general.shift();
      return event;
    }
    if (timeout === 0) return null;
    return new Promise((resolve, reject) => {
      const pending = {kind:/** @type {const} */ ('general'), resolve, reject, capacity, timer:/** @type {ReturnType<typeof setTimeout> | null} */ (null)};
      this.pending = pending;
      if (timeout > 0) pending.timer = setTimeout(() => {
        if (this.pending !== pending) return;
        this.pending = null; resolve(null);
      }, timeout);
    });
  }
  /** @returns {boolean} whether a wait was cancelled */
  cancel() {
    const pending = this.pending;
    if (pending === null) return false;
    this.pending = null;
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.reject(new Error('raw event input cancelled'));
    return true;
  }
  changed() { for (const observer of this.observers) observer(); }
  /** @param {() => void} observer held-key mirror @returns {() => void} unsubscribe */
  observe(observer) { this.observers.add(observer); observer(); return () => { this.observers.delete(observer); }; }
  reset() {
    this.promptClipboard.close();
    this.cancel();
    this.pointer.clear(false);
    this.pointer.position = null;
    this.text.close();
    this.text.context = null;
    this.text.transaction = 0n;
    this.text.caret = {x:0,y:0,height:16};
    this.focusCheck = null;
    this.mode = 'line';
    this.selection = 0;
    this.seenGeneral = false;
    this.carriedDropped = 0n;
    this.mask = 0;
    this.events = [];
    this.general = [];
    this.recovery = null;
    this.epoch = 0n;
    this.sequence = 0n;
    this.textSequence = 0n;
    this.pressed.clear();
    this.held.clear();
    this.changed();
  }
  dispose() { this.promptClipboard.close(); this.reset(); this.pointer.bind(null); this.line = null; this.attach(null); }
}

/** @param {ConsoleEvent} event data @param {Uint8Array} buffer fixed reply */
export function encodeConsoleEvent(event, buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  buffer.fill(0);
  [event.kind === 'key' ? 1 : 2, event.key, event.action, event.char ?? 0xffffffff,
    event.modifiers, event.cols, event.rows].forEach((value, i) => view.setUint32(i * 4, value, true));
}
