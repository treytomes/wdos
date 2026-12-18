// Explicit stable-runtime acceptance; never imports personal init or alters a
// checkout. Retains this new run independently of any previous failed artifact.
import fs from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fileManifest, sha256, readToolchain } from '../src/toolchain.mjs';
import { temporaryDirectory } from '../test/fixtures.mjs';
const require = createRequire(import.meta.url);
const { normalizeProject } = require('../src/project.js');
const { SuiteQueue } = require('../src/test-execution.js');
const { sourceHashes } = require('../src/test-execution.js');
const { diskBridge } = await import('../../src/node/disk.mjs');
const repository = fileURLToPath(new URL('../../', import.meta.url));
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  if (!['--project-root', '--runtime-root'].includes(process.argv[i]) || !process.argv[i + 1] || options.has(process.argv[i]))
    throw new Error('Usage: accept-eliza.mjs [--project-root PATH] [--runtime-root PATH]');
  options.set(process.argv[i], resolve(process.argv[i + 1]));
}
const source = options.get('--project-root') ?? resolve(repository, '../lisp-wdos');
const runtime = options.get('--runtime-root') ?? repository;
const inputs = ['package.json', 'src', 'lib', 'usr/util', 'usr/games', 'assets/wasm', 'assets/fonts',
  'assets/sounds', 'assets/images', 'LICENSES', 'docs/examples', 'bin',
  'tools/cog-transcripts.mjs', 'tools/repl-worker-node.mjs', 'tools/app-config.mjs',
  'tools/paces-fixtures.mjs', 'tools/paces-control.mjs', 'tools/paces-options.mjs'];
const stage = await temporaryDirectory('wdos-eliza-acceptance-');
const copied = join(stage, 'runtime');
const sourceCopy = join(stage, 'source');
console.log('New stable-runtime/source ELIZA acceptance: ' + stage);
let count = 0, total = 0, directories = 0, sourceDirectories = 0;
const expected = {};
async function inventory(file, depth = 0) {
  if (depth > 16) throw new Error('Acceptance runtime depth exceeds 16');
  const info = await fs.lstat(file);
  if (info.isSymbolicLink()) throw new Error('Acceptance runtime symlinks are refused');
  if (info.isDirectory()) {
    if (++directories > 2048) throw new Error('Acceptance runtime directory count exceeds 2048');
    for (const name of await fs.readdir(file)) await inventory(join(file, name), depth + 1);
  } else {
    if (!info.isFile() || ++count > 2048 || info.size > 8 * 1024 * 1024 || (total += info.size) > 64 * 1024 * 1024)
      throw new Error('Acceptance runtime exceeds its regular-file/count/byte bounds');
    const bytes = await fs.readFile(file);
    if (bytes.length !== info.size) throw new Error('Acceptance runtime changed during inventory');
    expected[relative(runtime, file).split('\\').join('/')] = sha256(bytes);
  }
}
try {
  for (const input of inputs) await inventory(join(runtime, input));
  for (const input of inputs) {
    await fs.mkdir(resolve(copied, input, '..'), { recursive: true });
    await fs.cp(join(runtime, input), join(copied, input), { recursive: true });
  }
  const files = fileManifest(copied);
  const ordered = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));
  if (ordered(files) !== ordered(expected)) throw new Error('Runtime moved during copy; no experiment started');
  const manifest = { schema: 1, tooling: 1, version: JSON.parse(await fs.readFile(join(copied, 'package.json'))).version,
    runtime: files['assets/wasm/wdos-runtime.wasm'], compiler: files['assets/wasm/wdos-compiler.wasm'],
    files, fingerprint: sha256(JSON.stringify(files)) };
  await fs.writeFile(join(copied, 'toolchain.json'), JSON.stringify(manifest, null, 2));
  readToolchain(copied);
  const sources = ['dev/nlp/run-eliza-tests.mjs'];
  async function gather(directory, depth = 0) {
    if (depth > 16) throw new Error('ELIZA source depth exceeds 16');
    if (++sourceDirectories > 256) throw new Error('ELIZA source directory count exceeds 256');
    for (const entry of await fs.readdir(join(source, directory), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const name = directory + '/' + entry.name;
      if (entry.isSymbolicLink()) throw new Error('ELIZA acceptance input symlinks are refused');
      if (entry.isDirectory()) await gather(name, depth + 1);
      else if (/\.(?:mjs|lisp|md|json|txt|tsv|html)$/.test(name)) {
        sources.push(name);
        if (sources.length > 256) throw new Error('ELIZA acceptance sources exceed 256 files');
      }
    }
  }
  for (const directory of ['dev/nlp/eliza', 'nlp/eliza', 'nlp/vader']) await gather(directory);
  if (sources.length > 256) throw new Error('ELIZA acceptance sources exceed 256 files');
  const expectedSources = await sourceHashes({ workspace: source }, { files: sources });
  const bridge = diskBridge(source);
  for (const name of sources) {
    const bytes = await bridge.read(name);
    if (sha256(bytes) !== expectedSources[name]) throw new Error('ELIZA inputs moved before copy; no experiment started');
    await fs.mkdir(resolve(sourceCopy, name, '..'), { recursive: true });
    await fs.writeFile(join(sourceCopy, name), bytes, { flag: 'wx' });
  }
  if (ordered(expectedSources) !== ordered(fileManifest(sourceCopy)) ||
      ordered(expectedSources) !== ordered(await sourceHashes({ workspace: source }, { files: sources })))
    throw new Error('ELIZA inputs moved during copy; no experiment started');
  const project = normalizeProject({ format: 1, runtimeRoot: copied, testSuites: [{
    name: 'ELIZA full host acceptance — stable runtime/source', runner: 'dev/nlp/run-eliza-tests.mjs',
    vm: 'mixed', timeoutMs: 1800000, files: sources,
  }] }, sourceCopy);
  await fs.writeFile(join(stage, 'inputs.json'), JSON.stringify({ originalSource: source, source: sourceCopy,
    originalRuntime: runtime, runtimeFingerprint: manifest.fingerprint,
    sourceFiles: expectedSources }, null, 2));
  const queue = new SuiteQueue();
  try {
    const record = await queue.run({ project, suite: project.testSuites[0], nodePath: process.execPath, storage: join(stage, 'records') });
    console.log(JSON.stringify(record, null, 2));
    if (record.outcome !== 'passed') process.exitCode = 1;
  } finally { await queue.dispose(); }
} catch (error) {
  await fs.writeFile(join(stage, 'preparation-failure.txt'), error.stack ?? error.message);
  throw error;
}
