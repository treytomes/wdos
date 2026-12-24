/** EDIT migration checks; source-only, no personal home or native backends. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { COG_UTILITIES } from '../../src/cog/utilities.js';
import { shellFile } from '../shell-version.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const editFiles = [
  'init.lisp', 'help.lisp', 'README.md',
  'app/application.lisp', 'app/chrome.lisp', 'app/editing.lisp',
  'app/files.lisp', 'app/search.lisp', 'app/workspace.lisp',
  'model/document.lisp', 'model/search.lisp', 'model/workspace.lisp',
].map(name => `usr/util/edit/${name}`);

/**
 * @param {Uint8Array} bytes
 * @param {{ bytes: number, sha256: string }} entry
 * @param {string} name
 */
export function checkRuntimeBytes(bytes, entry, name) {
  assert.equal(bytes.length, entry.bytes, name);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, name);
}

/** @param {string} directory @returns {string[]} */
function filesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? filesIn(path) : [path];
  });
}

/** @param {{ artifacts?: boolean }} [options] */
export function checkPackaging({ artifacts = false } = {}) {
  const actual = COG_UTILITIES.filter(name => name.startsWith('usr/util/edit/'));
  assert.deepEqual([...actual].sort(), [...editFiles].sort(), 'exact EDIT utility inventory');
  const directory = resolve(ROOT, 'usr/util/edit');
  assert.deepEqual(filesIn(directory).sort(), editFiles.map(name => resolve(ROOT, name)).sort());
  const manifestBytes = readFileSync(resolve(ROOT, 'tests/edit/source-manifest.json'));
  assert.equal(createHash('sha256').update(manifestBytes).digest('hex'),
    'd703f9eed4af739d24c3b7e3b41b3e876bc8f510d5e8c23c0c38a24a8a4a883d', 'captured source manifest');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  for (const name of editFiles.filter(name => name.endsWith('.lisp'))) {
    const original = name.slice('usr/util/edit/'.length);
    const entry = manifest.files.find(/** @param {{ path: string }} file */ file => file.path === original);
    assert.ok(entry, original);
    const bytes = readFileSync(resolve(ROOT, name));
    checkRuntimeBytes(bytes, entry, name);
  }
  const shell = readFileSync(resolve(ROOT, 'public/sw.js'), 'utf8');
  for (const name of editFiles) {
    assert.ok(shell.includes(`'./${name}'`), name);
    assert.equal(shellFile('./' + name), name);
  }
  /** @type {Array<[string, string]>} */
  const routing = [
    ['public/app.js', 'fetchTexts(COG_UTILITIES)'],
    ['src/node/script.mjs', 'COG_UTILITIES.map'],
    ['tools/cog-transcripts.mjs', 'COG_UTILITIES.map'],
    ['tools/paces-examples.mjs', 'COG_UTILITIES.map'],
    ['src-vscode-ext/src/runtime.mjs', 'COG_UTILITIES: utilities'],
    ['src-vscode-ext/src/preview-page.js', 'files(utilities.COG_UTILITIES, utilities.utilityPath)'],
    ['tools/build-site.mjs', "cp(join(root, 'usr')"],
    ['src-vscode-ext/scripts/bundle.js', "'usr/util'"],
  ];
  for (const [file, needle] of routing)
    assert.ok(readFileSync(resolve(ROOT, file), 'utf8').includes(needle), file);
  for (const name of editFiles.filter(name => name.endsWith('.lisp'))) {
    const text = readFileSync(resolve(ROOT, name), 'utf8');
    assert.doesNotMatch(text, /\/home\/util\/edit|lisp-wdos|\/usr\/examples\/console-ui/u, name);
  }
  if (artifacts) for (const name of editFiles) {
    const source = readFileSync(resolve(ROOT, name));
    assert.deepEqual(readFileSync(resolve(ROOT, 'dist', name)), source, 'site ' + name);
    assert.deepEqual(readFileSync(resolve(ROOT, 'src-vscode-ext/runtime', name)), source, 'extension ' + name);
  }
  console.log(`PASS EDIT packaging: ${editFiles.length} shipped files; 11 original Lisp hashes; source routing${artifacts ? '; site/extension byte parity' : ''}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).some(arg => arg !== '--artifacts')) throw new Error('Usage: packaging.mjs [--artifacts]');
  checkPackaging({ artifacts: process.argv.includes('--artifacts') });
}
