/** Native clipboard events for a trusted REPL read, never an OS API/poller.
 * Application TEXT input keeps its separate proxy and protocol. */
export const PROMPT_BYTES = 4096;
export const PROMPT_CELLS = 65536;

/** Validate the entire proposed REPL buffer before any editor mutation.
 * @param {string} text @param {number} [limit] @returns {string} */
export function promptText(text, limit = PROMPT_BYTES) {
  if (typeof text !== 'string' || text.length > limit * 2)
    throw new Error(`Paste refused: input exceeds ${limit} UTF-8 bytes.`);
  const value = text.replace(/\r\n?/gu, '\n');
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 32 && code !== 9 && code !== 10) || code === 127 ||
        (code >= 0xd800 && code <= 0xdfff))
      throw new Error('Paste refused: invalid Unicode or control character.');
  }
  if (new TextEncoder().encode(value).length > limit)
    throw new Error(`Paste refused: input exceeds ${limit} UTF-8 bytes.`);
  return value;
}

/** @typedef {{paste:(text:string)=>string,copy:()=>string|null,notify?: (text:string,level:number,duration:number)=>boolean}} Actions */
export class PromptClipboard {
  /** @param {import('./console.js').ConsoleInput} owner */
  constructor(owner) {
    this.owner = owner;
    /** @type {HTMLTextAreaElement|null} */ this.proxy = null;
    /** @type {HTMLElement|null} */ this.previous = null;
    /** @type {Actions|null} */ this.actions = null;
    this.paste = (/** @type {ClipboardEvent} */ event) => {
      if (!this.accepts(event)) return;
      event.preventDefault();
      try {
        const types = Array.from(event.clipboardData?.types ?? []);
        if (!event.clipboardData || (types.length && !types.includes('text/plain') && !types.includes('text')))
          throw new Error('Paste refused: plain text required.');
        this.show(this.actions?.paste(event.clipboardData.getData('text/plain')) ?? '');
      } catch (error) { this.show(error instanceof Error ? error.message : 'Paste refused.',2); }
      this.clear();
    };
    this.copy = (/** @type {ClipboardEvent} */ event) => {
      if (!this.accepts(event)) return;
      event.preventDefault();
      const text = this.actions?.copy();
      if (!text) { this.show('Nothing to copy; clipboard unchanged.',1); return; }
      try {
        if (!event.clipboardData) throw new Error('Copy refused: clipboard event unavailable.');
        event.clipboardData.setData('text/plain', text);
        this.show('Copied the editable REPL input.');
      } catch { this.show('Copy refused; editable input unchanged.',2); }
    };
    this.before = (/** @type {InputEvent} */ event) => {
      if (this.accepts(event)) event.preventDefault();
    };
    this.input = () => this.clear();
    this.click = (/** @type {MouseEvent} */ event) => {
      if (/** @type {Element|null} */(event.target)?.tagName !== 'CANVAS') return;
      this.owner.syncFocus(event.target); this.focus();
    };
  }
  /** @param {Event} event */
  accepts(event) {
    if (!this.actions || !this.proxy || event.target !== this.proxy || event.defaultPrevented ||
        this.owner.selection !== 0 || !this.owner.line || !this.owner.width || !this.owner.height) return false;
    this.owner.syncFocus(event.target);
    return this.owner.appFocused;
  }
  /** @param {Actions} actions */
  open(actions) {
    this.close(); this.actions = actions;
    const doc = this.owner.target?.document;
    if (!doc?.createElement) return;
    const proxy = doc.createElement('textarea');
    proxy.setAttribute('aria-label', 'wdos REPL clipboard input');
    proxy.setAttribute('aria-description', 'Paste stages Lisp text. Enter executes; Escape cancels. Copy copies the editable input.');
    proxy.autocomplete = 'off'; proxy.spellcheck = false; proxy.tabIndex = -1;
    proxy.setAttribute('autocapitalize', 'off');
    proxy.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;opacity:0.01;pointer-events:none;';
    this.proxy = proxy; this.previous = /** @type {HTMLElement|null} */ (doc.activeElement);
    proxy.addEventListener('paste', this.paste);
    proxy.addEventListener('copy', this.copy);
    proxy.addEventListener('beforeinput', this.before);
    proxy.addEventListener('input', this.input);
    doc.body.appendChild(proxy);
    this.owner.target?.addEventListener('click', this.click);
    this.clear();
    this.focus();
  }
  clear() {
    if (!this.proxy) return;
    this.proxy.value = this.actions?.copy() ?? '';
    // Copy's native command has a real bounded selection to copy. The canvas
    // caret remains the model's; Paste is event-owned, not native replacement.
    this.proxy.setSelectionRange?.(0, this.proxy.value.length);
  }
  /** @param {string} text @param {number} [level] */
  show(text,level=0) { if(text)this.actions?.notify?.(text,level,level===2?4000:2000); }
  focus() {
    if (this.actions && this.owner.selection === 0 && this.owner.appFocused && this.owner.windowFocused)
      this.proxy?.focus({preventScroll:true});
  }
  close() {
    const proxy = this.proxy, previous = this.previous;
    this.actions = null; this.proxy = null; this.previous = null;
    this.owner.target?.removeEventListener('click', this.click);
    if (proxy) {
      const restore = proxy.ownerDocument.activeElement === proxy && this.owner.windowFocused;
      proxy.removeEventListener('paste', this.paste); proxy.removeEventListener('copy', this.copy);
      proxy.removeEventListener('beforeinput', this.before); proxy.removeEventListener('input', this.input);
      proxy.remove();
      if (restore && previous?.isConnected && !this.owner.excluded(previous)) previous.focus?.({preventScroll:true});
    }
  }
}
