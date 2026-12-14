/**
 * Tauri launcher paces: the environment handed to a desktop build.
 *
 * A Snap session can inject an old `libpthread` directly through the dynamic
 * linker or indirectly through GTK's module path, breaking both the app and
 * WebKit before any project code runs. The launcher filters those entries out;
 * these checks pin that behaviour so a future change cannot silently
 * reintroduce the symbol lookup error.
 *
 * Run by `npm run paces`, after the VFS checks.
 */

import assert from 'node:assert/strict';
import { beginCheck } from './paces-control.mjs';

import { cleanEnv } from './tauri.mjs';

/** @type {{ name: string, status: 'ok' | 'fail', error?: Error }[]} one entry per check */
const results = [];

/**
 * Run one check and record its outcome instead of throwing.
 *
 * @param {string} name what the check proves, printed beside the tally
 * @param {() => void | Promise<void>} fn the check itself; it throws on failure
 * @returns {Promise<void>} resolves once the outcome is recorded
 */
async function check(name, fn) {
  const finish = beginCheck(`tauri env / ${name}`);
  if (finish === null) return;
  try {
    await fn();
    results.push({ name, status: 'ok' });
  } catch (error) {
    results.push({
      name,
      status: 'fail',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  } finally {
    finish();
  }
}

await check('snap libraries are removed from LD_LIBRARY_PATH', () => {
  const env = cleanEnv({
    LD_LIBRARY_PATH: [
      '/usr/local/lib',
      '/snap/core20/current/lib/x86_64-linux-gnu',
      '/opt/vendor/lib',
    ].join(':'),
  });
  assert.equal(env.LD_LIBRARY_PATH, '/usr/local/lib:/opt/vendor/lib');
});

await check('XDG data and config paths keep system entries but drop Snap ones', () => {
  const env = cleanEnv({
    XDG_DATA_DIRS: [
      '/home/trey/snap/code/281/.local/share',
      '/snap/code/281/usr/share',
      '/usr/local/share',
      '/usr/share',
    ].join(':'),
    XDG_CONFIG_DIRS: '/snap/code/281/etc/xdg:/etc/xdg',
  });
  assert.equal(env.XDG_DATA_DIRS, '/usr/local/share:/usr/share');
  assert.equal(env.XDG_CONFIG_DIRS, '/etc/xdg');
});

await check('a preloaded snap libpthread is removed from LD_PRELOAD', () => {
  const env = cleanEnv({
    LD_PRELOAD: [
      '/usr/lib/x86_64-linux-gnu/libcanberra.so.0',
      '/snap/core20/current/lib/x86_64-linux-gnu/libpthread.so.0',
    ].join(' '),
  });
  assert.equal(env.LD_PRELOAD, '/usr/lib/x86_64-linux-gnu/libcanberra.so.0');
});

await check('Snap GTK and GIO module paths are removed', () => {
  const env = cleanEnv({
    GTK_MODULES: 'gail:atk-bridge',
    GTK_PATH: '/snap/code/281/usr/lib/x86_64-linux-gnu/gtk-3.0',
    GIO_MODULE_DIR: '/home/trey/snap/code/common/.cache/gio-modules',
    GSETTINGS_SCHEMA_DIR: '/home/trey/snap/code/281/.local/share/glib-2.0/schemas',
  });
  assert.equal(env.GTK_MODULES, 'gail:atk-bridge', 'normal modules are still requested');
  assert.equal('GTK_PATH' in env, false);
  assert.equal('GIO_MODULE_DIR' in env, false);
  assert.equal('GSETTINGS_SCHEMA_DIR' in env, false);
});

await check('empty linker variables are deleted and other variables survive', () => {
  const env = cleanEnv({
    HOME: '/home/trey',
    LD_LIBRARY_PATH: '/snap/core20/current/lib/x86_64-linux-gnu',
    LD_PRELOAD: '/snap/core20/current/lib/x86_64-linux-gnu/libpthread.so.0',
  });
  assert.equal(env.HOME, '/home/trey');
  assert.equal('LD_LIBRARY_PATH' in env, false);
  assert.equal('LD_PRELOAD' in env, false);
});

await check('cleaning does not mutate the original environment', () => {
  const original = {
    LD_LIBRARY_PATH: '/snap/core20/current/lib:/usr/lib',
    LD_PRELOAD: '/snap/core20/current/lib/libpthread.so.0',
  };
  const env = cleanEnv(original);
  assert.equal(original.LD_LIBRARY_PATH, '/snap/core20/current/lib:/usr/lib');
  assert.equal(original.LD_PRELOAD, '/snap/core20/current/lib/libpthread.so.0');
  assert.equal(env.LD_LIBRARY_PATH, '/usr/lib');
  assert.equal('LD_PRELOAD' in env, false);
});

/* ------------------------------------------------------------------- report */

const failed = results.filter((result) => result.status === 'fail');

console.log('\ntauri launcher paces');
for (const result of results) {
  const label = result.status === 'ok' ? 'ok  ' : 'FAIL';
  console.log(`  ${label} tauri env / ${result.name}`);
  if (result.error) {
    console.log(`       ${result.error.message.split('\n').join('\n       ')}`);
  }
}

console.log(`\n${results.length - failed.length} tauri launcher checks passed, ${failed.length} failed`);

if (failed.length > 0) process.exitCode = 1;
