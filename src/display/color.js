/**
 * Colour values for the display system.
 *
 * A colour is a frozen `{ r, g, b, a }` object. Every channel is an 8-bit
 * integer 0–255 — the same units as `ImageData` and `Uint8ClampedArray` — so
 * writing a pixel needs no conversion. `toCss()` is the one place a colour
 * becomes a string, and it divides alpha by 255 for CSS.
 */

const CHANNELS = ['r', 'g', 'b', 'a'];

/**
 * A colour: four integer channels from 0 to 255, the same units as `ImageData`
 * and `Uint8ClampedArray`, so pixel work needs no conversion.
 *
 * @typedef {object} Color
 * @property {number} r red, 0–255
 * @property {number} g green, 0–255
 * @property {number} b blue, 0–255
 * @property {number} a alpha, 0 (transparent) to 255 (opaque)
 */

/**
 * Validate one channel and hand it back, so `rgba()` can assert inline.
 *
 * @param {string} name channel name, used in the error message
 * @param {number} value the channel; an integer from 0 to 255
 * @returns {number} the same value, once it is known to be valid
 * @throws {RangeError} when the value is not an integer from 0 to 255
 */
function assertChannel(name, value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(
      `colour channel ${name} must be an integer from 0 to 255, got ${String(value)}`,
    );
  }
  return value;
}

/**
 * Build a frozen colour from four channels.
 *
 * @param {number} r red, 0–255
 * @param {number} g green, 0–255
 * @param {number} b blue, 0–255
 * @param {number} [a=255] alpha, 0 (transparent) to 255 (opaque)
 * @returns {Color} the frozen colour
 * @throws {RangeError} when a channel is not an integer from 0 to 255
 */
export function rgba(r, g, b, a = 255) {
  return Object.freeze({
    r: assertChannel('r', r),
    g: assertChannel('g', g),
    b: assertChannel('b', b),
    a: assertChannel('a', a),
  });
}

/**
 * Build an opaque colour: `rgba()` with alpha 255.
 *
 * @param {number} r red, 0–255
 * @param {number} g green, 0–255
 * @param {number} b blue, 0–255
 * @returns {Color} the frozen colour
 * @throws {RangeError} when a channel is not an integer from 0 to 255
 */
export function rgb(r, g, b) {
  return rgba(r, g, b, 255);
}

/**
 * Whether a value is colour-shaped: an object whose four channels are all
 * integers from 0 to 255. It does not check that the object is frozen.
 *
 * @param {unknown} value anything
 * @returns {value is Color} true when the value can be used as a colour
 */
export function isColor(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    CHANNELS.every((name) => {
      const channel = /** @type {Record<string, unknown>} */ (value)[name];
      return (
        typeof channel === 'number' && Number.isInteger(channel) && channel >= 0 && channel <= 255
      );
    })
  );
}

/**
 * Assert that a value is a colour and return it.
 *
 * @param {unknown} value the value to check
 * @param {string} [label='colour'] what to call it in the error message
 * @returns {Color} the same value, once it is known to be a colour
 * @throws {TypeError} when the value is not colour-shaped
 */
function assertColor(value, label = 'colour') {
  if (!isColor(value)) {
    throw new TypeError(`${label} must be a colour object { r, g, b, a } with channels 0-255`);
  }
  return value;
}

/**
 * The same colour with a different alpha, leaving the original untouched.
 *
 * @param {Color} colour the source colour
 * @param {number} alpha the new alpha, 0 (transparent) to 255 (opaque)
 * @returns {Color} a new frozen colour
 * @throws {TypeError} when `colour` is not a colour object
 * @throws {RangeError} when `alpha` is not an integer from 0 to 255
 */
export function withAlpha(colour, alpha) {
  const source = assertColor(colour);
  return rgba(source.r, source.g, source.b, alpha);
}

/**
 * Value equality for colours. The same object is equal to itself; anything that
 * is not colour-shaped is not equal to anything.
 *
 * @param {unknown} a one value
 * @param {unknown} b the other value
 * @returns {boolean} true when both are colours with identical channels
 */
export function equals(a, b) {
  if (a === b) return true;
  if (!isColor(a) || !isColor(b)) return false;
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

/**
 * Mix two colours channel by channel.
 *
 * @param {Color} from the colour at t = 0
 * @param {Color} to the colour at t = 1
 * @param {number} t how far to mix, clamped to 0–1
 * @returns {Color} the mixed colour
 * @throws {TypeError} when either end is not a colour object
 * @throws {RangeError} when `t` is not a number
 */
export function lerp(from, to, t) {
  const start = assertColor(from, 'from');
  const end = assertColor(to, 'to');
  const amount = Math.min(1, Math.max(0, Number(t)));
  if (Number.isNaN(amount)) throw new RangeError(`lerp amount must be a number, got ${String(t)}`);
  /**
   * Mix one channel, rounding to the nearest integer.
   *
   * @param {number} a the channel at t = 0
   * @param {number} b the channel at t = 1
   * @returns {number} the mixed channel
   */
  const mix = (a, b) => Math.round(a + (b - a) * amount);
  return rgba(
    mix(start.r, end.r),
    mix(start.g, end.g),
    mix(start.b, end.b),
    mix(start.a, end.a),
  );
}

/** One CSS string per colour object, so a draw call reuses the same string. @type {WeakMap<Color, string>} */
const cssCache = new WeakMap();

/**
 * The CSS `rgba()` string for a colour. This is the only place a colour becomes
 * a string, and the only place alpha is divided by 255.
 *
 * @param {Color} colour the colour to convert
 * @returns {string} a CSS colour string
 * @throws {TypeError} when the value is not a colour object
 */
export function toCss(colour) {
  const value = assertColor(colour);
  const cached = cssCache.get(value);
  if (cached) return cached;

  const alpha = Math.round((value.a / 255) * 1000) / 1000;
  const css = `rgba(${value.r}, ${value.g}, ${value.b}, ${alpha})`;
  cssCache.set(value, css);
  return css;
}

/**
 * The DOS/CGA sixteen, plus a fully transparent value. Shared and frozen, so
 * callers can use these directly without copying.
 *
 * The keys come from the object itself rather than an index signature, so
 * `color.black` is a `Color` and not a `Color | undefined`.
 */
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
