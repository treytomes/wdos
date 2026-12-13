// wdos — a WASM-based DOS environment.
//
// Entry point for the Node-side tooling. The emulator core is planned to live
// in src/core (CPU, memory, BIOS/DOS services) and be compiled to WebAssembly,
// with this module providing the host shell for development and testing.

import { readFileSync } from 'node:fs';

import { bannerLine, readAppConfig } from './config.js';

/** The app's name and version, from the package.json beside this module. */
const CONFIG = readAppConfig(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));

/**
 * The one-line description the CLI prints.
 *
 * @returns {string} the product banner, with the version it ships as
 */
export function banner() {
  return `${bannerLine(CONFIG)} — WASM-based DOS`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(banner());
  console.log('Emulator core not implemented yet.');
}
