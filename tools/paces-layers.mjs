#!/usr/bin/env node
/**
 * `npm run paces` — the pixel, sprite and tile layers, and how they composite.
 *
 * The layer types and the loop live in `tools/paces.mjs`; this module covers the
 * layers that own a buffer or a texture: pixel drawing and blending, sprites and
 * their transforms and tints, the tile grid, and the order the layers are drawn
 * in. Every check is reported by name and the process exits non-zero when any
 * check fails.
 */

import assert from 'node:assert/strict';

import {
  color,
  displayMode,
  PixelDisplay,
  rgba,
  SolidColorDisplay,
  Sprite,
  SpriteDisplay,
  TileDisplay,
  toCss,
} from '../src/display/index.js';
import {
  ATLAS,
  check,
  draws,
  group,
  makeCanvas,
  makeContext,
  makeManager,
  pageOf,
  pixelAt,
  report,
  spriteAt,
  textAt,
  tileAt,
} from './paces-fixtures.mjs';

/* ------------------------------------------------------------------ pixel */

group('pixel');

/**
 * The color at a cell, for checks that write and then read inside the buffer.
 * `PixelDisplay#pixel` returns null outside it, which the null-check below
 * exercises on purpose.
 *
 * @param {PixelDisplay} layer
 * @param {number} x
 * @param {number} y
 * @returns {import('../src/display/color.js').Color}
 */
function shadeAt(layer, x, y) {
  return /** @type {import('../src/display/color.js').Color} */ (layer.pixel(x, y));
}

/**
 * The arguments of one recorded `drawImage` call.
 *
 * @param {import('./paces-fixtures.mjs').StubContext} context the recording context
 * @param {number} index which call, in order
 * @returns {[unknown, ...number[]]} that call's arguments
 * @throws {Error} when the context recorded fewer calls than that
 */
function drawArgs(context, index) {
  const args = context.draws[index];
  if (!args) throw new Error(`no drawImage call ${index}`);
  return args;
}

/**
 * The image a recording context uploaded with its first `putImageData`.
 *
 * @param {import('./paces-fixtures.mjs').StubContext} context the recording context
 * @returns {ImageData} the uploaded image
 * @throws {Error} when nothing was uploaded
 */
function firstUpload(context) {
  const [put] = context.puts;
  if (!put) throw new Error('nothing was uploaded');
  return put[0];
}

/**
 * The image a recorded `drawImage` carries, as the canvas stub these checks
 * draw through: a layer hands `drawImage` a canvas it made, or a tint of one.
 *
 * @param {unknown[]} draw one entry from the recording context's `draws`
 * @returns {ReturnType<typeof makeCanvas>} the image that was drawn
 */
function drawnCanvas(draw) {
  return /** @type {ReturnType<typeof makeCanvas>} */ (draw[0]);
}

await check('the buffer follows the page and pixels round-trip', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(32, 20));
  assert.equal(pixel.width, 32);
  assert.equal(pixel.height, 20);
  assert.equal(shadeAt(pixel, 0, 0).a, 0, 'a fresh buffer is transparent');

  pixel.setPixel(3, 4, color.red);
  assert.deepEqual({ ...shadeAt(pixel, 3, 4) }, { ...color.red });

  assert.equal(shadeAt(pixel, 32, 0), null, 'reads outside the buffer are null');
  pixel.setPixel(-1, 0, color.red);
  assert.equal(shadeAt(pixel, -1, 0), null, 'writes outside the buffer are ignored');
  // @ts-expect-error deliberately passing a color name, to check the guard
  assert.throws(() => pixel.setPixel(0, 0, 'red'), TypeError);
});

