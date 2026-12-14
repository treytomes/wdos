/** Persistent user settings and their display behavior, without a browser. */
import assert from 'node:assert/strict';
import { DEFAULT_USER_CONFIG } from '../src/config.js';
import { TextDisplay } from '../src/display/text.js';
import { MemoryProvider } from '../src/fs/providers/memory.js';
import { OpfsProvider } from '../src/fs/providers/opfs.js';
import { createRoot } from '../src/fs/root.js';
import { OPEN, STATUS } from '../src/fs/status.js';
import { createHomeDisk } from '../src/os/disk.js';
import { loadUserConfig, parseUserConfig, USER_CONFIG_MAX_BYTES, USER_CONFIG_PATH } from '../src/os/user-config.js';
import { addFile, store } from './opfs-fake.mjs';
import { ATLAS, check, group, makeKeyboard, pageOf, report } from './paces-fixtures.mjs';

/**
 * @param {import('../src/fs/vfs.js').Vfs} vfs tree
 * @param {string | Uint8Array} source settings bytes
 * @returns {Promise<void>} once written
 */
async function writeConfig(vfs, source) {
  const bytes = typeof source === 'string' ? new TextEncoder().encode(source) : source;
  const fd = await vfs.open(USER_CONFIG_PATH, OPEN.write | OPEN.create | OPEN.truncate);
  assert.ok(fd >= 0);
  assert.equal(await vfs.write(fd, bytes), bytes.length);
  assert.equal(await vfs.close(fd), 0);
}

group('user configuration');

await check('missing settings use eight-column stops without creating a file', async () => {
  const vfs = createRoot();
  assert.deepEqual(await loadUserConfig(vfs), { config: DEFAULT_USER_CONFIG, warnings: [] });
  assert.equal(await vfs.open(USER_CONFIG_PATH, OPEN.read), STATUS.notFound);
  assert.equal(vfs.openHandles, 0);
});

await check('four-column and eight-column settings are valid, and invalid values use defaults', () => {
  for (const tabWidth of [1, 4, 8, 16]) {
    assert.deepEqual(parseUserConfig({ 'tab-width': tabWidth }), { config: { 'tab-width': tabWidth }, warnings: [] });
  }
  for (const tabWidth of [0, -1, 2.5, '4', true, null, Number.MAX_SAFE_INTEGER + 1]) {
    const result = parseUserConfig({ 'tab-width': tabWidth });
    assert.equal(result.config['tab-width'], 8);
    assert.match(result.warnings.join(' '), /tab-width/u);
  }
  for (const data of [null, [], 'text', 4]) assert.match(parseUserConfig(data).warnings.join(' '), /JSON object/u);
  const extra = parseUserConfig({ 'tab-width': 4, typo: 1 });
  assert.equal(extra.config['tab-width'], 4);
  assert.match(extra.warnings.join(' '), /unknown setting "typo"/u);
  assert.deepEqual(parseUserConfig({}), { config: { 'tab-width': 8 }, warnings: [] });
  const oldSpelling = parseUserConfig({ tabWidth: 4 });
  assert.equal(oldSpelling.config['tab-width'], 8);
  assert.match(oldSpelling.warnings.join(' '), /unknown setting/u);
});

await check('settings survive a new machine tree on the same home disk', async () => {
  const home = new MemoryProvider();
  const first = createRoot({ home });
  await writeConfig(first, '{"tab-width":4}');
  assert.deepEqual(await loadUserConfig(first), { config: { 'tab-width': 4 }, warnings: [] });
  const next = createRoot({ home });
  assert.deepEqual(await loadUserConfig(next), { config: { 'tab-width': 4 }, warnings: [] });
  assert.equal(first.openHandles, 0);
  assert.equal(next.openHandles, 0);
});

await check('async storage is read and closed before settings are applied', async () => {
  const disk = store();
  addFile(disk, '.wdos.json').data = new TextEncoder().encode('{"tab-width":4}');
  const vfs = createRoot({ home: new OpfsProvider({ root: disk }) });
  assert.deepEqual(await loadUserConfig(vfs), { config: { 'tab-width': 4 }, warnings: [] });
  assert.equal(vfs.openHandles, 0);
});

