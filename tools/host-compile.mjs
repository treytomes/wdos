#!/usr/bin/env node
/** Trusted local build bootstrap for the Lisp-authored host-JS emitter. */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { compiler } from './cog-compile.mjs';
import { evaluate } from '../src/cog/index.js';
import { readSource } from '../src/cog/reader.js';
import { list, listItems, MString, Pair, sym } from '../src/cog/values.js';
import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { hostSourceMap } from './host-source-map.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const EMITTER = readFileSync(new URL('./host-compiler.lisp', import.meta.url), 'utf8');
const JS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const RESERVED = new Set(['eval','arguments','await','break','case','catch','class','const','continue','debugger','default','delete',
  'do','else','enum','export','extends','false','finally','for','function','if','implements','import','in',
  'instanceof','interface','let','new','null','package','private','protected','public','return','static',
  'super','switch','this','throw','true','try','typeof','var','void','while','with','yield']);

/**
 * A bounded initial target, not full dialect/JS interop compatibility.
 * Macro expansion uses the canonical Lisp compiler in a fresh interpreter.
 * @param {string} source
 * @param {{exports:Record<string,string>,foreign?:Record<string,string>,runtime?:string,hostArity?:Record<string,number>,hostLength?:Record<string,number>,optimize?:boolean,fuseDataMethods?:boolean,hoistDataMethods?:boolean}} options
 * @returns {string} static ES module; no source procedures execute during compilation
 */
export function compileHost(source, options) { return compileHostArtifact(source, options).code; }

/**
 * Compile trusted, unregistered Lisp source to the same static ESM as
 * compileHost plus a separate Source Map v3. sourceName and fileName are
 * metadata only. The map embeds the entire source; callers own distribution.
 * Keep the registered-target folding switch private to this module.
 * @param {string} source
 * @param {Parameters<typeof compileHostArtifact>[1]} options
 * @returns {ReturnType<typeof compileHostArtifact>} code without a map URL and a fresh map
 */
export function compileHostWithMap(source, options) {
  if (options.sourceName !== undefined && typeof options.sourceName !== "string") {
    throw new TypeError("sourceName must be a string");
  }
  if (options.fileName !== undefined && typeof options.fileName !== "string") {
    throw new TypeError("fileName must be a string");
  }
  return compileHostArtifact(source, options);
}

/**
 * Maps generated lines to their originating top-level datum, including macro
 * expansions. Source/emitter bodies are not evaluated as host JavaScript.
 * @param {string} source
 * @param {{exports:Record<string,string>,foreign?:Record<string,string>,runtime?:string,
 * hostArity?:Record<string,number>,hostLength?:Record<string,number>,sourceName?:string,fileName?:string,optimize?:boolean,fuseDataMethods?:boolean,hoistDataMethods?:boolean}} options
 */
