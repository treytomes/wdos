/** One keyboard owner for line input, raw events and mirrored held keys. */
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

export class ConsoleInput {
  /** @param {Window | null} [target] keyboard target */
  constructor(target = null) {
    this.mode = 'line';
    /** @type {Window | null} */ this.target = null;
    /** @type {((event: KeyboardEvent) => void) | null} */ this.line = null;
    /** @type {ConsoleEvent[]} */ this.events = [];
    this.held = new Set();
    /** @type {Map<string, number>} physical presses, so releasing one Shift does not release both */
    this.pressed = new Map();
    /** @type {Set<() => void>} */ this.observers = new Set();
    /** @type {{ resolve: (event: ConsoleEvent | null) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> | null } | null} */
    this.pending = null;
    this.down = (/** @type {KeyboardEvent} */ event) => this.key(event, false);
    this.up = (/** @type {KeyboardEvent} */ event) => this.key(event, true);
    this.blur = () => { this.pressed.clear(); this.held.clear(); this.events = []; this.changed(); };
    this.attach(target);
  }
  /** @param {Window | null} target keyboard window */
  attach(target) {
    if (this.target === target) return;
    if (this.target !== null) {
      this.target.removeEventListener('keydown', this.down);
      this.target.removeEventListener('keyup', this.up);
      this.target.removeEventListener('blur', this.blur);
    }
    this.target = target;
    this.blur();
    target?.addEventListener('keydown', this.down);
    target?.addEventListener('keyup', this.up);
    target?.addEventListener('blur', this.blur);
  }
  /** @param {KeyboardEvent} event browser event @param {boolean} release keyup */
  key(event, release) {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'c') return;
    const physical = event.code || event.key.toLowerCase();
    const previous = this.pressed.get(physical);
    const key = release && previous !== undefined ? previous : keyOf(event);
    const wasDown = previous !== undefined;
    if (release) this.pressed.delete(physical); else this.pressed.set(physical, key);
    this.held.clear();
    for (const value of this.pressed.values()) this.held.add(value);
    this.changed();
    if (this.mode === 'line') { if (!release) this.line?.(event); return; }
    if (release && !wasDown) return;
    event.preventDefault?.();
    const chars = Array.from(event.key);
    const char = chars.length === 1 ? event.key.codePointAt(0) ?? null : null;
    this.push({ kind: 'key', key, action: release ? 2 : event.repeat ? 3 : 1, char,
      modifiers: (event.shiftKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.altKey ? 4 : 0) | (event.metaKey ? 8 : 0),
      cols: 0, rows: 0 });
  }
  /** @param {'line' | 'raw'} mode input owner */
  setMode(mode) {
    if (mode !== 'line' && mode !== 'raw') throw new TypeError('input mode must be line or raw');
    if (mode === this.mode) return;
    if (mode === 'raw' && (this.target === null || this.line !== null)) throw new Error('raw input is unavailable or a line is active');
    this.cancel();
    this.events = [];
    this.mode = mode;
  }
  /** @param {ConsoleEvent} event queued immutable data */
  push(event) {
    if (this.pending !== null) {
      const pending = this.pending;
      this.pending = null;
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.resolve(Object.freeze(event));
    } else {
      if (this.events.length === CONSOLE_EVENT_LIMIT) this.events.shift();
      this.events.push(Object.freeze(event));
    }
  }
  /** @param {number} cols live columns @param {number} rows live rows */
  resize(cols, rows) {
    if (this.mode === 'raw') this.push({ kind: 'resize', key: 0, action: 0, char: null, modifiers: 0, cols, rows });
  }
  /** @param {number} timeout -1 waits, 0 polls, positive bounds wait @returns {ConsoleEvent | null | Promise<ConsoleEvent | null>} event */
  read(timeout) {
    if (!Number.isInteger(timeout) || timeout < -1 || timeout > 2147483647) throw new RangeError('invalid event timeout');
    if (this.mode !== 'raw' || this.pending !== null) throw new Error('raw event input is unavailable or already owned');
    const event = this.events.shift();
    if (event !== undefined) return event;
    if (timeout === 0) return null;
    return new Promise((resolve, reject) => {
      const pending = { resolve, reject, timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null) };
      this.pending = pending;
      if (timeout > 0) pending.timer = setTimeout(() => {
        if (this.pending !== pending) return;
        this.pending = null;
        resolve(null);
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
  reset() { this.cancel(); this.mode = 'line'; this.events = []; }
  dispose() { this.reset(); this.line = null; this.attach(null); }
}

/** @param {ConsoleEvent} event data @param {Uint8Array} buffer fixed reply */
export function encodeConsoleEvent(event, buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  buffer.fill(0);
  [event.kind === 'key' ? 1 : 2, event.key, event.action, event.char ?? 0xffffffff,
    event.modifiers, event.cols, event.rows].forEach((value, i) => view.setUint32(i * 4, value, true));
}