await check('settings come from the restored home folder, not the store it replaced', async () => {
  const store = new MemoryProvider();
  const vfs = createRoot({ home: store });
  await writeConfig(vfs, '{"tab-width":8}');
  const folder = new MemoryProvider();
  await writeConfig(createRoot({ home: folder }), '{"tab-width":4}');
  const disk = createHomeDisk({
    vfs, storeLine: 'store\n',
    backend: {
      canChoose: true,
      recall: async () => ({ provider: folder, name: 'chosen' }),
      choose: async () => ({ provider: folder, name: 'chosen' }),
      reconnect: async () => ({ provider: folder, name: 'chosen' }),
      forget: async () => {},
    },
  });
  await disk.start();
  assert.equal((await loadUserConfig(vfs)).config['tab-width'], 4);
  await disk.useStore();
  assert.equal((await loadUserConfig(vfs)).config['tab-width'], 8);
});

await check('bad JSON, UTF-8, oversized files and directory paths do not prevent boot or leak handles', async () => {
  const vfs = createRoot();
  for (const source of ['{', 'null', '{"tab-width":0}', ' '.repeat(USER_CONFIG_MAX_BYTES + 1),
    new Uint8Array([0xff])]) {
    await writeConfig(vfs, source);
    const result = await loadUserConfig(vfs);
    assert.equal(result.config['tab-width'], 8);
    assert.ok(result.warnings.length > 0);
    assert.ok(result.warnings.every((warning) => warning.startsWith(`${USER_CONFIG_PATH}:`)));
    assert.equal(vfs.openHandles, 0);
  }
  assert.equal(await vfs.remove(USER_CONFIG_PATH), 0);
  assert.equal(await vfs.mkdir(USER_CONFIG_PATH), 0);
  const result = await loadUserConfig(vfs);
  assert.equal(result.config['tab-width'], 8);
  assert.ok(result.warnings.length > 0);
  assert.equal(vfs.openHandles, 0);
});

await check('read failures close the file and use defaults without overwriting user data', async () => {
  class FailingRead extends MemoryProvider {
    /** @returns {number} a simulated I/O failure */
    read() { return STATUS.invalid; }
  }
  const home = new FailingRead();
  const vfs = createRoot({ home });
  await writeConfig(vfs, '{"tab-width":4}');
  const result = await loadUserConfig(vfs);
  assert.equal(result.config['tab-width'], 8);
  assert.match(result.warnings.join(' '), /cannot read settings/u);
  assert.equal(vfs.openHandles, 0);
});

await check('configured four-column stops govern output, editing, wrapping and masks', async () => {
  const vfs = createRoot();
  await writeConfig(vfs, '{"tab-width":4}');
  const { config } = await loadUserConfig(vfs);
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window });
  text.layout(pageOf(80, 36));
  text.tabWidth = config['tab-width'];
  text.print('a\tc\tz\n');
  assert.equal(text.cell(0, 0), 'a');
  assert.equal(text.cell(4, 0), 'c');
  assert.equal(text.cell(8, 0), 'z');
  const pending = text.input({ prompt: '> ', value: 'a\tc' });
  assert.equal(text.column, 5);
  assert.equal(text.cell(4, 1), 'c');
  keyboard.key('ArrowLeft');
  assert.equal(text.column, 4);
  keyboard.key('ArrowLeft');
  assert.equal(text.column, 3);
  keyboard.key('Backspace');
  assert.equal(text.cell(4, 1), 'c');
  keyboard.key('Enter');
  assert.equal(await pending, '\tc');
  text.column = 9;
  text.print('\tx');
  assert.equal(text.cell(0, 2), 'x', 'the row edge still wraps even with four-column stops');
});

await check('tab width construction and assignment reject invalid intervals and preserve existing text', async () => {
  const keyboard = makeKeyboard();
  const text = new TextDisplay({ atlas: ATLAS, window: keyboard.window, tabWidth: 4 });
  assert.equal(text.tabWidth, 4);
  for (const tabWidth of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => new TextDisplay({ tabWidth }), /tabWidth/u);
    assert.throws(() => { text.tabWidth = tabWidth; }, /tabWidth/u);
  }
  text.print('a\tb\n');
  text.tabWidth = 8;
  assert.equal(text.cell(4, 0), 'b', 'old text is not reflowed');
  text.print('a\tb\n');
  assert.equal(text.cell(8, 1), 'b');
  const pending = text.input({ value: 'a\tb' });
  assert.throws(() => { text.tabWidth = 4; }, /input is active/u);
  text.tabWidth = 8;
  keyboard.key('Enter');
  await pending;
});

report();
