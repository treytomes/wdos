/**
 * The filesystem a machine boots with.
 *
 * One root, `/`, on a memory tree, with three mounts hanging off it: `/dev` for
 * the console, and `/home` and `/tmp` as their own trees so the persistent store
 * can take `/home` without moving anything (see [docs/fs.md]). Each mount point
 * is an empty directory on the root tree as well, so a `dir` of `/` names it: a
 * listing walks a tree's directories, and a mount is not one. A caller that has
 * an OPFS directory handle passes it as `home`, and then `/home` is the browser's
 * store while every other path is unchanged. The root is seeded before it is
 * handed over — `/etc/init.lisp` and the programs in `/bin` — so a machine starts
 * on a system, not on an empty disk.
 * This is the trusted startup view. Host gives the VM a separate userView():
 * only /home, /tmp and mounted /mnt/host contents can be edited; devices retain
 * I/O but their entries and mount roots cannot be removed.
 *
 * More mounts exist only where the shell can answer them: the desktop's own disk
 * at `/mnt/host`, its network at `/dev/net`, its SQLite at `/dev/sql`, its
 * native programs at `/dev/proc`, and the platform's storage at `/dev/db`
 * (`host`, `net`, `sql`, `proc` and `db`). None is a directory on any tree — a mount
 * is answered by its provider — but a `dir` walks directories, so `/mnt` and
 * `/mnt/host` are made on the root tree and the `/dev` provider is asked to list
 * the device names the wiring mounted. A browser has the store and nothing else.
 *
 * A caller that wants a different tree (a pace that shares one, a bare machine
 * with no filesystem at all) builds its own Vfs and passes it to the machine
 * instead, and can seed it itself or not at all.
 */

import { seedRoot } from './seed.js';
import { ConsoleProvider, DEVICES } from './providers/console.js';
import { DbProvider } from './providers/db.js';
import { HostProvider } from './providers/host.js';
import { MemoryProvider } from './providers/memory.js';
import { NetProvider } from './providers/net.js';
import { SqlProvider } from './providers/sql.js';
import { ProcProvider } from './providers/proc.js';
import { Vfs } from './vfs.js';
import { AudioProvider } from './providers/audio.js';
import { unavailableAudioBackend } from '../os/audio-backend.js';
import { HashProvider } from './providers/hash.js';
import { InflateProvider } from './providers/inflate.js';
import { ClipboardProvider } from './providers/clipboard.js';
import { unavailableClipboard } from './clipboard.js';
import { ToastProvider } from './providers/toast.js';

/**
 * @param {object} [options] what the tree is made of
 * @param {((bytes: Uint8Array) => number) | null} [options.sink] where the console's bytes go
 * @param {() => number} [options.now] timestamp source for the memory trees
 * @param {boolean | ReadonlyArray<readonly [string, string]>} [options.seed=true] whether to put `/etc` and `/bin` on it: `true` for cog-lisp's,
 *   or the files to write instead (each a path and its text)
 * @param {import('./vfs.js').Provider | null} [options.home=null] what answers under `/home`; a memory tree when nobody says
 * @param {import('./providers/host.js').HostBridge | null} [options.host=null] the desktop host's calls, when the machine runs in the desktop shell
 * @param {import('./providers/net.js').Request | { stream: import('./providers/net.js').Stream } | null} [options.net=null] the desktop host's `http_request`, or its `http_stream` as `{ stream }`, when the machine may read a URL
 * @param {import('../os/native.js').SqlTransport | null} [options.sql=null] the desktop's SQLite (`nativeSql`), when the machine may keep databases
 * @param {import('../os/native.js').ProcTransport | null} [options.proc=null] the desktop's native programs (`nativeProc`), when the machine may run them
 * @param {import('./providers/db.js').Store | null} [options.db=null] the platform's storage, when the machine may keep records
 * @param {() => import('../os/audio-backend.js').AudioBackend} [options.audio] fresh per-Host backend
 * @param {boolean} [options.hash=true] ephemeral host SHA-256 device; false for portability tests
 * @param {boolean} [options.inflate=true] bounded raw DEFLATE/CRC device
 * @param {()=>import('./clipboard.js').ClipboardBackend} [options.clipboard] explicit trusted backend injection
 * @param {()=>import('./toast.js').ToastBackend|null} [options.toasts] fresh system-toast owner per Host
 * @returns {Vfs} a fresh table with `/`, `/home`, `/tmp` and `/dev` mounted
 */
