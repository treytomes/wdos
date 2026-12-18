'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  fs.writeFileSync(path.join(folder, 'pass.mjs'), "console.log('Reference: retained independent result'); console.log('Compiled: retained independent result');");
  fs.writeFileSync(path.join(folder, 'fail.mjs'), "console.error('at '+process.cwd()+'/sample.lisp:3:1'); process.exitCode=1;");
  fs.writeFileSync(path.join(folder, 'wait.mjs'), "setInterval(()=>{},100);");
  fs.writeFileSync(path.join(folder, 'wdos.project.json'), JSON.stringify({ format: 1, testSuites: [
    { name: 'Both fixtures', runner: 'pass.mjs', vm: 'mixed', files: ['sample.lisp'] },
    { name: 'Known failure', runner: 'fail.mjs', vm: 'compiled' },
    { name: 'Cancellation', runner: 'wait.mjs', vm: 'host' },
  ] }));
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  await vscode.commands.executeCommand('wdos.refreshTests');
  const discovered = await vscode.commands.executeCommand('wdos.testStatus');
  assert.equal(discovered.suites.length, 3);
  assert.equal(discovered.records.length, 0, 'discovery executes nothing');
  let status = await vscode.commands.executeCommand('wdos.runConfiguredTests', ['Both fixtures']);
  assert.ok(!status.error, status.error);
  assert.equal(status.records.length, 1);
  const passed = status.records[0];
  assert.equal(passed.outcome, 'passed'); assert.equal(passed.vm, 'mixed');
  assert.equal(passed.evidence.length, 2);
  assert.ok(passed.sources['sample.lisp']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(passed.directory, 'result.json'))).outcome, 'passed');
  status = await vscode.commands.executeCommand('wdos.runConfiguredTests', ['Known failure']);
  const failed = status.records.find(record => record.suite === 'Known failure');
  assert.equal(failed.outcome, 'failed'); assert.equal(failed.location.line, 2);
  const pending = vscode.commands.executeCommand('wdos.runConfiguredTests', ['Cancellation']);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await vscode.commands.executeCommand('wdos.testStatus')).active) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await vscode.commands.executeCommand('wdos.cancelTests');
  status = await pending;
  assert.equal(status.records.find(record => record.suite === 'Cancellation').outcome, 'cancelled');
  assert.ok(fs.existsSync(failed.directory), 'later runs preserve failed artifacts');
  console.log('wdos Test Explorer: discovery, selected mixed/compiled runs, failure locations/artifacts and cancellation passed.');
}
module.exports = { run };