function compileHostArtifact(source, { exports, foreign = {}, runtime = './runtime.js', hostArity = {}, hostLength = {},
  sourceName = 'host-module.lisp', fileName = 'host-module.js', optimize = false, fuseDataMethods = true, hoistDataMethods = false }, fold = false) {
  if (Buffer.byteLength(source, 'utf8') > 65536) throw new Error('host-js: source exceeds64KiB');
  const names = Object.values(exports);
  if (new Set(names).size !== names.length || names.some(name => !JS_NAME.test(name) || RESERVED.has(name) || name.startsWith('$')))
    throw new Error('host-js: invalid/duplicate export name');
  if (Object.values(foreign).some(name => !JS_NAME.test(name) || RESERVED.has(name)))
    throw new Error('host-js: invalid foreign runtime name');
  if (!runtime.startsWith('.') || /[\r\n\u2028\u2029]/u.test(runtime)) throw new Error('host-js: runtime must be a relative module path');
  if (Object.entries(hostArity).some(([name, count]) => !Object.hasOwn(exports,name) || !Number.isSafeInteger(count) || count < 0 || count > 32))
    throw new Error('host-js: invalid host arity adapter');
  if (Object.entries(hostLength).some(([name,count])=>!Object.hasOwn(hostArity,name) || !Number.isSafeInteger(count)
    || count<0 || count>(hostArity[name]??-1)))throw new Error('host-js: invalid host length adapter');
  if (typeof optimize !== 'boolean') throw new Error('host-js: optimize must be boolean');
  if (typeof fuseDataMethods !== 'boolean') throw new Error('host-js: fuseDataMethods must be boolean');
  if (typeof hoistDataMethods !== 'boolean') throw new Error('host-js: hoistDataMethods must be boolean');
  const interp = compiler();
  let result = evaluate(interp, EMITTER);
  if (result.error !== null) throw new Error(result.error);
  interp.defineGlobal(sym('%host-js-fold'), fold);
  interp.defineGlobal(sym('%host-js-optimize'), optimize);
  interp.defineGlobal(sym('%host-js-fuse-data-methods'), fuseDataMethods);
  interp.defineGlobal(sym('%host-js-hoist-data-methods'), hoistDataMethods);
  const parsed = readSource(source);
  if (parsed.error !== null) throw new Error(parsed.error.message);
  interp.defineGlobal(sym('%host-js-input'), list(parsed.nodes.map(node => node.value)));
  interp.defineGlobal(sym('%host-js-exports'), list(Object.entries(exports).map(([name, js]) =>
    new Pair(sym(name), Object.hasOwn(hostArity,name) ?
      [new MString(js),BigInt(hostArity[name] ?? 0),...(Object.hasOwn(hostLength,name)?[BigInt(hostLength[name]??0)]:[])] : new MString(js)))));
  interp.defineGlobal(sym('%host-js-imports'), list(Object.entries(foreign).map(([name, js]) => new Pair(sym(name), new MString(js)))));
  interp.deadline = Date.now() + 10000;
  result = evaluate(interp, '(host-js-compile %host-js-input %host-js-exports %host-js-imports)');
  if (result.error !== null) throw new Error(result.error);
  if (!(result.value instanceof MString)) throw new Error('host-js: emitter did not return source');
  if (Buffer.byteLength(result.value.text, 'utf8') > 1048576) throw new Error('host-js: output exceeds1MiB');
  const body = result.value.text.replace(/\u2028/gu, '\\u2028').replace(/\u2029/gu, '\\u2029');
  const metadata = evaluate(interp, '%host-js-line-origins');
  if (metadata.error !== null) throw new Error(metadata.error);
  const values = listItems(metadata.value);
  if (values === null) throw new Error('host-js: invalid generated origin list');
  const origins = values.map(value => value === false ? null : Number(value));
  if (origins.some(value => value !== null && (!Number.isSafeInteger(value) || value < 0))
      || origins.length !== (body === '' ? 0 : body.slice(0, -1).split('\n').length))
    throw new Error('host-js: invalid generated line origins');
  const fingerprint = createHash('sha256').update(source).update(EMITTER).digest('hex');
  const output = `// Generated from Lisp by tools/host-compile.mjs; do not edit.\n// Source/emitter SHA-256: ${fingerprint}\nimport * as $host from ${JSON.stringify(runtime)};\n${body}`;
  parse(output, { ecmaVersion: 'latest', sourceType: 'module' });
  return { code: output, map: hostSourceMap(source, parsed.nodes.map(node => node.start), origins,
    { sourceName, fileName, headerLines: 3 }) };
}

