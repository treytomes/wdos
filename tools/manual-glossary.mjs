#!/usr/bin/env node
/**
 * Write the user manual's glossary, docs/manual/08-glossary.md, from
 * lib/documentation.lisp: the same data `(documentation 'name)` and
 * `(documentation-category 'name)` answer at the prompt, so the manual and the
 * machine cannot disagree.
 *
 * The file is read with the reference evaluator's own reader. Its rules are
 * the file's: a `(categories ...)` form adds sections in order, a later entry
 * for a name replaces an earlier one (its section too), and a section left
 * with no entries is not one.
 *
 *   node tools/manual-glossary.mjs           rewrite the glossary
 *   node tools/manual-glossary.mjs --check   fail if it is out of date
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAll } from '../src/cog/reader.js';
import { MString, NIL, Pair, Sym } from '../src/cog/values.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCE = join(ROOT, 'lib', 'documentation.lisp');
const OUT = join(ROOT, 'docs', 'manual', '08-glossary.md');

/**
 * @typedef {object} Entry
 * @property {string} name the name it documents
 * @property {string} category the section it belongs in
 * @property {string} kind procedure, macro, special-form or value
 * @property {string} call its call form
 * @property {string} description what it does
 */

/**
 * The items of a proper list.
 *
 * @param {unknown} value a list
 * @returns {unknown[]} its items
 * @throws {Error} for anything that is not a proper list
 */
function items(value) {
  /** @type {unknown[]} */
  const out = [];
  let rest = value;
  while (rest instanceof Pair) {
    out.push(rest.car);
    rest = rest.cdr;
  }
  if (rest !== NIL) throw new Error('documentation.lisp: a form is not a proper list');
  return out;
}

/**
 * The text of a symbol or string.
 *
 * @param {unknown} value a symbol or a string
 * @param {string} what what it is, for the error
 * @returns {string} its text
 * @throws {Error} for anything else
 */
function text(value, what) {
  if (value instanceof Sym) return value.name;
  if (value instanceof MString) return value.text;
  throw new Error(`documentation.lisp: ${what} is not a symbol or a string`);
}

/**
 * The sections, in order, and the entries in each, as the file defines them.
 *
 * @param {string} source the file's text
 * @returns {{ name: string, entries: Entry[] }[]} the sections that have entries
 */
export function parseDocumentation(source) {
  /** @type {string[]} */
  const order = [];
  /** @type {Map<string, Entry>} */
  const byName = new Map();
  for (const form of readAll(source)) {
    const [head, ...rest] = items(form);
    const name = text(head, 'a form head');
    if (name === 'categories') {
      for (const category of rest) {
        const title = text(category, 'a category');
        if (!order.includes(title)) order.push(title);
      }
      continue;
    }
    const [category, kind, call, description] = rest;
    if (rest.length !== 4) throw new Error(`documentation.lisp: ${name} is not (name category kind call description)`);
    // A later entry replaces an earlier one; deleting first puts it in the
    // later entry's place, which is where its new section lists it.
    byName.delete(name);
    byName.set(name, {
      name,
      category: text(category, `${name}'s category`),
      kind: text(kind, `${name}'s kind`),
      call: text(call, `${name}'s call form`),
      description: text(description, `${name}'s description`),
    });
  }
  const entries = [...byName.values()];
  for (const entry of entries) {
    if (!order.includes(entry.category)) throw new Error(`documentation.lisp: ${entry.name}'s section, ${entry.category}, is not in a (categories ...) form`);
  }
  return order
    .map((name) => ({
      name,
      entries: entries
        .filter((entry) => entry.category === name)
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    }))
    .filter((section) => section.entries.length > 0);
}

/**
 * Text as an inline code span, whatever backticks it holds.
 *
 * @param {string} value the text
 * @returns {string} Markdown for it
 */
function code(value) {
  if (!value.includes('`')) return `\`${value}\``;
  return `\`\` ${value} \`\``;
}

/**
 * Prose with Markdown's active characters escaped, so a description reads as
 * written: `~*` and `(a . b)` stay as they are.
 *
 * @param {string} value the description
 * @returns {string} Markdown for it
 */