await check('sprite selective LRU keeps hot images and tints within unchanged surface/pixel budgets', () => {
  let created=0;
  const plane=new SpriteDisplay({createCanvas:()=>{created++;return makeCanvas();}});
  const image={width:64,height:96,data:new Uint8ClampedArray(64*96*4).fill(255)};
  const hot=new Sprite({image,x:100,y:100}),tinted=new Sprite({image,x:200,y:100});
  plane.add(hot);plane.layout(pageOf(640,480));plane.render(makeContext(),pageOf(640,480));
  const original=plane._assets.get(image)?.canvas;assert.ok(original);
  plane.add(tinted);
  for(let i=0;i<90;i++){
    tinted.tint=rgba(i%40,1,2,255);
    plane.render(makeContext(),pageOf(640,480));
    assert.equal(plane._assets.get(image)?.canvas,original,'hot base survives tint evictions');
    assert.ok(plane._assetCount<=32);assert.ok(plane._assetPixels<=4194304);
    assert.equal(plane._surfaceLRU.size,plane._assetCount);
  }
  assert.equal(created,91,'one base plus cold tints; no full-cache flush');
  plane.clear();assert.equal(original.width,0);assert.equal(plane._surfaceLRU.size,0);
  const failed=new SpriteDisplay({createCanvas:()=>{throw new Error('conversion failed');}});
  assert.throws(()=>failed._drawableSurface(image),/conversion failed/u);
  assert.equal(failed._assets.size,0);assert.equal(failed._assetCount,0);
});

await check('tile spatial culling preserves insertion/cover order and reuses coordinates for value patches', () => {
  const image=Object.assign(makeCanvas(),{width:384,height:64});
  const plane=new TileDisplay({image,tileSize:64,cellSize:64});
  plane.layout(pageOf(640,480));plane.setOrigin(-320.25,-255.25);
  /** @type {Array<[string,number]>} */ const entries=[];
  for(let y=0;y<32;y++)for(let x=0;x<32;x++)entries.push([`${x},${y}`,(x+y)%6]);
  plane.replaceMap(new Map(entries.reverse()),32,32);
  const context=makeContext();plane.render(context,pageOf(640,480));
  const expected=entries.map(([k])=>{
    const comma=k.indexOf(','),x=Number(k.slice(0,comma)),y=Number(k.slice(comma+1));
    return /** @type {[number,number]} */([x*64-320.25,y*64-255.25]);})
    .filter(([x,y])=>x+64>0&&y+64>0&&x<640&&y<480);
  assert.deepEqual(context.draws.map(draw=>[draw[5],draw[6]]),expected);
  assert.ok(plane.visited<=100);assert.equal(plane.culled,1024-plane.visited);
  const coordinates=plane._indexedAll;
  plane.patchMap([{x:6,y:5,index:3}]);plane.render(makeContext(),pageOf(640,480));
  assert.equal(plane._indexedAll,coordinates,'water index changes do not rebuild geometry');
  plane.patchMap([{x:6,y:5,index:-1}]);plane.render(makeContext(),pageOf(640,480));
  assert.notEqual(plane._indexedAll,coordinates);
  plane.overlap=true;
  const cover=makeContext();plane.render(cover,pageOf(640,480));
  const positions=cover.draws.map(draw=>/** @type {[number,number]} */([Number(draw[5]),Number(draw[6])]));
  assert.deepEqual(positions,[...positions].sort((a,b)=>a[1]-b[1]||a[0]-b[0]));
  plane.clear();assert.equal(plane._mapWidth,0);assert.equal(plane._mapHeight,0);
});

await check('sprite selective LRU retains a hot image while old cold-image entries are discarded', () => {
  let created=0;
  const plane=new SpriteDisplay({createCanvas:()=>{created++;return makeCanvas();}});
  const images=Array.from({length:41},()=>({width:64,height:96,data:new Uint8ClampedArray(64*96*4)}));
  const first=images[0];assert.ok(first);
  const hot=new Sprite({image:first,x:100,y:100}),cold=new Sprite({image:first,x:200,y:100});
  plane.add(hot);plane.layout(pageOf(640,480));plane.render(makeContext(),pageOf(640,480));
  const surface=plane._assets.get(first)?.canvas;assert.ok(surface);plane.add(cold);
  for(let frame=0;frame<90;frame++){
    const image=images[1+frame%40];assert.ok(image);cold.image=image;
    plane.render(makeContext(),pageOf(640,480));
    assert.equal(plane._assets.get(first)?.canvas,surface);
    assert.ok(plane._assets.size<=32);assert.ok(plane._assetCount<=32);
    assert.equal(plane._surfaceLRU.size,plane._assetCount);
  }
  assert.equal(created,91);plane.clear();assert.equal(surface.width,0);
  assert.equal(plane._assets.size,0);assert.equal(plane._surfaceLRU.size,0);
});

