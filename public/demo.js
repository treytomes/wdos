/**
 * The display demos: every layer type painted on the full-page canvas, with a
 * toolbar (and the URL hash) to switch between them.
 *
 * Each demo builds its scene from the page size, so it follows resizes the same
 * way the console does. The sprite, tile and solid-colour demos animate, which
 * keeps the display loop awake only while they are on screen.
 */

import {
  color,
  createDisplaySystem,
  displayMode,
  loadFontAtlas,
  rgba,
  Sprite,
} from './src/display/index.js';

const MODES = ['text', 'pixel', 'sprite', 'tile', 'solidColor', 'all'];

const STACKS = {
  text: { 3: displayMode.text },
  pixel: { 3: displayMode.pixel },
  sprite: { 3: displayMode.sprite },
  tile: { 3: displayMode.tile },
  solidColor: { 3: displayMode.solidColor },
  all: {
    2: displayMode.sprite,
    3: displayMode.pixel,
    4: displayMode.text,
    5: displayMode.tile,
    7: displayMode.solidColor,
  },
};

let screen = null;
let mode = 'text';
let scene = null;
let frameId = null;

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** 16x16 tiles in a 4x2 sheet: grass, brick, water, gravel, dots, stone, star, blank. */
function makeTileSet() {
  const canvas = makeCanvas(64, 32);
  const ctx = canvas.getContext('2d');
  const tiles = [
    (c) => {
      c.fillStyle = '#1d5c2c';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#2f8f45';
      c.fillRect(2, 3, 3, 2);
      c.fillRect(9, 8, 4, 2);
      c.fillStyle = '#143f1f';
      c.fillRect(5, 12, 2, 2);
    },
    (c) => {
      c.fillStyle = '#7a3a26';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#c9c2b4';
      c.fillRect(0, 6, 16, 2);
      c.fillRect(0, 13, 16, 2);
      c.fillRect(4, 0, 2, 6);
      c.fillRect(11, 8, 2, 5);
    },
    (c) => {
      c.fillStyle = '#123f5e';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#3d9ac4';
      c.fillRect(1, 4, 9, 2);
      c.fillRect(6, 10, 9, 2);
    },
    (c) => {
      c.fillStyle = '#3a3a3a';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#575757';
      c.fillRect(1, 2, 2, 2);
      c.fillRect(7, 5, 3, 2);
      c.fillRect(12, 11, 2, 2);
      c.fillRect(4, 12, 2, 2);
    },
    (c) => {
      c.fillStyle = '#14202a';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#35d0d8';
      c.fillRect(3, 3, 3, 3);
      c.fillRect(10, 9, 3, 3);
    },
    (c) => {
      c.fillStyle = '#4a4a4a';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#8a8a8a';
      c.fillRect(1, 1, 14, 3);
      c.fillStyle = '#2c2c2c';
      c.fillRect(1, 11, 14, 2);
    },
    (c) => {
      c.fillStyle = '#1a1a30';
      c.fillRect(0, 0, 16, 16);
      c.fillStyle = '#ffe066';
      c.fillRect(7, 2, 2, 8);
      c.fillRect(5, 4, 6, 3);
    },
    (c) => {
      c.fillStyle = '#101820';
      c.fillRect(0, 0, 16, 16);
    },
  ];

  tiles.forEach((paint, index) => {
    ctx.save();
    ctx.translate((index % 4) * 16, Math.floor(index / 4) * 16);
    paint(ctx);
    ctx.restore();
  });

  return canvas;
}

