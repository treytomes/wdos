/** Standard-library SFX tests: actual Lisp in both VMs, never UI or speakers. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, group, report } from './paces-fixtures.mjs';
import { typeLines } from './cog-transcripts.mjs';
import { RecordingAudioBackend } from '../src/os/audio-backend.js';
import { COG_SOUNDS, soundPath } from '../src/cog/sounds.js';

const fixture = readFileSync(new URL('../tests/sfx/recipe.sfx', import.meta.url), 'utf8');
const suite = readFileSync(new URL('../tests/sfx/test.lisp', import.meta.url), 'utf8');
const path = '/home/fixture.sfx';
const setup = ["(require 'sfx)"];
const root = fileURLToPath(new URL('../', import.meta.url));
group('standard-library SFX');
await check('bundled sound inventory, offline/page/site and editor packaging share all 15 assets', () => {
  const files = readdirSync(new URL('../assets/sounds/', import.meta.url)).filter(name => name.endsWith('.sfx')).sort();
  assert.equal(files.length, 15);
  assert.deepEqual(COG_SOUNDS.map(path => path.split('/').at(-1)).sort(), files);
  assert.equal(new Set(COG_SOUNDS.map(soundPath)).size, 15);
  const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  for (const path of COG_SOUNDS) {
    assert.ok(readFileSync(new URL('../' + path, import.meta.url), 'utf8').length <= 4096, path);
    assert.ok(worker.includes(`'./${path}'`), path + ' must be precached');
  }
  const page = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(page.includes('fetchTexts(COG_SOUNDS)'));
  assert.ok(page.includes('[soundPath(path), text]'));
  const site = readFileSync(new URL('../tools/build-site.mjs', import.meta.url), 'utf8');
  assert.ok(site.includes("cp(join(root, 'assets', 'sounds')"));
  const bundle = readFileSync(new URL('../src-vscode-ext/scripts/bundle.js', import.meta.url), 'utf8');
  assert.ok(bundle.includes("'assets/sounds'"));
  const runtime = readFileSync(new URL('../src-vscode-ext/src/runtime.mjs', import.meta.url), 'utf8');
  assert.ok(runtime.includes('COG_SOUNDS: sounds'));
  assert.ok(runtime.includes('soundPath(name)'));
});
await check('headless CLI ships and protects sounds without a sounds folder in its home mount', () => {
  const result = spawnSync(process.execPath, ['bin/wdos.mjs', '--timeout', '120000', 'tests/sounds/cli.lisp'],
    { cwd: root, encoding: 'utf8', timeout: 130000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '15 bundled sounds ready\n');
});
for (const compiled of [false, true]) {
  const vm = compiled ? 'compiled' : 'reference';
  await check(`${vm} bundled assets match generator, render quietly and stay read-only`, async () => {
    let backendCalls = 0;
    const text = await typeLines([
      '(load "/home/bundled-sound-tests.lisp")',
      '(define sound-result (run-tests/report))',
      '(and (> (cadr sound-result) 0) (= (car sound-result) (cadr sound-result)))',
    ], { compiled, boot: true, lib: true, files: {
      '/home/bundled-sound-tests.lisp': readFileSync(new URL('../tests/sounds/test.lisp', import.meta.url), 'utf8'),
      '/home/sounds-generator.lisp': readFileSync(new URL('../tools/sounds/make-sounds.lisp', import.meta.url), 'utf8'),
    }, audio: () => { backendCalls++; throw new Error('asset validation touched backend'); } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.equal(backendCalls, 0);
  });
  await check(`${vm} bundled power-on is data until explicitly played from usr`, async () => {
    const backend = new RecordingAudioBackend();
    const text = await typeLines([...setup, '77', '(sfx-play! "/usr/sounds/power-on.sfx")', '(= _ 77)',
      '(audio-stop-all!)'], { compiled, boot: true, lib: true, audio: () => backend });
    assert.doesNotMatch(text, /error:/u);
    assert.ok(text.includes('#t\n'), text);
    assert.deepEqual(backend.events.filter(e => e.kind === 'start').map(e => e.gain), [0.02]);
  });
  await check(`${vm} runtime-only Lisp suite loads without authoring/UI or device calls`, async () => {
    let backendCalls = 0;
    const text = await typeLines([
      '(load "/home/sfx-tests.lisp")',
      '(define sfx-result (run-tests/report))',
      '(and (> (cadr sfx-result) 0) (= (car sfx-result) (cadr sfx-result)))',
    ], { compiled, boot: true, lib: true, files: { '/home/sfx-tests.lisp': suite },
      audio: () => { backendCalls++; throw new Error('pure SFX test touched backend'); } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:|FAIL/u);
    assert.equal(backendCalls, 0);
  });
  await check(`${vm} quiet cached require and exact fixture PCM`, async () => {
    const text = await typeLines([...setup, '(define original-sfx sfx-load)', '77',
      "(require 'sfx)",
      `(and (= _ 77) (eq? original-sfx sfx-load) (equal? (audio-clip-samples (sfx->clip (sfx-load "${path}"))) #(32767 32767 -32768 -32768 32767 32767 -32768 -32768)))`,
    ], { compiled, boot: true, lib: true, files: { [path]: fixture } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.doesNotMatch(text, /error:/u);
  });
  await check(`${vm} explicit filename playback stored/override gain and owned tracked cleanup`, async () => {
    const backend = new RecordingAudioBackend();
    const text = await typeLines([...setup, '77', `(sfx-play! "${path}")`,
      '(= _ 77)', `(define voice (sfx-play-voice! "${path}" 0.04))`,
      '(audio-stop! voice)', '(audio-stop-all!)',
    ], { compiled, boot: true, lib: true, files: { [path]: fixture }, audio: () => backend });
    assert.doesNotMatch(text, /error:/u);
    assert.ok(text.includes('#t\n'), text);
    assert.deepEqual(backend.events.filter(e => e.kind === 'start').map(e => e.gain), [0.02, 0.04]);
    assert.equal(backend.voices.size, 0);
  });
  await check(`${vm} blocked playback refuses without deferred start`, async () => {
    const backend = new RecordingAudioBackend();
    backend.status = 'blocked';
    const text = await typeLines([...setup,
      `(guard (e (#t #t)) (sfx-play! "${path}") #f)`,
    ], { compiled, boot: true, lib: true, files: { [path]: fixture }, audio: () => backend });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.equal(backend.events.filter(e => e.kind === 'start').length, 0);
    backend.setState('ready');
    assert.equal(backend.events.filter(e => e.kind === 'start').length, 0);
  });
  await check(`${vm} filename playback plus pending input never duplicates admission`, async () => {
    const backend = new RecordingAudioBackend();
    const text = await typeLines([...setup,
      `(begin (sfx-play! "${path}") (call-with-input-file "/dev/console" read-line))`,
      'resume', '(audio-stop-all!)',
    ], { compiled, boot: true, lib: true, files: { [path]: fixture }, audio: () => backend });
    assert.doesNotMatch(text, /error:/u);
    assert.ok(text.includes('"resume"'), text);
    assert.equal(backend.events.filter(e => e.kind === 'start').length, 1);
  });
  await check(`${vm} tracked filename playback retains cleanup across pending replay`, async () => {
    const backend = new RecordingAudioBackend();
    const text = await typeLines([...setup,
      `(let ((voice (sfx-play-voice! "${path}"))) (let ((answer (call-with-input-file "/dev/console" read-line))) (audio-stop! voice) answer))`,
      'resume',
    ], { compiled, boot: true, lib: true, files: { [path]: fixture }, audio: () => backend });
    assert.doesNotMatch(text, /error:/u);
    assert.ok(text.includes('"resume"'), text);
    assert.equal(backend.events.filter(e => e.kind === 'start').length, 1);
    assert.equal(backend.voices.size, 0);
  });
  await check(`${vm} malformed files and invalid overrides never acquire a device`, async () => {
    let backendCalls = 0;
    const text = await typeLines([...setup,
      `(and (guard (e (#t #t)) (sfx-play! "${path}") #f) (guard (e (#t #t)) (sfx-play-voice! "/home/missing.sfx" +nan.0) #f))`,
    ], { compiled, boot: true, lib: true, files: { [path]: '#.(clear)' },
      audio: () => { backendCalls++; throw new Error('refused SFX touched backend'); } });
    assert.ok(text.endsWith('#t\n> '), text);
    assert.equal(backendCalls, 0);
  });
  await check(`${vm} optional SFX docstrings match documentation authority`, async () => {
    const source = readFileSync(new URL('../lib/documentation.lisp', import.meta.url), 'utf8');
    const entries = [...source.matchAll(/\((sfx-ref|sfx-validate|string->sfx|sfx-load|sfx->clip|sfx-play!|sfx-play-voice!) "Audio" procedure "([^"]*)"\s+"([^"]*)"\)/gu)];
    assert.equal(entries.length, 7);
    const text = await typeLines([...setup, ...entries.map(m =>
      `(equal? (documentation '${m[1]}) ${JSON.stringify(`${m[2]}\n${m[3]}`)})`)],
    { compiled, boot: true, lib: true });
    assert.doesNotMatch(text, /error:/u);
    assert.equal(text.match(/#t\n/gu)?.length, 7, text);
  });
}
report();
