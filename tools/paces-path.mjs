/**
 * Path paces: normalization and validation for the virtual filesystem.
 *
 * `src/fs/path.js` is pure — no DOM, no display, no storage — so these checks
 * run headless in Node against tables of input and expected output. The tables
 * cover the rules in docs/fs.md that the VFS and its providers depend on.
 *
 * Run by `npm run paces`, after the OS checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { expandHome, isAbsolute, MAX_COMPONENT_BYTES, normalize } from '../src/fs/path.js';

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} one entry per check */
const results = [];

/**
 * Run one check and record its outcome instead of throwing.
 *
 * @param {string} name what the check proves, printed beside the tally
 * @param {() => void | Promise<void>} fn the check itself; it throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  const finish = beginCheck(`path / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
  }
}

/**
 * One row in a normalization table.
 *
 * @typedef {object} PathCase
 * @property {string} path the input, absolute or relative
 * @property {string} [cwd] current directory, default `/`
 * @property {string} [root] mount root / floor for `..`, default `/`
 * @property {string} expected the normalized absolute path
 */

/** @type {PathCase[]} */
const NORMALIZE_CASES = [
  // Root, doubled and trailing separators collapse to a single form.
  { path: '/', expected: '/' },
  { path: '//', expected: '/' },
  { path: '///', expected: '/' },
  { path: '/a', expected: '/a' },
  { path: '/a/b', expected: '/a/b' },
  { path: '/a/b/', expected: '/a/b' },
  { path: '/a//b/', expected: '/a/b' },
  { path: '/a/./b', expected: '/a/b' },
  { path: '/a/./b/../b', expected: '/a/b' },
  { path: '/a/b/..', expected: '/a' },
  { path: '/a/b/../..', expected: '/' },
  // `..` clamps at `/`; it never walks above the namespace root.
  { path: '/..', expected: '/' },
  { path: '/../../a', expected: '/a' },
  { path: '/../a/../../..', expected: '/' },
  // Names are case-sensitive and stored as typed.
  { path: '/Case/Sensitive', expected: '/Case/Sensitive' },
  { path: '/a/../A', expected: '/A' },
  // Relative paths resolve against cwd.
  { path: '', cwd: '/a/b', expected: '/a/b' },
  { path: '.', cwd: '/a/b', expected: '/a/b' },
  { path: './x', cwd: '/a/b', expected: '/a/b/x' },
  { path: '..', cwd: '/a/b', expected: '/a' },
  { path: '../..', cwd: '/a/b', expected: '/' },
  { path: '../../..', cwd: '/a/b', expected: '/' },
  { path: 'x/../y', cwd: '/a', expected: '/a/y' },
  { path: '', expected: '/' },
  { path: 'x', expected: '/x' },
  // A mount root is a floor for `..`, as it is for the global `/`.
  { path: '/x', cwd: '/', root: '/dev', expected: '/dev/x' },
  { path: '..', cwd: '/', root: '/dev', expected: '/dev' },
  { path: '../../x', cwd: '/dev', root: '/dev', expected: '/dev/x' },
  { path: '/../x', cwd: '/home', root: '/dev', expected: '/dev/x' },
  { path: '/a/b', cwd: '/', root: '/dev/console', expected: '/dev/console/a/b' },
];

/** @type {PathCase[]} a name at the byte limit is accepted, one over is not */
const BYTE_LIMIT_CASES = [
  { path: `/${'é'.repeat(MAX_COMPONENT_BYTES / 2)}`, expected: `/${'é'.repeat(MAX_COMPONENT_BYTES / 2)}` },
  { path: `/a/${'x'.repeat(MAX_COMPONENT_BYTES)}`, expected: `/a/${'x'.repeat(MAX_COMPONENT_BYTES)}` },
];

/* -------------------------------------------------------------- table: paths */

await check('normalization tables collapse separators, dots and .. at /', () => {
  for (const { path, cwd = '/', root = '/', expected } of NORMALIZE_CASES) {
    const actual = normalize(path, cwd, root);
    assert.equal(actual, expected, `normalize(${JSON.stringify(path)}, ${JSON.stringify(cwd)}, ${JSON.stringify(root)})`);
  }
});

await check('isAbsolute distinguishes rooted paths from relative ones', () => {
  for (const path of ['/', '/a', '//a']) assert.equal(isAbsolute(path), true, path);
  for (const path of ['', '.', '..', 'a', 'a/b', './a']) assert.equal(isAbsolute(path), false, path);
});

await check('tilde home expansion precedes normalization and preserves literal components', () => {
  for (const [path, expected] of /** @type {Array<[string, string]>} */ ([
    ['~', '/home'], ['~/file', '/home/file'], ['~/sub/../file', '/home/file'],
    ['~//x', '/home/x'], ['~/..', '/'], ['~/../etc/system', '/etc/system'],
    ['~name', '/tmp/~name'], ['/tmp/~', '/tmp/~'], ['x/~/y', '/tmp/x/~/y'],
    ['~/Case/é\t', '/home/Case/é\t'],
  ])) assert.equal(normalize(expandHome(path), '/tmp'), expected);
  assert.equal(expandHome('https://example.com/~'), 'https://example.com/~');
  assert.equal(normalize('~', '/tmp'), '/tmp/~', 'provider-local normalization stays literal');
  assert.throws(() => normalize(expandHome('~/a\0b')), RangeError);
  assert.throws(() => normalize(expandHome(`~/${'a'.repeat(256)}`)), RangeError);
  // @ts-expect-error deliberate invalid argument
  assert.throws(() => expandHome(7), TypeError);
});

/* ------------------------------------------------------------- table: errors */

await check('components at the byte limit pass and one over is rejected', () => {
  for (const { path, expected } of BYTE_LIMIT_CASES) {
    assert.equal(normalize(path), expected, `normalize(${JSON.stringify(path)})`);
  }
  assert.throws(() => normalize(`/${'a'.repeat(MAX_COMPONENT_BYTES + 1)}`), RangeError);
  assert.throws(() => normalize(`/${'é'.repeat(MAX_COMPONENT_BYTES / 2 + 1)}`), RangeError);
  assert.throws(() => normalize(`/a/${'b'.repeat(MAX_COMPONENT_BYTES + 1)}`), RangeError);
});

await check('a NUL byte in any component is rejected', () => {
  assert.throws(() => normalize('\0'), RangeError);
  assert.throws(() => normalize('a\0b'), RangeError);
  assert.throws(() => normalize('/a/\0/b'), RangeError);
  assert.throws(() => normalize('x', '/a\0/b'), RangeError);
  assert.throws(() => normalize('x', '/a', '/dev\0'), RangeError);
});

await check('non-string arguments and relative cwd/root are rejected', () => {
  // @ts-expect-error deliberately passing a number to check the type guard
  assert.throws(() => normalize(42), TypeError);
  // @ts-expect-error deliberately passing an object to check the type guard
  assert.throws(() => normalize('/a', {}), TypeError);
  // @ts-expect-error deliberately passing null to check the type guard
  assert.throws(() => normalize('/a', '/', null), TypeError);
  assert.throws(() => normalize('x', 'a/b'), RangeError);
  assert.throws(() => normalize('x', '/a', 'dev'), RangeError);
  // @ts-expect-error deliberately passing a number to check the type guard
  assert.throws(() => isAbsolute(7), TypeError);
});

/* ------------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\npath paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} path / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} path checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
