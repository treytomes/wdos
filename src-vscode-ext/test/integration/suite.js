'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function bounded(promise, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' timed out')), 15000);
  })]); }
  finally { clearTimeout(timer); }
}
async function until(probe, label = 'VS Code integration') {
  const deadline = Date.now() + 20000;
  for (let n = 0; n < 100 && Date.now() < deadline; n++) {
    let timer;
    try {
      const value = await Promise.race([probe(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ': VS Code provider did not answer within 5 seconds')), 5000);
      })]);
      if (value) return;
    } finally { clearTimeout(timer); }
    await sleep(100);
  }
  throw new Error(label + ' timed out');
}
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const extension = vscode.extensions.getExtension('treytomes.wdos');
  assert.ok(extension, 'wdos extension discovered');
  console.log('wdos integration: activate');
  await extension.activate();
  const doc = await vscode.workspace.openTextDocument(path.join(folder, 'sample.lisp'));
  await vscode.window.showTextDocument(doc);
  assert.equal(doc.languageId, 'wdos');
  console.log('wdos integration: language providers');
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
  console.log('wdos integration: terminal execution');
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
  repl.dispose(); // Validate the debugger in a fresh execution host, not alongside a retained PTY VM.
  const debugPath = path.join(folder, 'debug.lisp');
  fs.writeFileSync(debugPath, '(define answer 42)\n(error "integration break")');
  const debugReplies = new Set();
  const debugTracker = vscode.debug.registerDebugAdapterTrackerFactory('wdos', {
    createDebugAdapterTracker() {
      return {
        onDidSendMessage(message) {
          if (message.type === 'response' && message.success
              && ['launch', 'configurationDone', 'stackTrace', 'evaluate', 'wdos/invokeRestart', 'disconnect'].includes(message.command))
            debugReplies.add(message.command);
        },
        onError(error) { console.log('DAP error', error.message); },
        onExit(code, signal) { console.log('DAP exit', code, signal); },
      };
    },
  });
  assert.ok(await vscode.debug.startDebugging(vscode.workspace.workspaceFolders[0], {
    type: 'wdos', request: 'launch', name: 'wdos integration', program: debugPath,
  }));
  console.log('wdos integration: debugger');
  await until(async () => {
    try { return (await vscode.debug.activeDebugSession?.customRequest('stackTrace', { threadId: 1 }))?.stackFrames.length > 0; }
    catch { return false; }
  });
  const session = vscode.debug.activeDebugSession;
  assert.equal((await session.customRequest('evaluate', { expression: '(+ answer 1)', context: 'repl' })).result, '43');
  await session.customRequest('wdos/invokeRestart', { name: 'abort' });
  await until(async () => !vscode.debug.activeDebugSession, 'debugger termination');
  debugTracker.dispose();
  for (const command of ['launch', 'configurationDone', 'stackTrace', 'evaluate', 'wdos/invokeRestart', 'disconnect'])
    assert.ok(debugReplies.has(command), 'successful DAP ' + command + ' response');
  console.log('wdos integration: debugger completed; six DAP responses verified');
  const macroPath = path.join(folder, 'macro.lisp');
  fs.writeFileSync(macroPath, '(define-syntax twice (syntax-rules () ((_ e) (+ e e))))\n(twice 3)\n');
  const macro = await vscode.workspace.openTextDocument(macroPath);
  console.log('wdos integration: macro hover');
  const editor = await vscode.window.showTextDocument(macro);
  editor.selection = new vscode.Selection(1, 3, 1, 3);
  await until(async () => (await vscode.commands.executeCommand('vscode.executeHoverProvider', macro.uri, new vscode.Position(1, 3)))?.length > 0, 'macro hover');
  await vscode.commands.executeCommand('wdos.expandMacro');
  assert.ok(vscode.window.visibleTextEditors.some((item) => item.document.isUntitled && item.document.getText().includes('(+ 3 3)')));
  const badPath = path.join(folder, 'bad.lisp');
  fs.writeFileSync(badPath, '(if)');
  const bad = await vscode.workspace.openTextDocument(badPath);
  await vscode.window.showTextDocument(bad);
  await until(async () => vscode.languages.getDiagnostics(bad.uri).some((item) =>
    item.source === 'wdos compiler' && item.range.start.character === 0 && /cadr|pair/.test(item.message)));
  await vscode.commands.executeCommand('wdos.openManual');
  console.log('wdos integration: project reload');
  const sourceRoot = path.join(folder, 'project');
  fs.mkdirSync(path.join(sourceRoot, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, 'init.lisp'), '(error "fresh runs must skip personal init")');
  fs.writeFileSync(path.join(sourceRoot, 'helper.lisp'), '(define (helper) "project sibling")');
  const freshPath = path.join(sourceRoot, 'nested/main.lisp');
  fs.writeFileSync(freshPath, '(require "../helper.lisp") (display (helper))');
  fs.writeFileSync(path.join(folder, 'wdos.project.json'), JSON.stringify({ format: 1, sourceRoot: 'project',
    applications: [{ name: 'Fresh smoke', entry: 'nested/main.lisp', profile: 'clean-test' }] }));
  await vscode.commands.executeCommand('wdos.reloadProject');
  let info;
  await until(async () => {
    info = await vscode.commands.executeCommand('wdos.showProjectInfo');
    return info?.project?.sourceRoot === sourceRoot && info.index.lazy;
  });
  assert.equal(info.index.limits.dependencyFiles, 200);
  assert.equal(info.host.canvas, false);
  const result = await bounded(vscode.commands.executeCommand('wdos.runProject', 'Fresh smoke'), 'Project run');
  assert.ok(result && !result.error, JSON.stringify(result));
  assert.equal(result.exit, 0);
  assert.ok(vscode.window.terminals.some((terminal) => terminal.name === 'wdos Fresh smoke'));
  const previewPath = path.join(sourceRoot, 'preview.lisp');
  fs.writeFileSync(previewPath, '(console-write-at! 1 1 "Real canvas preview") (define answer 42) (error "preview break")');
  const launched = await bounded(vscode.commands.executeCommand('wdos.runPreview', { file: previewPath }), 'Preview launch');
  console.log('wdos integration: preview launched', JSON.stringify(launched));
  assert.ok(launched && !launched.error, JSON.stringify(launched));
  await until(async () => {
    const state = await vscode.commands.executeCommand('wdos.previewStatus');
    if (state.state === 'failed') throw new Error('Preview failed: ' + state.error);
    return state.state === 'debugger-input' && state.input === 'line' && state.debugger === 1 && state.capabilities.canvas;
  });
  await vscode.commands.executeCommand('wdos.evaluatePreview', '(+ answer 1)');
  await until(async () => (await vscode.commands.executeCommand('wdos.previewStatus')).result?.value === '43');
  await vscode.commands.executeCommand('wdos.closePreview');
  for (const terminal of vscode.window.terminals) if (terminal.name === 'wdos REPL') terminal.dispose();
  console.log('wdos VS Code language, references, rename, signatures, debugging, diagnostics, macro expansion, project reload/fresh execution, runtime and manual checks passed.');
}
module.exports = { run };
