/** F3 payload preflight; all raster work remains in PixelDisplay. */
import { rgba, color as palette } from '../display/color.js';

export const PIXEL_MUTATIONS = Object.freeze([100, 103, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114]);
export const PIXEL_QUERIES = Object.freeze([101, 102, 104]);

/** @param {import('../display/pixel.js').PixelDisplay} display attached layer
 * @param {number} op operation @param {Uint8Array} bytes owned payload
 * @returns {() => void} preflighted effect */
export function preparePixel(display, op, bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  /** @param {number} size exact size */
  const size = (size) => { if (bytes.length !== size) throw new Error('invalid pixel payload'); };
  /** @param {number} at offset @returns {import('../display/color.js').Color} copied color */
  const color = (at) => rgba(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);
  /** @param {number} at offset @returns {import('../display/color.js').Color | null} override; null means pen at execution time */
  const selected = (at) => {
    const flag = view.getUint32(at, true);
    if (flag > 1 || (flag === 0 && bytes.subarray(at + 4, at + 8).some((v) => v !== 0))) throw new Error('invalid pixel color');
    return flag === 1 ? color(at + 4) : null;
  };
  if (op === 101) {
    size(8);
    return () => { view.setUint32(0, display.width, true); view.setUint32(4, display.height, true); };
  }
  if (op === 102) {
    size(4);
    return () => { const c = display.penColor; bytes.set([c.r, c.g, c.b, c.a]); };
  }
  if (op === 103) {
    size(4);
    const c = color(0);
    return () => { display.penColor = c; };
  }
  if (op === 104) {
    size(16);
    const x = view.getInt32(0, true), y = view.getInt32(4, true);
    return () => {
      const c = display.pixel(x, y);
      view.setUint32(8, c === null ? 0 : 1, true);
      bytes.set(c === null ? [0, 0, 0, 0] : [c.r, c.g, c.b, c.a], 12);
    };
  }
  if (op === 100) {
    size(8);
    const c = selected(0) ?? palette.clear;
    return () => { display.clear(c); };
  }
  if (op === 113 || op === 114) {
    size(4);
    const shift = view.getInt32(0, true);
    return () => { if (op === 113) display.scrollX(shift); else display.scrollY(shift); };
  }
  if (op === 105) {
    size(16);
    const x = view.getInt32(0, true), y = view.getInt32(4, true), c = selected(8);
    return () => { display.setPixel(x, y, c ?? display.penColor); };
  }
  if ([106, 107, 108, 111, 112].includes(op)) {
    size(24);
    const x0 = view.getInt32(0, true), y0 = view.getInt32(4, true);
    const x1 = view.getInt32(8, true), y1 = view.getInt32(12, true), c = selected(16);
    // Native Bresenham visits the whole segment. Refuse excessive spans rather
    // than clipping/restarting it and changing rounding or alpha at its edges.
    if (op === 106 && Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) > 65536) throw new Error('line span exceeds 65536');
    return () => {
      const ink = c ?? display.penColor;
      if (op === 106) display.drawLine(x0, y0, x1, y1, ink);
      else if (op === 107) display.drawRect(x0, y0, x1, y1, ink);
      else if (op === 108) display.fillRect(x0, y0, x1, y1, ink);
      else if (op === 111) display.drawEllipse(x0, y0, x1, y1, ink);
      else display.fillEllipse(x0, y0, x1, y1, ink);
    };
  }
  if (op === 109 || op === 110) {
    if (bytes.length < 12) throw new Error('invalid polygon');
    const count = view.getUint32(0, true);
    if (count > 128) throw new Error('polygon exceeds 128 vertices');
    size(12 + count * 8);
    const c = selected(4);
    /** @type {Array<[number, number]>} */ const points = [];
    for (let i = 0; i < count; i += 1) points.push([view.getInt32(12 + i * 8, true), view.getInt32(16 + i * 8, true)]);
    return () => {
      if (display.width === 0 || display.height === 0) return;
      if (op === 109) display.drawPoly(points, c ?? display.penColor);
      else display.fillPoly(points, c ?? display.penColor);
    };
  }
  throw new Error('invalid pixel operation');
}