/** @type {Array<{name:string,options:Parameters<typeof compileHostArtifact>[1]}>} */
const modules = [{
    name: 'console-batch',
    options: {
      exports: { 'console-batch-bytes': 'CONSOLE_BATCH_BYTES', 'is-console-mutation': 'isConsoleMutation',
        'decode-console-deferred': 'decodeConsoleDeferred', 'encode-console-batch': 'encodeConsoleBatch',
        'decode-console-batch': 'decodeConsoleBatch' },
      hostArity: { 'is-console-mutation': 3, 'decode-console-deferred': 3, 'encode-console-batch': 1, 'decode-console-batch': 3 },
      foreign: { 'host-text': 'hostText', 'host-integer': 'hostInteger', 'host-get': 'hostGet',
        'host-number-integer?': 'hostNumberInteger', 'host-greater-equal?': 'hostGreaterEqual',
        'host-less?': 'hostLess', 'host-greater?': 'hostGreater', 'host-add': 'hostAdd', 'host-subtract': 'hostSubtract',
        'host-truth': 'hostTruth', 'host-apply-data': 'hostApplyData', 'host-null-value': 'hostNullValue',
        'host-data-view': 'hostDataView', 'host-bind-data-method': 'hostBindDataMethod', 'host-object': 'hostObject',
        'host-named-callback': 'hostNamedCallback', 'host-byte-buffer': 'hostByteBuffer',
        'host-range-error': 'hostRangeError', 'host-each': 'hostEach', 'host-array': 'hostArray' },
    },
  }, {
    name: 'audio-sleep-policy',
    options: {
      exports: { 'valid-sleep-snapshot': 'validSleepSnapshot', 'valid-ack-generation': 'validAckGeneration' },
      hostArity: { 'valid-sleep-snapshot': 1, 'valid-ack-generation': 1 },
      foreign: { 'host-text': 'hostText', 'host-get': 'hostGet', 'host-typeof': 'hostTypeof',
        'host-equal?': 'hostEqual', 'host-null?': 'hostNull', 'host-array?': 'hostArrayIs',
        'host-object-keys': 'hostObjectKeys', 'host-bind-data-method': 'hostBindDataMethod',
        'host-safe-integer?': 'hostSafeInteger', 'host-integer': 'hostInteger',
        'host-greater-equal?': 'hostGreaterEqual', 'host-greater?': 'hostGreater',
        'host-array': 'hostArray', 'host-truth': 'hostTruth', 'host-less-equal?': 'hostLessEqual' },
    },
  }, {
    name: 'view-settings',
    options: {
      exports: { 'zoom-key': 'ZOOM_KEY', 'fullscreen-key': 'FULLSCREEN_KEY',
        'restore-zoom': 'restoreZoom', 'fullscreen-setting': 'fullscreenSetting',
        'create-saver': 'createSaver' },
      foreign: {
        'host-text': 'hostText', 'host-integer': 'hostInteger', 'host-null?': 'hostNull', 'host-undefined?': 'hostUndefined',
        'host-null-value': 'hostNullValue', 'host-undefined-value': 'hostUndefinedValue',
        'host-truth': 'hostTruth', 'host-equal?': 'hostEqual', 'host-regexp': 'hostRegExp',
        'host-number-value': 'hostNumberValue', 'host-bind-data-method': 'hostBindDataMethod',
        'host-named-callback': 'hostNamedCallback', 'host-apply-data': 'hostApplyData', 'host-try-data': 'hostTryData',
      },
    },
  }];

/** Read-only compilation of a registered module, with a generic comparison mode.
 * @param {string} name
 * @param {{optimize?:boolean,runtime?:string,fuseDataMethods?:boolean,hoistDataMethods?:boolean}} options */
export function compileHostModule(name, { optimize = true, runtime = './runtime.js', fuseDataMethods = true, hoistDataMethods = false } = {}) {
  const module = modules.find(module => module.name === name);
  if (!module) throw new Error('host-js: unknown registered module');
  const source = readFileSync(resolve(ROOT, `host/${name}.lisp`), 'utf8');
  return compileHostArtifact(source, { ...module.options,
    sourceName: `../../host/${name}.lisp`, fileName: `${name}.js`, optimize, runtime, fuseDataMethods, hoistDataMethods }, optimize && runtime === './runtime.js');
}

/** All modules compile before writing any artifact. The write phase is not an
 * atomic multi-file transaction; --check is strictly read-only. */
export function buildHost({ check = false } = {}) {
  const artifacts = modules.map(({name}) => {
    const artifact = compileHostModule(name);
    return { name, output: artifact.code + `//# sourceMappingURL=${name}.js.map\n`,
      sourceMap: JSON.stringify(artifact.map) + '\n' };
  });
  for (const {name, output, sourceMap} of artifacts) {
    const path = resolve(ROOT, `src/host/${name}.js`);
    if (check) {
      if (readFileSync(path, 'utf8') !== output) throw new Error(`host-js: generated ${name} drift; run npm run host`);
      if (readFileSync(path + '.map', 'utf8') !== sourceMap) throw new Error(`host-js: generated ${name} map drift; run npm run host`);
    } else { writeFileSync(path, output); writeFileSync(path + '.map', sourceMap); }
  }
  return artifacts[0]?.output ?? '';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) throw new Error('Usage: npm run host -- [--check]');
    buildHost({ check: args[0] === '--check' });
    const names = modules.map(module => module.name).join('/');
    console.log(args[0] === '--check' ? `host-js: generated ${names} match Lisp sources` : `host-js: generated ${names} JavaScript and maps`);
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
