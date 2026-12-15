/** Pure Lisp line-editor helpers. Offsets count Unicode scalars, like TextDisplay. */
export const SYMBOL_NAMES = 2048;
export const SYMBOL_SCAN = 8192;
export const SYMBOL_BYTES = 65536;
export const SYMBOL_LENGTH = 128;
export const SYMBOL_MATCHES = 64;

/** @typedef {{ start: number, end: number, kind: string }} Token */
/** @param {string[]} chars editor scalars @returns {Token[]} lexical spans, including incomplete datums */
export function editorTokens(chars) {
  /** @type {Token[]} */ const tokens = [];
  const delimiter = (/** @type {string | undefined} */ c) => c === undefined || /[\s()[\]"'`,;|]/u.test(c);
  let i = 0;
  while (i < chars.length) {
    const start = i;
    const c = chars[i++];
    let kind = 'symbol';
    if (/\s/u.test(c ?? '')) {
      kind = 'space';
      while (i < chars.length && /\s/u.test(chars[i] ?? '')) i++;
    } else if (c === ';') {
      kind = 'comment';
      while (i < chars.length && chars[i] !== '\n') i++;
    } else if (c === '#' && chars[i] === ';') {
      kind = 'discard'; i++;
    } else if (c === '#' && chars[i] === '(') {
      kind = 'open'; i++;
    } else if (c === '#' && /\d/u.test(chars[i] ?? '')) {
      while (/\d/u.test(chars[i] ?? '')) i++;
      if (chars[i] === '=' || chars[i] === '#') { kind = 'label'; i++; }
      else { kind = 'data'; while (i < chars.length && !delimiter(chars[i])) i++; }
    } else if (c === '#' && chars[i] === '|') {
      kind = 'comment'; i++;
      let depth = 1;
      while (i < chars.length && depth > 0) {
        if (chars[i] === '#' && chars[i + 1] === '|') { depth++; i += 2; }
        else if (chars[i] === '|' && chars[i + 1] === '#') { depth--; i += 2; }
        else i++;
      }
    } else if (c === '"' || c === '|') {
      kind = c === '"' ? 'string' : 'quoted-symbol';
      while (i < chars.length) {
        const next = chars[i++];
        if (next === '\\') { if (i < chars.length) i++; }
        else if (next === c) break;
      }
    } else if (c === '#' && chars[i] === '\\') {
      kind = 'character'; i++;
      // Even a delimiter is a character after #\.
      if (i < chars.length) i++;
      while (i < chars.length && !delimiter(chars[i])) i++;
    } else if (/[()[\]'`,]/u.test(c ?? '')) {
      kind = 'delimiter';
      if (c === ',' && chars[i] === '@') i++;
    } else {
      if (c === '\\' && i < chars.length) i++;
      while (i < chars.length && !delimiter(chars[i]) &&
          !(chars[i] === '#' && chars[i + 1] === '|')) {
        if (chars[i++] === '\\' && i < chars.length) i++;
      }
      const word = chars.slice(start, i).join('');
      if (word.includes('\\')) kind = 'quoted-symbol';
      else if (word === '.' || /^[+-]?(?:\d|\.\d)/u.test(word) || word.startsWith('#')) kind = 'data';
    }
    tokens.push({ start, end: i, kind });
  }
  return tokens;
}

/** @param {string[]} chars editor scalars @param {number} cursor scalar offset @param {-1 | 1} direction motion @returns {number} next cursor */
export function tokenCursor(chars, cursor, direction) {
  const tokens = editorTokens(chars).filter(t => t.kind !== 'space');
  if (direction < 0) {
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = /** @type {Token} */ (tokens[i]);
      if (t.start < cursor) return t.start;
    }
    return 0;
  }
  for (const t of tokens) if (t.end > cursor) return t.end;
  return chars.length;
}

/** @param {string} name actual symbol spelling @returns {boolean} safe selectable symbol, never a display-sanitized replacement */
export function selectableSymbol(name) {
  return name !== '' && !name.startsWith('%') && [...name].length <= SYMBOL_LENGTH &&
    !/[\p{Cc}\p{Cf}\p{Cs}\s()[\]"'`,;\\|]/u.test(name) &&
    !/^(?:#|[+-]?(?:\d|\.\d))/u.test(name) && name !== '.';
}

/** Copies untrusted metadata once, not during keystrokes.
 * @param {unknown} source bounded snapshot @returns {readonly string[]} immutable deterministic names */
export function symbolSnapshot(source) {
  if (!Array.isArray(source) || source.length > SYMBOL_SCAN) return Object.freeze([]);
  const names = new Set();
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const name of source) {
    if (typeof name !== 'string' || name.length > SYMBOL_LENGTH * 2 || !selectableSymbol(name) || names.has(name)) continue;
    const size = encoder.encode(name).length + 1;
    if (names.size >= SYMBOL_NAMES || bytes + size > SYMBOL_BYTES) return Object.freeze([]);
    names.add(name); bytes += size;
  }
  return Object.freeze([...names].sort());
}

/** @param {string[]} chars editor scalars @param {number} cursor scalar offset @param {readonly string[]} names trusted cached names
 * @returns {{text: string[], cursor: number} | null} whole-token replacement, or no change */
export function completeSymbol(chars, cursor, names) {
  const token = editorTokens(chars).find(t => t.kind === 'symbol' && t.start < cursor && cursor <= t.end);
  if (!token) return null;
  const prefix = chars.slice(token.start, cursor).join('');
  const matches = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    if (matches.length === SYMBOL_MATCHES) return null; // never infer an LCP from a truncated set
    matches.push(name);
  }
  if (matches.length === 0) return null;
  const common = [.../** @type {string} */ (matches[0])];
  for (const name of matches.slice(1)) {
    const other = [...name];
    let i = 0;
    while (i < common.length && common[i] === other[i]) i++;
    common.length = i;
  }
  if (common.length < [...prefix].length ||
      (common.length === [...prefix].length && (matches.length !== 1 || chars.slice(token.start, token.end).join('') === prefix))) return null;
  return { text: [...chars.slice(0, token.start), ...common, ...chars.slice(token.end)], cursor: token.start + common.length };
}
