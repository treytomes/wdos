/**
 * Colour values for the display system.
 *
 * A colour is a frozen `{ r, g, b, a }` object. Every channel is an 8-bit
 * integer 0–255 — the same units as `ImageData` and `Uint8ClampedArray` — so
 * writing a pixel needs no conversion. `toCss()` is the one place a colour
 * becomes a string, and it divides alpha by 255 for CSS.
 */

const CHANNELS = ['r', 'g', 'b', 'a'];

function assertChannel(name, value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(
      `colour channel ${name} must be an integer from 0 to 255, got ${String(value)}`,
    );
  }
  return value;
}

export function rgba(r, g, b, a = 255) {
  return Object.freeze({
    r: assertChannel('r', r),
    g: assertChannel('g', g),
    b: assertChannel('b', b),
    a: assertChannel('a', a),
  });
}

export function rgb(r, g, b) {
  return rgba(r, g, b, 255);
}

export function isColor(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    CHANNELS.every(
      (name) => Number.isInteger(value[name]) && value[name] >= 0 && value[name] <= 255,
    )
  );
}

function assertColor(value, label = 'colour') {
  if (!isColor(value)) {
    throw new TypeError(`${label} must be a colour object { r, g, b, a } with channels 0-255`);
  }
  return value;
}

export function withAlpha(colour, alpha) {
  const source = assertColor(colour);
  return rgba(source.r, source.g, source.b, alpha);
}

export function equals(a, b) {
  if (a === b) return true;
  if (!isColor(a) || !isColor(b)) return false;
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

export function lerp(from, to, t) {
  const start = assertColor(from, 'from');
  const end = assertColor(to, 'to');
  const amount = Math.min(1, Math.max(0, Number(t)));
  if (Number.isNaN(amount)) throw new RangeError(`lerp amount must be a number, got ${String(t)}`);
  const mix = (a, b) => Math.round(a + (b - a) * amount);
  return rgba(
    mix(start.r, end.r),
    mix(start.g, end.g),
    mix(start.b, end.b),
    mix(start.a, end.a),
  );
}

const cssCache = new WeakMap();

export function toCss(colour) {
  const value = assertColor(colour);
  const cached = cssCache.get(value);
  if (cached) return cached;

  const alpha = Math.round((value.a / 255) * 1000) / 1000;
  const css = `rgba(${value.r}, ${value.g}, ${value.b}, ${alpha})`;
  cssCache.set(value, css);
  return css;
}

/** The DOS/CGA sixteen, plus a fully transparent value. */
export const color = Object.freeze({
  black: rgb(0, 0, 0),
  blue: rgb(0, 0, 170),
  green: rgb(0, 170, 0),
  cyan: rgb(0, 170, 170),
  red: rgb(170, 0, 0),
  magenta: rgb(170, 0, 170),
  brown: rgb(170, 85, 0),
  lightGray: rgb(170, 170, 170),
  darkGray: rgb(85, 85, 85),
  lightBlue: rgb(85, 85, 255),
  lightGreen: rgb(85, 255, 85),
  lightCyan: rgb(85, 255, 255),
  lightRed: rgb(255, 85, 85),
  lightMagenta: rgb(255, 85, 255),
  yellow: rgb(255, 255, 85),
  white: rgb(255, 255, 255),
  clear: rgba(0, 0, 0, 0),
});
