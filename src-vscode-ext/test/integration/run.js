'use strict';
const { runTests } = require('@vscode/test-electron');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
delete process.env.ELECTRON_RUN_AS_NODE;
async function main() {
  const root = process.env.OPENCODE_SESSION_ID ? '/tmp/opencode' : tmpdir();
  fs.mkdirSync(root, { recursive: true });
  const folder = fs.mkdtempSync(path.join(root, 'wdos-vscode-'));
  const profile = fs.mkdtempSync(path.join(root, 'wdos-vscode-profile-'));
  const cacheOnly = process.argv.includes('--preview-cache');
  const preview = process.argv.includes('--preview') || cacheOnly;
  const explorer = process.argv.includes('--explorer');
  const manifests = process.argv.includes('--manifests');
  const elizaPackage = process.argv.includes('--packaging-eliza');
  const packaging = process.argv.includes('--packaging') || elizaPackage;
  const publishing = process.argv.includes('--publishing');
  const notebooks = process.argv.includes('--notebooks');
  try {
    fs.writeFileSync(path.join(folder, 'sample.lisp'), '(define (square x)\n  "Square a number."\n  (begin (call-with-output-file "/home/value.txt" (lambda (out) (display (* x x) out))) (* x x)))\n(square 5)\n(when (main-module?) (call-with-output-file "/home/result.txt" (lambda (out) (display (square 12) out))))\n');
    fs.mkdirSync(path.join(folder, '.vscode'));
    fs.writeFileSync(path.join(folder, '.vscode/settings.json'), JSON.stringify({ 'wdos.nodePath': process.execPath }));
    if (preview || explorer || manifests || packaging || publishing || notebooks) fs.writeFileSync(path.join(folder, '.vscode/settings.json'), JSON.stringify({ 'wdos.nodePath': process.execPath, 'wdos.languageServer': false }));
    if (elizaPackage) {
      const repository = path.resolve(__dirname, '../../..'), source = path.resolve(repository, '../lisp-wdos');
      const manifest = JSON.parse(fs.readFileSync(path.join(repository, 'docs/applications/eliza.app.json'), 'utf8'));
      const { prepareApplication } = await import(require('node:url').pathToFileURL(path.join(repository, 'tools/package-app.mjs')).href);
      const prepared = await prepareApplication({ source, manifest: path.join(repository, 'docs/applications/eliza.app.json') });
      for (const file of prepared.files) {
        fs.mkdirSync(path.dirname(path.join(folder, file.path)), { recursive: true });
        fs.writeFileSync(path.join(folder, file.path), Buffer.from(file.base64, 'base64'));
      }
      const { diskBridge } = await import(require('node:url').pathToFileURL(path.join(repository, 'src/node/disk.mjs')).href);
      for (const name of manifest.notices ?? []) {
        const bytes = await diskBridge(source).read(name);
        fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
        fs.writeFileSync(path.join(folder, name), bytes);
      }
      // A harmless scratch edit demonstrates saved-source packaging without
      // changing the user's application or independent test fixtures.
      fs.appendFileSync(path.join(folder, 'nlp/eliza/init.lisp'), '\n; isolated extension workflow edit\n');
      fs.writeFileSync(path.join(folder, 'eliza.app.json'), JSON.stringify(manifest));
    }
    const options = {
      version: '1.90.0',
      extensionDevelopmentPath: path.join(__dirname, '../..'),
      extensionTestsPath: path.join(__dirname, cacheOnly ? 'cache-suite.js' : notebooks ? 'notebook-suite.js' : preview ? 'preview-suite.js' : explorer ? 'explorer-suite.js' : manifests ? 'manifest-suite.js' : packaging ? 'packaging-suite.js' : publishing ? 'publisher-suite.js' : 'suite.js'),
      extensionTestsEnv: { WDOS_TEST_PROFILE: profile, WDOS_TEST_NODE: process.execPath, WDOS_TEST_ELIZA_PACKAGE: elizaPackage ? '1' : '' },
      launchArgs: [folder, '--user-data-dir=' + profile, ...(preview ? ['--remote-debugging-port=0'] : []),
        '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--no-sandbox'],
    };
    await runTests(options);
    if (preview) await runTests({ ...options, extensionTestsPath: path.join(__dirname, 'cache-suite.js'),
      extensionTestsEnv: { ...options.extensionTestsEnv, WDOS_CACHE_RESTART: '1' } });
  } finally { fs.rmSync(folder, { recursive: true }); fs.rmSync(profile, { recursive: true }); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
