import { readFileSync, existsSync, readdirSync, lstatSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function fileManifest(root) {
  const files = {};
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const file = resolve(directory, name), stat = lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('runtime package contains a symlink: ' + file);
      if (stat.isDirectory()) visit(file);
      else if (name !== 'toolchain.json') files[relative(root, file).split(sep).join('/')] = sha256(readFileSync(file));
    }
  };
  visit(root);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}
export function readToolchain(root) {
  const config = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const runtime = sha256(readFileSync(resolve(root, 'assets/wasm/wdos-runtime.wasm')));
  const compiler = sha256(readFileSync(resolve(root, 'assets/wasm/wdos-compiler.wasm')));
  const manifest = resolve(root, 'toolchain.json');
  if (existsSync(manifest)) {
    const expected = JSON.parse(readFileSync(manifest, 'utf8'));
    const files = fileManifest(root);
    if (expected.schema !== 1 || expected.tooling !== 1 || JSON.stringify(files) !== JSON.stringify(expected.files)
      || expected.runtime !== runtime || expected.compiler !== compiler
      || expected.fingerprint !== sha256(JSON.stringify(files)))
      throw new Error('wdos runtime package fingerprint mismatch; rebuild/reinstall the extension');
    return expected;
  }
  return { schema: 1, tooling: 1, version: config.version, runtime, compiler, fingerprint: sha256(runtime + compiler) };
}
