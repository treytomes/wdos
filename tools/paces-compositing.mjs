/**
 * Compositing paces: the checks that need a context with real state semantics.
 *
 * `tools/paces.mjs` covers the layer types with a simple context stub. This
 * module covers what happens between the layers — draw order, per-layer alpha,
 * context isolation, the DPR cap and the frame-budget warning — with a stub
 * that saves and restores the state a canvas actually keeps, so leaked state is
 * observable instead of silently ignored.
 *
 * Run by `npm run paces`, after the layer checks.
 */

import assert from 'node:assert/strict';

import {
  color,
  createDisplaySystem,
  createPage,
  displayMode,
  DisplayManager,
  SolidColorDisplay,
  TextDisplay,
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

/** A context stub that keeps the state a real 2D context saves and restores. */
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
    fillAlphas: [],
    drawAlphas: [],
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
    translate() {},
    rotate() {},
    scale() {},
    fillRect(...args) {
      context.fills.push([context.fillStyle, ...args]);
      context.fillAlphas.push(state.globalAlpha);
    },
    drawImage(...args) {
      context.draws.push(args);
      context.drawAlphas.push(state.globalAlpha);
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

function makeWindow({ width = 800, height = 600, dpr = 1 } = {}) {
  return {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: dpr,
    visualViewport: null,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (callback) => setTimeout(callback, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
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
  manager.registerType(displayMode.text, (options) => new TextDisplay({ ...options, atlas: ATLAS }));
  return manager;
}

/* -------------------------------------------------------------- draw order */

await check('strict back-to-front order puts layer 0 last', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({
    0: displayMode.text,
    2: displayMode.text,
    5: displayMode.text,
    7: displayMode.solidColor,
  });

  const order = [];
  for (let index = 0; index < manager.layerCount; index += 1) {
    const display = manager.display(index);
    if (display.mode === displayMode.off) continue;
    const original = display.render.bind(display);
    display.render = (ctx, page) => {
      order.push(index);
      original(ctx, page);
    };
  }

  manager.render(makeContext(), pageOf(64, 36));
  assert.deepEqual(order, [7, 5, 2, 0]);
});

/* ------------------------------------------------------------- layer alpha */

await check('global alpha fades a layer without touching its contents', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });

  const text = manager.display(3);
  const solid = manager.display(7);
  text.print('A');
  solid.color = color.blue;

  solid.alpha = 0.5;
  const context = makeContext();
  manager.render(context, pageOf(64, 36));
  assert.deepEqual(context.fillAlphas, [0.5], 'the background fades as one layer');
  assert.deepEqual(context.drawAlphas, [1], 'the layer above is untouched');

  text.alpha = 0.25;
  const faded = makeContext();
  manager.render(faded, pageOf(64, 36));
  assert.deepEqual(faded.drawAlphas, [0.25], 'the glyphs fade too');
  assert.equal(faded.draws[0][0], ATLAS.image, 'the glyphs come from the same atlas');
  assert.equal(text.cell(0, 0), 'A', 'the layer still holds its text');
});

await check('a fully transparent layer is not composited at all', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text });
  manager.display(3).print('A');
  manager.display(3).alpha = 0;

  const context = makeContext();
  manager.render(context, pageOf(64, 36));
  assert.equal(context.transforms.length, 0, 'no transform work for an invisible layer');
  assert.equal(context.draws.length, 0);
});

await check('alpha is validated, wakes the layer and survives a layout', () => {
  const display = new TextDisplay({ atlas: ATLAS });
  assert.equal(display.alpha, 1, 'layers start opaque');
  display.layout(pageOf(64, 36));
  display.clearDirty();

  display.alpha = 0.5;
  assert.equal(display.dirty, true, 'changing alpha wakes the layer');
  display.clearDirty();
  display.alpha = 0.5;
  assert.equal(display.dirty, false, 'the same value is not a change');

  assert.throws(() => {
    display.alpha = 1.5;
  }, RangeError);
  assert.throws(() => {
    display.alpha = -0.1;
  }, RangeError);
  assert.throws(() => {
    display.alpha = '0.5';
  }, TypeError);
  assert.throws(() => {
    display.alpha = NaN;
  }, TypeError);

  display.layout(pageOf(80, 48));
  assert.equal(display.alpha, 0.5, 'a resize keeps the fade');
});

