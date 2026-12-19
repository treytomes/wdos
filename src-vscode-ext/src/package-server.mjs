// One explicit isolated native packaging job. No REPL, macro evaluation,
// publisher, network bridge or automatically selected application.
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readToolchain, sha256 } from './toolchain.mjs';
import { literalDependencies } from './package-analysis.mjs';

if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Packaging requires external Node.js 24+');
const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  if (!['--runtime-root', '--source-root', '--manifest', '--mode', '--out', '--expected', '--expected-runtime'].includes(process.argv[i]) ||
      !process.argv[i + 1] || options.has(process.argv[i])) throw new Error('Invalid package job option');
  options.set(process.argv[i], process.argv[i + 1]);
}
async function main() {
  const root = resolve(options.get('--runtime-root')), source = resolve(options.get('--source-root'));
  const manifest = resolve(options.get('--manifest')), mode = options.get('--mode');
  if (!['inspect', 'build'].includes(mode) || mode === 'build' && !options.get('--out')) throw new Error('Invalid package job mode');
  const before = readToolchain(root);
  if (options.has('--expected-runtime') && options.get('--expected-runtime') !== before.fingerprint)
    throw new Error('Runtime changed since inspection; inspect again explicitly');
  const { prepareApplication, packageApplication } = await import(pathToFileURL(resolve(root, 'tools/package-app.mjs')).href);
  const prepared = await prepareApplication({ source, manifest });
  const analysis = await literalDependencies(prepared, root);
  const result = {
    name: prepared.name, version: prepared.version, entry: prepared.entry, args: prepared.args,
    source, runtime: before.fingerprint, bytes: prepared.total,
    files: prepared.files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
    notices: prepared.notices.map(({ path, size, sha256, text }) => ({ path, size, sha256,
      excerpt: text.slice(0, 4096), truncated: text.length > 4096 })),
    ...analysis,
  };
  result.fingerprint = sha256(JSON.stringify({ name: result.name, version: result.version, entry: result.entry,
    args: result.args, files: result.files, notices: result.notices.map(({ path, size, sha256 }) => ({ path, size, sha256 })) }));
  if (options.has('--expected') && options.get('--expected') !== result.fingerprint)
    throw new Error('Application inputs changed since inspection; inspect again explicitly');
  if (mode === 'build') {
    result.build = await packageApplication({ source, manifest, out: resolve(options.get('--out')) });
    // Re-read accepted bundle bytes rather than claiming the first preflight
    // was a filesystem snapshot. Source files may have changed between reads.
    const bundle = JSON.parse(await fs.readFile(resolve(result.build.out, 'application.json'), 'utf8'));
    if (JSON.stringify(bundle.files.map(({ path, size, sha256 }) => ({ path, size, sha256 }))) !== JSON.stringify(result.files) ||
        JSON.stringify(result.build.notices) !== JSON.stringify(result.notices.map(({ path, size, sha256 }) => ({ path, size, sha256 }))))
      throw new Error('Application inputs moved between inspection and packaging; output retained, not accepted');
  }
  if (readToolchain(root).fingerprint !== before.fingerprint) throw new Error('Runtime moved during package job');
  const text = JSON.stringify(result);
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('Package report exceeds 1 MiB');
  process.stdout.write(text + '\n');
}
main().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
