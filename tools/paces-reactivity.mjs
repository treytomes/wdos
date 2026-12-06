/**
 * Reactivity paces: TODO §8, in the order the checklist gives it.
 *
 * `tools/paces.mjs` covers the layer types and `tools/paces-compositing.mjs`
 * covers what happens between them. This module covers what happens when the
 * page itself changes: a resize must reach every layer exactly once, a
 * scrolling text buffer must survive it, sprites keep world coordinates while
 * the page scale changes, zoom and monitor DPR changes re-layout once, a
 * zero-sized page paints nothing at all, and an orientation flip or the
 * on-screen keyboard follows `visualViewport`.
 *
 * Run by `npm run paces`, after the compositing checks.
 */

import assert from 'node:assert/strict';

import {
  createDisplaySystem,
  displayMode,
  DisplayManager,
  PixelDisplay,
  SolidColorDisplay,
  Sprite,
  SpriteDisplay,
  TextDisplay,
  TileDisplay,
} from '../src/display/index.js';

const ATLAS = {
  image: { kind: 'atlas-image' },
  cellWidth: 8,
  cellHeight: 12,
  columns: 16,
  rows: 16,
  width: 128,
  height: 192,
};

const TILES = { width: 32, height: 32 };

const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({ name, status: 'fail', error });
  }
}

/* ------------------------------------------------------------------ stubs */