await check('alpha blending is source-over', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(4, 4));
  pixel.clear(color.black);

  pixel.setPixel(0, 0, rgba(255, 0, 0, 128));
  const blended = shadeAt(pixel, 0, 0);
  assert.ok(Math.abs(blended.r - 128) <= 1, `red channel ${blended.r} is about half`);
  assert.equal(blended.g, 0);
  assert.equal(blended.b, 0);
  assert.equal(blended.a, 255, 'opaque destination stays opaque');

  pixel.setPixel(1, 0, color.clear);
  assert.deepEqual({ ...shadeAt(pixel, 1, 0) }, { ...color.black }, 'alpha 0 leaves the pixel alone');
});

await check('drawLine covers both ends, including diagonals', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(10, 10));
  pixel.clear(color.clear);

  pixel.drawLine(0, 0, 9, 0, color.white);
  let lit = 0;
  for (let x = 0; x < 10; x += 1) if (shadeAt(pixel, x, 0).a === 255) lit += 1;
  assert.equal(lit, 10);

  pixel.clear(color.clear);
  pixel.drawLine(9, 9, 0, 0, color.white);
  for (let i = 0; i < 10; i += 1) assert.equal(shadeAt(pixel, i, i).a, 255);
});

await check('drawRect is an outline, fillRect fills', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(10, 10));
  pixel.clear(color.clear);

  pixel.drawRect(2, 2, 7, 7, color.white);
  assert.equal(shadeAt(pixel, 2, 2).a, 255, 'corner');
  assert.equal(shadeAt(pixel, 7, 7).a, 255, 'opposite corner (reversed corners allowed)');
  assert.equal(shadeAt(pixel, 5, 2).a, 255, 'top edge');
  assert.equal(shadeAt(pixel, 5, 5).a, 0, 'outline leaves the middle empty');

  pixel.fillRect(7, 7, 2, 2, color.white);
  assert.equal(shadeAt(pixel, 5, 5).a, 255);
  assert.equal(shadeAt(pixel, 1, 1).a, 0, 'and nothing outside the rectangle');
});

await check('drawPoly outlines and fillPoly fills', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(10, 10));
  const triangle = /** @type {Array<[number, number]>} */ ([[1, 1], [8, 1], [1, 8]]);

  pixel.clear(color.clear);
  pixel.drawPoly(triangle, color.white);
  assert.equal(shadeAt(pixel, 1, 1).a, 255);
  assert.equal(shadeAt(pixel, 8, 1).a, 255);
  assert.equal(shadeAt(pixel, 4, 4).a, 0, 'outline only');

  pixel.clear(color.clear);
  pixel.fillPoly(triangle, color.white);
  assert.equal(shadeAt(pixel, 2, 2).a, 255, 'inside the triangle');
  assert.equal(shadeAt(pixel, 7, 7).a, 0, 'outside the triangle');
});

await check('ellipses stay inside their bounding box', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(20, 20));

  pixel.clear(color.clear);
  pixel.fillEllipse(2, 2, 17, 17, color.white);
  assert.equal(shadeAt(pixel, 9, 9).a, 255, 'centre is filled');
  assert.equal(shadeAt(pixel, 2, 2).a, 0, 'corners stay empty');
  assert.equal(shadeAt(pixel, 10, 2).a, 255, 'top of the ellipse');

  pixel.clear(color.clear);
  pixel.drawEllipse(2, 2, 17, 17, color.white);
  assert.equal(shadeAt(pixel, 9, 2).a, 255, 'outline touches the top');
  assert.equal(shadeAt(pixel, 9, 9).a, 0, 'centre stays empty');
});