function prose(value) {
  return value.replace(/[\\`*_[\]<>|#]/gu, (c) => `\\${c}`);
}

/**
 * The anchor GitHub gives a heading.
 *
 * @param {string} heading the heading's text
 * @returns {string} its anchor
 */
function anchor(heading) {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /gu, '-');
}

/**
 * The chapter that explains a section in full, as the page says it. The glossary
 * is also what `documentation` answers at the prompt, which prints no links, so
 * the sentence is the page's alone and not part of the data.
 *
 * @type {Readonly<Record<string, string>>}
 */
const SECTION_CHAPTER = {
  'Colors': 'Chapter 12 of the manual, [Colors and transparency](12-console-input-and-layers.md#colors-and-transparency), explains RGBA records, palette and console backgrounds.',
  'Audio': 'Chapter 14 of the manual, [Finite audio](14-finite-audio.md), covers genuine activation, immutable clips, bounded playback, readiness, cleanup and examples.',
  'Hash tables': 'Chapter 10 of the manual, [Hash tables](10-hash-tables.md), explains them and follows an example.',
  'XML': 'Chapter 18 of the manual, [XML](18-xml.md), covers reading documents as SXML, namespaces, what is refused and the bounds.',
  'Clipboard': 'Chapter 12, [OS clipboard text](12-console-input-and-layers.md#os-clipboard-text), covers explicit shared text access, permissions, browser actions and cancellation.',
  'Raster drawing': 'Chapter 19 of the manual, [Raster drawing](19-raster-drawing.md), covers rasters, paths, transforms, fills, strokes and the rendering rules.',
  'SVG graphics': 'Chapter 20 of the manual, [SVG graphics](20-svg-graphics.md), covers loading, the subset, the normalized document, refusals and drawing.',
  'Tiled maps': 'Chapter 20, [Tiled maps](20-svg-graphics.md#tiled-maps), covers the strict TMX/TSX subset, data API and explicit F6 example.',
  'The system': 'Chapter 12 of the manual, [Console, input and program text layers](12-console-input-and-layers.md), gives the full console, layer, timing and prompt reference. [General keyboard events](12-console-input-and-layers.md#general-keyboard-events) covers input-* procedures, exact shortcuts and recovery alongside legacy raw input.',
};

/**
 * The chapter that explains one entry in full, as the page says it.
 *
 * @type {Readonly<Record<string, string>>}
 */
const ENTRY_CHAPTER = {
  'define-record-type': 'Chapter 9 of the manual, [Records](09-records.md), explains records and follows an example.',
};

/** What each kind is called in the glossary. */
const KINDS = /** @type {Readonly<Record<string, string>>} */ ({
  procedure: 'procedure',
  macro: 'macro',
  'special-form': 'special form',
  value: 'value',
});

/**
 * The glossary's Markdown.
 *
 * @param {{ name: string, entries: Entry[] }[]} sections the sections, in order
 * @returns {string} the file's text
 */
export function renderGlossary(sections) {
  const count = sections.reduce((sum, section) => sum + section.entries.length, 0);
  const out = [
    '<!-- Generated by tools/manual-glossary.mjs from lib/documentation.lisp. Do not edit by hand: change the data and run the tool. -->',
    '',
    '# 8. Glossary of built-in forms',
    '',
    `These ${count} entries in ${sections.length} sections cover built-ins and optional libraries. Load an optional library with \`require\` before calling its procedures. The text is the same text the machine gives you, so you can always ask it instead:`,
    '',
    '```lisp',
    "> (display (documentation 'map))",
    '(map proc list)',
    'A new list of the results of calling proc on each element of list.',
    "> (documentation-category 'map)",
    '"Lists"',
    '```',
    '',
    '## How to read an entry',
    '',
    '- The **call form** comes first. A name in it stands for an argument you supply. `[x]` means `x` may be left out, and `x ...` means any number of them, none included. Where a form has two shapes, both are given, separated by a comma.',
    '- The **kind** says how the name is evaluated:',
    '  - a *procedure* evaluates all its arguments first, and is a value you can pass around: `(map car pairs)`;',
    '  - a *special form* or *macro* decides for itself which of its operands to evaluate, and when, so it is not a value;',
    '  - a *value* is a variable that holds something, not something you call.',
    '- **Answers** means *returns*. **Signals an error** means it raises a condition you can catch with `guard` (see [Chapter 6](06-errors-and-the-break-loop.md)).',
    '- **True** means any value but `#f`. A procedure whose name ends in `?` is a predicate; one whose name ends in `!` changes its argument.',
    '',
    'Procedures you define yourself can be documented the same way: a string as the first form of the body, before at least one more form, is the documentation, and `documentation` finds it.',
    '',
    '### Not listed here',
    '',
    'Eight libraries ship in `/lib` but are loaded on request, so their names are not built in:',
    '',
    "- `(require 'cl)` — Common Lisp names over the same language: `defun`, `defmacro`, `defvar`, `defparameter`, `setq`, `setf`, `progn`, `prog1`, `labels`, `flet`, `dolist`, `dotimes`, `first` to `tenth`, `rest`, `nth`, `last`, `mapcar`, `funcall`, `push`, `pop`, `handler-case`, `handler-bind`, `ignore-errors`, `unwind-protect`, `t`, `nil` and Common Lisp's predicates (`consp`, `null`, `zerop` and the rest).",
    "- `(require 'pretty)` — `pretty-string`, plus `pretty-syntax`, `pretty-text-rows` and `pretty-rows` for display-only Lisp syntax coloring.",
    "- `(require 'console-ui/markdown)` — reusable `ui-markdown-rows`, `ui-write-markdown-row!` and `ui-draw-markdown!`, with no input/application loop on import.",
    "- `(require 'console-view)` — `view-file!`, `emit-view-row!`, `view-output-width` and `call-with-pager`; `/bin` supplies `(view filename)` and the `(more expression ...)` macro.",
    "- `(require 'editor-file)` — `editor-file-snapshot`, `editor-read-document`, `editor-document-bytes`, `editor-save-document!` and `editor-file-io-ready?`: UTF-8/BOM/line-ending preservation and verified non-atomic saves with fresh backups; no UI or automatic file access on import.",
    "- `(require 'test)` — a small test framework: `define-test`, `check`, `check-true`, `check-false`, `check-error`, `run-tests`.",
    "- `(require 'net)` — requests over `/dev/net`: `net-request`, `net-request/binary`, `net-download`, `net-progress`, `net-timeout`, `net-limit`, `net-response?`, `net-response-status`, `net-response-headers`, `net-response-body` and `net-header`. `wget`, built in, loads it on first use.",
    "- `(require 'sql)` — SQLite databases over `/dev/sql`, in the desktop app: `sql-open`, `sql-close`, `call-with-sql-connection`, `sql-run`, `sql-transaction`, `sql-timeout`, `sql-connection?`, `sql-connection-name`, `sql-result?`, `sql-result-columns`, `sql-result-rows`, `sql-result-changes` and `sql-result-rowid`.",
    "- `(require 'proc)` — native programs a person allowed, over `/dev/proc`, in the desktop app: `run-program`, `run-program/input`, `process-start`, `process?`, `process-name`, `process-input`, `process-output`, `process-error`, `process-wait`, `process-kill` and `process-close`.",
    "- `(require 'regex)` — regular expressions: `regexp`, `regexp-match`, `regexp-search`, `regexp-search-all`, `regexp-fold`, `regexp-replace`, `regexp-replace-all`, `regexp-split`, `regexp-quote` and `regexp->string`, with a match's own `rx-match-string`, `rx-match-start`, `rx-match-end` and `rx-match-count`.",
    "- `(require 'zip)` — safe binary ZIP extraction with `(unzip source [destination])`, fresh destinations, scoped limits and progress; no download or extraction on require. See [Chapter 3](03-files-and-directories.md#extracting-zip-archives).",
    '',
    'The programs in `/bin` (`ls`, `cat`, `cp`, `rm`, `mkdir`, `echo` and `cd`, which also defines `pwd`) are not built in either: `/etc/init.lisp` loads them at boot. [Chapter 3](03-files-and-directories.md) describes them.',
    '',
    '## Sections',
    '',
  ];
  for (const section of sections) {
    out.push(`- [${section.name}](#${anchor(section.name)}) — ${section.entries.map((entry) => code(entry.name)).join(', ')}`);
  }
  for (const section of sections) {
    out.push('', `## ${section.name}`, '');
    const sectionChapter = SECTION_CHAPTER[section.name];
    if (sectionChapter !== undefined) out.push(sectionChapter, '');
    for (const entry of section.entries) {
      const heading = `**${code(entry.name)}** · *${KINDS[entry.kind] ?? entry.kind}*`;
      const prerequisite = /^After (\(require '[^()]+\)),/u.exec(entry.description);
      if (entry.name === 'bitmap-limit') {
        out.push(heading, '', code(entry.call), '');
      } else if (prerequisite?.[1]) {
        out.push(`${heading} · requires ${code(prerequisite[1])}`, '', code(entry.call), '');
      } else {
        out.push(`${heading}  `, `${code(entry.call)}  `);
      }
      out.push(prose(entry.description));
      const entryChapter = ENTRY_CHAPTER[entry.name];
      if (entryChapter !== undefined) out.push(entryChapter);
      out.push('');
    }
  }
  return `${out.join('\n').replace(/\n+$/u, '')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const glossary = renderGlossary(parseDocumentation(readFileSync(SOURCE, 'utf8')));
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(OUT, 'utf8');
    } catch {
      // A missing glossary is out of date.
    }
    if (current.replace(/\r\n/gu, '\n') !== glossary) {
      console.error('docs/manual/08-glossary.md is out of date: run node tools/manual-glossary.mjs');
      process.exit(1);
    }
    console.log('docs/manual/08-glossary.md is current');
  } else {
    writeFileSync(OUT, glossary);
    console.log(`wrote docs/manual/08-glossary.md`);
  }
}
