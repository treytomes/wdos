/**
 * The site's copy of the user manual.
 *
 * `docs/manual/*.md` is the manual as a person writes it. A browser does not
 * show a `.md` file as a page, so `npm run site` converts it to HTML in
 * `dist/docs/manual/`: one page per chapter, and `index.html` from the manual's
 * `README.md`. The page links `docs/manual/index.html` as **user manual**, and
 * `public/sw.js` precaches every page, so the manual is there offline too.
 *
 * Only the Markdown the manual uses is converted: ATX headings, paragraphs,
 * fenced code, bullet and numbered lists (one level of nesting), tables, inline
 * code, bold, italics, `[text](link)` and `<https://…>` links. A link to a
 * chapter's `.md` becomes a link to its page.
 *
 * The pages are generated, never edited and never committed.
 * `tools/shell-version.mjs` hashes the Markdown each page comes from.
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The manual's directory, relative to the repository root. */
const SOURCE = 'docs/manual';

/**
 * Escape text for HTML, body or attribute.
 *
 * @param {string} text the text
 * @returns {string} it, with `&`, `<`, `>` and `"` replaced
 */
function escapeHtml(text) {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

/**
 * A heading's id, made the way GitHub makes one, so the manual's own
 * `chapter.md#section` links land on the right heading.
 *
 * @param {string} text the heading's text, markup included
 * @returns {string} lowercase words joined by hyphens
 */
function slug(text) {
  return text
    .replace(/[`*_]/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

/**
 * A link target as the page needs it: a chapter's `.md` file is its `.html`
 * page, and the manual's `README.md` is the manual's index.
 *
 * @param {string} href the target as the Markdown writes it
 * @returns {string} the target in the built site
 */
function link(href) {
  const hash = href.indexOf('#');
  const path = hash === -1 ? href : href.slice(0, hash);
  const fragment = hash === -1 ? '' : href.slice(hash);
  let target = path;
  if (path === 'README.md') target = 'index.html';
  else if (path.endsWith('.md')) target = `${path.slice(0, -3)}.html`;
  return escapeHtml(`${target}${fragment}`);
}

/**
 * One line of inline Markdown as HTML: code spans first, so their content is
 * left alone, then links, bold and italics.
 *
 * @param {string} text the line
 * @returns {string} it, as HTML
 */
function inline(text) {
  /** @type {string[]} */
  const codes = [];
  // A code span opens with one to three backticks and closes with as many, so
  // a span can hold a backtick of its own: `` `template `` is one span.
  let out = text.replace(/(`{1,3})([\s\S]*?)\1/gu, (_, _fence, code) => {
    let inner = String(code);
    if (inner.length > 1 && inner.startsWith(' ') && inner.endsWith(' ')) {
      inner = inner.slice(1, -1);
    }
    codes.push(inner);
    return `\u0000${codes.length - 1}\u0000`;
  });

  out = escapeHtml(out);
  out = out.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/gu, (_, url) => `<a href="${url}">${url}</a>`);
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/gu,
    (_, label, href) => `<a href="${link(String(href))}">${label}</a>`,
  );
  out = out.replace(/\*\*([^*]+)\*\*/gu, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\s][^*]*)\*/gu, '$1<em>$2</em>');
  out = out.replace(
    /\u0000(\d+)\u0000/gu,
    (_, index) => `<code>${escapeHtml(codes[Number(index)] ?? '')}</code>`,
  );
  // A line that ends in two spaces is a line break, as in the glossary.
  return out.replace(/\u0001\s*/gu, '<br>');
}

/**
 * A line that starts a bullet or a numbered item.
 *
 * @typedef {object} ListItem
 * @property {number} indent the spaces before the bullet
 * @property {boolean} ordered whether it is numbered
 * @property {string} text what the bullet says, on its first line
 */

/**
 * @param {string} line one line of Markdown
 * @returns {ListItem | null} the item, or `null` when the line is not one
 */
function listItem(line) {
  const match = /^(\s*)(?:[-*]|(\d+)\.)\s+(.*)$/u.exec(line);
  if (!match) return null;
  return {
    indent: (match[1] ?? '').length,
    ordered: match[2] !== undefined,
    text: match[3] ?? '',
  };
}

/**
 * Whether a line ends a paragraph.
 *
 * @param {string} line one line of Markdown
 * @returns {boolean} true for a heading, fence, table row or comment
 */
function startsBlock(line) {
  return /^\s*(?:#{1,6}\s|```|\||<!--)/u.test(line);
}

/**
 * The spaces before a line's first character.
 *
 * @param {string} line one line of Markdown
 * @returns {number} how many there are
 */
function indentation(line) {
  return /^\s*/u.exec(line)?.[0].length ?? 0;
}

/**
 * What is written under a list item, indented past it: its code blocks, its
 * table, its nested list and any further paragraphs. This is the content the
 * manual puts after a colon at the end of an item, such as the example of a
 * form.
 *
 * @param {string[]} lines the Markdown, split into lines
 * @param {number} start the index of the first line of it
 * @param {number} indent the spaces before that line
 * @returns {[string, number]} the HTML, and the index after it
 */
function under(lines, start, indent) {
  /** @type {string[]} */
  const out = [];
  let index = start;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    if (indentation(line) < indent) break;

    if (/^\s*```/u.test(line)) {
      const spaces = indentation(line);
      /** @type {string[]} */
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```/u.test(lines[index] ?? '')) {
        code.push((lines[index] ?? '').slice(spaces));
        index += 1;
      }
      index += 1;
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    if (/^\s*\|/u.test(line)) {
      // A table written under the item, its rows indented with it.
      const spaces = indentation(line);
      /** @type {string[]} */
      const rows = [];
      while (index < lines.length && /^\s*\|/u.test(lines[index] ?? '')) {
        rows.push((lines[index] ?? '').slice(spaces));
        index += 1;
      }
      const [html] = table(rows, 0);
      out.push(html);
      continue;
    }

    const item = listItem(line);
    if (item !== null) {
      const [html, next] = list(lines, index, item.indent);
      out.push(html);
      index = next;
      continue;
    }

    let joined = '';
    while (index < lines.length) {
      const text = lines[index] ?? '';
      if (
        text.trim() === '' ||
        indentation(text) < indent ||
        startsBlock(text) ||
        listItem(text) !== null
      ) {
        break;
      }
      joined += `${joined === '' ? '' : ' '}${text.trim()}`;
      if (/ {2,}$/u.test(text)) joined += '\u0001';
      index += 1;
    }
    if (joined === '') {
      // A block this reader does not know: keep its words rather than stop.
      joined = line.trim();
      index += 1;
    }
    out.push(`<p>${inline(joined)}</p>`);
  }

  return [out.join('\n'), index];
}

/**
 * A table: its header row, its rule and its body rows.
 *
 * @param {string[]} lines the Markdown, split into lines
 * @param {number} start the index of the header row
 * @returns {[string, number]} the HTML, and the index after the table
 */
function table(lines, start) {
  /** @param {string} line a table row @returns {string[]} its cells */
  const cells = (line) =>
    line
      .trim()
      .replace(/^\|/u, '')
      .replace(/\|$/u, '')
      .split('|')
      .map((cell) => cell.trim());

  const head = cells(lines[start] ?? '');
  /** @type {string[][]} */
  const rows = [];
  let index = start + 2;
  while (/^\s*\|/u.test(lines[index] ?? '')) {
    rows.push(cells(lines[index] ?? ''));
    index += 1;
  }

  const html = [
    '<table>',
    `<thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead>`,
    '<tbody>',
    ...rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`),
    '</tbody>',
    '</table>',
  ].join('\n');
  return [html, index];
}

/**
 * A bullet or numbered list, with the items nested under one of its items.
 *
 * @param {string[]} lines the Markdown, split into lines
 * @param {number} start the index of the first item
 * @param {number} indent the spaces before that item
 * @returns {[string, number]} the HTML, and the index after the list
 */
function list(lines, start, indent) {
  const first = listItem(lines[start] ?? '');
  const ordered = first?.ordered ?? false;
  const tag = ordered ? 'ol' : 'ul';
  /** @type {{ text: string, nested: string }[]} */
  const items = [];
  let index = start;

  while (index < lines.length) {
    const item = listItem(lines[index] ?? '');
    if (item === null || item.indent < indent) break;

    if (item.indent > indent) {
      const [nested, next] = list(lines, index, item.indent);
      const last = items[items.length - 1];
      if (last === undefined) items.push({ text: '', nested });
      else last.nested += nested;
      index = next;
      continue;
    }
    if (item.ordered !== ordered) break;

    let text = item.text;
    index += 1;
    // A wrapped line belongs to the item it is indented under.
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (line.trim() === '' || startsBlock(line) || listItem(line) !== null) break;
      text += ` ${line.trim()}`;
      index += 1;
    }
    items.push({ text, nested: '' });

    // A blank line, then content indented past the item, is still the item's:
    // the example of a form, a second paragraph, or a nested list.
    for (;;) {
      let at = index;
      while (at < lines.length && (lines[at] ?? '').trim() === '') at += 1;
      const line = lines[at] ?? '';
      if (at === index || line === '' || indentation(line) <= indent) break;

      const [html, next] = under(lines, at, indentation(line));
      const last = items[items.length - 1];
      if (last !== undefined) last.nested += html;
      index = next;
    }

    // A blank line between two items is the space between them.
    while (
      index < lines.length &&
      (lines[index] ?? '').trim() === '' &&
      listItem(lines[index + 1] ?? '') !== null
    ) {
      index += 1;
    }
  }

  const body = items
    .map((item) => `<li>${inline(item.text)}${item.nested}</li>`)
    .join('');
  return [`<${tag}>${body}</${tag}>`, index];
}

/**
 * A Markdown page as HTML.
 *
 * @param {string} markdown the page's text
 * @returns {string} its body, without the page around it
 */
function body(markdown) {
  const lines = markdown.split(/\r?\n/u);
  /** @type {string[]} */
  const out = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '' || line.trimStart().startsWith('<!--')) {
      index += 1;
      continue;
    }

    if (/^\s*```/u.test(line)) {
      /** @type {string[]} */
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```/u.test(lines[index] ?? '')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      index += 1;
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (heading) {
      const level = (heading[1] ?? '#').length;
      const text = (heading[2] ?? '').trim();
      out.push(`<h${level} id="${slug(text)}">${inline(text)}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s*\|/u.test(line) && /^\s*\|?\s*:?-{2,}/u.test(lines[index + 1] ?? '')) {
      const [html, next] = table(lines, index);
      out.push(html);
      index = next;
      continue;
    }

    const item = listItem(line);
    if (item !== null) {
      const [html, next] = list(lines, index, item.indent);
      out.push(html);
      index = next;
      continue;
    }

    let joined = '';
    while (index < lines.length) {
      const text = lines[index] ?? '';
      if (text.trim() === '' || startsBlock(text) || listItem(text) !== null) break;
      joined += `${joined === '' ? '' : ' '}${text.trim()}`;
      if (/ {2,}$/u.test(text)) joined += '\u0001';
      index += 1;
    }
    if (joined !== '') out.push(`<p>${inline(joined)}</p>`);
  }

  return out.join('\n');
}

/** The page around the manual's text: the console's colours, in the console's font. */
const STYLE = `
  :root { color-scheme: dark; }
  html { background: #000; }
  body {
    margin: 0;
    color: #d8d8d8;
    background: #000;
    font: 15px/1.65 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  nav {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 0.6rem 1rem;
    background: rgb(0 0 0 / 95%);
    border-bottom: 1px solid #1d4b52;
  }
  nav a { margin-right: 0.5rem; }
  main { max-width: 48rem; margin: 0 auto; padding: 1.2rem 1rem 4rem; }
  a { color: #8fd4dd; }
  a:hover { color: #001014; background: #6fd3e0; }
  h1 { font-size: 1.45rem; line-height: 1.3; color: #fff; }
  h2 {
    margin-top: 2.2rem;
    padding-bottom: 0.2rem;
    font-size: 1.15rem;
    color: #fff;
    border-bottom: 1px solid #1d4b52;
  }
  h3 { margin-top: 1.7rem; font-size: 1rem; color: #fff; }
  h4 { margin-top: 1.4rem; font-size: 1rem; color: #d8d8d8; }
  code { font: inherit; }
  :not(pre) > code { padding: 0 0.2rem; background: #06181c; border-radius: 2px; }
  pre {
    padding: 0.6rem 0.8rem;
    overflow-x: auto;
    background: #06181c;
    border: 1px solid #1d4b52;
    border-radius: 3px;
  }
  table { margin: 0.9rem 0; border-collapse: collapse; }
  th, td { padding: 0.3rem 0.55rem; text-align: left; vertical-align: top; border: 1px solid #1d4b52; }
  th { background: #06181c; }
  ul, ol { padding-left: 1.3rem; }
  li { margin: 0.2rem 0; }
  nav.chapters {
    position: static;
    display: flex;
    gap: 1rem;
    margin-top: 3rem;
    padding: 1rem 0 0;
    background: none;
    border-top: 1px solid #1d4b52;
    border-bottom: 0;
  }
  nav.chapters a { max-width: 45%; }
  nav.chapters a { margin-right: 0; }
  nav.chapters a.next { margin-left: auto; text-align: right; }
`;

/**
 * One manual page, in the page around it.
 *
 * @param {string} title the page's title
 * @param {string} text the page's body
 * @param {boolean} home whether the page is the manual's index
 * @param {Chapter | null} [previous] the chapter before this one, if any
 * @param {Chapter | null} [following] the chapter after it, if any
 * @returns {string} the whole page
 */
function page(title, text, home, previous = null, following = null) {
  const trail = home ? '' : ' / <a href="./">manual</a>';
  const steps = [
    previous === null
      ? ''
      : `<a class="previous" rel="prev" href="${previous.name}">&larr; ${escapeHtml(previous.title)}</a>`,
    following === null
      ? ''
      : `<a class="next" rel="next" href="${following.name}">${escapeHtml(following.title)} &rarr;</a>`,
  ].filter((step) => step !== '');
  const chapters = steps.length === 0 ? '' : `\n    <nav class="chapters">${steps.join('')}</nav>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>${STYLE}</style>
  </head>
  <body>
    <nav><a href="../../index.html">wdos</a>${trail}</nav>
    <main>
${text}${chapters}
    </main>
  </body>
</html>
`;
}

/**
 * The manual's title, from its first heading.
 *
 * @param {string} markdown the page's text
 * @returns {string} the heading's text, or `The wdos user manual`
 */
function title(markdown) {
  const heading = /^#\s+(.*)$/mu.exec(markdown);
  return heading?.[1]?.trim() ?? 'The wdos user manual';
}

/**
 * A page a reader can step to: the chapter's page and the chapter's title.
 *
 * @typedef {object} Chapter
 * @property {string} name the page's file name
 * @property {string} title the chapter's title
 */

/**
 * Write every manual page as HTML. Each chapter links to the chapter before it
 * and the one after, in chapter order, so a reader moves through the manual
 * without returning to the index.
 *
 * @param {string} target absolute path of the directory to write into
 * @returns {Promise<string[]>} the pages written, in order
 */
export async function writeManual(target) {
  const files = (await readdir(join(ROOT, SOURCE)))
    .filter((file) => file.endsWith('.md'))
    .sort((a, b) => (a === 'README.md' ? -1 : b === 'README.md' ? 1 : a.localeCompare(b, 'en')));

  /** @type {{ file: string, name: string, title: string, markdown: string }[]} */
  const pages = [];
  for (const file of files) {
    const markdown = await readFile(join(ROOT, SOURCE, file), 'utf8');
    pages.push({
      file,
      name: file === 'README.md' ? 'index.html' : file.replace(/\.md$/u, '.html'),
      title: title(markdown),
      markdown,
    });
  }

  /**
   * The chapter at an index in `pages`, unless it is the index page itself.
   *
   * @param {number} at the index
   * @returns {Chapter | null} the chapter, or `null`
   */
  const chapter = (at) => {
    const entry = pages[at];
    if (entry === undefined || entry.file === 'README.md') return null;
    return { name: entry.name, title: entry.title };
  };

  await mkdir(target, { recursive: true });

  /** @type {string[]} */
  const written = [];
  for (const [at, current] of pages.entries()) {
    const home = current.file === 'README.md';
    const html = page(current.title, body(current.markdown), home, chapter(at - 1), chapter(at + 1));
    await writeFile(join(target, current.name), html);
    written.push(join(target, current.name));
  }
  return written;
}
