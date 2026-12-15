/** Trusted acquisition snapshots and pure, bounded Lisp input presentation. */
import { rgba, color } from '../display/color.js';
import { editorTokens } from './editor-tokens.js';

export const PRESENTATION_ROLES = Object.freeze([
  'error', 'warning', 'restart', 'abort', 'continue', 'delimiter', 'symbol',
  'number', 'string', 'character', 'comment', 'quote',
]);
export const SYNTAX_LIMIT = 8192;
/** @typedef {import('../display/color.js').Color} Color */
/** @typedef {{diagnostics: boolean, syntax: boolean, status: boolean, prefix: string | null, palette: readonly (Color | null)[], backdrop: Color}} Presentation */
/** Copy and validate once, never invoke a callback while painting.
 * @param {unknown} value private wire data @returns {Presentation | null} */
export function presentationSnapshot(value) {
  if (!Array.isArray(value) || value.length !== 6 ||
      !value.slice(0, 3).every(v => typeof v === 'boolean') ||
      !(value[3] === false || typeof value[3] === 'string' && value[3].length <= SYNTAX_LIMIT * 2) ||
      !Array.isArray(value[4]) || value[4].length !== PRESENTATION_ROLES.length) return null;
  /** @param {unknown} v channels @returns {Color | null | undefined} */
  const channels = v => {
    if (v === false) return null;
    if (!Array.isArray(v) || v.length !== 4 || !v.every(c => Number.isInteger(c) && c >= 0 && c <= 255)) return undefined;
    return rgba(v[0], v[1], v[2], v[3]);
  };
  const palette = value[4].map(channels);
  const backdrop = channels(value[5]);
  if (palette.some(v => v === undefined) || backdrop === undefined) return null;
  const prefix = value[3] === false ? null : value[3];
  if (prefix !== null && [...prefix].length > SYNTAX_LIMIT) return null;
  return Object.freeze({ diagnostics: value[0], syntax: value[1], status: value[2], prefix,
    palette: Object.freeze(/** @type {(Color | null)[]} */ (palette)), backdrop: backdrop ?? color.black });
}
/** @param {Color | null} background effective cell background @param {Color} backdrop focused backdrop @returns {boolean} */
export function lightBackground(background, backdrop) {
  const bg = background ?? rgba(0, 0, 0, 0);
  const behind = (backdrop.r + backdrop.g + backdrop.b) * backdrop.a / 255;
  return bg.a * (bg.r + bg.g + bg.b) + (255 - bg.a) * behind > 255 * 384;
}
/** @param {Presentation} settings snapshot @param {string} role semantic role @param {Color | null} background effective background @returns {Color | null} */
export function presentationColor(settings, role, background) {
  const override = settings.palette[PRESENTATION_ROLES.indexOf(role)];
  if (override) return override;
  const light = lightBackground(background, settings.backdrop);
  switch (role) {
    case 'error': return light ? color.red : color.lightRed;
    case 'warning': return light ? color.brown : color.yellow;
    case 'restart': case 'delimiter': case 'quote': return light ? color.blue : color.lightCyan;
    case 'continue': case 'number': return light ? color.green : color.lightGreen;
    case 'abort': case 'comment': return light ? color.darkGray : color.lightGray;
    case 'string': case 'character': return light ? color.magenta : color.lightMagenta;
    default: return null;
  }
}
/** No reader/evaluator dependency: incomplete lexemes remain editable.
 * @param {string[]} chars exact editor scalars @param {string} prefix bounded unread source
 * @returns {import('./editor-tokens.js').Token[]} scalar spans in this line */
export function syntaxTokens(chars, prefix) {
  const before = [...prefix];
  if (before.length > SYNTAX_LIMIT || chars.length > SYNTAX_LIMIT) return [];
  const source = [...before, ...chars];
  return editorTokens(source).filter(t => t.end > before.length).map(t => {
    const word = source.slice(t.start, t.end).join('');
    let kind = t.kind;
    if (kind === 'open') kind = 'delimiter';
    else if (kind === 'discard') kind = 'comment';
    else if ((kind === 'delimiter' && /^['`,]/u.test(word)) || kind === 'label') kind = 'quote';
    else if (kind === 'quoted-symbol') kind = 'symbol';
    else if (kind === 'data') kind = /^(?:#[boxdei]|[+-]?(?:\d|\.\d)|[+-](?:inf|nan)\.0)/iu.test(word) && word !== '.' ? 'number' : 'symbol';
    return { start: Math.max(0, t.start - before.length), end: t.end - before.length, kind };
  });
}
/** Re-lex from a stable token boundary preceding the first edit. A token that
 * began in prior multiline context has start=0 and deliberately takes the full
 * bounded path; never guess neutral state inside a string/block comment.
 * @param {string[]} chars new scalars @param {string} prefix acquisition context
 * @param {string | null} previous previous exact line @param {import('./editor-tokens.js').Token[]} tokens previous spans
 * @returns {import('./editor-tokens.js').Token[]} incremental spans */
export function updateSyntaxTokens(chars, prefix, previous, tokens) {
  if (previous === null || chars.length > SYNTAX_LIMIT || tokens.length === 0) return syntaxTokens(chars, prefix);
  const old = [...previous];
  let common = 0;
  while (common < chars.length && common < old.length && chars[common] === old[common]) common++;
  let at = tokens.findIndex(t => t.end >= common);
  if (at < 0) at = tokens.length - 1;
  const start = tokens[Math.max(0, at - 1)]?.start ?? 0;
  if (start === 0 || start > common) return syntaxTokens(chars, prefix);
  return [...tokens.filter(t => t.end <= start),
    ...syntaxTokens(chars.slice(start), '').map(t => ({ start: t.start + start, end: t.end + start, kind: t.kind }))];
}