await check('drawImage samples nearest-neighbour and scales', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(8, 8));
  pixel.clear(color.clear);

  const source = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 255,
    ]),
  };

  pixel.drawImage(source, 0, 0, 4, 4);
  assert.deepEqual({ ...shadeAt(pixel, 0, 0) }, { ...rgba(255, 0, 0) });
  assert.deepEqual({ ...shadeAt(pixel, 1, 0) }, { ...rgba(255, 0, 0) }, 'scaled up, not filtered');
  assert.deepEqual({ ...shadeAt(pixel, 2, 0) }, { ...rgba(0, 255, 0) });
  assert.deepEqual({ ...shadeAt(pixel, 3, 3) }, { ...color.white });
});

await check('scrollX and scrollY move the image and clear the gap', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(5, 5));
  pixel.clear(color.clear);
  pixel.setPixel(1, 2, color.white);

  pixel.scrollX(1);
  assert.equal(shadeAt(pixel, 2, 2).a, 255, 'moved right');
  assert.equal(shadeAt(pixel, 1, 2).a, 0, 'old pixel cleared');

  pixel.scrollY(2);
  assert.equal(shadeAt(pixel, 2, 4).a, 255, 'moved down');
  assert.equal(shadeAt(pixel, 2, 2).a, 0, 'old row cleared');

  pixel.scrollY(-2);
  assert.equal(shadeAt(pixel, 2, 2).a, 255, 'and back up');
});

await check('clear fills, resizes, and layout follows the page', () => {
  const pixel = new PixelDisplay();
  pixel.layout(pageOf(8, 6));

  pixel.clear(color.blue);
  assert.deepEqual({ ...shadeAt(pixel, 0, 0) }, { ...color.blue });

  pixel.setPixel(1, 1, color.red);
  pixel.layout(pageOf(12, 9));
  assert.equal(pixel.width, 12);
  assert.equal(pixel.height, 9);
  assert.deepEqual({ ...shadeAt(pixel, 1, 1) }, { ...color.red }, 'resizing keeps the overlap');

  pixel.clear(4, 3);
  assert.equal(pixel.width, 4);
  assert.equal(pixel.height, 3);

  assert.equal(shadeAt(pixel, 5, 5), null);
});

await check('render presents through a buffer-sized surface and scales to the page', () => {
  const surface = makeCanvas();
  const pixel = new PixelDisplay({ createCanvas: () => surface });
  pixel.layout(pageOf(16, 12));
  pixel.clear(color.blue);

  const context = makeContext();
  pixel.render(context, pageOf(32, 24));

  assert.equal(surface.width, 16, 'the offscreen surface is buffer-sized');
  assert.equal(surface.context.puts.length, 1, 'the buffer is uploaded once');
  assert.equal(firstUpload(surface.context).width, 16);
  assert.deepEqual(
    Array.from(firstUpload(surface.context).data.slice(0, 4)),
    [0, 0, 170, 255],
    'the buffer pixels reach the uploaded image',
  );
  assert.deepEqual(context.draws.at(-1), [surface, 0, 0, 16, 12, 0, 0, 32, 24]);
  assert.equal(context.imageSmoothingEnabled, false);
});

await check('the pixel layer installs through the manager as gfx', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 48));
  manager.reset({ 3: displayMode.pixel });

  assert.equal(manager.gfx, manager.display(3));
  assert.equal(pixelAt(manager, 3).width, 64);
  assert.equal(pixelAt(manager, 3).height, 48);

  manager.display(3).mode = displayMode.off;
  assert.equal(manager.gfx, null);
});

/* ----------------------------------------------------------------- sprite */

group('sprite');

/**
 * Stands in for a sprite's source image: a 2x1 image data object holding one
 * opaque and one half-transparent pixel, so tint and alpha are both visible.
 *
 * @returns {import('./paces-fixtures.mjs').StubImageData} the 2x1 image data
 */
function spriteImage() {
  return {
    width: 2,
    height: 1,
    data: new Uint8ClampedArray([200, 100, 50, 255, 200, 100, 50, 128]),
  };
}

/**
 * Stands in for an app's sprite layer, with a canvas factory that records
 * instead of rasterising.
 *
 * @param {object} [options] extra `SpriteDisplay` options, such as `sortByY`
 * @returns {import('../src/display/sprite.js').SpriteDisplay} the layer, off-screen until installed
 */
