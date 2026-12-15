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
 * @param {import('../display/text.js').TextDisplay} options.text the text layer to present into
 * @param {import('./memory.js').Memory} [options.memory] the kernel's memory; a fresh image by default
 * @param {import('./index.js').KernelImage} [options.kernel] the kernel to boot; the JS stage-1 kernel by default
 * @param {Pick<import('../display/page.js').PageLike, 'width' | 'height'> | null} [options.page] live CSS-pixel page surface
 * @param {() => number} [options.now] clock in milliseconds, for `timeMs`
 * @param {import('../fs/vfs.js').Vfs | null} [options.vfs] the filesystem the machine's file handles belong to
 * @returns {Console} the booted machine, its screen and its tick
 */
export function createConsole({ text, memory, kernel, page, now, vfs }) {
  const screen = new TextScreen({ text });
  const machine = createMachine({ terminal: text, screen, page, memory, kernel, now, vfs });
  machine.boot();

  return {
    machine,
    screen,
    tick() {
      if (machine.status === 'running') machine.tick();
    },
  };
}

/**
 * Whether a keydown is the console's interrupt, Ctrl+C, and nothing else.
 * The console leaves every ctrl chord alone, so the page decides what this
 * one does.
 *
 * @param {{ ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean, key?: string }} event a keydown
 * @returns {boolean} whether it is Ctrl+C
 */
export function isInterruptKey(event) {
  return event.ctrlKey === true && !event.metaKey && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 'c';
}
