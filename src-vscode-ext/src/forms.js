// Structural editing only. wdos's own reader validates the source.
// Adapted from cog-lisp/vscode (MIT, Trey Tomes); no Smalltalk bracket sends.
'use strict';
const { editorTokens, selectableSymbol } = require('../../src/input/editor-tokens.js');
const { readSource } = require('../../src/cog/reader.js');
const { Pair } = require('../../src/cog/values.js');
function tokens(text) {
  const chars = [...text], offsets = [0];
  for (const char of chars) offsets.push(offsets.at(-1) + char.length);
  return editorTokens(chars).filter((token) => token.kind !== 'space').map((token) => {
    const start = offsets[token.start], end = offsets[token.end], word = text.slice(start, end);
    const kind = token.kind === 'delimiter' ? word === '(' ? 'open' : word === ')' ? 'close'
      : ["'", '`', ',', ',@'].includes(word) ? 'prefix' : 'atom'
      : token.kind === 'label' ? word.endsWith('=') ? 'prefix' : 'atom'
      : ['comment', 'string', 'discard', 'open'].includes(token.kind) ? token.kind : 'atom';
    return { kind, start, end, text: word };
  });
}
function topLevelForms(text) {
  const parsed = readSource(text), offsets = [0];
  for (const char of text) offsets.push(offsets.at(-1) + char.length);
  const forms = parsed.nodes.map((node) => [offsets[node.start], offsets[node.end]]);
  if (parsed.error) {
    const end = forms.at(-1)?.[1] ?? 0;
    const first = tokens(text).find((token) => token.start >= end && token.kind !== 'comment');
    if (first) forms.push([first.start, text.length]);
  }
  return forms;
}
function topLevelFormAt(text, offset) {
  const forms = topLevelForms(text);
  return forms.find(([start, end]) => start <= offset && offset < end)
    || forms.filter(([, end]) => end <= offset).pop() || forms[0] || null;
}
function innerFormAt(text, offset) {
  const offsets = [0]; for (const char of text) offsets.push(offsets.at(-1) + char.length);
  const pending = [...readSource(text).nodes], ranges = [];
  while (pending.length) {
    const node = pending.pop();
    if (node.value instanceof Pair) ranges.push([offsets[node.start], offsets[node.end]]);
    pending.push(...node.children);
  }
  return ranges.filter(([start, end]) => start <= offset && offset <= end)
    .sort((a, b) => a[1] - a[0] - (b[1] - b[0]))[0] || null;
}
// Conservative reindent: no token/comment/string is rewritten or moved.
function format(text, { tabSize = 2, insertSpaces = true } = {}) {
  const unit = insertSpaces ? ' '.repeat(Math.max(1, Math.min(16, tabSize))) : '\t';
  const all = tokens(text);
  let depth = 0;
  let offset = 0;
  return text.split('\n').map((line) => {
    const end = offset + line.length;
    const protectedLine = all.some((token) => (token.kind === 'string' || token.kind === 'comment' || token.text.startsWith('|'))
      && token.start < offset && token.end > offset);
    const onLine = all.filter((token) => token.start >= offset && token.start < end);
    const closes = onLine.find((token) => token.kind !== 'comment')?.kind === 'close' ? 1 : 0;
    const result = protectedLine || line.trim() === '' ? line : unit.repeat(Math.max(0, depth - closes)) + line.trimStart();
    for (const token of onLine) {
      if (token.kind === 'open') depth++;
      else if (token.kind === 'close') depth = Math.max(0, depth - 1);
    }
    offset = end + 1;
    return result;
  }).join('\n');
}
module.exports = { tokens, topLevelForms, topLevelFormAt, innerFormAt, format, selectableSymbol };