function spriteDisplay(options = {}) {
  return new SpriteDisplay({ createCanvas: () => makeCanvas(), ...options });
}

await check('a sprite holds validated properties and wakes its layer', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 80));
  const sprite = display.add(new Sprite({ image: spriteImage(), x: 10, y: 20 }));

  assert.equal(display.sprites.length, 1);
  assert.equal(display.sprites[0], sprite);
  assert.equal(sprite.width, 2);
  assert.equal(sprite.height, 1, 'world size comes from the image and scale');

  display.clearDirty();
  sprite.x = 30;
  assert.equal(display.dirty, true, 'moving a sprite wakes the layer');

  display.clearDirty();
  sprite.tint = color.red;
  assert.equal(display.dirty, true, 'retinting wakes the layer');

  display.clearDirty();
  sprite.visible = false;
  assert.equal(display.dirty, true, 'hiding wakes the layer');

  display.clearDirty();
  display.sortByY = true;
  assert.equal(display.dirty, true, 'changing the draw order wakes the layer');

  assert.throws(() => {
    sprite.scale = 0;
  }, RangeError);
  assert.throws(() => {
    sprite.rotation = NaN;
  }, RangeError);
  assert.throws(() => {
    // @ts-expect-error deliberately passing a color name, to check the guard
    sprite.tint = 'red';
  }, TypeError);
  assert.throws(() => {
    // @ts-expect-error deliberately passing a non-image, to check the guard
    sprite.image = 'nope';
  }, TypeError);
  // @ts-expect-error deliberately passing something that is not a sprite, to check the guard
  assert.throws(() => display.add({}), TypeError);

  display.clearDirty();
  assert.equal(display.remove(sprite), true);
  assert.equal(display.sprites.length, 0);
  assert.equal(display.dirty, true, 'removing a sprite wakes the layer');
  assert.equal(display.remove(sprite), false);
});

await check('sprites draw through a transformed, centre-anchored path', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 80));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 40, scale: 2, rotation: 90 }));

  const context = makeContext();
  display.render(context, pageOf(100, 80));

  assert.equal(display.drawn, 1);
  assert.equal(display.culled, 0);
  assert.equal(context.imageSmoothingEnabled, false);
  assert.deepEqual(context.calls, [
    ['save'],
    ['save'],
    ['translate', 50, 40],
    ['rotate', Math.PI / 2],
    ['scale', 2, 2],
    ['drawImage'],
    ['restore'],
    ['restore'],
  ]);

  const firstDraw = drawArgs(context, 0);
  const source = drawnCanvas(firstDraw);
  const [, sx, sy, sw, sh] = firstDraw;
  assert.equal(source.width, 2, 'the image data was uploaded to a canvas');
  assert.deepEqual([sx, sy, sw, sh], [-1, -0.5, 2, 1], 'the image is centred on the sprite');

  display.clear();
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 40 }));

  const upright = makeContext();
  display.render(upright, pageOf(100, 80));
  assert.equal(
    upright.calls.some(([name]) => name === 'rotate'),
    false,
    'an unrotated sprite skips the rotate call',
  );
});

await check('sprites outside the page are culled, not drawn', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 100));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50 }));
  display.add(new Sprite({ image: spriteImage(), x: 400, y: 50 }));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: -400 }));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50, visible: false }));

  const context = makeContext();
  display.render(context, pageOf(100, 100));
  assert.equal(display.drawn, 1);
  assert.equal(display.culled, 2, 'the two off-page sprites are skipped');
  assert.equal(context.draws.length, 1, 'a hidden sprite is not drawn at all');

  display.clear();
  display.add(new Sprite({ image: spriteImage(), x: -2, y: 50, scale: 10 }));
  const overlapping = makeContext();
  display.render(overlapping, pageOf(100, 100));
  assert.equal(display.drawn, 1, 'a sprite reaching into the page is kept');
  assert.equal(display.culled, 0);
});

