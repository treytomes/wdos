'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(probe) {
  for (let n = 0; n < 100; n++) { if (await probe()) return; await sleep(100); }
  throw new Error('VS Code integration timed out');
}
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const extension = vscode.extensions.getExtension('treytomes.wdos');
  assert.ok(extension, 'wdos extension discovered');
  await extension.activate();
  const doc = await vscode.workspace.openTextDocument(path.join(folder, 'sample.lisp'));
  await vscode.window.showTextDocument(doc);
  assert.equal(doc.languageId, 'wdos');
  for (const name of ['runFile', 'startRepl', 'sendToRepl', 'expandMacro', 'openManual'])
    assert.ok((await vscode.commands.getCommands()).includes('wdos.' + name));
  await until(async () => {
    const found = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, new vscode.Position(3, 3));
    return found?.some((entry) => (entry.uri || entry.targetUri)?.fsPath === doc.uri.fsPath);
  });
  const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', doc.uri, new vscode.Position(3, 3));
  assert.match(hovers.map((hover) => hover.contents.map((value) => value.value || value).join('\n')).join('\n'), /Square a number/);
  const references = await vscode.commands.executeCommand('vscode.executeReferenceProvider', doc.uri, new vscode.Position(0, 16));
  assert.ok(references.length >= 3, 'compiler-backed lexical references');
  const rename = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', doc.uri, new vscode.Position(0, 16), 'input');
  assert.ok(rename.get(doc.uri).length >= 3, 'safe rename returns edits without applying them');
  const signature = await vscode.commands.executeCommand('vscode.executeSignatureHelpProvider', doc.uri, new vscode.Position(3, 9), ' ');
  assert.match(signature.signatures[0].label, /square.*x/);
  await vscode.commands.executeCommand('wdos.runFile');
  assert.ok(vscode.window.terminals.some((terminal) => terminal.name === 'wdos REPL'));
  assert.equal(fs.readFileSync(path.join(folder, 'result.txt'), 'utf8'), '144', 'Run File executes the entry guard in compiled wdos');
  const repl = vscode.window.terminals.find((terminal) => terminal.name === 'wdos REPL');
  await sleep(100);
  repl.sendText('(squa', false);
  repl.sendText('\x00', false);
  repl.sendText(' 8)', true);
  await until(async () => fs.readFileSync(path.join(folder, 'value.txt'), 'utf8') === '64');
  await sleep(100);
  repl.sendText('(square 8)', false);
  repl.sendText('\x1b[1;5D', false);
  repl.sendText('\x1b[1;5D', false);
  repl.sendText('\x1b[3~', false);
  repl.sendText('9', false);
  repl.sendText('\x05', false);
  repl.sendText('', true);
  await until(async () => fs.readFileSync(path.join(folder, 'value.txt'), 'utf8') === '81');
  const debugPath = path.join(folder, 'debug.lisp');
  fs.writeFileSync(debugPath, '(define answer 42)\n(error "integration break")');
  assert.ok(await vscode.debug.startDebugging(vscode.workspace.workspaceFolders[0], {
    type: 'wdos', request: 'launch', name: 'wdos integration', program: debugPath,
  }));
  await until(async () => {
    try { return (await vscode.debug.activeDebugSession?.customRequest('stackTrace', { threadId: 1 }))?.stackFrames.length > 0; }
    catch { return false; }
  });
  const session = vscode.debug.activeDebugSession;
  assert.equal((await session.customRequest('evaluate', { expression: '(+ answer 1)', context: 'repl' })).result, '43');
  await session.customRequest('wdos/invokeRestart', { name: 'abort' });
  await until(async () => !vscode.debug.activeDebugSession);
  const macroPath = path.join(folder, 'macro.lisp');
  fs.writeFileSync(macroPath, '(define-syntax twice (syntax-rules () ((_ e) (+ e e))))\n(twice 3)\n');
  const macro = await vscode.workspace.openTextDocument(macroPath);
  const editor = await vscode.window.showTextDocument(macro);
  editor.selection = new vscode.Selection(1, 3, 1, 3);
  await until(async () => (await vscode.commands.executeCommand('vscode.executeHoverProvider', macro.uri, new vscode.Position(1, 3)))?.length > 0);
  await vscode.commands.executeCommand('wdos.expandMacro');
  assert.ok(vscode.window.visibleTextEditors.some((item) => item.document.isUntitled && item.document.getText().includes('(+ 3 3)')));
  const badPath = path.join(folder, 'bad.lisp');
  fs.writeFileSync(badPath, '(if)');
  const bad = await vscode.workspace.openTextDocument(badPath);
  await vscode.window.showTextDocument(bad);
  await until(async () => vscode.languages.getDiagnostics(bad.uri).some((item) =>
    item.source === 'wdos compiler' && item.range.start.character === 0 && /cadr|pair/.test(item.message)));
  await vscode.commands.executeCommand('wdos.openManual');
  for (const terminal of vscode.window.terminals) if (terminal.name === 'wdos REPL') terminal.dispose();
  console.log('wdos VS Code language, references, rename, signatures, debugging, diagnostics, macro expansion, runtime and manual checks passed.');
}
module.exports = { run };