/** A 16x16 sprite: `kind` picks the shape and palette. */
function makeSpriteImage(kind) {
  const canvas = makeCanvas(16, 16);
  const ctx = canvas.getContext('2d');

  if (kind === 'ball') {
    ctx.fillStyle = '#ff7b39';
    ctx.beginPath();
    ctx.arc(8, 8, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffd9a8';
    ctx.fillRect(4, 4, 3, 3);
    ctx.fillStyle = '#8a2d00';
    ctx.fillRect(4, 11, 8, 2);
  } else if (kind === 'ship') {
    ctx.fillStyle = '#7fe4ff';
    ctx.beginPath();
    ctx.moveTo(8, 1);
    ctx.lineTo(14, 14);
    ctx.lineTo(8, 11);
    ctx.lineTo(2, 14);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(7, 5, 2, 3);
  } else {
    ctx.fillStyle = '#ffe066';
    ctx.beginPath();
    for (let point = 0; point < 10; point += 1) {
      const radius = point % 2 === 0 ? 7 : 3;
      const angle = (Math.PI / 5) * point - Math.PI / 2;
      ctx.lineTo(8 + Math.cos(angle) * radius, 8 + Math.sin(angle) * radius);
    }
    ctx.closePath();
    ctx.fill();
  }

  return canvas;
}

const images = {
  ball: makeSpriteImage('ball'),
  ship: makeSpriteImage('ship'),
  star: makeSpriteImage('star'),
};

const tiles = makeTileSet();

/* ----------------------------------------------------------------- scenes */

function textScene(text, page) {
  text.clear();
  text.color = color.lightGray;
  text.backgroundColor = null;

  text.print('wdos display demos - TextDisplay\n\n');
  text.print(`The grid is ${text.cols} x ${text.rows} cells on a ${page.width} x ${page.height} page.\n`);
  text.print('Columns and rows are derived from the page, so this grid follows resizes.\n\n');

  text.color = color.yellow;
  text.print('print() wraps at the right column and scrolls at the bottom row.\n');
  text.print('Each cell carries its own foreground and background colour:\n\n');

  const swatches = [
    color.red,
    color.green,
    color.yellow,
    color.blue,
    color.magenta,
    color.cyan,
    color.white,
    color.lightGray,
    color.darkGray,
  ];
  swatches.forEach((fg, index) => {
    text.setCell(index * 2, text.row, '\u2588');
    text.setCellColor(index * 2, text.row, fg, null);
    text.setCell(index * 2 + 1, text.row, ' ');
  });
  text.column = 0;
  text.row = Math.min(text.row + 2, text.rows - 1);

  const first = 0x20;
  const last = Math.min(0xff, first + text.cols - 1);
  let sheet = '';
  for (let code = first; code <= last; code += 1) sheet += String.fromCharCode(code);
  text.print(`${sheet}\n`);
  text.print('Selected glyphs, followed by the glyph sheet above.\n');

  text.cursorVisible = true;
  text.column = 0;
  text.row = Math.min(text.row, text.rows - 1);
}

function pixelScene(pixel, page) {
  const width = page.width;
  const height = page.height;
  pixel.clear(rgba(4, 10, 18));

  for (let x = 0; x < width; x += 32) pixel.drawLine(x, 0, x, height - 1, rgba(16, 48, 60));
  for (let y = 0; y < height; y += 32) pixel.drawLine(0, y, width - 1, y, rgba(16, 48, 60));

  const radius = Math.max(18, Math.round(Math.min(width, height) * 0.13));
  const centreX = Math.round(width * 0.68);
  const centreY = Math.round(height * 0.36);
  pixel.fillEllipse(centreX - radius, centreY - radius, centreX + radius, centreY + radius, rgba(255, 176, 64));
  pixel.drawEllipse(centreX - radius, centreY - radius, centreX + radius, centreY + radius, rgba(255, 235, 180));

  const ridge = Math.round(height * 0.62);
  pixel.fillPoly(
    [
      [0, height - 1],
      [0, Math.round(height * 0.72)],
      [Math.round(width * 0.24), ridge],
      [Math.round(width * 0.46), Math.round(height * 0.78)],
      [Math.round(width * 0.7), Math.round(height * 0.66)],
      [width - 1, Math.round(height * 0.8)],
      [width - 1, height - 1],
    ],
    rgba(12, 36, 52),
  );

  pixel.drawRect(16, 16, width - 17, height - 17, rgba(90, 220, 235));
  pixel.fillRect(0, height - Math.max(8, Math.round(height * 0.02)), width - 1, height - 1, rgba(80, 220, 255, 70));

  for (let y = 0; y < height; y += 3) pixel.drawLine(0, y, width - 1, y, rgba(0, 0, 0, 40));

  const label = 'PixelDisplay: buffer, primitives, alpha';
  for (let i = 0; i < label.length; i += 1) {
    const x = 24 + i * 6;
    if (x > width - 30) break;
    const code = label.charCodeAt(i);
    for (let bit = 0; bit < 5; bit += 1) {
      if ((code >> bit) & 1) pixel.setPixel(x + (bit % 2), Math.round(height * 0.9) + Math.floor(bit / 2), rgba(200, 240, 245));
    }
  }
}

function spriteScene(display, page) {
  display.clear();
  const palette = [images.ball, images.ship, images.star];
  const sprites = [];
  const count = Math.max(6, Math.min(18, Math.round(page.width / 120)));

  for (let index = 0; index < count; index += 1) {
    const sprite = new Sprite({
      image: palette[index % palette.length],
      x: 40 + ((index * 137) % Math.max(1, page.width - 80)),
      y: 40 + ((index * 89) % Math.max(1, page.height - 80)),
      scale: 1.5 + (index % 4) * 0.5,
      rotation: (index * 37) % 360,
      tint: index % 5 === 4 ? rgba(160, 220, 255) : null,
    });
    sprite.vx = (index % 2 === 0 ? 1 : -1) * (40 + (index % 3) * 30);
    sprite.vy = (index % 3 === 0 ? -1 : 1) * (30 + (index % 4) * 20);
    sprite.spin = (index % 2 === 0 ? 1 : -1) * (20 + index * 4);
    display.add(sprite);
    sprites.push(sprite);
  }

  return {
    step(time, delta) {
      for (const sprite of sprites) {
        const half = Math.max(sprite.width, sprite.height) / 2;
        sprite.x += sprite.vx * delta;
        sprite.y += sprite.vy * delta;
        if (sprite.x < half || sprite.x > page.width - half) sprite.vx *= -1;
        if (sprite.y < half || sprite.y > page.height - half) sprite.vy *= -1;
        sprite.rotation = (sprite.rotation + sprite.spin * delta) % 360;
      }
      display.markDirty();
    },
  };
}

function tilePattern(x, y, phase) {
  const column = x + phase;
  if (y > 3) return 2;
  if (y === 3) return 3;
  if ((column + y * 3) % 11 === 0) return 6;
  if ((column * 7 + y * 5) % 13 === 0) return 5;
  if ((column + y) % 4 === 0) return 1;
  return 0;
}

function tileScene(display, page) {
  display.image = tiles;
  display.tileSize = 16;
  display.cellSize = 16;
  display.oddRowOffset = 0;
  display.oddColOffset = 0;
  display.clear();

  for (let y = 0; y < display.rows; y += 1) {
    for (let x = 0; x < display.cols; x += 1) {
      display.setCell(x, y, tilePattern(x, y, 0));
    }
  }

  let previous = 0;
  return {
    step(time) {
      if (time - previous < 280) return;
      previous = time;
      display.scrollY(1);
      const phase = Math.round(time / 280);
      for (let x = 0; x < display.cols; x += 1) {
        display.setCell(x, 0, tilePattern(x, 0, phase));
      }
    },
  };
}

function solidScene(display) {
  display.color = color.blue;
  return {
    step(time) {
      const phase = time / 1000;
      display.color = rgba(
        Math.round(20 + 20 * Math.sin(phase)),
        Math.round(70 + 40 * Math.sin(phase + 1.4)),
        Math.round(110 + 50 * Math.sin(phase + 2.6)),
      );
    },
  };
}

function allScene(page) {
  const solid = screen.display(7);
  const tile = screen.display(5);
  const text = screen.display(4);
  const pixel = screen.display(3);
  const sprite = screen.display(2);

  solid.color = rgba(6, 16, 28);

  tile.image = tiles;
  tile.tileSize = 16;
  tile.cellSize = 22;
  tile.clear();
  const floorRow = Math.ceil(tile.rows * 0.62);
  for (let y = floorRow; y < tile.rows; y += 1) {
    const row = y - floorRow;
    for (let x = 0; x < tile.cols; x += 1) {
      tile.setCell(x, y, row === 0 ? 0 : (x + row) % 6 === 0 ? 4 : 2);
    }
  }

  pixel.clear(rgba(0, 0, 0, 0));
  const sunX = Math.round(page.width * 0.8);
  const sunY = Math.round(page.height * 0.28);
  const radius = Math.max(16, Math.round(page.width * 0.05));
  pixel.fillEllipse(sunX - radius, sunY - radius, sunX + radius, sunY + radius, rgba(255, 190, 90, 210));
  for (let i = 0; i < 40; i += 1) {
    pixel.setPixel(
      (i * 97) % page.width,
      (i * 61) % Math.max(1, Math.round(page.height * 0.55)),
      rgba(220, 240, 255, 120),
    );
  }

  text.clear();
  text.color = color.white;
  text.backgroundColor = null;
  text.print(' all layers\n');
  text.print(' sprite + pixel + text + tile + solid\n');
  text.print(' 5 of the 8 layers, one page\n');
  text.color = color.lightCyan;
  text.print(' press 1-6 or use the buttons\n');
  text.cursorVisible = false;

  const sprites = [];
  const kinds = [images.ship, images.ball, images.star];
  for (let index = 0; index < 6; index += 1) {
    const entry = new Sprite({
      image: kinds[index % kinds.length],
      x: 60 + index * 70,
      y: Math.round(page.height * 0.55) + (index % 3) * 40,
      scale: 2,
      rotation: index * 30,
    });
    entry.phase = index * 0.9;
    sprite.add(entry);
    sprites.push(entry);
  }

  return {
    step(time) {
      for (const entry of sprites) {
        const phase = time / 700 + entry.phase;
        entry.x += Math.cos(phase) * 2.4;
        entry.y += Math.sin(phase * 1.3) * 1.8;
        entry.rotation = (entry.rotation + 0.6) % 360;
      }
      sprite.markDirty();
    },
  };
}

/* -------------------------------------------------------------------- demo */

function build() {
  if (!screen) return;
  const page = screen.page;
  screen.manager.reset(STACKS[mode]);
  scene = null;

  switch (mode) {
    case 'text':
      textScene(screen.display(3), page);
      break;
    case 'pixel':
      pixelScene(screen.display(3), page);
      break;
    case 'sprite':
      scene = spriteScene(screen.display(3), page);
      break;
    case 'tile':
      scene = tileScene(screen.display(3), page);
      break;
    case 'solidColor':
      scene = solidScene(screen.display(3));
      break;
    case 'all':
      scene = allScene(page);
      break;
    default:
      break;
  }

  document.getElementById('status').textContent = `${mode} - ${page.width}x${page.height} @${page.dpr}x`;
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
  document.title = `wdos demos - ${mode}`;
}

function selectMode(next) {
  if (!MODES.includes(next)) return;
  mode = next;
  window.location.hash = `#${next}`;
  build();
}

function frame(time) {
  frameId = requestAnimationFrame(frame);
  const delta = Math.min(0.05, frame.previous ? (time - frame.previous) / 1000 : 0.016);
  frame.previous = time;
  scene?.step?.(time, delta);
}

async function main() {
  const atlas = await loadFontAtlas();
  screen = createDisplaySystem({ atlas, stack: STACKS.text });
  screen.page.onResize(build);
  screen.start();

  document.getElementById('bar').addEventListener('click', (event) => {
    const button = event.target.closest('[data-mode]');
    if (button) selectMode(button.dataset.mode);
  });
  window.addEventListener('keydown', (event) => {
    const index = Number(event.key) - 1;
    if (Number.isInteger(index) && MODES[index]) selectMode(MODES[index]);
  });
  window.addEventListener('hashchange', () => {
    const next = window.location.hash.slice(1);
    if (next && next !== mode) selectMode(next);
  });

  mode = MODES.includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : 'text';
  build();
  requestAnimationFrame(frame);

  document.getElementById('status').textContent = `${mode} - ${screen.page.width}x${screen.page.height} @${screen.page.dpr}x`;
  globalThis.wdosDemo = { screen, build, selectMode, get scene() { return scene; }, stop: () => cancelAnimationFrame(frameId) };
}

main().catch((error) => {
  const message = document.createElement('pre');
  message.id = 'error';
  message.textContent = `wdos demos could not start.\n\n${error?.stack ?? error}`;
  document.body.append(message);
});
