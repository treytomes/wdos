'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
async function until(probe, label) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const result = await probe(); if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(label + ' timed out');
}
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  fs.writeFileSync(path.join(folder, 'wdos.project.json'), '{"format":1}');
  const file = path.join(folder, 'fixture.app.json');
  fs.writeFileSync(file, JSON.stringify({ format: 1, name: 'Fixture', version: '1',
    entry: 'main.lisp', files: ['main.lisp'], unknownField: true }, null, 2));
  const extension = vscode.extensions.getExtension('treytomes.wdos');
  await extension.activate();
  const document = await vscode.workspace.openTextDocument(file);
  await vscode.window.showTextDocument(document);
  await until(() => vscode.languages.getDiagnostics(document.uri).some(item => /unknownField/.test(item.message)), 'source manifest schema diagnostics');
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), '{\n  \n}');
  await vscode.workspace.applyEdit(edit);
  const completion = await until(async () => {
    const result = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', document.uri, new vscode.Position(1, 2));
    return result?.items?.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === 'files') && result;
  }, 'source manifest completion');
  for (const name of ['entry', 'notices', 'version'])
    assert.ok(completion.items.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === name), name);
  assert.ok(!fs.existsSync(path.join(folder, 'application.json')), 'JSON tooling never builds a bundle');
  console.log('wdos source manifest: actual VS Code JSON shape diagnostics/completion, no packaging or publication passed.');
}
module.exports = { run };
