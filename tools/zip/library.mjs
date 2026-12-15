/** Canonical standard ZIP sources and seeds, shared by isolated test harnesses. */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COG_LIBRARY } from '../../src/cog/kernel.js';
import { SEED_FILES } from '../../src/cog/programs.js';
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
export const ZIP_RUNTIME_FILES=Object.freeze(COG_LIBRARY.filter(path=>path==='lib/zip.lisp'||path.startsWith('lib/zip/')));
/** @param {string} [root] checkout owning the runtime
 * @param {ReadonlyArray<readonly [string,string]>} [extra]
 * @returns {ReadonlyArray<readonly [string,string]>} */
export function zipSeed(root=ROOT,extra=[]) {
  return [...SEED_FILES,...ZIP_RUNTIME_FILES.map(path=>
    /** @type {const} */ (['/'+path,readFileSync(resolve(root,path),'utf8')])),...extra];
}
