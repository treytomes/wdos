'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
async function until(probe, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe(); if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(label + ' timed out');
}
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const eliza = process.env.WDOS_TEST_ELIZA_PACKAGE === '1';
  fs.writeFileSync(path.join(folder, 'init.lisp'), '(error "personal init must not ship")');
  fs.writeFileSync(path.join(folder, 'main.lisp'), '(display "Packaged fixture") (read-line)');
  fs.writeFileSync(path.join(folder, 'NOTICE.txt'), 'Independent fixture notice');
  fs.writeFileSync(path.join(folder, 'fixture.app.json'), JSON.stringify({ format: 1,
    name: 'Fixture application', version: '1', entry: 'main.lisp', files: ['main.lisp'], notices: ['NOTICE.txt'] }));
  fs.writeFileSync(path.join(folder, 'wdos.project.json'), JSON.stringify({ format: 1,
    packages: [{ name: 'Fixture package', manifest: 'fixture.app.json' },
      ...(eliza ? [{ name: 'ELIZA scratch package', manifest: 'eliza.app.json' }] : [])] }));
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  const inspected = await vscode.commands.executeCommand('wdos.inspectPackage', { package: 'Fixture package' });
  assert.equal(inspected.outcome, 'passed', inspected.error);
  assert.equal(inspected.result.files.length, 1);
  assert.ok(!fs.existsSync(path.join(folder, 'build')));
  const built = await vscode.commands.executeCommand('wdos.buildPackage', { package: 'Fixture package' });
  assert.equal(built.outcome, 'passed', built.error);
  assert.ok(fs.existsSync(path.join(built.out, 'index.html')));
  assert.ok(built.result.build.shipping.some(file => file.path === 'notices.html'));
  assert.doesNotMatch(fs.readFileSync(path.join(built.out, 'application.json'), 'utf8'), /personal init/);
  assert.match(vscode.window.activeTextEditor.document.getText(), /EXACT SHIPPING INVENTORY/);
  // Preview uses the accepted receipt and frozen runtime, not mutable output.
  fs.writeFileSync(path.join(built.out, 'application.json'), '{}');
  const preview = await vscode.commands.executeCommand('wdos.previewBuiltPackage', 'Fixture package');
  assert.ok(!preview.error, preview.error);
  const state = await until(async () => {
    const value = await vscode.commands.executeCommand('wdos.previewStatus');
    if (value.state === 'failed') throw new Error(value.error);
    return value.mode === 'production' && value.input === 'line' && value;
  }, 'accepted package production preview');
  assert.equal(state.debugger, 0); assert.equal(state.audio, 'unavailable');
  await vscode.commands.executeCommand('wdos.closePreview');
  fs.writeFileSync(path.join(folder, 'main.lisp'), '(load "missing.lisp")');
  const advisory = await vscode.commands.executeCommand('wdos.inspectPackage', { package: 'Fixture package' });
  assert.equal(advisory.outcome, 'passed');
  assert.ok(advisory.result.warnings.some(item => item.kind === 'missing'));
  assert.equal(fs.readFileSync(path.join(folder, 'init.lisp'), 'utf8'), '(error "personal init must not ship")');
  if (eliza) {
    const extension = vscode.extensions.getExtension('treytomes.wdos');
    const smoke = await new Promise((resolve, reject) => cp.execFile(process.env.WDOS_TEST_NODE,
      [path.join(__dirname, 'package-smoke.mjs'), path.join(extension.extensionPath, 'runtime'), folder, path.join(folder, 'nlp/eliza')],
      { timeout: 130000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => error ? reject(new Error((stderr || error.message) + '\n' + stdout)) : resolve(stdout)));
    assert.match(smoke, /Goodbye/);
    const actual = await vscode.commands.executeCommand('wdos.buildPackage', { package: 'ELIZA scratch package', allowWarnings: true });
    assert.equal(actual.outcome, 'passed', actual.error);
    console.log('ELIZA package advisory warnings: ' + JSON.stringify(actual.result.warnings));
    assert.ok(actual.result.files.some(file => file.path === 'nlp/vader/vader_lexicon.txt'));
    assert.ok(actual.result.notices.some(file => file.path === 'nlp/vader/LICENSE.txt'));
    const started = await vscode.commands.executeCommand('wdos.previewBuiltPackage', 'ELIZA scratch package');
    assert.ok(!started.error, started.error);
    let last;
    await until(async () => {
      const value = await vscode.commands.executeCommand('wdos.previewStatus');
      last = value;
      if (value.state === 'failed') throw new Error(value.error);
      if (value.transport?.lastFault) throw new Error(JSON.stringify(value.transport));
      return value.mode === 'production' && value.input === 'general' && value.progress?.frameTicks === 2;
    }, 'actual ELIZA packaged chat', 60000).catch(error => { throw new Error(error.message + ': ' + JSON.stringify(last)); });
    await vscode.commands.executeCommand('wdos.closePreview');
    console.log('ELIZA scratch edit / compiled EOF smoke / exact package / real production chat preview passed; no publishing.');
  }
  console.log('wdos packaging: real preflight, exact fresh output, notices/inventory, frozen accepted production preview and advisory missing dependencies passed.');
}
module.exports = { run };
