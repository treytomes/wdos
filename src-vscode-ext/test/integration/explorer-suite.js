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
  fs.writeFileSync(path.join(folder, 'benchmark.mjs'), "console.log('PHASE_MS 7'); console.log(JSON.stringify({maxRSSKiB:123}));");
  fs.writeFileSync(path.join(folder, 'wdos.project.json'), JSON.stringify({ format: 1, testSuites: [
    { name: 'Both fixtures', runner: 'pass.mjs', vm: 'mixed', files: ['sample.lisp'] },
    { name: 'Known failure', runner: 'fail.mjs', vm: 'compiled' },
    { name: 'Cancellation', runner: 'wait.mjs', vm: 'host' },
    { name: 'Known unsupported', runner: 'missing.mjs', vm: 'reference', unsupportedReason: 'Known synthetic fixture limitation' },
  ], benchmarks: [{
    name: 'Controlled fixture', runner: 'benchmark.mjs', vm: 'host', workload: 'finite synthetic integration fixture',
    methodology: 'Parser/UI fixture, no performance or memory claim',
    measurements: [
      { name: 'Phase time', kind: 'number', prefix: 'PHASE_MS ', unit: 'ms', scope: 'synthetic runner phase' },
      { name: 'RSS', kind: 'json-field', field: 'maxRSSKiB', unit: 'KiB', scope: 'synthetic runner memory' },
    ],
  }] }));
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  await vscode.commands.executeCommand('wdos.refreshTests');
  const discovered = await vscode.commands.executeCommand('wdos.testStatus');
  assert.equal(discovered.suites.length, 4);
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
  status = await vscode.commands.executeCommand('wdos.runBenchmarks', ['Controlled fixture']);
  assert.equal(status.benchmarkRecords.length, 1);
  assert.equal(status.benchmarkRecords[0].outcome, 'passed');
  assert.deepEqual(status.benchmarkRecords[0].measurements[0].values, [7]);
  const record = await vscode.commands.executeCommand('wdos.showBenchmarkReport', 'Controlled fixture');
  assert.equal(record.workload, 'finite synthetic integration fixture');
  assert.match(vscode.window.activeTextEditor.document.getText(), /synthetic runner memory/);
  status = await vscode.commands.executeCommand('wdos.runConfiguredTests', ['Known unsupported']);
  assert.equal(status.records.find(record => record.suite === 'Known unsupported').outcome, 'unsupported');
  console.log('wdos Test Explorer: discovery, selected mixed/compiled runs, failure locations/artifacts and cancellation passed.');
}
module.exports = { run };
