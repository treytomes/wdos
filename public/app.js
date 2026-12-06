/**
 * The browser entry point: load the CP437 atlas, start the display system and
 * paint a full-screen text console that follows the page size.
 */

import { color, createDisplaySystem, loadFontAtlas } from './src/display/index.js';

/** CP437 code points for double-line box drawing. */
const BOX = {
  topLeft: String.fromCharCode(0xc9),
  topRight: String.fromCharCode(0xbb),
  bottomLeft: String.fromCharCode(0xc8),
  bottomRight: String.fromCharCode(0xbc),
  horizontal: String.fromCharCode(0xcd),
  vertical: String.fromCharCode(0xba),
};

function paint(text, page) {
  text.clear();
  text.color = color.lightGray;
  text.backgroundColor = null;

  const { cols, rows } = text;
  if (cols < 6 || rows < 4) {
    text.print('wdos');
    return;
  }

  const inner = cols - 2;
  const row = (body, fg = color.lightGray, bg = null) => {
    text.color = fg;
    text.backgroundColor = bg;
    const clipped = String(body).slice(0, inner).padEnd(inner, ' ');
    text.print(`${BOX.vertical}${clipped}${BOX.vertical}\n`);
  };

  const lines = [];
  const sheet = [];
  for (let high = 2; high < 16; high += 1) {
    let line = `${high.toString(16).toUpperCase()}0 `;
    for (let low = 0; low < 16; low += 1) {
      const code = high * 16 + low;
      line += code === 0x20 ? ' ' : String.fromCodePoint(code);
    }
    sheet.push(line);
  }

  const capacity = rows - 2;
  const header = [
    [' wdos - CP437 8x12 text console', color.white, color.blue],
    [` ${cols} x ${rows} cells, page ${page.width} x ${page.height} px, dpr ${page.dpr}`, color.lightCyan, null],
    ['', color.lightGray, null],
    [' Printed with TextDisplay.print(); wrapped and scrolled to this grid.', color.lightGray, null],
    [' Resize the window: frame, status and glyph sheet repaint.', color.yellow, null],
  ];

  if (header.length + 1 + sheet.length <= capacity) {
    lines.push(...header, ['', color.lightGray, null], ['   0 1 2 3 4 5 6 7 8 9 A B C D E F', color.darkGray, null]);
    for (const line of sheet) lines.push([line, color.lightGray, null]);
  } else if (header.length + 1 <= capacity) {
    lines.push(...header, ['', color.lightGray, null], [' Resize taller to see the 0x20-0xFF glyph sheet.', color.yellow, null]);
  } else {
    lines.push(...header);
  }

  text.print(`${BOX.topLeft}${BOX.horizontal.repeat(inner)}${BOX.topRight}\n`);
  const body = lines.slice(0, capacity);
  while (body.length < capacity) body.push(['', color.lightGray, null]);
  for (const [line, fg, bg] of body) row(line, fg, bg);
  text.print(`${BOX.bottomLeft}${BOX.horizontal.repeat(inner)}${BOX.bottomRight}`);

  // A per-cell colour highlight: the first four title cells on a cyan strip.
  text.setCellColor(2, 1, color.black, color.lightCyan);

  // Leave the blinking cursor on the status line.
  text.color = color.lightGray;
  text.backgroundColor = null;
  text.column = 2;
  text.row = 2;
  text.cursorVisible = true;
}

function showError(error) {
  const message = document.createElement('pre');
  message.id = 'error';
  message.textContent = `wdos could not start.\n\n${error?.stack ?? error}`;
  document.body.replaceChildren(message);
}

/**
 * Register the offline shell. Secure origins only: file:// and plain http have
 * no worker, and failing to register must never stop the console from starting.
 */
function registerOfflineShell() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch((error) => {
    console.warn('wdos: the offline shell did not register:', error);
  });
}

async function main() {
  registerOfflineShell();
  const atlas = await loadFontAtlas();
  const screen = createDisplaySystem({ atlas });
  const text = screen.text;

  const repaint = () => {
    paint(text, screen.page);
    document.title = `wdos - ${text.cols}x${text.rows}`;
  };
  screen.page.onResize(repaint);
  repaint();
  screen.start();

  document.getElementById('boot')?.remove();

  // Handy when poking at the console from the browser console.
  globalThis.wdos = { screen, text, paint: repaint };
}

main().catch(showError);
