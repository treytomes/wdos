/** The host's terminal state dispatcher. No Lisp values cross this boundary. */
import { color, isColor, rgba } from '../display/color.js';
import { CONSOLE_CONTROL as OP } from '../fs/control.js';
import { STATUS } from '../fs/status.js';
import { CONSOLE_BATCH_BYTES, decodeConsoleBatch, decodeConsoleDeferred } from '../fs/console-batch.js';
import { CONSOLE_EVENT_BYTES, consoleKeyName, encodeConsoleEvent } from '../input/console.js';
import { INPUT_MASK, INPUT_MAX_BYTES, encodeInputEvent } from '../input/events.js';

/**
 * @typedef {import('./host.js').Terminal & {
 *   cols?: number, rows?: number, column?: number, row?: number,
 *   color?: import('../display/color.js').Color,
 *   backgroundColor?: import('../display/color.js').Color | null,
 *   selectedBackgroundColor?: import('../display/color.js').Color,
 *   inverse?: boolean, cursorVisible?: boolean, cursorBlink?: boolean,
 *   tabWidth?: number,
 *   cell?: (column: number, row: number) => string,
 *   getCellColor?: (column: number, row: number) => { fg: import('../display/color.js').Color, bg: import('../display/color.js').Color | null },
 *   setConsoleCell?: (column: number, row: number, glyph: number, foreground: import('../display/color.js').Color, background: import('../display/color.js').Color) => void,
 *   consoleScroll?: (lines: number) => void,
 *   consoleReservedTop?: number,
 *   reserveConsoleTop?: (rows: number) => number,
 *   releaseConsoleTop?: (token: number) => void,
 *   resetConsoleReservations?: () => void,
 *   saveConsoleScreen?: () => number,
 *   restoreConsoleScreen?: (token: number) => void,
 *   consoleInput?: import('../input/console.js').ConsoleInput,
 *   restoreConsolePosition?: (column: number, row: number, pendingWrap: boolean) => void
 * }} StateTerminal
 */

/**
 * @param {StateTerminal} terminal the owning Host's terminal
 * @returns {((request: number, buffer: Uint8Array) => number | Promise<number>) & { submit: () => void, prepare: (request: number, buffer: Uint8Array) => () => number }} state controls and ordered submission
 */