export function createRoot({
  sink = null,
  now = () => Date.now(),
  seed = true,
  home = null,
  host = null,
  net = null,
  sql = null,
  proc = null,
  db = null,
  audio = () => unavailableAudioBackend,
  hash = true,
  inflate = true,
  clipboard = () => unavailableClipboard,
  toasts = () => null,
} = {}) {
  /** @type {string[]} */
  const devices = [...DEVICES];
  devices.push('snd');
  devices.push('clipboard');
  devices.push('toast');
  if (hash) devices.push('hash');
  if (inflate) devices.push('inflate');
  if (net !== null) devices.push('net');
  if (sql !== null) devices.push('sql');
  if (proc !== null) devices.push('proc');
  if (db !== null) devices.push('db');

  const vfs = new Vfs().mount('/', new MemoryProvider({ now }));

  // A mount point is a directory in the tree it hangs off, because a `dir`
  // walks the directories a tree has and a mount is not one. Without an entry
  // here `/` would list nothing for `/home`, `/tmp` and `/dev`, though every
  // path under them answers. They are made before the mounts that shadow them,
  // so it is the root tree that gets the entries. The root tree is memory, so
  // each `mkdir` is an answer and not a promise.
  for (const name of ['home', 'tmp', 'dev']) vfs.mkdir(`/${name}`);

  vfs
    .mount('/home', home ?? new MemoryProvider({ now }))
    .mount('/tmp', new MemoryProvider({ now }))
    .mount('/dev', new ConsoleProvider({ sink, names: devices }));
  vfs.mount('/dev/snd', new AudioProvider(audio, unavailableAudioBackend));
  vfs.mount('/dev/clipboard', new ClipboardProvider(clipboard));
  vfs.mount('/dev/toast',new ToastProvider(toasts));
  if (hash) vfs.mount('/dev/hash', new HashProvider());
  if (inflate) vfs.mount('/dev/inflate', new InflateProvider());

  if (seed === true) seedRoot(vfs);
  else if (seed !== false) seedRoot(vfs, seed);

  // The desktop shell's own disk, where the table keeps room for it. The root
  // tree gets `/mnt` and an empty `/mnt/host` for one reason: a `dir` walks the
  // directories a mount does not own, so without an entry there the host would
  // be mounted at a path nothing lists. The mount then answers `/mnt/host` and
  // everything under it, and a browser has neither directory at all. The root
  // tree is memory, so each `mkdir` is an answer and not a promise.
  if (host !== null) {
    vfs.mkdir('/mnt');
    vfs.mkdir('/mnt/host');
    vfs.mount('/mnt/host', new HostProvider(host));
  }

  // The network is a device, so it hangs off `/dev` where the other devices do,
  // and `/dev`'s provider lists its name: `/dev/net` itself is answered by the
  // mount, not by a directory anything made.
  if (net !== null) vfs.mount('/dev/net', new NetProvider(typeof net === 'function' ? { request: net } : net));

  // SQLite is the desktop's alone, a device beside the network: a browser
  // has no `/dev/sql`, rather than one that imitates it with something weaker.
  if (sql !== null) vfs.mount('/dev/sql', new SqlProvider({ transport: sql }));
  if (proc !== null) vfs.mount('/dev/proc', new ProcProvider({ transport: proc }));

  // Records live in the platform's storage, which both the desktop window and
  // the browser have, so this device is mounted wherever a store was handed in
  // and `/dev/db` is simply absent when one was not.
  if (db !== null) vfs.mount('/dev/db', new DbProvider({ store: db }));

  return vfs;
}
