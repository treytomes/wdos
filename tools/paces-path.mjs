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
import { BYTE_LIMIT_CASES, INVALID_NAMESPACE_CASES, NAMESPACE_CASES, PROVIDER_ROOT_CASES } from './path-cases.mjs';
import { typeLines } from './cog-transcripts.mjs';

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

const NORMALIZE_CASES = [...NAMESPACE_CASES, ...PROVIDER_ROOT_CASES];

/* -------------------------------------------------------------- table: paths */

await check('normalization tables collapse separators, dots and .. at /', () => {
  for (const { path, cwd = '/', root = '/', expected } of NORMALIZE_CASES) {
    const actual = normalize(path, cwd, root);
    assert.equal(actual, expected, `normalize(${JSON.stringify(path)}, ${JSON.stringify(cwd)}, ${JSON.stringify(root)})`);
  }
});

await check('shared namespace rejection cases validate before discarded components', () => {
  for (const {path,cwd='/'} of INVALID_NAMESPACE_CASES)
    assert.throws(()=>normalize(path,cwd),RangeError,JSON.stringify({path,cwd}));
});

/** ASCII source literals keep NUL/Unicode exact across both file readers.
 * @param {string} value string @returns {string} R7RS literal */
function literal(value) {
  return '"'+Array.from(value,character=>{
    const code=character.codePointAt(0)??0;
    return character==='"'?'\\"':character==='\\'?'\\\\':
      code<32||code>126?`\\x${code.toString(16)};`:character;
  }).join('')+'"';
}
await check('compiled runtime validates and normalizes the shared namespace goldens', async () => {
  const cases=[...NAMESPACE_CASES,...BYTE_LIMIT_CASES,...INVALID_NAMESPACE_CASES];
  const expressions=cases.map(({path,cwd='/',expected})=>{
    // Concatenation supplies the runtime's already-absolute input, not a second
    // normalizer. Validate cwd/path before normalization drops any component.
    const full=path.startsWith('/')?path:`${cwd}/${path}`;
    const body=`(begin (unless (%runtime.%absolute-path? ${literal(cwd)}) (error "relative cwd"))
      (%runtime.%validate-path ${literal(cwd)}) (%runtime.%validate-path ${literal(path)})
      (%runtime.%normal-path ${literal(full)}))`;
    return expected===null?`(guard (e (else #t)) ${body} #f)`:
      `(guard (e (else #f)) (string=? ${body} ${literal(expected)}))`;
  });
  const text=await typeLines(['(load "/home/shared-path-cases.lisp")'],{
    compiled:true,boot:true,lib:true,
    files:{'/home/shared-path-cases.lisp':`(write (list ${expressions.join('\n')})) (newline)`},
  });
  const result=text.split('\n').find(line=>/^(?:> )?\((?:#t|#f)(?: (?:#t|#f))*\)$/u.test(line));
  assert.ok(result,text);
  const values=result.match(/#t|#f/gu)??[];
  assert.equal(values.length,cases.length,text);
  for(let i=0;i<cases.length;i++)assert.equal(values[i],'#t',JSON.stringify(cases[i]));
  assert.doesNotMatch(text,/error:/u);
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
  assert.equal(MAX_COMPONENT_BYTES,255,'shared namespace contract');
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
