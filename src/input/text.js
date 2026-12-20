/** Native text capture belongs to the ConsoleInput owner, never a drawing layer.
 * Only an explicitly selected text scope creates this bounded, transient proxy. */
import { INPUT_DRAFT_LIMIT, INPUT_TEXT_LIMIT, INPUT_U64_MAX, scalarText } from './events.js';
import { INPUT_CONTEXT_LIMIT, nativeContext, uniqueReplacement } from './context.js';

const edits = Object.freeze({
  deleteContentBackward:1, deleteContentForward:2, deleteWordBackward:3, deleteWordForward:4,
  deleteSoftLineBackward:5, deleteSoftLineForward:6, deleteHardLineBackward:7, deleteHardLineForward:8,
  historyUndo:9, historyRedo:10,
});

export class TextCapture {
  /** @param {import('./console.js').ConsoleInput} owner single input owner */
  constructor(owner) {
    this.owner = owner;
    /** @type {HTMLTextAreaElement | null} */ this.proxy = null;
    /** @type {HTMLElement | null} */ this.previous = null;
    this.transaction = 0n;
    this.composing = false;
    this.blockComposition = false;
    /** @type {{kind:string, text:string} | null} one same-native-transaction trailing notification */
    this.tail = null;
    this.finalSeen = false;
    this.caret = {x:0, y:0, height:16};
    /** @type {import('./context.js').TextContext|null} editor-owned immutable window */
    this.context = null;
    /** @type {{context:import('./context.js').TextContext,type:string,data:string|null,range:{start:number,end:number}|null}|null} */
    this.mutation = null;
    this.selected = (/** @type {Event} */ e) => {
      if(this.context!==null && !this.composing && this.mutation===null && this.accepts(e) && !this.selectionMatches()) this.refuse(4);
    };
    this.before = (/** @type {InputEvent} */ e) => this.beforeInput(e);
    this.input = (/** @type {InputEvent} */ e) => this.onInput(e);
    this.paste = (/** @type {ClipboardEvent} */ e) => this.onPaste(e);
    this.start = (/** @type {CompositionEvent} */ e) => this.composition('start', e);
    this.update = (/** @type {CompositionEvent} */ e) => this.composition('update', e);
    this.end = (/** @type {CompositionEvent} */ e) => this.composition('end', e);
    this.click = (/** @type {MouseEvent} */ e) => {
      // Canvas is non-focusable: re-arm only for an actual app-surface click.
      if (/** @type {Element | null} */ (e.target)?.tagName === 'CANVAS') {
        this.owner.syncFocus(e.target);
        this.focus();
      }
    };
  }
  active() { return this.owner.selection === 2 && (this.owner.mask & 32) !== 0; }
  /** @param {Event} e native event @returns {boolean} admitted internal owner */
  accepts(e) {
    if (!this.active() || this.owner.width === 0 || this.owner.height === 0 ||
        e.defaultPrevented || e.target !== this.proxy || this.proxy === null) return false;
    this.owner.syncFocus(e.target);
    return this.owner.appFocused;
  }
  open() {
    const doc = this.owner.target?.document;
    if (!this.active() || !this.owner.appFocused || this.owner.width === 0 || this.owner.height === 0 ||
        !doc?.createElement || this.proxy !== null) return;
    const proxy = doc.createElement('textarea');
    proxy.setAttribute('aria-label', 'wdos program text input');
    proxy.setAttribute('aria-description', 'Text is sent to the running program. Escape and shortcuts are handled by the program.');
    proxy.setAttribute('aria-live', 'polite');
    proxy.autocomplete = 'off'; proxy.spellcheck = false;
    // One unit beyond the accepted UTF8 budget: native maxlength truncation
    // cannot turn an oversized ASCII mutation into a plausible accepted prefix.
    proxy.maxLength = INPUT_TEXT_LIMIT+INPUT_CONTEXT_LIMIT+1;
    proxy.wrap = 'off';
    proxy.setAttribute('autocapitalize', 'off');
    proxy.tabIndex = -1;
    // Not display:none or off-screen: native IME needs a laid-out focusable caret.
    // Draft remains available to accessibility while program draws its own preview.
    proxy.style.cssText = 'position:fixed;z-index:1;width:1px;padding:0;margin:0;border:0;resize:none;overflow:hidden;opacity:0.01;pointer-events:none;font:16px sans-serif;color:transparent;background:transparent;caret-color:transparent;';
    this.proxy = proxy;
    this.previous = /** @type {HTMLElement | null} */ (doc.activeElement);
    for (const [type, fn] of this.listeners()) proxy.addEventListener(type, fn);
    doc.body.appendChild(proxy);
    this.clear();
    this.owner.target?.addEventListener('click', this.click);
    this.place();
    if (this.owner.appFocused && !this.owner.excluded(this.previous)) this.focus();
  }
  /** @returns {Array<[string, EventListener]>} owned proxy listeners */
  listeners() {
    return [
      ['beforeinput', /** @type {EventListener} */ (this.before)], ['input', /** @type {EventListener} */ (this.input)],
      ['paste', /** @type {EventListener} */ (this.paste)], ['compositionstart', /** @type {EventListener} */ (this.start)],
      ['compositionupdate', /** @type {EventListener} */ (this.update)], ['compositionend', /** @type {EventListener} */ (this.end)],
      ['select', this.selected],
    ];
  }
  focus() { if (this.active() && this.owner.appFocused) this.proxy?.focus({preventScroll:true}); }
  close() {
    const proxy = this.proxy, previous = this.previous;
    this.cancel();
    this.proxy = null; this.previous = null;
    this.owner.target?.removeEventListener('click', this.click);
    if (proxy === null) return;
    for (const [type, fn] of this.listeners()) proxy.removeEventListener(type, fn);
    const restore = proxy.ownerDocument.activeElement === proxy && this.owner.windowFocused;
    proxy.remove();
    // Never steal focus back from toolbar/dialog/browser UI.
    if (restore && previous?.isConnected && !this.owner.excluded(previous)) previous.focus?.({preventScroll:true});
  }
  clear() {
    if(this.proxy===null) return;
    const context=this.context;
    this.proxy.value=context?.native.value ?? '';
    if(context!==null) this.proxy.setSelectionRange(context.native.offsets[context.start] ?? 0,context.native.offsets[context.end] ?? 0);
  }
  cancel() {
    this.composing = false; this.blockComposition = true; this.finalSeen = false; this.tail = null;
    this.mutation = null;
    this.clear();
  }
  /** @param {number} reason boundary */
  refuse(reason = 5) { this.cancel(); if (this.active()) this.owner.recover(reason); }
  /** @param {string} text native data @param {number} limit UTF8 bound @returns {boolean} scalar-safe bounded */
  valid(text, limit) {
    // Bound code units first, avoiding an allocation proportional to huge paste.
    return text.length <= limit && scalarText(text) && new TextEncoder().encode(text).length <= limit;
  }
  /** @param {string} kind native origin @param {string} text owned scalar value */
  trailing(kind, text) {
    // Native beforeinput/input can straddle microtask checkpoints. Retain only
    // one bounded notification token until input or a genuine new transaction.
    this.tail = {kind, text};
  }
  /** @param {InputEvent} e native notification @returns {boolean} same native transaction */
  duplicate(e) {
    const tail = this.tail;
    if (tail === null) return false;
    const matches = tail.kind.startsWith('edit:') ? e.inputType === tail.kind.slice(5) :
      tail.kind === 'paste' ? e.inputType === 'insertFromPaste' :
      e.inputType === 'insertFromComposition' || (e.inputType === 'insertText' && e.data === tail.text);
    if (matches) {
      if (e.type === 'input') this.tail = null;
      if (e.cancelable) e.preventDefault(); this.clear(); return true;
    }
    return false;
  }
  /** A genuine new key starts another transaction even if its text is identical. */
  key() { if (!this.composing) this.tail = null; }
  /** Install only after complete validation, preserving queued events and waits.
   * @param {bigint} revision snapshot identity @param {string} text Unicode window
   * @param {number} start scalar selection @param {number} end scalar selection */
  setContext(revision,text,start,end) {
    if(typeof revision!=='bigint' || revision<0n || revision>INPUT_U64_MAX || typeof text!=='string' ||
        !this.valid(text,INPUT_CONTEXT_LIMIT) || !Number.isInteger(start) || !Number.isInteger(end) ||
        start<0 || end<start || end>Array.from(text).length) throw new TypeError('invalid text context');
    if(!this.active() || (this.owner.mask & 256)===0) throw new Error('text and replacement scope required');
    const old=this.context;
    if(old!==null && revision<=old.revision) {
      if(revision===old.revision && text===old.text && start===old.start && end===old.end) return;
      throw new TypeError('stale or changed text context revision');
    }
    const context=Object.freeze({revision,text,start,end,native:nativeContext(text)});
    this.close();
    this.context=context;
    this.open();
  }
  selectionMatches() {
    const context=this.context, proxy=this.proxy;
    return context!==null && proxy!==null && proxy.value===context.native.value &&
      proxy.selectionStart===context.native.offsets[context.start] && proxy.selectionEnd===context.native.offsets[context.end];
  }
  /** @param {string} text committed text @param {number} source origin */
  commit(text,source) {
    const context=this.context;
    if(context!==null) this.owner.replaceText(context,context.start,context.end,text,source);
    else this.owner.commitText(text,source);
  }
  /** Validate an exact native target range within this proxy/window.
   * @param {InputEvent} e native intention
   * @returns {{start:number,end:number}|null|false} null absent, false invalid */
  targetRange(e) {
    const ranges=e.getTargetRanges?.() ?? [];
    if(ranges.length===0) return null;
    const context=this.context, range=ranges[0];
    if(context===null || ranges.length!==1 || range===undefined || range.startContainer!==this.proxy ||
        range.endContainer!==this.proxy || range.startOffset>range.endOffset) return false;
    // The installed selection is known even at native CRLF-collapsed positions.
    if(range.startOffset===context.native.offsets[context.start] && range.endOffset===context.native.offsets[context.end])
      return {start:context.start,end:context.end};
    const start=context.native.reverse.get(range.startOffset), end=context.native.reverse.get(range.endOffset);
    if(start===undefined || start===null || end===undefined || end===null || end<start) return false;
    return {start,end};
  }
  /** Context path: native intention with explicit or known selection, otherwise
   * allow one bounded native mutation for a uniquely proven input reply.
   * @param {InputEvent} e native beforeinput */
  contextBefore(e) {
    const context=this.context;
    if(context===null) return;
    if(this.mutation!==null) {if(e.cancelable)e.preventDefault();this.refuse(4);return;}
    if(!this.composing && !this.selectionMatches()) {if(e.cancelable)e.preventDefault();this.refuse(4);return;}
    const range=this.targetRange(e);
    if(range===false) {if(e.cancelable)e.preventDefault();this.refuse(4);return;}
    const type=e.inputType, edit=/** @type {Record<string,number>} */ (edits)[type];
    if(edit!==undefined && edit>=9) {
      if(e.cancelable)e.preventDefault();
      if((this.owner.mask&128)!==0) this.owner.edit(this.owner.textOrdinal(),edit); else this.refuse(4);
      this.trailing(`edit:${type}`,'');this.clear();return;
    }
    const insertion=['insertText','insertLineBreak','insertParagraph','insertFromComposition'].includes(type);
    const deletion=edit!==undefined && edit<9;
    if(!insertion && !deletion && type!=='insertReplacementText') {if(e.cancelable)e.preventDefault();this.refuse(4);return;}
    const data=type==='insertLineBreak'||type==='insertParagraph'?'\n':e.data;
    if(typeof data==='string' && !this.valid(data,INPUT_TEXT_LIMIT)) {if(e.cancelable)e.preventDefault();this.refuse();return;}
    const known=range ?? (insertion || (deletion && context.start<context.end) ? {start:context.start,end:context.end}:null);
    if(known!==null && (typeof data==='string'||deletion)) {
      if(e.cancelable)e.preventDefault();
      const text=deletion?'':/** @type {string} */ (data);
      const composition=this.composing||type==='insertFromComposition', epoch=this.owner.epoch;
      this.owner.replaceText(context,known.start,known.end,text,composition?2:1);
      if(this.owner.epoch!==epoch)return;
      if(composition)this.finalSeen=true;
      this.trailing(deletion?`edit:${type}`:composition?'composition':'typing',text);this.clear();
      return;
    }
    // Browser default runs only inside the bounded owned proxy. No application
    // callback/IPC, second consumer queue or speculative document offsets.
    this.mutation={context,type,data:typeof data==='string'?data:null,range:known};
  }
  /** Exact known-range result or unique minimal before/after replacement.
   * @param {InputEvent} e native input */
  contextInput(e) {
    const context=this.context, mutation=this.mutation;
    this.mutation=null;
    if(context===null || (mutation!==null && (mutation.context!==context || mutation.type!==e.inputType))) {this.refuse(4);return;}
    const after=this.proxy?.value ?? '';
    if(!this.valid(after,INPUT_CONTEXT_LIMIT+INPUT_TEXT_LIMIT)) {this.refuse();return;}
    const before=context.native.value, type=e.inputType;
    const insertion=['insertText','insertLineBreak','insertParagraph','insertFromComposition'].includes(type);
    const edit=/** @type {Record<string,number>} */ (edits)[type];
    if(!insertion && type!=='insertReplacementText' && !(edit!==undefined&&edit<9)) {this.refuse(4);return;}
    let range=mutation?.range ?? (insertion?{start:context.start,end:context.end}:null);
    let text='';
    if(range===null && edit!==undefined && edit<9 && context.start===context.end && after.length<before.length) {
      // A native deletion's observed delta plus known caret/direction proves its
      // span. It does not guess word/grapheme size from a keyboard key.
      const caret=context.native.offsets[context.start] ?? 0, removed=before.length-after.length;
      const backward=edit%2===1, a=backward?caret-removed:caret, b=backward?caret:caret+removed;
      const start=a===caret?context.start:context.native.reverse.get(a), end=b===caret?context.end:context.native.reverse.get(b);
      if(start!==undefined&&start!==null&&end!==undefined&&end!==null&&start<=end) range={start,end};
    }
    if(range!==null) {
      const a=context.native.offsets[range.start] ?? -1, b=context.native.offsets[range.end] ?? -1;
      const suffix=before.slice(b);
      if(a<0 || b<a || after.length<a+suffix.length || !after.startsWith(before.slice(0,a)) || !after.endsWith(suffix)) {this.refuse(4);return;}
      text=after.slice(a,after.length-suffix.length);
      const supplied=mutation?.data ?? e.data;
      if(typeof supplied==='string' && nativeContext(supplied).value===text) text=supplied;
    } else {
      const difference=uniqueReplacement(before,after);
      if(difference===null) {this.refuse(4);return;}
      const a=Array.from(before).slice(0,difference.start).join('').length;
      const b=Array.from(before).slice(0,difference.end).join('').length;
      const start=context.native.reverse.get(a),end=context.native.reverse.get(b);
      if(start===undefined||start===null||end===undefined||end===null) {this.refuse(4);return;}
      range={start,end};text=difference.text;
    }
    const composition=this.composing||type==='insertFromComposition', epoch=this.owner.epoch;
    this.owner.replaceText(context,range.start,range.end,text,composition?2:1);
    if(this.owner.epoch!==epoch)return;
    if(composition)this.finalSeen=true;
    this.clear();
  }
  /** @param {'start'|'update'|'end'} action native phase @param {CompositionEvent} e event */
  composition(action, e) {
    if (!this.accepts(e)) return;
    if (action === 'start') {
      if(this.mutation!==null) {this.refuse(4);return;}
      if(this.context!==null && !this.selectionMatches()) {this.refuse(4);return;}
      this.tail = null; this.blockComposition = false; this.finalSeen = false;
      this.composing = true; this.transaction = this.owner.textOrdinal();
    } else if (!this.composing || this.blockComposition) { this.clear(); return; }
    const draft = e.data ?? '';
    if (!this.valid(draft, action === 'end' ? INPUT_TEXT_LIMIT : INPUT_DRAFT_LIMIT)) { this.refuse(); return; }
    if (action !== 'end') this.owner.preview(this.transaction, action === 'start' ? 1 : 2, draft);
    else {
      this.composing = false;
      // END is a phase boundary, not an insertion. Oversized final text is still
      // permitted up to the commit bound; END's draft is empty in that case.
      const epoch = this.owner.epoch;
      this.owner.preview(this.transaction, draft === '' && !this.finalSeen ? 4 : 3,
        this.valid(draft, INPUT_DRAFT_LIMIT) ? draft : '');
      if (this.owner.epoch !== epoch) return;
      if (!this.finalSeen && draft !== '') this.commit(draft, 2);
      if (this.owner.epoch !== epoch) return;
      this.trailing('composition', draft); this.clear();
    }
  }
  /** @param {InputEvent} e native beforeinput */
  beforeInput(e) {
    if (!this.accepts(e)) return;
    if (this.tail?.kind === 'typing' || this.tail?.kind.startsWith('edit:')) this.tail = null;
    // A new non-composing beforeinput is an intentional transaction, even when
    // identical to the previous composition. Only explicitly composition-
    // sourced trailing beforeinput can be suppressed without guessing.
    if (this.tail?.kind === 'composition' && e.inputType === 'insertText' && !e.isComposing) this.tail = null;
    if (this.duplicate(e)) return;
    if (e.isComposing || e.inputType === 'insertCompositionText') {
      if (this.blockComposition) { if (e.cancelable) e.preventDefault(); this.clear(); }
      else if (typeof e.data === 'string' && !this.valid(e.data, INPUT_DRAFT_LIMIT)) {
        if (e.cancelable) e.preventDefault(); this.refuse();
      }
      return; // native draft only; compositionupdate owns preview notifications
    }
    if (e.inputType === 'insertFromComposition' && this.blockComposition) {
      if (e.cancelable) e.preventDefault(); this.clear(); return;
    }
    if(this.context!==null) {this.contextBefore(e);return;}
    if (e.getTargetRanges?.().length) { if (e.cancelable) e.preventDefault(); this.refuse(4); return; }
    const edit = /** @type {Record<string, number>} */ (edits)[e.inputType];
    if (edit !== undefined) {
      if (e.cancelable) e.preventDefault();
      if ((this.owner.mask & 128) !== 0) this.owner.edit(this.owner.textOrdinal(), edit);
      else this.refuse(4); // no guessed key or silently lost mobile edit
      this.trailing(`edit:${e.inputType}`, '');
      this.clear(); return;
    }
    const text = e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph' ? '\n' : e.data;
    if (['insertText', 'insertLineBreak', 'insertParagraph', 'insertFromComposition'].includes(e.inputType)) {
      if (typeof text !== 'string') return; // input fallback may supply the value
      if (e.cancelable) e.preventDefault();
      if (!this.valid(text, INPUT_TEXT_LIMIT)) { this.refuse(); return; }
      const finalComposition = this.composing || e.inputType === 'insertFromComposition';
      const epoch = this.owner.epoch;
      this.owner.commitText(text, finalComposition ? 2 : 1);
      if (this.owner.epoch !== epoch) return;
      if (finalComposition) this.finalSeen = true;
      this.trailing(finalComposition ? 'composition' : 'typing', text);
      this.clear();
    } else if (e.inputType === 'insertFromPaste') {
      // A paste event supplies clipboard data; never poll the global clipboard.
      if (e.cancelable) e.preventDefault();
      this.refuse(4);
    } else {
      if (e.cancelable) e.preventDefault();
      this.refuse(4); // replacement/autocorrect need the separately negotiated context
    }
  }
  /** @param {InputEvent} e fallback for noncancelable/missing beforeinput */
  onInput(e) {
    if (!this.accepts(e)) return;
    if (this.duplicate(e)) return;
    if (e.isComposing || e.inputType === 'insertCompositionText') {
      if (!this.valid(this.proxy?.value ?? '', INPUT_DRAFT_LIMIT+(this.context===null?0:INPUT_CONTEXT_LIMIT))) this.refuse();
      return;
    }
    if (e.inputType === 'insertFromComposition' && this.blockComposition) { this.clear(); return; }
    if(this.context!==null) {this.contextInput(e);return;}
    if (!['insertText', 'insertLineBreak', 'insertParagraph', 'insertFromComposition'].includes(e.inputType)) {
      this.refuse(4); return;
    }
    const text = e.data ?? this.proxy?.value ?? '';
    if (!this.valid(text, INPUT_TEXT_LIMIT)) { this.refuse(); return; }
    const finalComposition = this.composing || e.inputType === 'insertFromComposition';
    const epoch = this.owner.epoch;
    this.owner.commitText(text, finalComposition ? 2 : 1);
    if (this.owner.epoch !== epoch) return;
    if (finalComposition) this.finalSeen = true;
    this.clear();
  }
  /** @param {ClipboardEvent} e supplied clipboard event */
  onPaste(e) {
    if (!this.accepts(e)) return;
    if (e.cancelable) e.preventDefault();
    if(this.mutation!==null) {this.refuse(4);return;}
    const types=Array.from(e.clipboardData?.types ?? []);
    if(types.length!==0 && !types.includes('text/plain') && !types.includes('text')) {this.refuse(4);return;}
    const text = e.clipboardData?.getData('text/plain');
    if (typeof text !== 'string') { this.refuse(4); return; }
    if (!this.valid(text, INPUT_TEXT_LIMIT)) { this.refuse(); return; }
    if(this.context!==null && !this.composing && !this.selectionMatches()) {this.refuse(4);return;}
    if (this.composing) {
      const epoch=this.owner.epoch;
      this.owner.preview(this.transaction, 4, ''); this.cancel();
      if(this.owner.epoch!==epoch)return;
    }
    const epoch = this.owner.epoch;
    this.commit(text, 3);
    if (this.owner.epoch !== epoch) return;
    this.trailing('paste', text); this.clear();
  }
  /** @param {number} x drawable CSS x @param {number} y drawable CSS y @param {number} height candidate caret height */
  setCaret(x, y, height) {
    if (!this.active()) throw new Error('text input scope required');
    if (![x, y, height].every(Number.isFinite) || height <= 0) throw new TypeError('invalid text caret');
    this.caret = {x, y, height}; this.place();
  }
  place() {
    if (this.proxy === null) return;
    const {width, height} = this.owner, caret = this.caret;
    // The caret contract is drawable-relative logical pixels, but the proxy is
    // fixed in viewport CSS. Resolve origin and VM scale at placement/layout only;
    // cell queries remain data-only and backing dimensions/DPR never enter it.
    const rect = this.owner.pointer.surface?.getBoundingClientRect();
    const left = rect?.left ?? 0, top = rect?.top ?? 0, scale = this.owner.presentationScale;
    const visibleHeight = Math.max(1, Math.min(caret.height, Math.max(1, height)));
    this.proxy.style.left = `${left + scale * Math.max(0, Math.min(caret.x, Math.max(0, width - 1)))}px`;
    this.proxy.style.top = `${top + scale * Math.max(0, Math.min(caret.y, Math.max(0, height - visibleHeight)))}px`;
    this.proxy.style.height = `${scale * visibleHeight}px`;
    this.proxy.style.visibility = width === 0 || height === 0 ? 'hidden' : 'visible';
  }
}
