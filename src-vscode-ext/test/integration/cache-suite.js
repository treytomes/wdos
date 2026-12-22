'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
async function until(probe, label, timeout = 60000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(label + ' timed out: ' + JSON.stringify(last));
}
async function run() {
  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  await vscode.extensions.getExtension('treytomes.wdos').activate();
  const projectFile = path.join(folder, 'wdos.project.json'), file = path.join(folder, 'private-cache-fixture.lisp');
  const original = fs.existsSync(projectFile) ? fs.readFileSync(projectFile) : null;
  fs.writeFileSync(projectFile, JSON.stringify({ format: 1, previewCache: { directory: 'cache' } }));
  fs.writeFileSync(file, `(define cache-generated 0)
    (define (cache-image name ink)
      (let ((path (string-append "/home/cache/" name)))
        (if (file-exists? path) (load-image path)
          (let ((image (make-image 512 2048 ink)))
            (save-image image path) (set! cache-generated (+ cache-generated 1)) image))))
    (with-input-events '(key) (lambda ()
      (let ((opaque #f) (alpha #f))
        (dynamic-wind (lambda () #f)
          (lambda ()
            (set! opaque (cache-image "opaque.png" (color 34 87 129 255)))
            (set! alpha (cache-image "alpha.png" (color 201 43 119 127)))
            (set-display-mode! 0 'pixel)
            (clear! (display-layer 0) (color 0 0 0 255))
            (draw-image (display-layer 0) opaque 10 10 128 128)
            (draw-image (display-layer 0) alpha 160 10 128 128)
            (console-flush)
            (let loop () (let ((event (input-read-event 1000)))
              (unless (and event (input-event-matches? event 'q '() 'down)) (loop)))))
          (lambda () (when opaque (release-image! opaque)) (when alpha (release-image! alpha))
            (set-display-mode! 0 'off))))))`);
  const hash = name => crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, name))).digest('hex');
  const before = Object.fromEntries(['wdos.project.json', 'private-cache-fixture.lisp'].map(name => [name, hash(name)]));
  const inspect = (action = 'cache-frame') => new Promise((resolve, reject) => cp.execFile(process.env.WDOS_TEST_NODE,
    [path.join(__dirname, 'preview-cdp.mjs'), process.env.WDOS_TEST_PROFILE, action], { timeout: action === 'cache-admission' ? 75000 : 15000 },
    (error, stdout, stderr) => error ? reject(new Error(stderr || error.message)) : resolve(JSON.parse(stdout))));
  async function ready(warm) {
    let last;
    const state = await until(async () => {
      last = await vscode.commands.executeCommand('wdos.previewStatus');
      if (last?.state === 'failed' || last?.state === 'debugger-input')
        throw new Error('Cache fixture failed: ' + JSON.stringify(last));
      return last?.input === 'general' && last.cache?.enabled &&
        (warm ? last.cache.privateHits >= 4 && last.cache.commits === 0 : last.cache.commits === 2) && last;
    }, 'private PNG ' + (warm ? 'warm' : 'cold') + ' preview').catch(e => { throw new Error(e.message + ': ' + JSON.stringify(last)); });
    const frame = await until(async () => {
      const value = await inspect();
      return value && JSON.stringify(value.pixel) === '[34,87,129,255]' &&
        JSON.stringify(value.alpha) === '[100,21,59,255]' && value;
    }, 'private PNG native frame', 30000);
    return { state, frame };
  }
  try {
    const processRestart = process.env.WDOS_CACHE_RESTART === '1';
    const result = await vscode.commands.executeCommand('wdos.runPreview', { file });
    assert.ok(!result?.error, result?.error);
    const first = await ready(processRestart);
    if (!processRestart) {
      fs.writeFileSync(path.join(folder, '.native-cache-frame.json'), JSON.stringify(first.frame));
      await vscode.commands.executeCommand('wdos.closePreview');
      await vscode.commands.executeCommand('wdos.runPreview', { file });
      const reopened = await ready(true);
      assert.deepEqual(reopened.frame, first.frame,
        'exact opaque/translucent complete composed frame equality: ' + JSON.stringify({ cold: first.frame, warm: reopened.frame }));
      await vscode.commands.executeCommand('wdos.restartPreview');
      const restarted = await ready(true);
      assert.ok(restarted.state.generation > reopened.state.generation);
      assert.deepEqual(restarted.frame, first.frame);
    } else assert.deepEqual(first.frame, JSON.parse(fs.readFileSync(path.join(folder, '.native-cache-frame.json'), 'utf8')));
    if (!processRestart) {
      // Positive source read and pre-buffer size refusal; neither is a private
      // cache seed used to establish the cold/warm persistence checks above.
      const { encodePng } = await import(require('node:url').pathToFileURL(path.resolve(__dirname, '../../../src/os/png.js')).href);
      fs.writeFileSync(path.join(folder, 'native-source.png'), encodePng({ width: 8, height: 8, data: new Uint8ClampedArray(256) }));
      fs.writeFileSync(path.join(folder, 'native-oversized.png'), Buffer.alloc(4 * 1024 * 1024 + 1));
      const sourceHashes = Object.fromEntries(['native-source.png', 'native-oversized.png'].map(name => [name, hash(name)]));
      const probe = await inspect('cache-admission');
      assert.equal(probe.nativeBroker, true);
      assert.equal(probe.thirdSourceBytes, 0);
      assert.equal(probe.unacceptedChargesRetained, true);
      assert.equal(probe.oversizedSourceGrant, 1);
      for (const [name, value] of Object.entries(sourceHashes)) assert.equal(hash(name), value);
      assert.equal(fs.existsSync(path.join(folder, 'new-source.lisp')), false);
      console.log('Native cache/source/tmp admission and cancelled-charge probe: ' + JSON.stringify(probe));
      fs.writeFileSync(path.join(folder, '.native-cache-admission.json'), JSON.stringify(probe));
    }
    assert.equal(fs.existsSync(path.join(folder, 'cache')), false, 'no physical source cache directory');
    for (const [name, value] of Object.entries(before)) assert.equal(hash(name), value);
    console.log('Private PNG cache: ' + (processRestart ? 'process-restart warm' : 'generated cold/panel reopen/generation restart') +
      ' persistence, source hashes and exact native frame passed.');
  } finally {
    await vscode.commands.executeCommand('wdos.closePreview');
    if (original) fs.writeFileSync(projectFile, original); else fs.unlinkSync(projectFile);
  }
}
module.exports = { run };
