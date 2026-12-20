'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const code = (id, source) => ({ id, kind: 'code', language: 'wdos', source });
function text(cell) { return cell.outputs.flatMap(output => output.items.map(item => Buffer.from(item.data).toString())).join(''); }
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  const file = path.join(folder, 'experiment.lispnb');
  fs.writeFileSync(file, JSON.stringify({ format: 1, cells: [
    { id: 'story', kind: 'markdown', source: '# Exact narrative\n\nλ 😀' },
    code('define', '(define x 40)\n(display "hello\\n")\nx'),
    code('use', '(+ x 2)'), code('input', '(call-with-input-file "/dev/console" read-line)'), code('future', '(define future-ran #t)'),
  ] }));
  const document = await vscode.workspace.openNotebookDocument(vscode.Uri.file(file));
  await vscode.window.showNotebookDocument(document);
  assert.equal(document.notebookType, 'wdos-lisp-notebook');
  assert.equal(document.cellAt(0).document.getText(), '# Exact narrative\n\nλ 😀');
  assert.equal((await vscode.commands.executeCommand('wdos.notebookStatus', document)).state, 'not-started');
  await vscode.commands.executeCommand('notebook.selectKernel', { id: 'wdos-lisp', extension: 'treytomes.wdos' });
  async function execute(start, end, book = document) {
    await vscode.commands.executeCommand('notebook.cell.execute', { document: book.uri, ranges: [{ start, end }] });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const status = await vscode.commands.executeCommand('wdos.notebookStatus', book);
      if (status.state === 'stopped' || status.state === 'idle' && !status.queued) return status;
      await pause(25);
    }
    throw new Error('Notebook execution did not settle.');
  }
  const initial = await execute(1, 3);
  assert.equal(initial.order, 2);
  assert.match(text(document.cellAt(1)), /hello\n40/); assert.match(text(document.cellAt(2)), /42/);
  assert.equal(document.cellAt(2).executionSummary.executionOrder, 2);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.cellAt(2).document.uri, new vscode.Range(0, 0, 0, 7), '(+ x 3)');
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  const stale = await vscode.commands.executeCommand('wdos.notebookStatus', document);
  assert.equal(stale.cells[2].stale, true);
  await execute(2, 3);
  assert.match(text(document.cellAt(2)), /43/);
  assert.equal((await execute(3, 5)).state, 'stopped');
  assert.equal(document.cellAt(4).executionSummary?.executionOrder, undefined, 'queued source never becomes input');
  assert.match(text(document.cellAt(3)), /does not support application input/);
  const restarted = await vscode.commands.executeCommand('wdos.restartNotebook', document);
  assert.equal(restarted.order, 0); assert.equal(restarted.cells[1].stale, true);
  const failed = await execute(2, 3);
  assert.equal(failed.cells[2].success, false, 'restart does not replay x definition');
  assert.match(text(document.cellAt(2)), /unbound variable/);
  await document.save();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.cells.map(cell => cell.id), ['story', 'define', 'use', 'input', 'future']);
  assert.equal(saved.cells[2].source, '(+ x 3)');
  assert.ok(saved.cells.every(cell => !Object.hasOwn(cell, 'outputs')));
  // Images appear below later cells of the same persistent VM; no preview page.
  const pictures = document.cellCount;
  await appendCells([
    `(let ((d (make-display 'pixel))) (resize-display! d 32 16) (clear! d color:blue)
       (notebook-image! d) (clear! d color:red) (notebook-image! d) (release-display! d))`,
    '(display "second picture\\n") (let ((i (make-image 2 2 color:green))) (notebook-image! i) (release-image! i)) 7',
  ]);
  await execute(pictures, pictures + 2);
  const pngs = index => document.cellAt(index).outputs.flatMap(output => output.items.filter(item => item.mime === 'image/png'));
  assert.equal(pngs(pictures).length, 2); assert.equal(pngs(pictures + 1).length, 1);
  assert.match(text(document.cellAt(pictures + 1)), /second picture\n7/);
  for (const item of [...pngs(pictures), ...pngs(pictures + 1)])
    assert.deepEqual([...item.data.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.notDeepEqual(pngs(pictures)[0].data, pngs(pictures)[1].data, 'distinct captured states, not a live source');
  const pictureStatus = await vscode.commands.executeCommand('wdos.notebookStatus', document);
  assert.deepEqual(pictureStatus.cells[pictures].images.map(image => [image.width, image.height]), [[32, 16], [32, 16]]);
  assert.equal(pictureStatus.cells[pictures + 1].images.length, 1);
  const helperPosition = document.cellAt(pictures).document.positionAt(document.cellAt(pictures).document.getText().indexOf('notebook-image!') + 5);
  const helperHovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', document.cellAt(pictures).document.uri, helperPosition);
  assert.ok(helperHovers.some(hover => hover.contents.some(content => (content.value || '').includes('notebook-only explicit PNG'))));
  const stalePicture = new vscode.WorkspaceEdit(), pictureDoc = document.cellAt(pictures).document;
  stalePicture.insert(pictureDoc.uri, pictureDoc.positionAt(pictureDoc.getText().length), '\n; edited without replay');
  await vscode.workspace.applyEdit(stalePicture);
  assert.equal((await vscode.commands.executeCommand('wdos.notebookStatus', document)).cells[pictures].stale, true);
  assert.equal(pngs(pictures).length, 2, 'historical snapshot remains without re-evaluation');
  await document.save();
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).cells.every(cell => !Object.hasOwn(cell, 'outputs')));
  // Independent native notebook/controller sessions, not only Runtime objects.
  const otherFile = path.join(folder, 'independent.lispnb');
  fs.writeFileSync(otherFile, JSON.stringify({ format: 1, cells: [code('lookup', 'x'), code('define', '(define x 99) x')] }));
  const other = await vscode.workspace.openNotebookDocument(vscode.Uri.file(otherFile));
  await vscode.window.showNotebookDocument(other);
  await vscode.commands.executeCommand('notebook.selectKernel', { id: 'wdos-lisp', extension: 'treytomes.wdos' });
  assert.equal((await execute(0, 1, other)).cells[0].success, false);
  await execute(1, 2, other);
  assert.match(text(other.cellAt(1)), /99/);
  await vscode.window.showNotebookDocument(document);
  await execute(1, 3);
  assert.match(text(document.cellAt(2)), /43/, 'other notebook did not change x');

  async function appendCells(sources) {
    const edit = new vscode.WorkspaceEdit();
    edit.set(document.uri, [vscode.NotebookEdit.insertCells(document.cellCount, sources.map((source, index) => {
      const data = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, source, 'wdos');
      data.metadata = { id: 'extra-' + document.cellCount + '-' + index }; return data;
    }))]);
    assert.equal(await vscode.workspace.applyEdit(edit), true);
  }
  async function waitStatus(predicate) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const value = await vscode.commands.executeCommand('wdos.notebookStatus', document);
      if (predicate(value)) return value;
      await pause(20);
    }
    throw new Error('Native notebook lifecycle did not reach expected state.');
  }
  const start = document.cellCount;
  await appendCells(['(let loop () (loop))', '(define future-ran #t)']);
  const waiting = vscode.commands.executeCommand('notebook.cell.execute', { document: document.uri, ranges: [{ start, end: start + 2 }] });
  await waitStatus(status => status.state === 'running' && status.queued === 1);
  await vscode.commands.executeCommand('notebook.cell.cancelExecution', { document: document.uri, ranges: [{ start: start + 1, end: start + 2 }] });
  await waitStatus(status => status.state === 'running' && status.queued === 0);
  await vscode.commands.executeCommand('notebook.cell.cancelExecution', { document: document.uri, ranges: [{ start, end: start + 1 }] });
  await waiting;
  assert.equal((await waitStatus(status => status.state === 'stopped')).state, 'stopped');
  assert.equal(document.cellAt(start + 1).executionSummary?.executionOrder, undefined);

  await vscode.commands.executeCommand('wdos.restartNotebook', document);
  await execute(1, 2);
  const timed = '(let ((start (get-internal-real-time))) (let loop () (if (< (- (get-internal-real-time) start) 600) (begin (wait-frame) (loop))))) (set! x 55) x';
  const delayed = document.cellCount;
  await appendCells([timed, '(set! x 99)']);
  const running = vscode.commands.executeCommand('notebook.cell.execute', { document: document.uri, ranges: [{ start: delayed, end: delayed + 2 }] });
  await waitStatus(status => status.state === 'running' && status.queued === 1);
  const change = new vscode.WorkspaceEdit(), sourceDoc = document.cellAt(delayed).document;
  change.replace(sourceDoc.uri, new vscode.Range(sourceDoc.positionAt(0), sourceDoc.positionAt(sourceDoc.getText().length)), '(set! x 66) x');
  const queuedDoc = document.cellAt(delayed + 1).document;
  change.replace(queuedDoc.uri, new vscode.Range(queuedDoc.positionAt(0), queuedDoc.positionAt(queuedDoc.getText().length)), '(set! x 88)');
  assert.equal(await vscode.workspace.applyEdit(change), true);
  await running;
  await waitStatus(status => status.state === 'idle');
  assert.match(text(document.cellAt(delayed)), /Stale result/);
  assert.equal((await vscode.commands.executeCommand('wdos.notebookStatus', document)).cells[delayed].stale, true);
  assert.equal(document.cellAt(delayed + 1).executionSummary?.executionOrder, undefined, 'changed queued cell was skipped');
  await execute(2, 3);
  assert.match(text(document.cellAt(2)), /58/, 'running source snapshot executed, not replacement');

  const deleted = document.cellCount;
  await appendCells([timed]);
  const deleting = vscode.commands.executeCommand('notebook.cell.execute', { document: document.uri, ranges: [{ start: deleted, end: deleted + 1 }] });
  await waitStatus(status => status.state === 'running');
  const remove = new vscode.WorkspaceEdit();
  remove.set(document.uri, [vscode.NotebookEdit.deleteCells(new vscode.NotebookRange(deleted, deleted + 1))]);
  assert.equal(await vscode.workspace.applyEdit(remove), true);
  await deleting;
  assert.equal((await waitStatus(status => status.state === 'stopped')).state, 'stopped', 'VS Code cancels an executing cell when deleting it');
  await vscode.commands.executeCommand('wdos.stopNotebook', document);
  assert.equal((await vscode.commands.executeCommand('wdos.notebookStatus', document)).state, 'stopped');
  await document.save();
  // Real language-client notebook-cell registration and compiler import context.
  fs.writeFileSync(path.join(folder, 'notebook-helper.lisp'), '(define (double n) (* n 2))');
  const languageFile = path.join(folder, 'language.lispnb');
  fs.writeFileSync(languageFile, JSON.stringify({ format: 1, cells: [
    code('language', '(require "notebook-helper.lisp")\n(double 21)\n(call-with-output-file "/home/no-auto" (lambda (p) (display "no" p)))\n(if)'),
  ] }));
  await vscode.workspace.getConfiguration('wdos').update('languageServer', true, vscode.ConfigurationTarget.Workspace);
  const languageBook = await vscode.workspace.openNotebookDocument(vscode.Uri.file(languageFile));
  await vscode.window.showNotebookDocument(languageBook);
  const source = languageBook.cellAt(0).document;
  const deadline = Date.now() + 20000;
  let locations, diagnostics;
  while (Date.now() < deadline) {
    locations = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', source.uri, new vscode.Position(1, 3));
    diagnostics = vscode.languages.getDiagnostics(source.uri);
    if (locations?.some(location => (location.uri || location.targetUri).fsPath.endsWith('notebook-helper.lisp'))
      && diagnostics.some(diagnostic => diagnostic.range.start.line === 3)) break;
    await pause(50);
  }
  assert.ok(locations?.some(location => (location.uri || location.targetUri).fsPath.endsWith('notebook-helper.lisp')));
  assert.ok(diagnostics.some(diagnostic => diagnostic.range.start.line === 3));
  assert.equal(fs.existsSync(path.join(folder, 'no-auto')), false, 'compiler diagnostics never execute notebook cells');
  assert.equal((await vscode.commands.executeCommand('wdos.notebookStatus', languageBook)).state, 'not-started');
  await vscode.commands.executeCommand('wdos.newNotebook');
  const fresh = vscode.window.activeNotebookEditor.notebook;
  assert.equal(fresh.uri.scheme, 'untitled');
  assert.equal(fresh.cellCount, 2);
  assert.ok(fresh.getCells().every(cell => typeof cell.metadata.id === 'string'));
  assert.equal((await vscode.commands.executeCommand('wdos.notebookStatus', fresh)).state, 'not-started');
  // Do not keep an unsaved test document open or force a save dialog.
  const empty = new vscode.WorkspaceEdit();
  empty.set(fresh.uri, [vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(0, fresh.cellCount), [])]);
  await vscode.workspace.applyEdit(empty);
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('wdos native notebook: serialization, inline PNG/owned-display snapshots in later cells, two-VM isolation, shared order, queued/running cancellation, stale edit/delete, input refusal, restart, transient outputs and language-client context passed.');
}
module.exports = { run };
