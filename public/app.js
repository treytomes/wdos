/**
 * The browser entry point: load the CP437 atlas, start the display system and
 * paint a full-screen text console that follows the page size.
 */

import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';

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

  const { cols, rows } = text;
  if (cols < 6 || rows < 4) {
    text.print('wdos');
    return;
  }

  const inner = cols - 2;
  const lines = [
    ' wdos - CP437 8x12 text console',
    ` ${cols} x ${rows} cells, page ${page.width} x ${page.height} px, dpr ${page.dpr}`,
    '',
    ' Printed with TextDisplay.print(); clipped and wrapped to this grid.',
    ' Resize the window: frame, status and glyph sheet repaint.',
  ];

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
  if (lines.length + 1 + sheet.length <= capacity) {
    lines.push('', '   0 1 2 3 4 5 6 7 8 9 A B C D E F', ...sheet);
  } else if (lines.length + 1 <= capacity) {
    lines.push('', ' Resize taller to see the 0x20-0xFF glyph sheet.');
  }

  text.print(`${BOX.topLeft}${BOX.horizontal.repeat(inner)}${BOX.topRight}\n`);
  const body = lines.slice(0, capacity);
  while (body.length < capacity) body.push('');
  for (const line of body) {
    const clipped = line.slice(0, inner).padEnd(inner, ' ');
    text.print(`${BOX.vertical}${clipped}${BOX.vertical}\n`);
  }
  text.print(`${BOX.bottomLeft}${BOX.horizontal.repeat(inner)}${BOX.bottomRight}`);
}

function showError(error) {
  const message = document.createElement('pre');
  message.id = 'error';
  message.textContent = `wdos could not start.\n\n${error?.stack ?? error}`;
  document.body.replaceChildren(message);
}

async function main() {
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