await check('overlap uses a rotation-aware bounding box', () => {
  const image = { width: 4, height: 2, data: new Uint8ClampedArray(4 * 2 * 4) };
  const a = new Sprite({ image, x: 10, y: 10 });
  const b = new Sprite({ image, x: 13, y: 10 });
  assert.equal(a.overlap(b), true);
  assert.equal(a.overlap(b), b.overlap(a), 'overlap is symmetric');

  b.x = 16;
  assert.equal(a.overlap(b), false, 'separated boxes do not overlap');

  const turned = new Sprite({ image, x: 14, y: 10, rotation: 90 });
  assert.equal(a.overlap(turned), true, 'a rotated sprite has a larger box');
  assert.equal(a.overlap(null), false);
});

await check('sortByY draws upper sprites first', () => {
  const display = spriteDisplay({ sortByY: true });
  display.layout(pageOf(100, 100));
  display.add(new Sprite({ image: spriteImage(), x: 10, y: 70 }));
  display.add(new Sprite({ image: spriteImage(), x: 10, y: 10 }));

  /**
   * The y of every translate call, in draw order.
   *
   * @param {ReturnType<typeof makeContext>} context the recording context
   * @returns {unknown[]} one y per sprite drawn
   */
  const ys = (context) =>
    context.calls.filter(([name]) => name === 'translate').map(([, , y]) => y);

  const sorted = makeContext();
  display.render(sorted, pageOf(100, 100));
  assert.deepEqual(ys(sorted), [10, 70]);

  display.sortByY = false;
  const unsorted = makeContext();
  display.render(unsorted, pageOf(100, 100));
  assert.deepEqual(ys(unsorted), [70, 10], 'without sorting, array order wins');
});

await check('tint multiplies pixels and is cached per color', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 100));
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50, tint: rgba(255, 128, 0) }));

  const context = makeContext();
  display.render(context, pageOf(100, 100));

  const source = drawnCanvas(drawArgs(context, 0));
  const upload = firstUpload(source.context);
  assert.deepEqual(Array.from(upload.data.slice(0, 4)), [200, 50, 0, 255]);
  assert.deepEqual(
    Array.from(upload.data.slice(4, 8)),
    [200, 50, 0, 128],
    'the sprite keeps its own alpha',
  );

  display.render(makeContext(), pageOf(100, 100));
  assert.equal(source.context.puts.length, 1, 'the tinted canvas is cached');

  display.clear();
  display.add(new Sprite({ image: spriteImage(), x: 50, y: 50, tint: rgba(255, 255, 255, 128) }));
  const translucent = makeContext();
  display.render(translucent, pageOf(100, 100));
  assert.equal(
    firstUpload(drawnCanvas(drawArgs(translucent, 0)).context).data[3],
    128,
    'the tint alpha scales the sprite alpha',
  );
});

await check('clear detaches a sprite so it stops waking the layer', () => {
  const display = spriteDisplay();
  display.layout(pageOf(100, 100));
  const sprite = display.add(new Sprite({ image: spriteImage(), x: 10, y: 10 }));

  display.clear();
  assert.equal(display.sprites.length, 0);
  assert.equal(display.dirty, true);

  display.clearDirty();
  sprite.x = 90;
  assert.equal(display.dirty, false, 'a removed sprite no longer wakes the layer');

  const context = makeContext();
  display.render(context, pageOf(100, 100));
  assert.equal(display.drawn, 0);
  assert.equal(context.calls.length, 0, 'an empty layer leaves the context untouched');
});

await check('a sprite layer composites over a text layer', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 2: displayMode.sprite, 3: displayMode.text });
  textAt(manager, 3).print('A');

  const display = spriteAt(manager, 2);
  display.add(new Sprite({ image: spriteImage(), x: 32, y: 18 }));

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.equal(display.drawn, 1);
  assert.equal(context.draws.length, 2);
  assert.equal(drawArgs(context, 0)[0], ATLAS.image, 'the text layer draws first');
  assert.equal(drawnCanvas(drawArgs(context, 1)).width, 2, 'then the sprite');
  assert.deepEqual(context.calls.slice(-7), [
    ['save'],
    ['save'],
    ['translate', 32, 18],
    ['scale', 1, 1],
    ['drawImage'],
    ['restore'],
    ['restore'],
  ]);
});

/* ------------------------------------------------------------------- tile */

group('tile');

