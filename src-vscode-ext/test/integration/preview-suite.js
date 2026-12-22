'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(probe, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(label + ' timed out');
}
async function state(predicate, label, timeout) {
  let last;
  return until(async () => {
    const value = last = await vscode.commands.executeCommand('wdos.previewStatus');
    if (value?.state === 'failed') throw new Error(value.error || 'Preview failed');
    if (label.startsWith('real nlp/') && value?.state === 'debugger-input') throw new Error(label + ': ' + value.condition?.message);
    return predicate(value) && value;
  }, label, timeout).catch(error => { throw new Error(error.message + ': ' + JSON.stringify(last)); });
}
async function runOverlayRegression() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  const file = path.join(folder, 'overlay-regression.lisp');
  fs.writeFileSync(file, `(define overlay-frames 0) (define overlay-cleaned #f)
    (with-input-events '(key)
      (lambda ()
        (let ((overlay (make-display 'text)))
          (dynamic-wind (lambda () #f)
            (lambda ()
              (install-display! overlay 0)
              (let loop ()
                (set! overlay-frames (+ overlay-frames 1))
                (console-flush) (wait-frame)
                (loop)))
            (lambda ()
              (uninstall-display! overlay) (release-display! overlay)
              (set! overlay-cleaned #t))))))`);
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
  try {
    let result = await vscode.commands.executeCommand('wdos.runPreview', { file });
    assert.ok(!result?.error, result?.error);
    await state(value => value.state === 'running' && value.input === 'general' &&
      value.progress.calls > 50, 'foreground overlay frame progress');
    await vscode.commands.executeCommand('wdos.interruptPreview');
    const first = await state(value => value.state === 'debugger-input' &&
      value.restarts.includes('continue') && value.input === 'line', 'foreground overlay debugger');
    assert.equal(first.error, null);
    assert.equal(first.capabilities.writableSource, false);
    await vscode.commands.executeCommand('wdos.evaluatePreview', '(begin (unless (>= overlay-frames 3) (error "overlay frames did not advance")) (set! overlay-frames 4) overlay-frames)');
    await state(value => value.result?.value === '4' && value.input === 'line', 'overlay debugger evaluation');
    await vscode.commands.executeCommand('wdos.continuePreview');
    const continued = await state(value => value.input === 'general' && !value.condition, 'overlay continue');
    await state(value => value.progress.calls > continued.progress.calls + 20, 'overlay resumed calls');
    await vscode.commands.executeCommand('wdos.interruptPreview');
    await state(value => value.state === 'debugger-input' && value.input === 'line', 'overlay interrupt');
    await vscode.commands.executeCommand('wdos.evaluatePreview', '(> overlay-frames 4)');
    await state(value => value.result?.value === '#t', 'overlay continued frame progress');
    await vscode.commands.executeCommand('wdos.abortPreview');
    await state(value => value.state === 'prompt' && value.input === 'line', 'overlay abort cleanup');
    await vscode.commands.executeCommand('wdos.evaluatePreview', 'overlay-cleaned');
    await state(value => value.result?.value === '#t', 'overlay resources released');
    await vscode.commands.executeCommand('wdos.restartPreview');
    const restarted = await state(value => value.state === 'running' && value.input === 'general' &&
      value.progress.calls > 50, 'overlay restart');
    assert.ok(restarted.generation > first.generation);
    await vscode.commands.executeCommand('wdos.closePreview');

    // Production uses the same data-only overlay but has no debugger.
    const source = `(with-input-events '(key) (lambda ()
      (let ((overlay (make-display 'text)))
        (dynamic-wind (lambda () #f)
          (lambda () (install-display! overlay 0)
            (do ((i 0 (+ i 1))) ((= i 4)) (console-flush) (wait-frame)))
          (lambda () (uninstall-display! overlay) (release-display! overlay))))))`;
    const bytes = Buffer.from(source);
    const bundle = { format: 1, name: 'Overlay regression', version: '1', entry: 'main.lisp', args: [],
      files: [{ path: 'main.lisp', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') }] };
    fs.writeFileSync(path.join(folder, 'overlay-application.json'), JSON.stringify(bundle));
    const projectFile = path.join(folder, 'wdos.project.json');
    const originalProject = fs.existsSync(projectFile) ? fs.readFileSync(projectFile) : null;
    try {
      fs.writeFileSync(projectFile, JSON.stringify({ format: 1,
        applications: [{ name: 'Overlay regression', entry: 'main.lisp', profile: 'packaged-application', bundle: 'overlay-application.json' }] }));
      result = await vscode.commands.executeCommand('wdos.runPreview', { mode: 'production', application: 'Overlay regression' });
      assert.ok(!result?.error, result?.error);
      const complete = await state(value => value.mode === 'production' && value.state === 'complete', 'production overlay frame completion');
      assert.equal(complete.error, null);
      assert.equal(complete.debugger, 0);
      assert.equal(complete.capabilities.writableSource, false);
    } finally {
      if (originalProject) fs.writeFileSync(projectFile, originalProject);
      else fs.unlinkSync(projectFile);
    }
    console.log('Foreground text overlay: development frames/debugger/cleanup/restart and production completion passed.');
  } finally { await vscode.commands.executeCommand('wdos.closePreview'); }
}
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const extension = vscode.extensions.getExtension('treytomes.wdos');
  await extension.activate();
  await require('./cache-suite.js').run();
  await runOverlayRegression();
  const file = path.join(folder, 'preview.lisp');
  fs.writeFileSync(path.join(folder, 'init.lisp'), '(error "preview must not load personal init")');
  fs.writeFileSync(file, '(console-write-at! 1 1 "Actual wdos canvas") (define answer 42) (error "preview break")');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
  try {
    let result = await vscode.commands.executeCommand('wdos.runPreview', { file });
    assert.ok(result && !result.error, JSON.stringify(result));
    const first = await state(value => value.state === 'debugger-input' && value.input === 'line', 'preview debugger');
    assert.equal(first.capabilities.canvas, true);
    assert.equal(first.capabilities.writableSource, false);
    await vscode.commands.executeCommand('wdos.evaluatePreview', '(+ answer 1)');
    await state(value => value.result?.value === '43' && value.input === 'line', 'preview evaluation');
    await vscode.commands.executeCommand('wdos.abortPreview');
    await state(value => value.state === 'prompt' && value.input === 'line', 'preview abort');
    await vscode.commands.executeCommand('wdos.restartPreview');
    const restarted = await state(value => value.state === 'debugger-input' && value.input === 'line', 'preview restart');
    assert.ok(restarted.generation > first.generation);
    await vscode.commands.executeCommand('wdos.closePreview');

    fs.writeFileSync(file, `(define preview-copy-count 0) (with-input-events (lambda ()
      (set-display-mode! 0 'pixel)
      (fill-rect (display-layer 0) 10 10 60 60 color:light-red)
      (console-flush)
      (let loop () (let ((event (input-read-event 1000)))
        (when (and event (input-event-matches? event 'c '(ctrl) 'down))
          (set! preview-copy-count (+ preview-copy-count 1))
          (fill-rect (display-layer 0) 10 10 60 60 color:light-green)
          (console-flush))
        (unless (and event (input-event-matches? event 'q '() 'down)) (loop))))
      (set-display-mode! 0 'off)))`);
    result = await vscode.commands.executeCommand('wdos.runPreview', { file });
    assert.ok(result && !result.error, JSON.stringify(result));
    await state(value => value.input === 'general', 'graphics input owner');
    const inspect = action => new Promise((resolve, reject) => cp.execFile(process.env.WDOS_TEST_NODE,
      [path.join(__dirname, 'preview-cdp.mjs'), process.env.WDOS_TEST_PROFILE, action], { timeout: 15000 },
      (error, stdout, stderr) => error ? reject(new Error(stderr || error.message)) : resolve(JSON.parse(stdout))));
    const pixels = await inspect('pixels');
    assert.ok(pixels.width > 0 && pixels.height > 0);
    assert.deepEqual(pixels.pixel, [255, 85, 85, 255], 'the actual core renderer painted the pixel layer');
    await inspect('synthetic-ctrl-c');
    await until(async () => {
      const paint = await inspect('pixels');
      return paint.pixel.join(',') === '85,255,85,255';
    }, 'application Ctrl+C painted acknowledgement (no OS clipboard)');
    await inspect('synthetic-host-c');
    await state(value => value.state === 'debugger-input' && value.input === 'line', 'core Host+C interruption');
    await vscode.commands.executeCommand('wdos.evaluatePreview', 'preview-copy-count');
    await state(value => value.result?.value === '1' && value.input === 'line', 'ordinary Ctrl+C application ownership');
    await vscode.commands.executeCommand('wdos.continuePreview');
    await state(value => value.input === 'general', 'Host+C continue');
    await inspect('synthetic-audio');
    await state(value => value.audio === 'blocked' && value.error?.includes('genuine'), 'synthetic sound activation refusal');
    await inspect('enable-audio');
    await state(value => value.audio === 'ready', 'genuine Chromium sound activation without a test tone');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), { viewColumn: vscode.ViewColumn.Two });
    await state(value => value.state === 'stopped-hidden', 'hidden preview disposal');
    await vscode.commands.executeCommand('wdos.restartPreview');
    await state(value => value.input === 'general' && value.audio === 'blocked', 'fresh hidden-return VM/audio state');
    await inspect('key-q');
    await state(value => value.state === 'prompt' && value.input === 'line', 'native Chromium key delivery/cleanup');
    await vscode.commands.executeCommand('wdos.closePreview');

    const runtime = path.join(extension.extensionPath, 'runtime');
    fs.copyFileSync(path.join(runtime, 'docs/examples/console-ui.lisp'), path.join(folder, 'console-ui.lisp'));
    const dialogPath = path.join(folder, 'dialog.lisp');
    fs.writeFileSync(dialogPath, `(load "console-ui.lisp") (define preview-ui (ui-dialogs-application))
      (ui-open-dialog! preview-ui (ui-alert-dialog "Alert" "Preview modal" (lambda (app result) #f)))
      (ui-run! preview-ui)`);
    result = await vscode.commands.executeCommand('wdos.runPreview', { file: dialogPath });
    assert.ok(!result.error, result.error);
    const dialogStarted = Date.now();
    await state(value => value.input === 'general', 'console UI input owner', 60000);
    console.log('console UI preview input ready in ' + (Date.now() - dialogStarted) + 'ms');
    await vscode.commands.executeCommand('wdos.interruptPreview');
    await state(value => value.state === 'debugger-input' && value.input === 'line', 'dialog debugger');
    await vscode.commands.executeCommand('wdos.evaluatePreview', '(and (ui-modal preview-ui) #t)');
    await state(value => value.result?.value === '#t' && value.input === 'line', 'standard alert remains owned');
    await vscode.commands.executeCommand('wdos.continuePreview');
    await state(value => value.input === 'general', 'dialog continue');
    await vscode.commands.executeCommand('wdos.interruptPreview');
    await state(value => value.state === 'debugger-input' && value.input === 'line', 'dialog close debugger');
    await vscode.commands.executeCommand('wdos.evaluatePreview', '(begin (ui-close-dialog! preview-ui #f) (and (ui-modal preview-ui) #t))');
    await state(value => value.result?.value === '#f' && value.input === 'line', 'explicit modal cancel');
    await vscode.commands.executeCommand('wdos.closePreview');

    // Optional real application smoke: selected code/data only, never personal
    // init, images, installed datasets or local-only historical PDFs.
    const sibling = path.resolve(extension.extensionPath, '../..', 'lisp-wdos');
    if (fs.existsSync(path.join(sibling, 'nlp/eliza/init.lisp'))) {
      for (const name of ['eliza', 'vader']) fs.cpSync(path.join(sibling, 'nlp', name), path.join(folder, 'nlp', name), {
        recursive: true, filter: source => {
          const stat = fs.lstatSync(source);
          return !stat.isSymbolicLink() && (stat.isDirectory() || /\.(lisp|json|txt|tsv|md)$/i.test(source));
        },
      });
      for (const entry of ['nlp/eliza', 'nlp/eliza/authoring']) {
        result = await vscode.commands.executeCommand('wdos.runPreview', { file: path.join(folder, entry) });
        assert.ok(!result.error, result.error);
        // These actual applications compile many dependencies and load the full
        // VADER lexicons over the external Host relay, unlike the finite fixtures.
        const started = Date.now();
        await state(value => value.input === 'general', 'real ' + entry + ' preview', 60000);
        console.log(entry + ' preview input ready in ' + (Date.now() - started) + 'ms');
        await vscode.commands.executeCommand('wdos.closePreview');
      }
    }

    // Production uses already-packaged exact files, never this personal home.
    const source = '(console-write-at! 1 1 "Packaged canvas") (read-line)';
    const bytes = Buffer.from(source);
    const bundle = { format: 1, name: 'Preview fixture', version: '1', entry: 'main.lisp', args: [],
      files: [{ path: 'main.lisp', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') }] };
    fs.writeFileSync(path.join(folder, 'application.json'), JSON.stringify(bundle));
    fs.writeFileSync(path.join(folder, 'wdos.project.json'), JSON.stringify({ format: 1,
      applications: [{ name: 'Exact bundle', entry: 'main.lisp', profile: 'packaged-application', bundle: 'application.json' }] }));
    result = await vscode.commands.executeCommand('wdos.runPreview', { mode: 'production', application: 'Exact bundle' });
    assert.ok(!result.error, result.error);
    const production = await state(value => value.mode === 'production' && value.input === 'line', 'production preview');
    assert.equal(production.debugger, 0);
    assert.equal(production.capabilities.personalInit, false);
    await vscode.commands.executeCommand('wdos.closePreview');
    assert.equal(fs.readFileSync(path.join(folder, 'init.lisp'), 'utf8'), '(error "preview must not load personal init")');
    console.log('wdos live webview: real canvas Host, external compiled worker, debugger/evaluate/abort/restart and exact production bundle passed.');
  } finally { await vscode.commands.executeCommand('wdos.closePreview'); }
}
module.exports = { run, runOverlayRegression };
