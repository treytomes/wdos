/**
 * The console the machine boots into on the page: a text layer, the kernel's
 * screen device, and the tick that drives it.
 *
 * `public/app.js` loads the compiled REPL and hands it here. The console boots
 * it once and exposes one tick the page's frame loop calls; the kernel paints its
 * characters and attributes planes and presents them when its own deadline has
 * passed, so its pace comes from `timeMs`. The compiled Lisp console also
 * exposes frame waiting through that same page tick. Checks drive the console
 * explicitly with a fake clock.
 */

import { bitmapMaximum } from './bitmap.js';
import { TextScreen } from '../core/screen.js';
import { createMachine } from './index.js';

/**
 * The booted machine and the tick that advances it.
 *
 * @typedef {object} Console
 * @property {import('./index.js').Machine} machine the booted machine
 * @property {TextScreen} screen the presenter the kernel paints through
 * @property {() => void} tick advance the machine one unit; the kernel presents when due
 */

/**
 * Boot a painting kernel into a console.
 *
 * @param {object} options what the console presents
 * @param {number} [options.maxBitmapEntries] immutable per-Host maximum, default 256
 * @param {import('../display/text.js').TextDisplay} options.text the text layer to present into
 * @param {import('./memory.js').Memory} [options.memory] the kernel's memory; a fresh image by default
 * @param {import('./index.js').KernelImage} [options.kernel] the kernel to boot; the JS stage-1 kernel by default
 * @param {Pick<import('../display/page.js').PageLike, 'width' | 'height'> | null} [options.page] live CSS-pixel page surface
 * @param {() => number} [options.now] clock in milliseconds, for `timeMs`
 * @param {import('../fs/vfs.js').Vfs | null} [options.vfs] the filesystem the machine's file handles belong to
 * @returns {Console} the booted machine, its screen and its tick
 */
export function createConsole(options) {
  const maxBitmapEntries = bitmapMaximum(options);
  const { text, memory, kernel, page, now, vfs } = options;
  const screen = new TextScreen({ text });
  const machine = createMachine({ maxBitmapEntries, terminal: text, screen, page, memory, kernel, now, vfs });
  machine.boot();

  return {
    machine,
    screen,
    tick() {
      if (machine.status === 'running') machine.tick();
    },
  };
}