/** A context stub that records the calls a reactive check needs to see. */
function makeContext() {
  const stack = [];
  const state = {
    imageSmoothingEnabled: true,
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    transform: [1, 0, 0, 1, 0, 0],
  };

  const context = {
    fillStyle: '',
    fills: [],
    draws: [],
    transforms: [],
    translates: [],
    rotations: [],
    scales: [],
    get imageSmoothingEnabled() {
      return state.imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(value) {
      state.imageSmoothingEnabled = value;
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation;
    },
    set globalCompositeOperation(value) {
      state.globalCompositeOperation = value;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(value) {
      state.globalAlpha = value;
    },
    setTransform(...args) {
      state.transform = args;
      context.transforms.push(args);
    },
    save() {
      stack.push({ ...state, transform: state.transform.slice() });
    },
    restore() {
      const previous = stack.pop();
      if (previous) Object.assign(state, previous);
    },
    translate(x, y) {
      context.translates.push([x, y]);
    },
    rotate(angle) {
      context.rotations.push(angle);
    },
    scale(x, y) {
      context.scales.push([x, y]);
    },
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
    },
    drawImage(...args) {
      context.draws.push(args);
    },
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData() {},
    getImageData(x, y, width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
  };

  return context;
}

function makeCanvas() {
  const context = makeContext();
  return {
    width: 0,
    height: 0,
    style: {},
    context,
    getContext: () => context,
  };
}

function makeDocument() {
  return {
    body: { style: {}, appendChild() {} },
    documentElement: { style: {} },
    getElementById: () => null,
    createElement: () => makeCanvas(),
  };
}

function pageOf(width, height, dpr = 1) {
  return { width, height, dpr };
}

function makeManager() {
  const manager = new DisplayManager();
  manager.registerType(displayMode.solidColor, (options) => new SolidColorDisplay(options));
  manager.registerType(
    displayMode.pixel,
    (options) => new PixelDisplay({ ...options, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(
    displayMode.sprite,
    (options) => new SpriteDisplay({ ...options, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(
    displayMode.tile,
    (options) => new TileDisplay({ ...options, image: TILES, createCanvas: () => makeCanvas() }),
  );
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  return manager;
}

/**
 * A window whose events, animation frames and timers only run when the check
 * says so, so one "browser zoom" is one deterministic burst of events.
 */
function makeScheduler({ width = 800, height = 600, dpr = 1, viewport = null } = {}) {
  let time = 0;
  let ids = 0;
  const frames = new Map();
  const timers = new Map();
  const windowListeners = new Map();
  const viewportListeners = new Map();

  function emitter(listeners) {
    return {
      add(type, listener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(listener);
      },
      remove(type, listener) {
        listeners.get(type)?.delete(listener);
      },
      fire(type) {
        for (const listener of listeners.get(type) ?? []) listener({ type });
      },
    };
  }

  const windowEvents = emitter(windowListeners);
  const viewportEvents = emitter(viewportListeners);

  const visualViewport = viewport
    ? {
        width: viewport.width,
        height: viewport.height,
        addEventListener: viewportEvents.add,
        removeEventListener: viewportEvents.remove,
      }
    : null;

  const window = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    visualViewport,
    addEventListener: windowEvents.add,
    removeEventListener: windowEvents.remove,
    requestAnimationFrame(callback) {
      ids += 1;
      frames.set(ids, callback);
      return ids;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
    setTimeout(callback, ms = 0) {
      ids += 1;
      timers.set(ids, { callback, due: time + ms });
      return ids;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  return {
    win: window,
    now: () => time,
    pendingFrames: () => frames.size,
    setViewport(nextWidth, nextHeight) {
      if (!visualViewport) return;
      visualViewport.width = nextWidth;
      visualViewport.height = nextHeight;
    },
    runFrame() {
      const entry = [...frames.entries()][0];
      if (!entry) return false;
      frames.delete(entry[0]);
      time += 16;
      entry[1](time);
      return true;
    },
    fire: windowEvents.fire,
    fireViewport: viewportEvents.fire,
  };
}

function makeSystem(scheduler, { stack = { 3: displayMode.text, 7: displayMode.solidColor } } = {}) {
  return createDisplaySystem({
    canvas: makeCanvas(),
    window: scheduler.win,
    document: makeDocument(),
    atlas: ATLAS,
    now: scheduler.now,
    stack,
  });
}

/* ------------------------------------------------------------- page layout */

await check('every layer surface follows the page through a series of resizes', () => {
  const manager = makeManager();
  const sizes = [
    [1024, 768],
    [320, 200],
    [333, 217],
    [800, 600],
  ];

  manager.layout(pageOf(...sizes[0]));
  manager.reset({
    0: displayMode.sprite,
    1: displayMode.tile,
    2: displayMode.pixel,
    3: displayMode.text,
    7: displayMode.solidColor,
  });

  const text = manager.display(3);
  const pixel = manager.display(2);
  const tile = manager.display(1);

  for (const [width, height] of sizes) {
    const page = pageOf(width, height);
    manager.layout(page);

    const cols = Math.max(1, Math.floor(width / 8));
    const rows = Math.max(1, Math.floor(height / 12));
    assert.equal(text.cols, cols, `text columns at ${width}x${height}`);
    assert.equal(text.rows, rows, `text rows at ${width}x${height}`);
    assert.ok(cols * 8 <= width && (cols + 1) * 8 > width, 'the text grid covers the page width');

    assert.equal(pixel.width, width, `pixel buffer width at ${width}x${height}`);
    assert.equal(pixel.height, height, `pixel buffer height at ${width}x${height}`);

    assert.equal(tile.cols, Math.max(1, Math.floor(width / 16)), 'tile columns match the page');
    assert.equal(tile.rows, Math.max(1, Math.floor(height / 16)), 'tile rows match the page');

    // A cell in the last visible column is drawn, not culled: the tile layer's
    // bounds are the page's bounds.
    tile.clear();
    tile.setCell(tile.cols - 1, 0, 0);
    const context = makeContext();
    manager.render(context, page);
    assert.equal(tile.drawn, 1, 'the last visible tile column is on the page');
    assert.equal(tile.culled, 0, 'and nothing visible is culled');
  }
});

/* ------------------------------------------------------------ text scroll */

function readRows(display) {
  const rows = [];
  for (let row = 0; row < display.rows; row += 1) {
    let line = '';
    for (let column = 0; column < display.cols; column += 1) line += display.cell(column, row);
    rows.push(line.replace(/ +$/u, ''));
  }
  return rows;
}

await check('resizing a scrolling text layer neither duplicates nor drops lines', () => {
  const text = new TextDisplay({ atlas: ATLAS });
  text.layout(pageOf(400, 120));
  assert.equal(text.cols, 50);
  assert.equal(text.rows, 10);

  const lines = [
    'alpha',
    'bravo',
    'charlie',
    'delta',
    'echo',
    'foxtrot',
    'golf',
    'hotel',
    'india',
    'juliet',
    'kilo',
    'lima',
  ];
  text.print(lines.join('\n'));

  const expected = lines.slice(2);
  assert.deepEqual(readRows(text), expected, 'two newlines at the bottom scroll two lines out');

  text.layout(pageOf(240, 120));
  assert.equal(text.cols, 30);
  assert.deepEqual(readRows(text), expected, 'a narrower page clips columns without reflowing');

  text.print('\nmike');
  const continued = [...expected.slice(1), 'mike'];
  assert.deepEqual(readRows(text), continued, 'scrolling continues from the kept buffer');

  text.layout(pageOf(240, 84));
  assert.equal(text.rows, 7);
  assert.deepEqual(readRows(text), continued.slice(0, 7), 'a shorter page clips rows, it does not lose them');

  text.layout(pageOf(400, 120));
  assert.equal(text.rows, 10);
  assert.deepEqual(readRows(text), continued, 'growing the page again reveals every line');
});

/* ---------------------------------------------------------------- sprites */

await check('sprites keep their world coordinates when the page resizes', () => {
  const layer = new SpriteDisplay({ createCanvas: () => makeCanvas() });
  const image = { width: 16, height: 16 };
  const sprite = new Sprite({ image, x: 120, y: 90, scale: 2, rotation: 45 });
  layer.layout(pageOf(800, 600));
  layer.add(sprite);

  const big = makeContext();
  layer.render(big, pageOf(800, 600));
  assert.equal(layer.drawn, 1);
  assert.deepEqual(big.translates, [[120, 90]], 'the centre is the world coordinate');
  assert.deepEqual(big.scales, [[2, 2]], 'the sprite scale is its own, not the page scale');
  assert.deepEqual(big.rotations, [Math.PI / 4]);
  assert.deepEqual(big.draws, [[image, -8, -8, 16, 16]], 'the image is drawn around its centre');

  layer.layout(pageOf(400, 300));
  const small = makeContext();
  layer.render(small, pageOf(400, 300));
  assert.equal(sprite.x, 120, 'a resize does not move the sprite');
  assert.equal(sprite.y, 90);
  assert.equal(sprite.scale, 2);
  assert.deepEqual(small.translates, [[120, 90]], 'the same world coordinate in the new page');
  assert.deepEqual(small.scales, [[2, 2]]);
  assert.deepEqual(small.draws, [[image, -8, -8, 16, 16]]);

  // At 2x the context is scaled, not the sprite: coordinates stay in CSS pixels.
  const zoomed = makeContext();
  layer.render(zoomed, pageOf(400, 300, 2));
  assert.deepEqual(zoomed.translates, [[120, 90]]);

  // Culling follows the page, so a sprite off the smaller page comes back.
  const offPage = new Sprite({ image, x: 600, y: 120 });
  layer.add(offPage);
  const clipped = makeContext();
  layer.render(clipped, pageOf(400, 300));
  assert.equal(layer.drawn, 1);
  assert.equal(layer.culled, 1, 'a sprite past the page edge is culled');

  const restored = makeContext();
  layer.render(restored, pageOf(800, 600));
  assert.equal(layer.drawn, 2, 'and drawn again when the page grows back');
  assert.equal(layer.culled, 0);
});

/* -------------------------------------------------------------- zoom / DPR */

await check('browser zoom and DPR changes re-layout exactly once', () => {
  const scheduler = makeScheduler({
    width: 800,
    height: 600,
    dpr: 1,
    viewport: { width: 800, height: 600 },
  });
  const system = makeSystem(scheduler);
  system.text.print('A');
  system.start();

  let layouts = 0;
  const layout = system.manager.layout.bind(system.manager);
  system.manager.layout = (page) => {
    layouts += 1;
    return layout(page);
  };

  const canvas = system.page.canvas;
  canvas.context.transforms.length = 0;
  canvas.context.draws.length = 0;

  // Browser zoom: the CSS viewport shrinks while the device pixel ratio rises,
  // and every resize source fires before the next frame.
  scheduler.win.innerWidth = 640;
  scheduler.win.innerHeight = 480;
  scheduler.win.devicePixelRatio = 1.25;
  scheduler.setViewport(640, 480);
  scheduler.fire('resize');
  scheduler.fire('orientationchange');
  scheduler.fireViewport('resize');
  scheduler.fireViewport('scroll');

  assert.equal(layouts, 1, 'four invalidations, one coalesced re-layout');
  assert.equal(scheduler.pendingFrames(), 1, 'and one queued paint');
  assert.equal(system.page.width, 640);
  assert.equal(system.page.height, 480);
  assert.equal(system.page.dpr, 1.25);
  assert.equal(canvas.width, 800, 'the backing store follows the zoomed size');
  assert.equal(canvas.height, 600);
  assert.equal(system.text.cols, 80, 'the grid follows the zoomed CSS width');
  assert.equal(system.text.rows, 40);

  scheduler.runFrame();
  assert.equal(layouts, 1, 'painting does not re-layout again');
  assert.deepEqual(
    canvas.context.transforms.at(-1),
    [1.25, 0, 0, 1.25, 0, 0],
    'the context is scaled to the device pixel ratio',
  );
  assert.equal(canvas.context.imageSmoothingEnabled, false, 'nearest-neighbour stays on');

  const glyph = canvas.context.draws.find((draw) => draw[0] === ATLAS.image);
  assert.ok(glyph, 'the text layer painted');
  assert.deepEqual(glyph.slice(3, 5), [8, 12], 'a glyph is 8x12 source pixels');
  assert.deepEqual(glyph.slice(7, 9), [8, 12], 'and 8x12 CSS pixels on the page: crisp, not blurred');

  // Panel or monitor DPR changes without a CSS size change.
  scheduler.win.devicePixelRatio = 2;
  scheduler.fire('resize');
  assert.equal(layouts, 2, 'a monitor DPR change is one more re-layout');
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 960);

  // Sub-pixel DPR noise is not a size change.
  scheduler.win.devicePixelRatio = 2.004;
  scheduler.fire('resize');
  assert.equal(layouts, 2, 'sub-pixel DPR noise is ignored');
  assert.equal(system.page.dpr, 2);

  system.dispose();
});

/* --------------------------------------------------------------- zero size */

await check('a zero-sized page paints nothing and never divides by zero', () => {
  const scheduler = makeScheduler({
    width: 0,
    height: 0,
    dpr: 1,
    viewport: { width: 0, height: 0 },
  });
  const system = makeSystem(scheduler, {
    stack: { 2: displayMode.pixel, 3: displayMode.text, 7: displayMode.solidColor },
  });
  const canvas = system.page.canvas;
  system.start();

  assert.equal(system.page.width, 0, 'a hidden page is zero wide');
  assert.equal(system.page.height, 0);
  assert.equal(canvas.width, 0, 'the backing store is zero too');
  assert.equal(canvas.height, 0);
  assert.equal(canvas.context.fills.length, 0, 'no background fill on an empty page');
  assert.equal(canvas.context.draws.length, 0, 'no glyphs on an empty page');
  assert.equal(system.lastFrameMs, 0, 'nothing was timed');
  assert.equal(system.overBudgetFrames, 0);
  assert.equal(system.asleep, true, 'the loop clears its dirty flags and sleeps');

  const text = system.text;
  assert.equal(text.cols, 1, 'the grid stays at least one cell wide');
  assert.equal(text.rows, 1, 'and one row tall');
  assert.equal(system.display(2).width, 1, 'the pixel buffer stays at least one pixel');
  assert.equal(system.display(2).height, 1);

  // The page comes back: every layer follows and painting resumes.
  scheduler.win.innerWidth = 320;
  scheduler.win.innerHeight = 240;
  scheduler.setViewport(320, 240);
  scheduler.fire('resize');
  assert.equal(scheduler.pendingFrames(), 1, 'the visible page queues a paint');
  scheduler.runFrame();

  assert.equal(system.page.width, 320);
  assert.equal(system.page.height, 240);
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 240);
  assert.equal(text.cols, 40);
  assert.equal(text.rows, 20);
  assert.equal(system.display(2).width, 320);
  assert.equal(system.display(2).height, 240);
  assert.ok(canvas.context.fills.length > 0, 'the resized page paints again');

  system.dispose();
});

/* --------------------------------------------- orientation and keyboard */

await check('orientation flips and the on-screen keyboard follow the visual viewport', () => {
  const scheduler = makeScheduler({
    width: 800,
    height: 400,
    dpr: 1,
    viewport: { width: 800, height: 400 },
  });
  const system = makeSystem(scheduler);
  const canvas = system.page.canvas;
  system.start();

  assert.equal(system.page.width, 800);
  assert.equal(system.page.height, 400);

  let layouts = 0;
  const layout = system.manager.layout.bind(system.manager);
  system.manager.layout = (page) => {
    layouts += 1;
    return layout(page);
  };

  // Landscape to portrait: window and visual viewport swap together.
  scheduler.win.innerWidth = 400;
  scheduler.win.innerHeight = 800;
  scheduler.setViewport(400, 800);
  scheduler.fire('orientationchange');

  assert.equal(system.page.width, 400);
  assert.equal(system.page.height, 800);
  assert.equal(system.text.cols, 50, 'the text grid turns with the page');
  assert.equal(system.text.rows, 66);
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 800);
  assert.equal(layouts, 1);
  scheduler.runFrame();

  // The on-screen keyboard covers the bottom half: only the visual viewport
  // shrinks, the window does not.
  scheduler.setViewport(400, 400);
  scheduler.fireViewport('resize');

  assert.equal(system.page.height, 400, 'the visual viewport wins over innerHeight');
  assert.equal(canvas.height, 400);
  assert.equal(system.text.rows, 33, 'the grid follows the visible height');
  assert.equal(layouts, 2);
  scheduler.runFrame();

  scheduler.fireViewport('scroll');
  assert.equal(layouts, 2, 'a viewport scroll with no size change does not re-layout');
  assert.equal(system.asleep, true);

  system.dispose();
});

/* ----------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\nreactivity paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} reactivity / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} reactivity checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
