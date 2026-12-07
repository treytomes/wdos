/**
 * The stage-1 kernel: a plain ES module that boots on the host ABI.
 *
 * It owns its linear memory, stages every string as a data segment would, and
 * asks the host to print it by number. That is deliberately the same sequence a
 * `wasm32-unknown-unknown` kernel will run, so the only thing a later stage
 * replaces is this file and its loader, not the boundary.
 */

import { ABI_VERSION, SYSCALL } from './abi.js';

/** What the kernel reports about itself in its banner. */
export const KERNEL = Object.freeze({
  name: 'wdos kernel',
  version: '0.1.0',
  abi: ABI_VERSION,
});

/** Where the kernel stages strings before asking the host to print them. */
export const DATA_BASE = 0x1000;

/**
 * Stage one string at `DATA_BASE` and print it through the write syscall.
 *
 * @param {import('./host.js').Host} host the machine's syscall surface
 * @param {string} text the text to print; `\n` starts a new console line
 * @returns {number} the number of bytes the host printed
 */
export function puts(host, text) {
  const length = host.memory.writeString(DATA_BASE, text);
  return host.syscall(SYSCALL.write, DATA_BASE, length);
}

/**
 * Boot the kernel: blank the console, announce the machine.
 *
 * @param {import('./host.js').Host} host the machine's syscall surface
 * @returns {void}
 */
export function boot(host) {
  const memory = host.memory;
  host.syscall(SYSCALL.clear);

  puts(host, `${KERNEL.name} ${KERNEL.version} (abi ${KERNEL.abi})\n`);
  puts(host, `memory: ${memory.pages} pages, ${Math.round(memory.byteLength / 1024)} KiB\n`);
  puts(host, 'console: text layer, CP437\n');
  puts(host, 'ready.\n');
}

/**
 * One unit of machine time. Stage 1 has nothing to schedule yet, so a tick only
 * reports how long the machine has been up; the loop that calls it is the next
 * stage's concern.
 *
 * @param {import('./host.js').Host} host the machine's syscall surface
 * @returns {number} milliseconds since boot
 */
export function tick(host) {
  return host.syscall(SYSCALL.timeMs);
}