await check('a leaked context state cannot reach the layer above', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  manager.display(7).color = color.blue;

  manager.display(3).render = (ctx) => {
    ctx.globalAlpha = 0.1;
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.setTransform(3, 0, 0, 3, 0, 0);
    ctx.fillRect(0, 0, 1, 1);
  };

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.deepEqual(context.fillAlphas, [1, 0.1], 'the background keeps its own alpha');
  assert.deepEqual(
    context.transforms,
    [
      [1, 0, 0, 1, 0, 0],
      [1, 0, 0, 1, 0, 0],
      [3, 0, 0, 3, 0, 0],
      [1, 0, 0, 1, 0, 0],
    ],
    'every layer starts from the page transform and the stack ends clean',
  );
  assert.equal(context.globalAlpha, 1, 'alpha is reset');
  assert.equal(context.globalCompositeOperation, 'source-over', 'compositing is reset');
  assert.equal(context.imageSmoothingEnabled, false, 'smoothing stays off');
});

/* ---------------------------------------------------------------- DPR cap */

await check('DPR is capped at 2 unless the page asks for more', () => {
  const capped = createPage({
    canvas: makeCanvas(),
    window: makeWindow({ width: 640, height: 480, dpr: 3 }),
    document: makeDocument(),
  });
  assert.equal(capped.dpr, 2, 'a 3x screen renders at 2x');
  assert.equal(capped.canvas.width, 1280);

  const uncapped = createPage({
    canvas: makeCanvas(),
    window: makeWindow({ width: 640, height: 480, dpr: 3 }),
    document: makeDocument(),
    maxDpr: 3,
  });
  assert.equal(uncapped.dpr, 3, 'an explicit cap wins');
  assert.equal(uncapped.canvas.width, 1920);

  assert.throws(
    () =>
      createPage({
        canvas: makeCanvas(),
        window: makeWindow(),
        document: makeDocument(),
        maxDpr: 0,
      }),
    RangeError,
  );
});

/* ------------------------------------------------------------ frame budget */

await check('the loop warns when a paint passes the frame budget', () => {
  let time = 0;
  const warnings = [];
  const window = makeWindow({ width: 320, height: 240 });
  window.visualViewport = null;

  const system = createDisplaySystem({
    canvas: makeCanvas(),
    window,
    document: makeDocument(),
    atlas: ATLAS,
    now: () => time,
    stack: { 3: displayMode.text },
    frameBudget: 16,
    warn: (message) => warnings.push(message),
  });

  let slow = 0;
  const original = system.manager.render.bind(system.manager);
  system.manager.render = (ctx, page) => {
    time += slow;
    original(ctx, page);
  };

  system.render();
  assert.equal(system.lastFrameMs, 0);
  assert.equal(system.overBudgetFrames, 0);
  assert.equal(warnings.length, 0, 'a fast paint says nothing');

  slow = 21;
  system.render();
  assert.equal(system.lastFrameMs, 21);
  assert.equal(system.overBudgetFrames, 1);
  assert.match(warnings[0], /frame took 21\.0 ms, budget is 16 ms/);
  assert.equal(system.frameBudget, 16);

  slow = 25;
  system.render();
  assert.equal(system.overBudgetFrames, 2, 'every slow paint is counted');
  assert.equal(warnings.length, 1, 'but warnings are throttled to one a second');

  time += 1000;
  system.render();
  assert.equal(warnings.length, 2, 'and resume once a second has passed');
});

/* ----------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ncompositing paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} compositing / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} compositing checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
