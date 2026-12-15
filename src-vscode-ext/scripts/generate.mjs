// The extension's documentation and vocabulary come from wdos, not Pharo.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { parseDocumentation } from '../../tools/manual-glossary.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checkOnly = process.argv.includes('--check');
const emit = (name, text) => {
  if (checkOnly) {
    if (readFileSync(resolve(root, name), 'utf8') !== text) throw new Error(`${name} is stale; run npm run generate.`);
  } else writeFileSync(resolve(root, name), text);
};
const sections = parseDocumentation(readFileSync(resolve(root, '../lib/documentation.lisp'), 'utf8'));
const entries = Object.fromEntries(sections.flatMap((section) => section.entries.map((entry) => {
  const { name, ...value } = entry;
  return [name, value];
})));
emit('builtins.json', JSON.stringify(entries, null, 2) + '\n');
emit('cspell/wdos-words.txt', ['wdos', ...Object.keys(entries)].sort().join('\n') + '\n');
emit('cspell/cspell-ext.json', JSON.stringify({
  id: 'wdos', version: '0.1', readonly: true, name: 'wdos',
  description: 'wdos Lisp names from lib/documentation.lisp',
  dictionaryDefinitions: [{ name: 'wdos', path: './wdos-words.txt' }],
  dictionaries: [],
  languageSettings: [{ languageId: 'wdos,markdown', locale: '*', dictionaries: ['wdos'] }],
}, null, 2) + '\n');
const grammar = JSON.parse(readFileSync(resolve(root, 'syntaxes/base.tmLanguage.json'), 'utf8').replaceAll('cog-lisp', 'wdos'));
grammar.name = 'wdos Lisp';
grammar.repository.expression.patterns = grammar.repository.expression.patterns.filter(
  (entry) => !['#bracket', '#selector-keyword', '#class-name'].includes(entry.include));
for (const key of ['bracket', 'selector-keyword', 'class-name']) delete grammar.repository[key];
const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const [key, kind] of [['special-form', 'special form'], ['macro', 'macro']]) {
  const names = Object.entries(entries).filter(([, value]) => value.kind === kind).map(([name]) => escape(name));
  grammar.repository[key].match = `(\\()\\s*(${names.join('|')})(?=[\\s()]|$)`;
  grammar.repository[key].comment = 'Generated from wdos lib/documentation.lisp.';
}
grammar.repository.definition.match = '(\\()\\s*(define|define-syntax|define-macro|define-record-type|defun|defmacro|defvar|defparameter)\\s+(\\()?\\s*([^\\s()\\[\\]";\\\']+)';
grammar.repository.character.match = '#\\\\(?:[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9-]*|.)(?=[\\s()\\[\\]";]|$)';
grammar.repository.string.patterns[0].match = '\\\\(?:["|\\\\abtnr0]|[xX][0-9a-fA-F]+;|[ \\t]*\\r?\\n[ \\t]*)';
grammar.repository.number.match = '(?<![^\\s()\\[\\]\\\'`,@])(?:#[eEiI])?(?:#[xX](?:#[eEiI])?[+-]?[0-9a-fA-F]+(?:/[0-9a-fA-F]+)?|#[oO](?:#[eEiI])?[+-]?[0-7]+(?:/[0-7]+)?|#[bB](?:#[eEiI])?[+-]?[01]+(?:/[01]+)?|(?:#[dD])?[+-]?(?:\\d+/\\d+|\\d+\\.?\\d*(?:[eE][+-]?\\d+)?|\\.\\d+(?:[eE][+-]?\\d+)?))(?=[\\s()\\[\\]";]|$)';
grammar.repository['escaped-symbol'] = { name: 'variable.other.wdos', begin: '\\|', end: '\\|',
  patterns: [{ name: 'constant.character.escape.wdos', match: '\\\\.' }] };
grammar.repository['datum-label'] = { name: 'constant.other.label.wdos', match: '#\\d+[=#]' };
grammar.repository.expression.patterns.unshift({ include: '#escaped-symbol' }, { include: '#datum-label' });
emit('syntaxes/wdos.tmLanguage.json', JSON.stringify(grammar, null, 2) + '\n');
console.log(`Generated ${Object.keys(entries).length} wdos documentation entries, grammar and spelling dictionary.`);
