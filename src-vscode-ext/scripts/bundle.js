// Build in a fresh owned staging directory, verify the seed and source
// snapshot, then replace only the documented generated output directories.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const esbuild = require('esbuild');
const { fileManifest, sha256 } = require('../src/toolchain.mjs');
const { analyzeSnapshot } = require('../src/runtime.mjs');
const root = path.resolve(__dirname, '..');
const repository = path.resolve(root, '..');
const inputs = ['src', 'lib', 'usr/util', 'usr/games', 'assets/wasm', 'assets/fonts', 'assets/sounds', 'assets/images', 'LICENSES', 'docs/examples'];
const extraFiles = ['tools/package-app.mjs', 'public/icons/icon-192.png', 'public/icons/icon-512.png'];
function inputManifest() {
  const files = { 'package.json': sha256(fs.readFileSync(path.join(repository, 'package.json'))) };
  for (const name of inputs) for (const [file, hash] of Object.entries(fileManifest(path.join(repository, name))))
    files[name + '/' + file] = hash;
  for (const name of extraFiles) {
    let current = repository;
    for (const part of name.split('/')) {
      current = path.join(current, part);
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Packager runtime symlink refused: ' + name);
    }
    files[name] = sha256(fs.readFileSync(current));
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}
function packageOf(input) {
  const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input.split(path.sep).join('/'));
  return match && { name: match[2], folder: path.join(root, match[1]) };
}
async function main() {
  const generated = cp.spawnSync(process.execPath, [path.join(root, 'scripts/generate.mjs'), '--check'], { cwd: root, encoding: 'utf8' });
  if (generated.error || generated.status !== 0) throw new Error('Editor metadata is stale; run npm run generate.\n' + generated.stderr);
  const checked = cp.spawnSync(process.execPath, [path.join(repository, 'tools/build-compiler.mjs'), '--check'], { cwd: repository, encoding: 'utf8' });
  if (checked.error || checked.status !== 0) throw new Error('Compiler seed is stale; run npm run compiler.\n' + checked.stdout + checked.stderr);
  const atlas = cp.spawnSync(process.execPath, [path.join(repository, 'tools/make-font-atlas.mjs')], { cwd: repository, encoding: 'utf8' });
  if (atlas.error || atlas.status !== 0) throw new Error('Font atlas generation failed.\n' + atlas.stderr);
  const stage = fs.mkdtempSync(path.join(root, '.wdos-extension-build-'));
  const installed = [];
  try {
    const expected = inputManifest();
    const runtime = path.join(stage, 'runtime'), dist = path.join(stage, 'dist');
    fs.mkdirSync(runtime); fs.mkdirSync(dist);
    for (const name of inputs) fs.cpSync(path.join(repository, name), path.join(runtime, name), { recursive: true });
    fs.copyFileSync(path.join(repository, 'package.json'), path.join(runtime, 'package.json'));
    for (const name of extraFiles) {
      fs.mkdirSync(path.dirname(path.join(runtime, name)), { recursive: true });
      fs.copyFileSync(path.join(repository, name), path.join(runtime, name));
    }
    const files = fileManifest(runtime);
    if (JSON.stringify(expected) !== JSON.stringify(files) || JSON.stringify(expected) !== JSON.stringify(inputManifest()))
      throw new Error('Runtime sources changed while packaging; retry the build.');
    const manifest = {
      schema: 1, tooling: 1, version: JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'))).version,
      runtime: files['assets/wasm/wdos-runtime.wasm'], compiler: files['assets/wasm/wdos-compiler.wasm'],
      files, fingerprint: sha256(JSON.stringify(files)),
    };
    fs.writeFileSync(path.join(runtime, 'toolchain.json'), JSON.stringify(manifest, null, 2) + '\n');
    const probe = 'untitled:package-tooling-probe';
    await analyzeSnapshot({ entry: probe, documents: [{ uri: probe, source: '', imports: {} }] }, { root: runtime });
    fs.cpSync(path.join(repository, 'docs/manual'), path.join(stage, 'manual'), { recursive: true });
    const checkedMetadata = cp.spawnSync(process.execPath, [path.join(root, 'scripts/generate.mjs'), '--check'], { cwd: root, encoding: 'utf8' });
    if (checkedMetadata.error || checkedMetadata.status !== 0) throw new Error('Documentation changed while packaging; retry the build.');
    for (const name of ['notebook-images.mjs', 'notebook-server.mjs', 'notebook-session.mjs', 'notebook-format.js', 'package-server.mjs', 'package-analysis.mjs', 'test-runner.cjs', 'preview-server.mjs', 'preview-wire.js', 'preview-cache-config.js', 'preview-cache-admission.mjs', 'preview-cache-store.mjs', 'preview-cache-codec.mjs', 'project.js', 'project-execution.mjs', 'runtime.mjs', 'node-worker.mjs', 'language.mjs', 'semantics.mjs', 'server.mjs', 'debug-session.mjs', 'debug-server.mjs', 'source-worker.mjs', 'source-pool.mjs', 'analysis-queue.mjs', 'toolchain.mjs', 'memory-quota.mjs', 'builtins.js'])
      fs.copyFileSync(path.join(root, 'src', name), path.join(dist, name));
    // Shared Node helpers live in the verified runtime tree in a package.
    fs.writeFileSync(path.join(dist, 'preview-cache-routing.mjs'),
      fs.readFileSync(path.join(root, 'src/preview-cache-routing.mjs'), 'utf8')
        .replace('../../src/fs/listing.js', '../runtime/src/fs/listing.js'));
    const managerFile = path.join(dist, 'preview-cache-manager.mjs');
    fs.writeFileSync(managerFile, fs.readFileSync(path.join(root, 'src/preview-cache-manager.mjs'), 'utf8')
      .replace('../../src/node/disk.mjs', '../runtime/src/node/disk.mjs'));
    for (const name of ['preview-cache-store.mjs', 'preview-cache-codec.mjs']) {
      const file = path.join(dist, name);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('../../src/os/png.js', '../runtime/src/os/png.js'));
    }
    const hostFile = path.join(dist, 'runtime.mjs');
    fs.writeFileSync(hostFile, fs.readFileSync(hostFile, 'utf8')
      .replace('../../src/node/disk.mjs', '../runtime/src/node/disk.mjs')
       .replace('../../src/fs/path.js', '../runtime/src/fs/path.js'));
    const imageFile = path.join(dist, 'notebook-images.mjs');
    fs.writeFileSync(imageFile, fs.readFileSync(imageFile, 'utf8').replace('../../src/os/png.js', '../runtime/src/os/png.js'));
    await esbuild.build({ absWorkingDir: root, entryPoints: ['src/forms.js'], outfile: path.join(dist, 'forms.js'),
      bundle: true, platform: 'node', format: 'cjs', target: 'node24' });
    await esbuild.build({ absWorkingDir: root, entryPoints: ['src/preview-page.js'], outfile: path.join(dist, 'preview-page.js'),
      bundle: true, platform: 'browser', format: 'iife', target: 'chrome124' });
    const result = await esbuild.build({ absWorkingDir: root, entryPoints: ['src/extension.js'],
      outfile: path.join(dist, 'extension.js'), bundle: true, platform: 'node', format: 'cjs', target: 'node20',
      external: ['vscode'], metafile: true, logLevel: 'warning' });
    const packages = new Map();
    for (const input of Object.keys(result.metafile.inputs)) {
      const pkg = packageOf(input); if (!pkg) continue;
      const version = JSON.parse(fs.readFileSync(path.join(pkg.folder, 'package.json'))).version;
      packages.set(pkg.name + '@' + version, { ...pkg, version });
    }
    const notices = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8'), texts = [];
    for (const pkg of [...packages.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!notices.includes('| ' + pkg.name + ' | ' + pkg.version + ' |')) throw new Error('Missing license notice: ' + pkg.name + '@' + pkg.version);
      const license = fs.readdirSync(pkg.folder).find((name) => /^licen[cs]e(\.(txt|md))?$/i.test(name));
      if (!license) throw new Error('Missing license file: ' + pkg.name);
      texts.push(pkg.name + '@' + pkg.version + '\n\n' + fs.readFileSync(path.join(pkg.folder, license), 'utf8'));
    }
    fs.writeFileSync(path.join(dist, 'THIRD-PARTY-LICENSES.txt'), texts.join('\n\n') + '\n');
    fs.writeFileSync(path.join(dist, 'meta.json'), JSON.stringify(result.metafile, null, 2));
    for (const name of ['runtime', 'manual', 'dist']) {
      const destination = path.join(root, name), previous = path.join(stage, 'previous-' + name);
      if (fs.existsSync(destination)) fs.renameSync(destination, previous);
      try { fs.renameSync(path.join(stage, name), destination); }
      catch (error) { if (fs.existsSync(previous)) fs.renameSync(previous, destination); throw error; }
      installed.push(name);
    }
    console.log('Bundled wdos compiler tools; verified toolchain ' + manifest.fingerprint);
  } catch (error) {
    for (const name of installed.reverse()) {
      fs.renameSync(path.join(root, name), path.join(stage, 'failed-' + name));
      const previous = path.join(stage, 'previous-' + name);
      if (fs.existsSync(previous)) fs.renameSync(previous, path.join(root, name));
    }
    throw error;
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
