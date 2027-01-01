// #127: public custom-source compiler API. Independent of registered targets.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { SourceMap } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as compiler from './host-compile.mjs';
import { check, group, report } from './paces-fixtures.mjs';

const { compileHost, compileHostWithMap } = compiler;
const source = '(define (keep x) x)';
const options = Object.freeze({ exports: Object.freeze({ keep: 'keep' }) });
const golden = '2491140cd8b9d39d045250ea1ee9c80a4ab91147cbaf329fb5b9c2ab7dd0b3a0';
group('host compiler public source maps');
await check('unregistered source returns the existing JavaScript plus independent v3 metadata', () => {
  const original = compileHost(source, options);
  assert.equal(createHash('sha256').update(original).digest('hex'), golden);
  assert.equal(typeof compileHostWithMap, 'function');
  assert(!Object.hasOwn(compiler, 'compileHostArtifact'));
  const plain = compileHostWithMap(source, options);
  assert.deepEqual(Object.keys(plain).sort(), ['code', 'map']);
  assert.equal(plain.code, original);
  assert(!plain.code.includes('sourceMappingURL'));
  assert.deepEqual(plain.map, {
    version: 3, file: 'host-module.js', sourceRoot: '', sources: ['host-module.lisp'],
    sourcesContent: [source], names: [], mappings: ';;;AAAA;AAAA;AAAA',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(plain.map)), plain.map);
  const again = compileHostWithMap(source, { ...options, sourceName: undefined, fileName: undefined });
  assert.deepEqual(again, plain);
  plain.map.sources[0] = 'changed'; plain.map.sourcesContent.length = 0;
  assert.deepEqual(compileHostWithMap(source, options), again);
  for (const [sourceName, fileName] of /** @type {const} */ ([
    ['../lisp/keep.lisp', 'keep.js'], ['', ''], ['../🪴\nsource.lisp', '"quoted"\u2028file.js'],
  ])) {
    const artifact = compileHostWithMap(source, Object.freeze({ ...options, sourceName, fileName }));
    assert.equal(artifact.code, original);
    assert.deepEqual(artifact.map, { ...again.map, file: fileName, sources: [sourceName] });
  }
});

await check('declarations, lifted literal, macro use and reversed exports map to original datums', async () => {
  const first = '(define a "🌱")  ';
  const input = '; heading\r\n(define-syntax make (syntax-rules () ((_ name) (define (name x) x))))\r\n' + first + '(make b)';
  const config = Object.freeze({ exports: { b: 'second', a: 'first' }, hostArity: { b: 1 }, hostLength: { b: 0 },
    sourceName: '../source/test.lisp', fileName: 'example.mjs', runtime: './bridge.mjs' });
  const { code, map } = compileHostWithMap(input, config);
  assert.equal(code, compileHost(input, config));
  assert(code.includes('from "./bridge.mjs";'));
  assert.deepEqual(map.sourcesContent, [input]);
  const lines = code.split('\n'); assert.equal(lines.pop(), '');
  const segments = map.mappings.split(';'); assert.equal(segments.length, lines.length);
  assert.deepEqual(segments.slice(0, 3), ['', '', '']);
  const decoded = new SourceMap(map);
  const roles = [/let \$v0=/u, /let \$v1=/u, /literalString/u, /^\$v0=/u, /^\$v1=/u, /^export function second/u, /as first/u];
  const columns = [0, first.length, 0, 0, first.length, first.length, 0];
  assert.equal(lines.length, roles.length + 3);
  for (const [i, role] of roles.entries()) {
    const line = i + 3;
    assert.match(lines[line] ?? '', role);
    assert.match(segments[line] ?? '', /^[A-Za-z0-9+/]+$/u);
    const entry = decoded.findEntry(line, 0);
    assert('originalLine' in entry);
    assert.deepEqual([entry.generatedLine, entry.generatedColumn, entry.originalSource, entry.originalLine, entry.originalColumn],
      [line, 0, config.sourceName, 2, columns[i]]);
  }
  const dir = await mkdtemp(join(tmpdir(), 'wdos-host-map-'));
  try {
    const url = new URL('../src/host/runtime.js', import.meta.url).href;
    await writeFile(join(dir, 'bridge.mjs'), `export * from ${JSON.stringify(url)};\n`);
    await writeFile(join(dir, config.fileName), code);
    const api = await import(pathToFileURL(join(dir, config.fileName)).href);
    assert.equal(api.first.text, '🌱'); assert.equal(api.second.length, 0);
    const marker = {}; assert.equal(api.second(marker), marker);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

await check('foreign bindings, optimizer flags and the private folding boundary', () => {
  const config = { exports: { f: 'f' }, foreign: { get: 'hostGet', txt: 'hostText', bind: 'hostBindDataMethod' }, optimize: true };
  const get = '(define (f x) (get x (txt "k")))';
  const expected = compileHost(get, config);
  assert(expected.includes('$host["hostGet"]') && expected.includes('$host["hostText"]'));
  assert.notEqual(expected, compileHost(get, { ...config, optimize: false }));
  assert.equal(compileHostWithMap(get, config).code, expected);
  assert.equal(Reflect.apply(compileHostWithMap, null, [get, config, true]).code, expected);
  const extra = { ...config, fold: true };
  assert.equal(compileHostWithMap(get, extra).code, expected);
  const method = '(define (f x) ((bind x (txt "m")) 1))';
  const variants = [config, { ...config, optimize: false }, { ...config, fuseDataMethods: false }, { ...config, hoistDataMethods: true }];
  const outputs = variants.map(opts => {
    const result = compileHostWithMap(method, opts);
    assert.equal(result.code, compileHost(method, opts)); return result.code;
  });
  assert.equal(new Set(outputs).size, variants.length);
});

await check('metadata fails before compilation; original compiler errors remain attributable', () => {
  for (const value of [null, false, 0, [], {}, Symbol('name')]) {
    for (const key of ['sourceName', 'fileName']) {
      assert.throws(() => Reflect.apply(compileHostWithMap, null, ['(', { ...options, [key]: value }]),
        { name: 'TypeError', message: new RegExp(key, 'u') });
    }
  }
  assert.throws(() => Reflect.apply(compileHostWithMap, null, ['(', { ...options, sourceName: 1, fileName: 2 }]),
    { name: 'TypeError', message: /sourceName/u });
  for (const [text, opts, failure] of /** @type {const} */ ([
    ['(', options, /unexpected end of input/u],
    ['(define (keep x) (missing x))', options, /unbound identifier missing/u],
    [source, { ...options, runtime: '/nonrelative' }, /relative module path/u],
    [source, { ...options, hostLength: { keep: 1 } }, /invalid host length/u],
    ['🌱'.repeat(16385), options, /source exceeds64KiB/u],
  ])) {
    for (const fn of [compileHost, compileHostWithMap]) assert.throws(() => fn(text, opts), { name: 'Error', message: failure });
  }
});

await check('filenames are inert and compilation does not execute the initializer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wdos-map-no-write-'));
  try {
    const cfg = { exports: { value: 'value' }, foreign: { fail: 'fail' }, runtime: './absent.mjs',
      sourceName: join(dir, 'absent.lisp'), fileName: join(dir, 'output.mjs') };
    const artifact = compileHostWithMap('(define value (fail))', cfg);
    assert(artifact.code.includes('$host["fail"]'));
    assert.deepEqual(artifact.map.sources, [cfg.sourceName]);assert.equal(artifact.map.file, cfg.fileName);
    assert.deepEqual(await readdir(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
report();
