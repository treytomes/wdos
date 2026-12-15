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
  try {
    fs.writeFileSync(path.join(folder, 'sample.lisp'), '(define (square x)\n  "Square a number."\n  (begin (call-with-output-file "/home/value.txt" (lambda (out) (display (* x x) out))) (* x x)))\n(square 5)\n(when (main-module?) (call-with-output-file "/home/result.txt" (lambda (out) (display (square 12) out))))\n');
    fs.mkdirSync(path.join(folder, '.vscode'));
    fs.writeFileSync(path.join(folder, '.vscode/settings.json'), JSON.stringify({ 'wdos.nodePath': process.execPath }));
    await runTests({
      version: '1.90.0',
      extensionDevelopmentPath: path.join(__dirname, '../..'),
      extensionTestsPath: path.join(__dirname, 'suite.js'),
      launchArgs: [folder, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--no-sandbox'],
    });
  } finally { fs.rmSync(folder, { recursive: true }); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