/**
 * Stands in for a tileset image: an 8x4 sheet of two 4x4 tiles, as image data.
 *
 * @returns {import('./paces-fixtures.mjs').StubImageData} the 8x4 tile sheet
 */
function tileSet() {
  return { width: 8, height: 4, data: new Uint8ClampedArray(8 * 4 * 4) };
}

/**
 * Stands in for an app's tile layer, with a canvas factory that records instead
 * of rasterising.
 *
 * @param {object} [options] `TileDisplay` options: `image`, `tileSize`, `cellSize`, offsets
 * @returns {import('../src/display/tile.js').TileDisplay} the layer, off-screen until installed
 */
function tileDisplay(options = {}) {
  return new TileDisplay({ createCanvas: () => makeCanvas(), ...options });
}

await check('the tile grid follows the page, and cells round-trip', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(50, 30));

  assert.equal(display.cellWidth, 8);
  assert.equal(display.cellHeight, 8);
  assert.equal(display.cols, 6, '50 / 8, floored');
  assert.equal(display.rows, 3, '30 / 8, floored');
  assert.equal(display.tilesX, 2);
  assert.equal(display.tilesY, 1);
  assert.equal(display.cell(0, 0), null, 'cells start empty');

  display.setCell(1, 1, 1);
  assert.equal(display.cell(1, 1), 1);

  display.setCellTileIndex(0, 0, 1);
  assert.equal(display.cell(0, 0), 1, 'setCellTileIndex is an alias');

  assert.throws(() => display.setCell(6, 0, 0), RangeError);
  assert.throws(() => display.setCell(0, 3, 0), RangeError);
  assert.throws(() => display.setCell(-1, 0, 0), RangeError);
  assert.throws(() => display.setCell(0, 0, -1), RangeError);
  assert.throws(() => display.setCell(0.5, 0, 0), RangeError);

  const square = tileDisplay({ tileSize: 12 });
  assert.equal(square.cellWidth, 12, 'cells default to the tile size');
  assert.equal(square.cellHeight, 12);
});

await check('render draws visible tiles and culls cells past the page', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(64, 64));
  display.setCell(0, 0, 0);
  display.setCell(1, 0, 1);
  display.setCell(7, 7, 0);

  display.layout(pageOf(16, 16));
  assert.equal(display.cols, 2);
  assert.equal(display.rows, 2);

  const context = makeContext();
  display.render(context, pageOf(16, 16));

  assert.equal(display.drawn, 2, 'the two cells on the page are drawn');
  assert.equal(display.culled, 1, 'the cell past the right/bottom edge is skipped');
  assert.deepEqual(
    context.calls,
    [['save'], ['drawImage'], ['drawImage'], ['restore']],
    'one drawImage per visible cell',
  );
  assert.equal(context.imageSmoothingEnabled, false);

  const source = drawnCanvas(drawArgs(context, 0));
  assert.equal(source.width, 8, 'the image data became a canvas');
  assert.deepEqual(context.draws[0], [source, 0, 0, 4, 4, 0, 0, 8, 8]);
  assert.deepEqual(
    context.draws[1],
    [source, 4, 0, 4, 4, 8, 0, 8, 8],
    'tile 1 comes from the second tile slot and scales to the cell size',
  );
});

await check('scrollX and scrollY move cells and clear the gap', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(64, 64));
  display.setCell(0, 0, 1);

  display.scrollX(1);
  assert.equal(display.cell(0, 0), null, 'the old column is cleared');
  assert.equal(display.cell(1, 0), 1, 'the cell moved right');

  display.scrollX(-1);
  assert.equal(display.cell(0, 0), 1, 'and back');

  display.scrollY(2);
  assert.equal(display.cell(0, 0), null);
  assert.equal(display.cell(0, 2), 1, 'the cell moved down');

  display.scrollY(-2);
  assert.equal(display.cell(0, 0), 1);
});

