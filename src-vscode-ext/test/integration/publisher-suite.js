'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath, log = path.join(folder, 'mock-publisher.jsonl');
  fs.writeFileSync(path.join(folder, 'main.lisp'), '(display "fixture only")');
  fs.writeFileSync(path.join(folder, 'fixture.app.json'), JSON.stringify({
    format: 1, name: 'Synthetic fixture', version: '1', entry: 'main.lisp', files: ['main.lisp'],
  }));
  fs.writeFileSync(path.join(folder, 'publish-app.mjs'), `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n');
    console.log('Synthetic publisher fixture: no gh/git, network or actual publication');`);
  fs.writeFileSync(path.join(folder, 'wdos.project.json'), JSON.stringify({ format: 1,
    packages: [{ name: 'Fixture', manifest: 'fixture.app.json' }],
    publishers: [{ name: 'Fixture publisher', runner: 'publish-app.mjs', package: 'Fixture',
      repository: 'test-owner/test-site', appName: 'Test Application' }] }));
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  assert.equal((await vscode.commands.executeCommand('wdos.buildPackage', { package: 'Fixture' })).outcome, 'passed');
  const refused = await vscode.commands.executeCommand('wdos.publishPackage', { publisher: 'Fixture publisher', confirmed: true });
  assert.ok(refused.error && /options/.test(refused.error), 'public API cannot bypass confirmation');
  const premature = await vscode.commands.executeCommand('wdos.publishPackage', { publisher: 'Fixture publisher' });
  assert.ok(premature.error && /dry-run/.test(premature.error));
  assert.ok(!fs.existsSync(log));
  // VS Code1.90's extension-test mode deliberately refuses modal dialogs.
  // Production must retain that refusal, not manufacture test authorization.
  const dry = await vscode.commands.executeCommand('wdos.publisherDryRun', { publisher: 'Fixture publisher' });
  assert.match(dry.error, /DialogService: refused to show dialog in tests/);
  assert.match(dry.error, /test-owner\/test-site\/test-application/);
  const status = await vscode.commands.executeCommand('wdos.publisherStatus');
  assert.equal(status.plans.length, 1);
  assert.equal(status.plans[0].outcome, 'prepared');
  assert.equal(status.plans[0].runs.length, 0);
  assert.ok(!fs.existsSync(log), 'dialog refusal never launches the publisher');
  assert.ok((await vscode.commands.executeCommand('wdos.publishPackage', { publisher: 'Fixture publisher' })).error);
  await vscode.commands.executeCommand('wdos.showPublisherReport');
  assert.match(vscode.window.activeTextEditor.document.getText(), /Target: test-owner\/test-site\/test-application/);
  console.log('Publisher fixture: actual VS Code configuration/build/local plan, target-bearing modal refusal and no API bypass passed; no runner/GitHub/git/network issued.');
}
module.exports = { run };