export function createTerminalControl(terminal) {
  const sizes = [0, 8, 8, 8, 8, 8, 4, 4, 4, 4, 4, 4, 32, 32, 8, 16, 4, -1, 16, 24];
  /** @returns {boolean} whether a real cell grid is available */
  const geometry = () => Number.isInteger(terminal.cols) && /** @type {number} */ (terminal.cols) > 0 &&
    Number.isInteger(terminal.rows) && /** @type {number} */ (terminal.rows) > 0 &&
    Number.isInteger(terminal.column) && Number.isInteger(terminal.row);
  /** @returns {boolean} whether the color pair is available */
  const colors = () => isColor(terminal.color) && (terminal.backgroundColor === null || isColor(terminal.backgroundColor));
  /** @returns {import('../display/color.js').Color} selected color, including transparent RGB */
  const selectedBackground = () => terminal.selectedBackgroundColor ?? terminal.backgroundColor ?? color.clear;
  /** @returns {boolean} whether all presentation state can be saved */
  const state = () => geometry() && colors() && typeof terminal.inverse === 'boolean' &&
    typeof terminal.cursorVisible === 'boolean' && typeof terminal.cursorBlink === 'boolean';
  /** @param {number} column caret column @param {number} row caret row */
  const position = (column, row) => {
    terminal.column = Math.max(0, Math.min(/** @type {number} */ (terminal.cols) - 1, column));
    terminal.row = Math.max(0, Math.min(/** @type {number} */ (terminal.rows) - 1, row));
  };
  /** @param {Uint8Array} buffer packet @param {number} at offset @param {import('../display/color.js').Color} value RGBA */
  const putColor = (buffer, at, value) => buffer.set([value.r, value.g, value.b, value.a], at);
  /** @param {Uint8Array} buffer packet @param {number} at offset @returns {import('../display/color.js').Color} RGBA */
  const getColor = (buffer, at) => rgba(buffer[at] ?? 0, buffer[at + 1] ?? 0, buffer[at + 2] ?? 0, buffer[at + 3] ?? 0);

  /** @param {number} request operation @param {Uint8Array} buffer payload @param {boolean} [apply] false preflights without effects @returns {number} status */
  const dispatch = (request, buffer, apply = true) => {
    if (sizes[request] === undefined ||
        (request === OP.writeAt ? buffer.length < 20 : buffer.length !== sizes[request])) return STATUS.invalid;
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (request >= OP.clearRegion) {
      if (!geometry() || !colors() || typeof terminal.inverse !== 'boolean') return STATUS.invalid;
      const cols = /** @type {number} */ (terminal.cols);
      const rows = /** @type {number} */ (terminal.rows);
      if (request === OP.scroll) {
        if (terminal.consoleScroll === undefined) return STATUS.invalid;
        if (apply) terminal.consoleScroll(view.getInt32(0, true));
        return STATUS.ok;
      }
      const x = view.getInt32(0, true);
      const y = view.getInt32(4, true);
      const visible = (column = x, row = y) => column >= 0 && column < cols && row >= 0 && row < rows;
      if (request === OP.getCell) {
        if (terminal.cell === undefined || terminal.getCellColor === undefined) return STATUS.invalid;
        const onScreen = visible();
        const cellColors = onScreen ? terminal.getCellColor(x, y) : { fg: color.clear, bg: color.clear };
        const glyph = onScreen ? terminal.cell(x, y).charCodeAt(0) : 0;
        view.setUint32(0, onScreen ? 1 : 0, true);
        view.setUint32(4, glyph, true);
        putColor(buffer, 8, cellColors.fg);
        putColor(buffer, 12, cellColors.bg ?? color.clear);
        return 16;
      }
      if (terminal.setConsoleCell === undefined) return STATUS.invalid;
      const draw = terminal.setConsoleCell.bind(terminal);
      let fg = /** @type {import('../display/color.js').Color} */ (terminal.color);
      let bg = selectedBackground();
      if (request === OP.clearRegion) {
        const width = view.getUint32(8, true);
        const height = view.getUint32(12, true);
        if (width > 0x7fffffff || height > 0x7fffffff) return STATUS.invalid;
        if (!apply) return STATUS.ok;
        if (terminal.inverse) [fg, bg] = [bg.a === 0 ? color.black : bg, fg];
        for (let row = Math.max(0, y); row < Math.min(rows, y + height); row += 1) {
          for (let column = Math.max(0, x); column < Math.min(cols, x + width); column += 1) {
            draw(column, row, 32, fg, bg);
          }
        }
        return STATUS.ok;
      }
      const raw = request === OP.setCell;
      const flags = view.getUint32(raw ? 12 : 8, true);
      if (flags > 3 || flags === 2) return STATUS.invalid;
      if (raw && view.getUint32(8, true) > 255) return STATUS.invalid;
      if (!raw && (buffer.subarray(20).includes(10) || buffer.subarray(20).includes(13))) return STATUS.invalid;
      if ((flags & 1) !== 0) fg = getColor(buffer, raw ? 16 : 12);
      if ((flags & 2) !== 0) bg = getColor(buffer, raw ? 20 : 16);
      if (raw) {
        if (apply && visible()) draw(x, y, view.getUint32(8, true), fg, bg);
      } else {
        if (!Number.isSafeInteger(terminal.tabWidth) || /** @type {number} */ (terminal.tabWidth) < 1) return STATUS.invalid;
        if (!apply) return STATUS.ok;
        if (terminal.inverse) [fg, bg] = [bg.a === 0 ? color.black : bg, fg];
        let column = x;
        const tab = /** @type {number} */ (terminal.tabWidth);
        for (const glyph of buffer.subarray(20)) {
          const remainder = column % tab;
          const end = column + (glyph === 9 ? tab - (remainder < 0 ? remainder + tab : remainder) : 1);
          if (y >= 0 && y < rows) {
            for (let at = Math.max(0, column); at < Math.min(cols, end); at += 1) draw(at, y, glyph === 9 ? 32 : glyph, fg, bg);
          }
          column = end;
        }
      }
      return STATUS.ok;
    }
    if (request === OP.clear) {
      if (apply) terminal.clear();
      return STATUS.ok;
    }
    if ((/** @type {number[]} */ ([OP.getSize, OP.getPosition, OP.setPosition])).includes(request)) {
      if (!geometry()) return STATUS.invalid;
      if (request === OP.getSize) {
        view.setUint32(0, /** @type {number} */ (terminal.cols), true);
        view.setUint32(4, /** @type {number} */ (terminal.rows), true);
      } else if (request === OP.getPosition) {
        view.setInt32(0, /** @type {number} */ (terminal.column), true);
        view.setInt32(4, /** @type {number} */ (terminal.row), true);
      } else {
        if (apply) position(view.getInt32(0, true), view.getInt32(4, true));
        return STATUS.ok;
      }
      return 8;
    }
    if (request === OP.getColors || request === OP.setColors) {
      if (!colors()) return STATUS.invalid;
      if (request === OP.getColors) {
        putColor(buffer, 0, /** @type {import('../display/color.js').Color} */ (terminal.color));
        putColor(buffer, 4, selectedBackground());
        return 8;
      }
      const foreground = getColor(buffer, 0);
      const background = getColor(buffer, 4);
      if (apply) { terminal.color = foreground; terminal.backgroundColor = background; }
      return STATUS.ok;
    }
    const properties = /** @type {Record<number, 'inverse' | 'cursorVisible' | 'cursorBlink'>} */ ({
      [OP.getInverse]: 'inverse', [OP.setInverse]: 'inverse',
      [OP.getCursorVisible]: 'cursorVisible', [OP.setCursorVisible]: 'cursorVisible',
      [OP.getCursorBlink]: 'cursorBlink', [OP.setCursorBlink]: 'cursorBlink',
    });
    const property = properties[request];
    if (property !== undefined) {
      if (typeof terminal[property] !== 'boolean') return STATUS.invalid;
      if (request % 2 === 0) {
        view.setUint32(0, terminal[property] ? 1 : 0, true);
        return 4;
      }
      const value = view.getUint32(0, true);
      if (value > 1) return STATUS.invalid;
      if (apply) terminal[property] = value === 1;
      return STATUS.ok;
    }
    if (request === OP.getTabWidth) {
      if (!Number.isSafeInteger(terminal.tabWidth) || /** @type {number} */ (terminal.tabWidth) < 1) return STATUS.invalid;
      view.setBigUint64(0, BigInt(/** @type {number} */ (terminal.tabWidth)), true);
      return 8;
    }
    if (request === OP.getState || request === OP.setState) {
      if (!state()) return STATUS.invalid;
      if (request === OP.getState) {
        view.setInt32(0, /** @type {number} */ (terminal.column), true);
        view.setInt32(4, /** @type {number} */ (terminal.row), true);
        putColor(buffer, 8, /** @type {import('../display/color.js').Color} */ (terminal.color));
        putColor(buffer, 12, selectedBackground());
        view.setUint32(16, terminal.inverse ? 1 : 0, true);
        view.setUint32(20, terminal.cursorVisible ? 1 : 0, true);
        view.setUint32(24, terminal.cursorBlink ? 1 : 0, true);
        view.setUint32(28, /** @type {number} */ (terminal.cols), true);
        return 32;
      }
      const inverse = view.getUint32(16, true);
      const visible = view.getUint32(20, true);
      const blink = view.getUint32(24, true);
      const width = view.getUint32(28, true);
      if (inverse > 1 || visible > 1 || blink > 1 || width < 1 || width > 0x7fffffff) return STATUS.invalid;
      if (!apply) return STATUS.ok;
      const column = view.getInt32(0, true);
      const row = view.getInt32(4, true);
      const foreground = getColor(buffer, 8);
      const background = getColor(buffer, 12);
      terminal.color = foreground;
      terminal.backgroundColor = background;
      terminal.inverse = inverse === 1;
      terminal.cursorVisible = visible === 1;
      terminal.cursorBlink = blink === 1;
      const pendingWrap = column === width && width === terminal.cols;
      if (terminal.restoreConsolePosition !== undefined) terminal.restoreConsolePosition(column, row, pendingWrap);
      else position(column, row);
      return STATUS.ok;
    }
    return STATUS.invalid;
  };
  /** @type {import('../fs/console-batch.js').ConsoleCommand[]} */
  let pending = [];
  let pendingBytes = 0;
  let failure = 0;
  /** @param {number} status first refused batch wins until a barrier consumes it */
  const refuse = (status) => { if (failure === 0) failure = status; };
  /** @param {import('../fs/console-batch.js').ConsoleCommand[] | null} commands whole batch */
  const applyBatch = (commands) => {
    if (commands === null) { refuse(STATUS.invalid); return; }
    try {
      for (const command of commands) {
        const status = dispatch(command.request, command.bytes, false);
        if (status !== 0) { refuse(status < 0 ? status : STATUS.invalid); return; }
      }
      for (const command of commands) dispatch(command.request, command.bytes);
    } catch {
      refuse(STATUS.invalid);
    }
  };
  const submit = () => {
    const commands = pending;
    pending = [];
    pendingBytes = 0;
    applyBatch(commands);
  };
  /** @param {number} request operation @param {Uint8Array} buffer payload @returns {number | Promise<number>} status */
  const control = (request, buffer) => {
    if (request === OP.saveScreen || request === OP.restoreScreen) {
      submit();
      if (buffer.length !== 4) return STATUS.invalid;
      const v = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      try {
        if (request === OP.saveScreen) {
          if (v.getUint32(0, true) !== 0 || terminal.saveConsoleScreen === undefined) return STATUS.invalid;
          v.setUint32(0, terminal.saveConsoleScreen(), true);
          return 4;
        }
        if (terminal.restoreConsoleScreen === undefined) return STATUS.invalid;
        terminal.restoreConsoleScreen(v.getUint32(0, true));
        return 0;
      } catch { return STATUS.invalid; }
    }
    if (request >= OP.reserveTop && request <= OP.getReservedTop) {
      submit();
      if (buffer.length !== (request === OP.reserveTop ? 8 : 4)) return STATUS.invalid;
      const v = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      try {
        if (request === OP.reserveTop) {
          if (v.getUint32(4, true) !== 0 || terminal.reserveConsoleTop === undefined) return STATUS.invalid;
          v.setUint32(4, terminal.reserveConsoleTop(v.getUint32(0, true)), true);
          return 8;
        }
        if (request === OP.releaseTop) {
          if (terminal.releaseConsoleTop === undefined) return STATUS.invalid;
          terminal.releaseConsoleTop(v.getUint32(0, true));
          return 0;
        }
        if (!Number.isInteger(terminal.consoleReservedTop)) return STATUS.invalid;
        v.setUint32(0, /** @type {number} */ (terminal.consoleReservedTop), true);
        return 4;
      } catch { return STATUS.invalid; }
    }
    if (request === OP.positionToConsoleCell) {
      submit();
      if (buffer.length!==24 || buffer.subarray(16).some(n=>n!==0) || terminal.consoleInput===undefined) return STATUS.invalid;
      const v=new DataView(buffer.buffer,buffer.byteOffset,buffer.byteLength);
      try {
        const cell=terminal.consoleInput.positionToCell(v.getFloat64(0,true),v.getFloat64(8,true));
        buffer.fill(0);
        if (cell!==null) {v.setUint32(0,1,true);v.setUint32(4,cell[0] ?? 0,true);v.setUint32(8,cell[1] ?? 0,true);}
        return 24;
      } catch {return STATUS.invalid;}
    }
    if (request === OP.setInputTextContext) {
      submit();
      if (buffer.length<24 || buffer.length>3024 || terminal.consoleInput===undefined) return STATUS.invalid;
      const v=new DataView(buffer.buffer,buffer.byteOffset,buffer.byteLength);
      if(v.getUint32(20,true)!==0 || buffer.length!==24+v.getUint32(16,true)) return STATUS.invalid;
      try {
        const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(24));
        terminal.consoleInput.text.setContext(v.getBigUint64(0,true),text,v.getUint32(8,true),v.getUint32(12,true));
        return 0;
      } catch(error) {return error instanceof TypeError || error instanceof RangeError ? STATUS.invalid : STATUS.busy;}
    }
    if (request === OP.setInputTextCaret) {
      submit();
      if (buffer.length !== 32 || buffer.subarray(28).some(n => n !== 0) || terminal.consoleInput === undefined) return STATUS.invalid;
      const v = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      const space=v.getUint32(24,true);
      if(space>1||(space===1&&v.getFloat64(16,true)!==1)) return STATUS.invalid;
      try {
        if(space===1) terminal.consoleInput.setTextCellCaret(v.getFloat64(0,true),v.getFloat64(8,true));
        else terminal.consoleInput.text.setCaret(v.getFloat64(0,true), v.getFloat64(8,true), v.getFloat64(16,true));
        return 0;
      }
      catch (error) { return error instanceof TypeError ? STATUS.invalid : STATUS.busy; }
    }
    if (request >= OP.inputCapabilities && request <= OP.readInputEvent) {
      submit();
      const owner = terminal.consoleInput;
      if (owner === undefined) return STATUS.invalid;
      const v = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      if (request === OP.readInputEvent) {
        if (buffer.length < 32 || buffer.length > INPUT_MAX_BYTES || v.getUint32(0,true) !== 1 ||
            v.getUint32(8,true) !== buffer.length || buffer.subarray(12,32).some(n => n !== 0)) return STATUS.invalid;
        const timeout = v.getInt32(4,true);
        const deliver = (/** @type {import('../input/events.js').InputEvent | null} */ event) => {
          if (event === null) return 0;
          const bytes = encodeInputEvent(event); buffer.set(bytes); return bytes.length;
        };
        try {
          const result = owner.readGeneral(timeout, buffer.length);
          return result instanceof Promise ? result.then(deliver, () => STATUS.busy) : deliver(result);
        } catch (error) { return error instanceof RangeError ? STATUS.invalid : STATUS.busy; }
      }
      if (buffer.length !== 16) return STATUS.invalid;
      if (request === OP.setInputSubscription) {
        if (v.getUint32(0,true) !== 1 || v.getUint32(12,true) !== 0) return STATUS.invalid;
        try { owner.setSubscription(v.getUint32(4,true),v.getUint32(8,true)); return 0; }
        catch (error) { return error instanceof TypeError ? STATUS.invalid : STATUS.busy; }
      }
      buffer.fill(0); v.setUint32(0,1,true);
      v.setUint32(4, request === OP.inputCapabilities ? INPUT_MAX_BYTES : owner.selection,true);
      v.setUint32(8, request === OP.inputCapabilities ? INPUT_MASK : owner.mask,true);
      return 16;
    }
    if (request >= OP.getInputMode && request <= OP.keyDown) {
      if (buffer.length !== (request === OP.readEvent ? CONSOLE_EVENT_BYTES : 4)) return STATUS.invalid;
      submit();
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      const owner = terminal.consoleInput;
      if (request === OP.getInputMode) { view.setUint32(0, owner?.mode === 'raw' ? 1 : 0, true); return 4; }
      if (request === OP.setInputMode) {
        const mode = view.getUint32(0, true);
        if (mode > 1 || (mode === 1 && owner?.target == null)) return STATUS.invalid;
        try { owner?.setMode(mode === 1 ? 'raw' : 'line'); return 0; }
        catch { return STATUS.busy; }
      }
      if (request === OP.keyDown) {
        const key = view.getUint32(0, true);
        if (consoleKeyName(key) === null) return STATUS.invalid;
        view.setUint32(0, owner?.held.has(key) ? 1 : 0, true);
        return 4;
      }
      const timeout = view.getInt32(0, true);
      if (timeout < -1 || owner === undefined || owner.mode !== 'raw') return STATUS.invalid;
      /** @param {import('../input/console.js').ConsoleEvent | null} event accepted immutable event @returns {number} reply length */
      const deliver = (event) => {
        if (event === null) return 0;
        encodeConsoleEvent(event, buffer);
        return CONSOLE_EVENT_BYTES;
      };
      try {
        const result = owner.read(timeout);
        return result instanceof Promise ? result.then(deliver, () => STATUS.busy) : deliver(result);
      } catch { return STATUS.busy; }
    }
    if (request === OP.defer) {
      const command = decodeConsoleDeferred(buffer);
      if (command === null) { refuse(STATUS.invalid); return 0; }
      const size = 8 + command.bytes.length;
      if (pendingBytes + size > CONSOLE_BATCH_BYTES) {
        submit();
        if (failure !== 0) { const status = failure; failure = 0; return status; }
      }
      pending.push(command);
      pendingBytes += size;
      return 0;
    }
    if (request === OP.batch) {
      submit();
      applyBatch(decodeConsoleBatch(buffer));
      return 0;
    }
    if (request === OP.flush) {
      if (buffer.length !== 0) return STATUS.invalid;
      submit();
      const status = failure;
      failure = 0;
      return status;
    }
    submit();
    return dispatch(request, buffer);
  };
  control.submit = submit;
  // Shared validation/drawing, without acquiring a terminal descriptor or
  // invoking the input dispatcher. Graphics restricts the allowed operations.
  /** @param {number} request operation @param {Uint8Array} buffer packet */
  control.prepare = (request, buffer) => {
    if (dispatch(request, buffer.slice(), false) < 0) throw new Error('invalid drawing packet');
    return () => dispatch(request, buffer);
  };
  return control;
}