await check('odd rows and columns are offset by fractions of a cell', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 10 });
  display.layout(pageOf(100, 100));
  display.oddRowOffset = 0.5;
  display.oddColOffset = 0.25;

  display.setCell(0, 0, 0);
  display.setCell(1, 0, 1);
  display.setCell(0, 1, 0);

  const context = makeContext();
  display.render(context, pageOf(100, 100));

  const positions = context.draws.map(([, , , , , dx, dy]) => [dx, dy]);
  assert.deepEqual(positions, [[0, 0], [10, 2.5], [5, 10]]);
});

await check('setCell, scrolling and clear wake the layer', () => {
  const display = tileDisplay({ image: tileSet(), tileSize: 4, cellSize: 8 });
  display.layout(pageOf(64, 64));

  display.clearDirty();
  display.setCell(0, 0, 0);
  assert.equal(display.dirty, true, 'setting a cell wakes the layer');

  display.clearDirty();
  display.scrollX(1);
  assert.equal(display.dirty, true, 'scrolling wakes the layer');

  display.clearDirty();
  display.clear();
  assert.equal(display.dirty, true, 'clearing wakes the layer');
  assert.equal(display.cell(1, 0), null);
});

await check('a tile layer composites under a text layer', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 48));
  manager.reset({ 4: displayMode.text, 5: displayMode.tile });
  textAt(manager, 4).print('A');

  const tile = tileAt(manager, 5);
  tile.image = tileSet();
  tile.tileSize = 8;
  tile.setCell(0, 0, 0);

  const context = makeContext();
  manager.render(context, pageOf(64, 48));

  assert.equal(context.draws.length, 2);
  assert.equal(drawnCanvas(drawArgs(context, 0)).width, 8, 'layer 5 draws first');
  assert.equal(drawArgs(context, 1)[0], ATLAS.image, 'then the text glyph');
  assert.equal(tile.drawn, 1);
});

/* ------------------------------------------------------------ compositing */

group('compositing');

await check('layers composite back to front', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });
  /** @type {SolidColorDisplay} */ (manager.display(7)).color = color.blue;
  textAt(manager, 3).print('A');

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.deepEqual(context.fills[0], [toCss(color.blue), 0, 0, 64, 36], 'layer 7 is drawn first');
  assert.equal(context.draws.length, 1, 'then the text layer');
});

await check('a translucent pixel layer draws over the text layer', () => {
  const manager = makeManager();
  manager.layout(pageOf(64, 36));
  manager.reset({ 3: displayMode.pixel, 4: displayMode.text });
  textAt(manager, 4).print('A');

  const pixel = pixelAt(manager, 3);
  pixel.clear(color.clear);
  pixel.fillRect(0, 0, 63, 35, rgba(255, 255, 255, 128));

  const context = makeContext();
  manager.render(context, pageOf(64, 36));

  assert.equal(context.draws.length, 2, 'the glyph and then the pixel layer');
  const [firstDraw] = draws(context);
  assert.ok(firstDraw, 'the text layer is the first draw');
  assert.equal(firstDraw.image, ATLAS.image, 'the text layer is the first draw');
  assert.deepEqual(drawArgs(context, 1).slice(-4), [0, 0, 64, 36], 'the pixel layer covers the page');
  assert.equal(shadeAt(pixel, 0, 0).a, 128, 'the overlay keeps its alpha for compositing');
});

/* ---------------------------------------------------------------- frames */

group('frames');

await check('60 frames with populated layers', () => {
  const manager = makeManager();
  manager.layout(pageOf(640, 288));
  manager.reset({ 3: displayMode.text, 7: displayMode.solidColor });

  const text = textAt(manager, 3);
  for (let row = 0; row < text.rows; row += 1) text.print('x'.repeat(text.cols));

  const context = makeContext();
  const page = pageOf(640, 288);
  const times = [];
  for (let frame = 0; frame < 60; frame += 1) {
    const start = performance.now();
    manager.render(context, page);
    times.push(performance.now() - start);
  }

  const average = times.reduce((sum, time) => sum + time, 0) / times.length;
  const worst = Math.max(...times);
  console.log(`\n  frame timing: ${average.toFixed(2)} ms average, ${worst.toFixed(2)} ms worst (stub canvas)`);
  assert.ok(average < 50, `average frame time ${average.toFixed(2)} ms stays under 50 ms`);
});

report();
