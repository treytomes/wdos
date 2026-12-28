# The filesystem

The shell behind the prompt has a current directory, and `cd` and `dir` walk it
through the file calls of ABI 17. This document settles what they stand on:
one root, `/`, with directories, files and devices hanging off it, and a storage
provider that can be the Origin Private File System in a browser or a plain
object in a test.

The direction is Unix rather than DOS. A single absolute namespace is smaller
than drive letters and does the same job: `cd /dev`, `cd ..`, `dir /` are the same three operations everywhere, and a program that is handed `/bin/first`
cannot tell which mount it came from. Volume names, if they ever matter, become
directory entries under `/mnt` rather than letters the shell has to track.

## Nodes, and what a path means

Every path resolves to a node of exactly one kind:

| Kind | What it is | Can it be opened? |
| --- | --- | --- |
| directory | names children; may be a mount point | yes, as a handle to scan |
| file | a byte string with a length | yes, read; written only when permitted |
| device | no storage; the provider supplies the bytes | yes, read and written |

There are no symlinks or hard links in the virtual tree. Providers retain their
per-node read-only bits, and the VM's filesystem view enforces the system-wide
mutation policy below.

A node is never addressed by identity, only by path. A handle from `open` is an
index into a host-owned table, so a program holds a small integer that means
nothing outside the machine it came from, and the host can close every handle
when a machine halts.

## User and trusted filesystem views

`createRoot` returns the trusted startup view. `Host` takes a fresh
`Vfs.userView()` before exposing any file calls to a VM. Both views share the
live mount table and providers, so a host-side `/home` remount is immediately
visible to the VM. They **do not share handles**: a VM cannot guess the number
of a privileged startup handle and write through it.

The user view allows ordinary file changes only below `/home`, `/tmp`, and a
mounted `/mnt/host`. Other paths are read-only. This applies to write/create/
truncate opens, writes through open descriptors, `mkdir` and `remove`, after
normalization and whole-component matching. Mount roots and ancestors of mounts
cannot be removed, even inside a writable tree. Users cannot mount or remount
providers themselves.

Writes to the console, tty, null, network and records devices remain device
I/O. Device entries cannot be created or deleted; removing a record under
`/dev/db` is an operation on the records device, not removal of the device.
`/tmp` is a private, session-owned memory tree, empty after reboot; it requires
no multi-user sticky-bit scheme.

Policy-denied mutations answer `STATUS.readOnly` (`-9`), printed by both evaluators as
`read-only filesystem`. They never reach the provider and never enter the
session's saved-image write log. Image application preflights every entry with
device I/O disabled before changing any file or closing live descriptors, so
restoration cannot overwrite or delete system files or devices.

Trusted startup still seeds `/etc`, `/bin`, `/lib`, and examples, writes the
environment startup file and updates the home-store boot note. That authority
is not a Lisp environment setting and cannot be granted by changing `*env*`.

## Console controls

`/dev/console` and `/dev/tty` are aliases for one terminal. Their write operation
is plain output; their optional `control(handle, request, buffer)` operation
changes the terminal, not its file contents. The sibling `*-ctl` devices have
been removed.

The Lisp `(console-clear!)` procedure, also available as `(clear)`, flushes prior
output and sends control request 0 through a private terminal handle. It returns
no value. The buffer must be empty, the handle must name console/tty and be
writable, and the provider must be bound to a console. Invalid requests,
payload sizes, handle kinds or modes have no effects.

ABI 20's `control` (27) carries fd, request, address and length. The worker sends
an atomic payload and blocks for the response, ordered after earlier output;
it does not split a control into independent writes. Query replies are copied
back to the worker. A pending answer retains its reply bytes and re-delivers
them on the retry, even if the page restaged the original input buffer.

Each Host binds its user view's console provider to its own terminal's output,
line input and controls. Handles, callbacks and UTF-8 decoder state are per-Host:
sharing a mount table does not let one VM write to or clear another console.
The trusted view's provider can also
be explicitly constructed with a clear callback for headless use.

The existing `clear` syscall (3) still clears the terminal directly. Device
entries retain their ordinary protections: no creation/deletion, and image
restoration cannot invoke a control. Ordinary file providers cannot be used
as terminal controls through the VM's restricted filesystem view.

Default-console mutations use private control requests 20 (bounded batch),
21 (delivery/error barrier) and 22 (defer), described in `docs/console.md`.
The worker posts batches without waiting per cell; the reference Host owns
queued copies. The terminal dispatcher validates every envelope, payload and
capability before applying any batch operation. Refusals are retained until
`console-flush` or an implicit barrier reports the first failure once. Ordinary
output and environment changes submit earlier mutations in order; explicit
terminal-port controls retain the synchronous handle path.

Private controls 23–26 implement scoped input mode, raw event reads and held-key
queries. Event reads require read access; mode changes require write access.
The owner in `src/input/console.js` routes raw events or the existing line editor,
never two consumers. Pending event replies use the same `_join` delivery path
as other controls, so restaging the input timeout cannot overwrite the event.
The worker mirrors held-key bits in shared memory and validates terminal handles
before reading them locally. Raw input does not turn file contents into events.

Lisp terminal ports hold live descriptors, not deferred output files. Their
reads use the same line editor as `read_line`, returning accepted UTF-8 and a
newline. Partial byte reads leave remaining bytes on the shared terminal;
another alias can consume them, but cannot open a competing editor. Compiled
interrupts cancel an active terminal-handle read and discard its orphaned
pending reply so the debugger can take input; continue starts a fresh read.
Ordinary pending network/file reads retain their existing join behavior.

## Fresh extraction-tree attestation

`(filesystem-safe-extraction? path)` is a **read-only host capability query** for
tools that reserve a new output directory. It does not inspect ZIP data, create
paths or grant permission. It returns true only when the selected provider
attests confined ordinary fresh-tree operations, the VFS namespace permits
writes, and no other mount exists at/below the proposed tree. Unknown providers
and unmarked host bridges return false.

Memory and OPFS/File System Access providers attest their plain entry model.
The Tauri bridge attests scoped canonical paths, including rejection of dangling
symlink escapes; the Node disk bridge rejects symlink traversal. Host output
create/truncate commits on close even when no bytes are written, so empty binary
files are not silently omitted.

The query uses existing syscall 27 with VFS-owned request `0x7a10`, not a new ABI
number or terminal operation. Its read-authorized handle selects the provider;
the input buffer is four zero bytes followed by the canonical absolute UTF-8
target, with no NUL. A successful query returns one byte (`0`/`1`) at buffer zero.
Noncanonical inputs, wrong/missing handles and device controls are refused.
Other ordinary-file controls remain unavailable to the restricted VM.

Attestation is not a promise of OS write permission, an atomic snapshot or safety
against concurrent external tree changes. Callers must reserve a **fresh** root,
reject archive links/special files, validate all relative names, and refuse
unexpected existing descendants. No hostile-host/provider sandbox is claimed.

## The mount table

The VFS is a table of mounts, each a normalized absolute path and a provider:

```
  /         root         the seeded system tree, in memory
  /dev      devices      synthetic; enumerated from the provider
  /dev/db   records      the platform's storage; one file per key
  /dev/net  net          a URL is a path; the desktop's `http_request`
  /dev/sql  sql          SQLite databases in the app's folder; the desktop only
  /home     slot         the app's store (OPFS, or memory), or a folder the person chose
    /mnt/host host           the desktop's own disk, through its `fs_*` bridge
  /tmp      tmpfs        memory, discarded on reload
```

The system tree is seeded before a machine ever opens it, so a check with no
`navigator.storage` still boots on a real system. `/home` is a mount of its own,
so OPFS takes that prefix without a file moving and without the boot path
depending on a browser API: `createRoot({ home })` takes the provider and puts it
there, and leaves a memory tree in its place when nobody passes one.

## Seeding: what a first boot puts on `/`

`src/fs/seed.js` runs once per root, before any machine uses it: it makes `/etc`
and `/bin`, writes `/etc/init.lisp` and the seven `.lisp` files `/bin` holds, and
leaves anything that is already there exactly as it is — every write is preceded
by an existence check, so a second boot creates nothing and an edit to a program
or the boot script survives every later boot. The seed makes no mount point:
`createRoot` makes `/home`, `/tmp` and `/dev` as empty directories on the root
tree before it mounts them, as it makes `/mnt` for the desktop's disk, because a
listing walks a tree's directories and a mount is not one. `dir /` names them,
and the mount answers every path under the name.

The seed returns what it did — `{ created, kept, failed }` — instead of throwing.
A root it cannot write to leaves `failed` above zero, the REPL then finds no
`/etc/init.lisp`, says so once, and loads what it can; a broken seed costs a line
and never the machine.

Resolution is a longest-prefix match: `/dev/console` belongs to `/dev`, and so
does `/dev` itself; `/development.txt` belongs to `/`, because the match is on
whole components, not on characters. The remainder of the path after the mount
prefix is handed to that provider, which resolves it in its own namespace. A
provider never sees a path that leaves it: `..` at a mount root stays at that
root, exactly as `..` at `/` stays at `/`.

That is the whole reason for the table. The shell, the kernel and a program all
speak paths, and only the VFS knows that one prefix is a browser API call and
another is a switch statement.

## Path resolution

- A path starting with `/` is absolute. Anything else is resolved against the
  current directory, which is a normalized absolute path the shell owns.
- Components are split on `/`. Empty components and `.` are dropped, `..` pops
  the previous component, and `..` at the root is itself dropped.
- The result has no trailing slash, no `//` and no `.`; `/a/b`, `/a/b/` and
  `/a/./b/../b` are the same path, and the shell's prompt can therefore print a
  path it also compares against.
- Names are case-sensitive and stored as typed, and no command folds them. The
  commands are lowercase (`cd`, `dir`), as on a Unix system: `cd /home/trey`
  walks a directory whose name is exactly that.
- A component may not be empty, `.` or `..`; a name longer than 255 bytes is an
  error. The whole path has no such limit, but the prompt truncates what it
  shows past its 48-byte capacity rather than wrapping the row.

## Devices

`/dev` is a directory the VFS enumerates from device providers rather than from
storage. Each device implements the same five calls a file does, and decides for
itself what they mean:

| Path | Read | Write | Notes |
| --- | --- | --- | --- |
| `/dev/console` | accepted line as UTF-8 plus newline | UTF-8 text folded to CP437 at the caret | the same editor as `read_line` |
| `/dev/tty` | as console | as console | the same device under its Unix name |
| `/dev/null` | end of file | discarded, reports success | always exists |
| `/dev/random` | random bytes | discarded | later; needs no ABI change |

Devices are why the mount table earns its keep before OPFS exists: a memory-only
VFS with `/dev/console` already gives the shell something real to `cd` into and
`dir` to list, and a pace can prove it without a browser.

`src/fs/providers/console.js` is the rows above that the ABI can already serve:
`/dev/console`, the same device as `/dev/tty`, `/dev/null`, and the directory
itself. It stores nothing — a handle names a device and nothing else does
anything with it. Writing to the console calls its owning Host's UTF-8 sink,
so bytes reach the caret and no provider needs to know what a screen is.
Reading uses a bound line-input callback; an unbound headless provider still
answers `-7`. `/dev/null` reads as end of file, `seek` succeeds and does
nothing, and the device tree cannot grow: `mkdir` and `remove` answer `-7`.
`src/fs/root.js` is the tree a machine boots on when nobody hands it one: a
memory filesystem mounted at `/` and this provider at `/dev`.

A program reaches a device with `write_file` (`11`), which moves bytes, not
cells — the Lisp `(write fd text)` is that call. `unlink` (`14`) removes a
directory entry, so the Lisp `rm` deletes a name instead of emptying a file: an
empty directory goes too, a full one is `-7`, and the root cannot be removed.
`Vfs.remove` is the call behind it.

## Storage: the Origin Private File System

OPFS is the only browser store that is a tree of files with real offsets, so it
is the writable provider:

- `navigator.storage.getDirectory()` returns a directory handle (Chrome 86,
  Firefox 111, Safari 15.2). Names are looked up and created with
  `getDirectoryHandle` / `getFileHandle`, removed with `removeEntry`, and listed
  by async iteration. There is no permission prompt: the origin owns the tree.
- In a dedicated worker, `createSyncAccessHandle()` gives `read`, `write`,
  `truncate`, `getSize`, `flush` and `close` at explicit offsets — the
  POSIX-shaped calls the ABI wants. It takes an exclusive lock on the file for
  as long as the handle is open, across every tab of the origin; a second opener
  fails with `NoModificationAllowedError`.
- On the main thread there is only the async API: `getFile()` for a snapshot,
  and `createWritable()`, which stages writes and commits atomically on
  `close()`. `createWritable` reached Safari only in 26, so it is not the path
  an older Safari can take; the worker's sync handles (Safari 15.2) are.

`src/fs/providers/opfs.js` is the provider, and it has both behind one
interface. Its browser surface is handed in rather than imported — a directory
handle, `navigator.locks` and a worker bridge — so the paces drive the real
provider in Node against a fake store, and `src/fs/` still touches no global it
was not given.

The page wires it up in `public/app.js` through `openHome()` in
`src/os/home.js`: it asks `navigator.storage.getDirectory()` for the origin's
tree, hands the result to `OpfsProvider` with `navigator.locks`, and passes it to
`createRoot` as `home`. A browser without OPFS, or an origin that refuses it,
keeps `/home` in memory and says so on the console — the prompt works either
way, only one of them survives a reload.

`sync` is the accessor a provider inside a worker passes, and while it is set
every call answers at once, as a worker's handle does. The page does not take
that path. A provider in a worker still answers the page over `postMessage`, so
the kernel sees the same `-1` and polls the same way — the ABI cannot tell the
two backends apart — and what a worker buys is only the browsers that have OPFS
and no `createWritable` (Safari before 26), at the cost of a message protocol, a
second copy of the status mapping and every write paced twice. So the page stays
on the main-thread backend — a `getFile()` snapshot to read and
`createWritable()` to write, every call a promise a kernel sees `-1` for until it
settles — and `openHome` refuses a store whose handles cannot write, keeping
`/home` in memory rather than answering `-7` to every program that tries. A
browser that matters with no `createWritable` is the trigger to revisit; the
provider already takes the bridge.

Two consequences of the async tree are worth knowing. A read handle reads the
snapshot it was opened on, so a program that writes a file and reads it back uses
two handles; the memory provider is the one that can do both on one. And a
main-thread write commits at once, not at `close`: `createWritable()` stages into
a copy the store shows to nobody until it is closed, and a program that writes a
file and then opens the name again — the prompt compiling a script it just wrote
— never closes the first handle. So each `write` opens one staging of the file,
writes its bytes at the handle's offset and closes it, and a `truncate` does the
same at the open, which is why a name opened with `truncate` is empty whether or
not anything is written to it. The price is one staging copy per write, and the
listing `scan` walks is still read once per handle, because OPFS lists by async
iteration and a kernel scanning a directory would otherwise re-list it for every
entry.

### What a browser failure becomes

Every one of those calls throws `DOMException`s, and the ABI has one integer for
each answer. `statusOf` is the only place that translation lives:

| The browser throws | The call answers | Meaning |
| --- | --- | --- |
| `NotFoundError` | `-2` | no such name, or no such parent |
| `TypeMismatchError` | `-3`, `-4` or `-7` | a file asked to be a directory, or the reverse |
| `QuotaExceededError` | `-5` | the origin's storage is full |
| `NoModificationAllowedError` | `-8` | another tab holds the file's access handle |
| `InvalidModificationError` | `-7` | a non-empty directory, or a name already there |
| anything else | `-7` | an argument the store refused |

`mkdir` is the one place the provider asks before it creates: OPFS answers an
existing directory and calls it success, and this provider answers `-7`, as the
memory provider does, so a program cannot tell which store it is on.

### Locks and quota

A file opened for writing takes the Web Lock named `wdos:<path>` with
`ifAvailable`, so a lock another tab holds is `-8` rather than a wait that never
ends; `close` releases it. Reading takes no lock, so two programs may read one
file.

A write the origin cannot afford throws `QuotaExceededError`, which is `-5`
from a main-thread write and from a worker's access handle alike.

What is left is said out loud, by a page that asked. `src/os/home.js` calls
`navigator.storage.estimate()` and one `persist()` before the machine boots, and
turns the answers into one line the console prints between the banner and the
prompt:

    home: 127.0.0.1:3061, 0.0 MB of 276.5 GB used, not persisted

or `home: memory only, …` with the reason, when there is no store to mount: no
`getDirectory`, one the origin refused, or one whose handles cannot write. The
line is a snapshot of the boot — the estimate is not asked again, so it says what
the origin held when the page started. It is left in `/etc/store.txt`, and
`/etc/init.lisp` opens that file, prints it and closes it when it is there, so a
machine with no store prints nothing and a prompt can `cat` the note later.

`tools/paces-browser/store.js` is the one check a headless pace cannot make.
Served from the repository root — `npm run paces -- --browser` prints its URL
beside the pacing page — it mounts the page's own `/home`, writes a token through
the VFS, reloads, reads the token back, removes the file and says `pass` on the
page and in its title. Run in Chromium: 53 bytes written, the same 53 read after
the reload, and the origin's `home` directory empty afterwards.

Two facts shape the rest of the design:

- **The store is per origin.** `https://treytomes.github.io` and
  `http://127.0.0.1:3001` are different filesystems, and the published site and
  a local dev server do not share files. That is a feature for testing and a
  surprise for a user, so the shell should be able to say which one it is on.
- **A browser's answer is bounded.** Headless Firefox never settles
  `navigator.storage.persist()`, and a boot that awaited it never reached its
  prompt. `openHome` waits two seconds for the directory, the estimate and the
  persistence ask: an ask that has not answered makes the line say `not persisted`
  and a directory that has not answered leaves `/home` in memory with the reason.
  A store is worth having; it is not worth a machine that never boots.
- **It is disposable.** Files disappear when the user clears site data, and
  quota is shared with IndexedDB and the Cache API; a write that hits the quota
  is `-5` rather than an exception through the ABI.

## The desktop host: `/mnt/host`

The desktop shell runs the same page in a WebKit window with Rust behind it, and
`src/os/native.js` is the bridge: `fs_stat`, `fs_list`, `fs_read_bytes`,
`fs_write_bytes`, `fs_mkdir` and `fs_remove`, each an async IPC call into a root
the app scoped for itself. `src/fs/providers/host.js` turns those into the mount
at `/mnt/host`, and `createRoot({ host })` is what puts it there; `public/app.js`
passes `native.fsBridge()` only when it is inside Tauri, so a browser has no
`/mnt` at all. The root tree gets an empty `/mnt/host` directory so a `dir` can
walk to the mount: a listing walks directories, and a mount is not a name in one.

The bridge is whole-file — a path's bytes in, a path's bytes out, with no handle
and no offset on the other side — so a handle keeps the file in memory and
commits it on `close`, and `create` puts nothing on the disk until a write is
closed. So a program that writes a file and reads it back uses two handles on
this mount; the OPFS mount commits each write at once, so one handle does both
there. Only `open`, `scan`, `close`, `mkdir` and `remove` cross the bridge; reads and writes
are answered from the handle, so a listing asks once per handle rather than once
per name. The whole file is in memory while a handle is open, which is what a
copy through this mount costs.

A desktop answers a failure with a string, `"{path}: {error}"`, so `hostStatus`
reads the words Rust's `io::Error` prints — `No such file or directory`, `Is a
directory`, `Permission denied`, `Directory not empty` — and answers `-2`, `-4`
or `-7`. Anything it does not know is `-7` too: an argument the store refused is
the only safe reading of failure words nobody recognises.

Three calls are stricter than the bridge, so a program cannot tell the mounts
apart. A create asks for the parent before it hands out a handle, so a path under
a directory that is not there is `-2` at `open`, as the memory mount answers,
instead of a handle whose `close` fails; that is the one extra round trip a
create costs. `mkdir` refuses a name that is already there, which the desktop's
`create_dir_all` calls success, and needs the parent to exist, which
`create_dir_all` would have made. And a `remove` of a directory that still holds
entries is `-7`, as it is on the memory mount.

The kinds are the bridge's own three words and no others: `'file'` and `'dir'`
open, and `'other'` — a device, a socket, a fifo — is `-7`, which is also the
answer to any word the bridge has not sent before, so a changed vocabulary is a
refusal rather than a file. `tools/paces-host.mjs` drives the real provider
against a tree in memory that throws the desktop's words and sends its kinds, so
no check needs Tauri.

## The net device: `/dev/net`

The ABI takes a path, not a URL, so the path is the URL. The first component is
the host and the rest is the request path: `/dev/net/example.com/docs/index.html`
reads `https://example.com/docs/index.html`, and `/dev/net/example.com` reads
`https://example.com/`. A `?` in the path is a query, because the path is
appended to the URL as it stands. `(cat "/dev/net/example.com/docs/index.html")`
is therefore the whole of the API: a program that can read a file can read a
page.

A host on this computer is reached over `http`, not `https`: `localhost`, a
name under `.localhost`, `127.0.0.1` and `[::1]`, each with or without a port,
so `/dev/net/localhost:11434/api/tags` reads a local model server's list. Every
other host is `https`.

`src/fs/providers/net.js` takes a stream — the page hands it
`native.httpStream`, which is the desktop's `http_stream` — or, through
`streamOf`, a request as a promise of the whole body, so a pace drives the real
provider against a transport in memory and nothing here knows Tauri, `fetch` or
a global. A browser is not given the device in `fetch`'s place:
CORS would answer a program's read with a status it cannot see behind, so the
browser simply has no `/dev/net`.

The body is read as it arrives. `http_stream` sends the head, then each chunk
of the body, down a Tauri channel; `open` answers once the head has come, and
the handle gathers the chunks into its buffer as they arrive. A read answers
whatever has come past its offset at once, and, when nothing has, waits for the
next chunk through the ABI's pending convention, so a `(cat ...)` of a local
model's reply shows each token as it comes. A seek to the end waits for the
whole body. A body over the device's `limit` (4 MiB) is `-5` rather than a
session that grows until it dies, and a body that breaks off is `-7` from the
next read on. A body that goes quiet for five minutes (`idle`) answers a read
`-8`, and the next read waits again; the desktop gives the request up after
the same five minutes of quiet (`idle_ms`). A native transport timeout keeps its
typed `-8` status in the body-reading path; once that transport has terminated,
every read past the buffered bytes (and end-seek) fails rather than reporting EOF.
Other broken-body failures remain `-7`. Closing a handle before the body
has ended cancels the request (`http_cancel`), so a program that read the line
it wanted stops the download. Host+C reaches a read that is waiting: the
kernel answers it busy, and the runtime enters the break loop.

A response's status is the file's status: 2xx is the body, 404 and 410 are `-2`
because the name is not there, and anything else — including a request that could
not connect at all — is `-7`. Writing, `mkdir` and `remove` are `-7`, and so is a
path that climbs (`..`) or that has an empty component: a program names a URL the
way a person writes one, not a path that happens to parse.

A request whose head has not come in ten seconds is `-8`, which a program reads as
`(errno busy)` — something to try again, rather than a name that is wrong. The
bridge's own default is thirty seconds, and thirty seconds of a `(cat ...)` that
answers pending is indistinguishable from a machine that has stopped. The device
passes the same deadline down as `timeout_ms`, so the desktop's request is
abandoned rather than merely ignored, but it answers on its own timer either way:
a transport that ignores the field, or one that never settles at all, still gets
the program its error.

A bridge that gives up before the device does is `-8` as well. `http_request`
rejects a request that timed out with `reqwest`'s words — `request to <url>
failed: … operation timed out` — and a `fetch` ended by its abort signal with a
`TimeoutError`, and both mean the wait ran out, so the device reads them the way
the host mount reads an errno out of `io::Error`. A failure that names something
else — a connection refused, a name that does not resolve — stays `-7`, because
retrying it unchanged is not the answer to it.

Nothing in the page reads a message. `http_request` rejects a failed request with
`{ timed_out, message }` — `reqwest::Error::is_timeout()` is the answer the desktop
actually has, and a sentence is not — and `httpFailure` in `src/os/native.js` turns
that, or a `fetch` its abort signal ended, into an `Error` with `timedOut` on it.
So the device branches on a flag: `-8` for a request that ran out, `-7` for one
that failed for its own reason. A sentence that says "timed out" without the flag
is `-7`, because a transport's words are not its contract.

No host is listed, because a host is a URL a program already knows rather than
a name the device could hand back: `dir /dev/net` lists `clone` and the
connections that are open (below), never a tree of sites. `/dev`'s provider
does list `net` — the wiring that mounts the device asks it to — so a `dir /dev`
shows the network mount beside the terminal devices.

### Any request: connection folders

A path can only be read, so `/dev/net/<host>/<path>` can only GET, and a local
model generates only on a POST with a body. This is the design for every other
request, settled on 2026-12-12 and built in the order TODO-TAURI.md section 4
gives. The device serves it (`src/fs/providers/net.js`, held by
`tools/paces-net.mjs`), and the desktop's `http_stream` carries what a folder
says: any method, the headers as a list of pairs, so a name given twice is sent
twice, and the body as bytes, which cross the JSON bridge as a list of numbers;
its start event answers the response's headers as a list too.
`tools/tauri-check.mjs` POSTs through a folder in the window. A Lisp program
holds `ctl` with `open-input-output-file`, whose every write reaches the device
before the call returns (docs/runtime.md), and writes `postbody` with
`call-with-output-file`; `(require 'net)` (`lib/net.lisp`) does those steps in
one call, `net-request`, and is made of nothing else.

It follows Plan 9's webfs: a request is a folder of files, and every step of it
is an open, a read, a write or a close, so the ABI needs nothing new.
Mapping methods onto open modes was set aside because PATCH and headers have no
mode to map to; a raw TCP device, with HTTP in Lisp, because https needs TLS,
which only the host can do.

**The files.** Opening `/dev/net/clone` makes a connection, numbered from 1 and
never reused in a session, so a stale number can never reach someone else's
request. Its folder is `/dev/net/<n>/`:

| File | Opened for | What it is |
| --- | --- | --- |
| `ctl` | read and write | reading answers `<n>`; writing gives commands |
| `postbody` | write | the request's body, the bytes of every write in order |
| `body` | read | the first open sends the request; reads stream the response's body |
| `status` | read | the code and its reason: `200 OK` |
| `headers` | read | the response's headers, `name: value`, one a line |

The open `clone` is that folder's `ctl`, as in webfs: reading it answers the
number, so a program learns its folder from the handle it already holds, and
needs no second open. Reading `ctl` answers the number as digits with no newline,
as Plan 9's does, which `read`, `read-line` and `read-string` all take.

**Its lifetime is its handles.** A folder lives while any handle on it or in
it is open: the `clone` handle, the folder itself, or any of its files. When the
last one closes, the folder goes. Closing `body` before the body has ended
cancels the request at once, since `body` opens only once and nobody could read
the rest; so a program that stops reading early stops the download, as closing
a shorthand file does. Nothing is cleaned up by hand. A program opens
`body` before it closes `ctl`; one that closes `ctl` first has ended the
connection, and opening `/dev/net/<n>/body` after that is `-2`. A restored
session has no connections, since devices are not part of an image.

**`ctl`'s commands,** one a line:

| Command | Means | Unless said |
| --- | --- | --- |
| `url <url>` | the URL, `http://` or `https://`, as written | required |
| `request <method>` | the method, any HTTP token, its case kept | `GET` |
| `header <name>: <value>` | one request header; given twice, sent twice | none |
| `timeout <ms>` | how long the head may take to come | 10000 |
| `idle <ms>` | how long the body may go quiet between pieces | 300000 |
| `redirect follow\|error` | retain normal redirects or refuse them before contacting another destination | follow |
| `limit <bytes>` | maximum request and response body size, 1..2147483647 | 4194304 |

- A write is one or more commands separated by newlines; a last newline may be
  left off, and blank lines are skipped. A write is taken whole or not at all:
  when any of its lines is refused, none of them apply and the write answers
  `-7`. A line the device does not know is refused, never ignored, so a typo
  is an error rather than a request that quietly lacks a header.
- `url` and `request` given again replace what was said; `header` adds.
- A URL here says its own scheme. The shorthand's rule (loopback is `http`,
  everything else `https`) is only for the shorthand, whose path has no scheme
  to say.
- The host sets `host`, `content-length`, `transfer-encoding` and `connection`
  from the URL and the body, so a `header` line naming one of them is refused.
- Any command once `body` has been opened is `-7`: the request has gone.
- `redirect error` requires a trusted transport advertising `redirectError: true`.
  The device sends `redirect: "error"` and refuses redirect heads301/302/303/307/308.
  The native bridge uses separate no-redirect commands and a non-following client;
  it emits no head/body on redirect refusal. Old transports refuse the control
  before transmission, and old native backends refuse the new command without
  fallback. Other statuses retain their ordinary contract. This is opt-in only.

**The request goes when `body` is first opened.** The open waits for the head,
as the shorthand's does: `-8` when `timeout` ran out, `-7` when the request
failed (no `url`, a refused connection, a name that does not resolve). Any
status that came opens the body, a 404 or a 500 included, because a program
that asked for a request is owed the server's answer, whose body often says
what went wrong; `status` says which it was. This is where the folder parts
from the shorthand, whose path is a file and so turns 404 into `-2`. `body` may
be opened once; a second open is `-7`. Reads and idle are the shorthand's;
the body limit defaults to 4 MiB but `limit` can change it before sending.
The open under way is not a handle: if the folder's last handle
closes while the head is awaited, the folder goes and the request is cancelled,
and the open answers `-2`.

**`postbody` is bytes,** the request's body exactly as written, appended across
writes and across opens, up to the device's limit (`-5` past it). An open with
`truncate` starts it again, as an output file's open does, so
`(call-with-output-file "/dev/net/7/postbody" ...)` writes the whole body.
It may not be opened to read or read (`-7`), and opening or
writing it once `body` has been opened is `-7`. A request whose
`postbody` was never written sends no body.

**Binary Lisp I/O** uses the same read/write ABI without UTF-8 conversion.
`open-binary-input-file`, `open-binary-output-file`, `read-u8`,
`read-bytevector` and `write-bytevector` use live descriptors and bounded
per-call staging. `(require 'net)` exposes `net-request/binary` and `net-limit`;
standard `(wget url [destination])` downloads to a new file and returns its
path. Device response storage remains a retained buffer, bounded by the
configured finite cap; this is not unbounded streaming or archive extraction.

**`status` and `headers`** can be opened once the head has come, so after
`body`'s open answered; before that, opening either is `-7`. `status` is the
code, a space and the code's standard reason (`404 Not Found`), or the code
alone when it has none: HTTP/2 sends no reason, so the standard's is the one
that is always there. `headers` is each response header as `name: value` and a
newline, in the order they came, names in lower case (the host's HTTP library
hands every name over that way, as HTTP/2 sends them), and
a header that came twice is there twice.

**The listing.** `/dev/net` lists `clone` and the folders that are open, and a
folder lists its five files, as Plan 9's `/net/tcp` does. A host still is not
listed, since a host is a URL a program already knows.

**The shorthand stays.** `/dev/net/<host>/<path>` is a connection the device
makes for itself: `url` from the path, `GET`, and the body opened, with today's
statuses (404 and 410 `-2`, every other failure `-7`). So every program and
low-level client that reads a URL retains that device protocol. This is not a
promise that every Lisp textual-port shorthand works: use `net-request` or
`net-request/binary`, and see the evaluator/desktop limits in
[the network manual](manual/13-network-resources.md#what-you-need).
`clone` and a name of
digits alone are the device's own and never hosts; neither is a host anyone
can name.

**At most sixteen connections** are open at once, shorthand files included; a
seventeenth `clone` is `-5`, as a full disk is. Sixteen is far past what a
program reading one model's reply needs, and the number stops a loop that
forgets to close from holding the computer's connections open.

**A request, step by step.** A POST to a model on this computer:

1. Open `/dev/net/clone` for reading and writing, and read `7`.
2. Write `url http://localhost:11434/api/generate`, `request POST` and
   `header content-type: application/json` to it.
3. Open `/dev/net/7/postbody`, write `{"model":"llama3","prompt":"Hi"}`, close it.
4. Open `/dev/net/7/body` and read the reply as it comes.
5. Read `/dev/net/7/status` if the answer matters: `200 OK`.
6. Close `body`, then the `clone` handle; the folder goes.

**Current bridge and Lisp library.** The bridge's `http_stream` takes a body as bytes
rather than text, and answers the headers as a list rather than a map, so a
header that came twice survives. The compiled runtime provides a live duplex
port for `ctl`; ordinary buffered file-output semantics are not the network
connection's lifetime contract. The Lisp library, `(require 'net)`, makes these steps one call, made of
nothing a program could not do by hand.

## The record device: `/dev/db`

A program that wants to remember something between boots should not have to find a
file and hope nothing else writes it, so the store is a device: `/dev/db/<key>` is
one record, read and written like a file, and `dir /dev/db` is the list of keys.
`src/fs/providers/db.js` takes a `Store` — `get`, `set`, `remove` and `keys`, all
promises — so a pace hands in a map and the page hands in `src/os/store.js`, which
is the platform's own `localStorage`: the app's WebKit data in the desktop window,
the origin's storage in the browser. Both survive a relaunch and neither needs a
new host command, and a browser that refuses `localStorage` outright simply has no
`/dev/db`.

A key is one path component. Records are flat on purpose: a key that is also the
parent of another cannot be a file and a directory at once, and whichever it
picked would make the other unreachable, so `/dev/db/a/b` is `-2` and `mkdir` is
`-7` — a record is made by writing one. The root cannot be removed. A write goes
to the handle and reaches the store on `close`, which is the staging the host
mount has, so a program that writes a record and reads it back uses two handles. A
`truncate` is staged the same way — the handle starts empty and `close` is what
makes the record empty — so a program that opens to truncate and then fails has
changed nothing.

Storage that holds text is not a problem: `webStore` keeps a record as base64
under a `wdos.db.` prefix, so a record with a `0x00` or a `0xff` in it survives,
and another key in the same storage is not a record. The store is allowed to be
slow — every call is a promise — so a program's `open` and `close` are the two
places it can be told to wait.

## The database device: `/dev/sql`

SQLite, in the desktop app only, as a device of its own beside `/dev/db`. This
is its design, settled on 2026-12-12 before any code, and built by 2026-12-17
in the order TODO-TAURI.md section 4 gives: the bridge, the device
(`src/fs/providers/sql.js`, held by `tools/paces-sql.mjs`), which the page
mounts at `/dev/sql`, the library `(require 'sql)`, and chapter 16 of the
manual, whose examples `tools/paces-manual-sql.mjs` runs. `tools/tauri-check.mjs`
drives the device from the page and the library from the prompt in the real
window. `/dev/db` stays what it is in both shells, a
file a key: SQL is a conversation with a connection, not a file, and giving
`/dev/db` that second meaning in one shell would break the programs that use
its records. The browser has no `/dev/sql`, as it has no `/dev/net`.

It is shaped like `/dev/net`'s connection folders, so the two devices read
alike and the ABI needs nothing new: a connection is a folder, `ctl` takes
lines, a statement and its parameters are files written whole, and opening
`data` runs the statement and reads its rows. A Lisp program holds `ctl` with
`open-input-output-file` and writes the other files with
`call-with-output-file`, as it does a request's; `(require 'sql)`
(`lib/sql.lisp`) makes those steps a call or two, made of nothing else:
`sql-open` names a database, `sql-run` runs a statement with its parameters and
answers its rows beside its columns, and `sql-transaction` wraps a thunk in
`BEGIN` and `COMMIT`, or `ROLLBACK`.

The device takes its transport from the page, `nativeSql`, so the paces drive
the real device against Node's own SQLite (`node:sqlite`, in
`tools/sql-transport.mjs`) answering the bridge's five calls with its tagged
values, and nothing in `src/fs/` knows Tauri. It reads `params` and writes rows
with the reference evaluator's own reader and printer (`src/cog/reader.js`,
`src/cog/printer.js`), so a parameter is anything `read` takes and a row reads
back with `read` as the value `write` would have printed; the compiled runtime
is held to the same notation by the suites, and a pace reads the rows with its
`read`. Settled while building it:

- A `database` line is refused once a statement has reached SQLite, and a
  statement refused before that (no `database`, no `query`, parameters that do
  not read) leaves the name free to change.
- `query` and `params` cannot be opened for writing, nor written, while `data`
  is open; neither can be opened to read.
- `columns` answers for a statement that ran; one that failed leaves none, and
  opening `columns` is `-7` until the next one runs.
- `ctl`, `status` and `columns` read with no newline at the end, as `/dev/net`'s
  `ctl` and `status` do.
- `data` holds only the rows not yet read past, so a seek back before them is
  `-7`; a seek to the end fetches the rest, up to the limit (`-5` past it). Rows
  are fetched 64 at a time.
- `timeout 0` is allowed: a statement that meets a lock does not wait for it.

The bridge is built: `src-tauri/src/sql.rs` holds each connection on a thread
of its own, since a statement read a batch at a time keeps its connection
borrowed between batches, and the page reaches it through five commands,
`sql_open`, `sql_run` (a statement and its first rows), `sql_next`, `sql_end`
and `sql_close`, as `nativeSql` in `src/os/native.js`. A failure answers its
kind (`failed`, `busy`, `interrupted`, `gone`) and SQLite's words. A debug
build takes the databases' folder from `WDOS_SQL_DIR` when it is set, so
`tools/tauri-check.mjs` leaves nothing in a person's own; a release build always
uses the app's.

**A database is a name, not a path.** `database notes` names `notes.db` in the
app's own data folder (`sql/notes.db` there), so nothing else on the computer
is reachable through the device, as `/dev/db`'s records are the app's own. A
name is 1 to 64 letters, digits, `-` and `_`, folded to lower case, so one
name is one file on every file system; anything else, `..` and `/` among it,
is refused. Opening a `.db` under `/mnt/host` may come later, as a command of
its own.

**The files.** Opening `/dev/sql/clone` makes a connection, numbered from 1
and never reused in a session. Its folder is `/dev/sql/<n>/`:

| File | Opened for | What it is |
| --- | --- | --- |
| `ctl` | read and write | reading answers `<n>`; writing gives commands |
| `query` | write | the statement's SQL, the bytes of every write in order |
| `params` | write | the statement's parameters, as Lisp data |
| `data` | read | opening runs the statement; reads its rows, one a line |
| `columns` | read | the statement's column names, as one Lisp vector |
| `status` | read | how the last statement went: `ok` and counts, or `error` and why |

The open `clone` is the folder's `ctl`, and reading it answers the number with
no newline, as `/dev/net`'s does. **Its lifetime is its handles**, as a
request folder's is: the folder lives while any handle on it or in it is open,
and goes with the last one. A restored session has no connections.

**One folder is one SQLite connection,** opened with the first statement and
kept until the folder goes, so a program runs statements in turn on it and a
transaction spans them: `BEGIN`, then the statements, then `COMMIT`. A
transaction still open when the folder goes is rolled back, which is what
SQLite does with a connection closed mid-transaction. Two folders on one
database are two connections; the database is in WAL mode, so a reader does
not wait for a writer.

**`ctl`'s commands,** one a line, taken as `/dev/net`'s are: a write is one or
more lines, taken whole or not at all, and a line the device does not know is
`-7`, never ignored.

| Command | Means | Unless said |
| --- | --- | --- |
| `database <name>` | the database the connection opens | required |
| `timeout <ms>` | how long a statement waits for another connection's lock | 5000 |

`database` may be given again until the first statement runs, and replaces
what was said; after that the connection is open on its database, and a
`database` line is `-7`. `timeout` may be given any time and holds from the
next statement on.

**A statement is a file, not a `ctl` line,** because SQL runs over lines and
holds newlines in its strings. `query` is the SQL as UTF-8, appended across
writes and across opens, as `postbody` is, up to the device's limit (4 MiB,
`-5` past it); an open with `truncate` starts it again. It holds one statement: SQL left after the first statement, beyond
spaces and comments, is refused when the statement runs, since which
statement's rows `data` would read, and which one the parameters bind, would
be a guess. A script of statements is a loop in the program.

**Parameters are bound, never pasted into the SQL,** so no value can change
what the statement does. `params` holds them as Lisp data, the notation the
rows are read in, so a program writes them with `write` and reads results
with `read`: the data in it, separated by whitespace, bind in order to the
statement's parameters as SQLite numbers them (`?`, `?NNN`, `:name`). The
count must be the statement's, since SQLite would bind a missing one as
`NULL` and say nothing. `params` is appended and truncated as `query` is.

**The values,** in both directions:

| SQLite | Lisp |
| --- | --- |
| `INTEGER` | an exact integer; one outside 64 bits is refused as a parameter |
| `REAL` | a float, written as `write` writes one (`100.0`, `1.0e21`, `+inf.0`); a NaN parameter is refused |
| `TEXT` | a string |
| `NULL` | `()`, as `json-read` reads JSON's null |
| `BLOB` | a vector of the byte values, `#(0 255 16)`, since the language has no bytevectors; a vector of integers from 0 to 255 binds as one |

`#t` and `#f` bind as 1 and 0, which is how SQLite keeps a boolean, and read
back as those integers. A parameter of any other type, a symbol, a list, a
character or a ratio, is refused rather than turned into text.

**Opening `data` runs the statement.** The open prepares `query`, binds
`params` and takes the first step, so a statement that changes rows has
changed them when the open answers, and a statement that fails says so at the
open:

- `-7` when it failed for its own reason: no `database`, no `query`, SQL that
  does not parse, more than one statement, parameters that do not read or do
  not match, a constraint broken. `status` says which, in SQLite's words.
- `-8` when another connection held its lock past `timeout`: something to try
  again, as a request that ran out of time is.
- `-5` when sixteen connections are already open (at `clone`), or a row is
  past the device's limit (4 MiB).

The open uses the statement up: `query` and `params` are empty again
afterwards, whether it ran or failed, so nothing written for one statement is
ever bound to the next. `data` is opened again for each statement, one at a
time: a second open while one is open is `-7`, and so is writing `query` or
`params`, or a `database` line, while it is open.

**Reading `data`** answers each row as one Lisp datum and a newline, a vector
of its values in column order: `#(1 "ada" 36 ())`. `write` escapes a newline
inside a string, so a row is always one line, and a program reads rows with
`read` until the end of the file, or with `read-line`. A statement that
returns no rows, an `INSERT` or a `CREATE TABLE`, reads as an empty file.
Rows are stepped as the program reads, a batch at a time, so a large result
costs what has been read and not more; closing `data` before its end ends the
statement, and its remaining rows are never fetched. Host+C reaches an open or
a read that is waiting, as it does a request's, and the folder's last handle
closing interrupts a statement that is still running (SQLite's
`sqlite3_interrupt`), so a long query a program gave up on stops.

**`columns`** reads the last statement's column names as one Lisp datum, a
vector of strings, `#("id" "name" "age")`, and `#()` for a statement that has
none. It can be opened once `data` has been opened for the statement.

**`status`** reads one line about the last statement: `ok <changes>
<rowid>`, the rows it and its triggers inserted, updated or deleted, counted
from the statement's own start so that a `SELECT` or a `CREATE TABLE` is 0,
and the connection's last inserted row id (`ok 1 17`), or `error <message>`, SQLite's own words or the
device's, on one line (`error near "SELEC": syntax error`). A program that
got `-7` from `data` reads `status` to learn why. Before the first statement
there is nothing to say, and opening `status` is `-7`. A statement whose rows
fail part way, which SQLite allows, answers the next read `-7` and leaves
`error` in `status`.

**The listing.** `/dev/sql` lists `clone` and the folders that are open, and a
folder lists its six files. Databases are not listed, as hosts are not under
`/dev/net`; writing, `mkdir` and `remove` under `/dev/sql` are `-7`, so a
database is made by naming it and emptied with SQL. **At most sixteen
connections** are open at once; a seventeenth `clone` is `-5`.

**A statement, step by step.** A table, a row put in, and the rows read back:

1. Open `/dev/sql/clone` for reading and writing, and read `3`; write
   `database notes`.
2. Write `create table if not exists people (id integer primary key, name
   text, age integer)` to `/dev/sql/3/query`, open `/dev/sql/3/data`: it is
   empty; close it.
3. Write `insert into people (name, age) values (?, ?)` to `query` and
   `"ada" 36` to `params`, then open and close `data`. `status` reads `ok 1 1`.
4. Write `select id, name, age from people` to `query`, open `data`, and read
   `#(1 "ada" 36)`; `columns` reads `#("id" "name" "age")`.
5. Close `data`, then the `clone` handle; the folder and its connection go.

**What the rest needs.** The bridge: `rusqlite` with its own SQLite built in,
and commands to open a named database in the app's data folder, run a
statement with its parameters and take its first step, fetch the next batch of
rows, end a statement, interrupt one, and close; connections held in Rust by
number, as `http_stream`'s requests are, and a statement run off the window's
thread. Values cross the JSON bridge tagged with their type, an integer as its
digits, so a 64-bit integer arrives exact where a JavaScript number would round
it. The device writes and reads the Lisp notation itself, so the bridge knows
nothing of Lisp.

## The program device: `/dev/proc`

Native programs, in the desktop app only, as a device of its own. Its design
was settled on 2026-12-17 before any code, and it was built the same day in
the order TODO-TAURI.md section 5 gives. It is shaped like `/dev/net`'s and `/dev/sql`'s
connection folders, so the three devices read alike and the ABI needs nothing
new: a run is a folder, `ctl` takes lines, and its standard streams are files.
The browser has no `/dev/proc`, as it has no `/dev/net`.

**Only programs a person has allowed run.** A program is named, never given as
a path: `program git` asks for `git`. The first time a name is asked for, Rust
finds it on the app's `PATH` and asks in a native dialog, which the page cannot
answer for the person: *Allow wdos to run git (C:\Program Files\Git\cmd\git.exe)?*
The answer, either one, is kept in `programs.json` in the app's config folder,
beside `disks.json`, with the path that was shown, so the dialog is asked once
for each name and a later change to `PATH` cannot swap the program a person
allowed. A person may edit the file by hand, to allow a program ahead of time,
to take one back, or to point a name at another path; the page never writes it
and no command lets it. A name is 1 to 64 letters, digits, `.`, `-` and `_`,
so it cannot climb or name a path, and is folded to lower case, so `Git` and
`git` are one program and asked about once. A name that leads to nothing on
`PATH`, or to a script, is never asked about and nothing is kept for it; a
`programs.json` that does not parse refuses every program rather than asking
over what a person wrote. A program that was refused, or that is no
longer at its path, makes the open of `stdout` that would start it answer `-7`
(`status` says which).
`tauri-plugin-shell`'s scope, which TODO-TAURI.md first named, is fixed when the
app is built, so it cannot hold a list a person adds to while the app runs; the
device uses Rust's own `tokio::process` behind commands of its own, each behind
its permission as the `sql_*` calls are.

**A program starts in `/home`'s folder on disk,** the folder a person pointed
`/home` at with host+O, which is the folder they chose to share with wdos. While
`/home` is the app's own store there is no folder to start in, and a run is
refused (`-7`, and `status` says so). The device does not confine what the
program does after that: it runs with the person's own rights, as anything
they start does, and that is what the dialog asks them to agree to.

**No shell.** The program is started directly with its arguments, each a
separate string, so an argument can never be read as a second command, a pipe
or a redirection. A pipeline is a loop in the program. On Windows, a batch file
(`.bat`, `.cmd`) cannot be run, since `cmd.exe` would parse its arguments; the
dialog is never shown for one, and the run is refused in words.

**The files.** Opening `/dev/proc/clone` makes a run, numbered from 1 and never
reused in a session. Its folder is `/dev/proc/<n>/`:

| File | Opened for | What it is |
| --- | --- | --- |
| `ctl` | read and write | reading answers `<n>`; writing gives commands |
| `stdin` | write, or read and write | bytes for the program's standard input; never read |
| `stdout` | read | opening starts the program; reads its output as it comes |
| `stderr` | read | its error output, as it comes |
| `status` | read | `ready`, `running`, `exit <code>`, `killed`, or `error` and why |
| `wait` | read | the same, once the program has ended; opening it waits |

The open `clone` is the folder's `ctl`, and its lifetime is its handles, as a
request folder's is: the folder lives while any handle on it or in it is open.
**When the last handle goes, a program still running is killed,** with its
process tree, so nothing a session started outlives it. A restored session has
no runs.

**`ctl`'s commands,** one a line, taken whole or not at all, a line the device
does not know `-7`:

| Command | Means | Unless said |
| --- | --- | --- |
| `program <name>` | the program to run, by its allowed name | required |
| `arg <text>` | one more argument, the rest of the line as it is | none |
| `kill` | stops the program, if it runs | — |

An argument holds no line break, since a `ctl` line cannot; one that needs one
is a file the program reads. `program` and `arg` are refused once the program
has started.

**Opening `stdout` starts the program,** as opening `body` sends a request:
the device asks Rust to start it, and the open answers when it has started, or
`-7` when it could not (no `program`, not allowed, not found, no folder), with
`status` saying why. `stdout` and `stderr` read what the program has written
and not yet been read, and a read with nothing to give waits, as a read of a
streamed body does, until there is output or the program has exited; at exit,
end of file. Host+C reaches a read that waits, and abort lets the folder go,
which kills the program. Opening `stderr` before `stdout` waits for the start.
Output is read from Rust a request at a time, so a program that writes more
than is read waits on its pipe rather than filling the page's memory. Error
output is drained as it comes instead, up to 4 MiB held unread, so a reader
that reads `stdout` to its end before `stderr`, as `run-program` does, never
leaves a program waiting on a full error pipe with its output unended.

**`wait`** reads as `status` does, once the program has ended: its open waits
for the start, then for the end, as Plan 9's `/proc/n/wait` does. The end of
`stdout` is not the program's end, since a program can close its output and
run on, and an exit is reported a moment after the output ends.

**`stdin`** is written before the start or while the program runs. What was
written before is given to the program first. Standard input is closed, so the
program reads end of file, when `stdin` is closed after the start, or at the
start when it is not open then: a program that reads its input to the end does
not wait for a person who never meant to give it any.

**`status`** reads `ready` before the start, `running`, then `exit <code>` when
the program ended, `killed` when the device or `kill` stopped it, or `error`
and why the start failed.

**Limits:** sixteen runs at once (`-5` at `clone`), and `ctl` and `stdin` up to
the device's 4 MiB before the start (`-5` past it).

The bridge is built: `src-tauri/src/proc.rs` holds the runs and eight
commands reach them, `proc_start` (the allowing, the folder and the start, with
what `stdin` held and whether to close it), `proc_write`, `proc_close_input`,
`proc_read` (up to so many bytes of `stdout` or `stderr`, as raw bytes, once
there are some; none at the end), `proc_status`, `proc_wait`, `proc_kill` and
`proc_close`,
as `nativeProc` in `src/os/native.js`. A failure answers its kind (`name`,
`refused`, `missing`, `script`, `folder`, `limit`, `gone`, `failed`) and words.
A program is started with no console window, and on Windows `taskkill /T`
kills its tree; elsewhere it leads a process group of its own, which is killed
whole. Closing the window lets every run go. A debug build takes
`programs.json`'s folder from `WDOS_PROC_DIR` and answers the dialog from
`WDOS_PROC_ASK` (`allow` or `deny`) when they are set, so
`tools/tauri-check.mjs` needs no person; a release build always asks, in the
app's config folder.

The device is built: `src/fs/providers/proc.js` serves `clone` and the run
folders over a transport (`nativeProc` in the app, nothing in the browser, so
`/dev/proc` is mounted only where a transport is given). It keeps what `stdin`
is given before the start and hands it to the start, with whether `stdin` is
still open; after the start, writes go straight to the program, and the last
`stdin` handle closed closes its input. `stdin` opens to write, or to read and
write, since that is how `open-input-output-file` opens a file and the
compiled runtime's port of that kind writes through, where its output file
port gathers its text and writes it at its close; it is never read.
`tools/paces-proc.mjs` drives the device over real programs, Node itself run
with `-e` scripts through `child_process` (`tools/proc-transport.mjs`), which
reads, pauses and kills as the bridge does: the grammar, input before and
after the start, end of file, streaming, error output read last, `wait`,
kill, the last handle, the limits, the start folder and a run through a
machine's syscalls.

**A Lisp library over the files,** `(require 'proc)` (`lib/proc.lisp`), made
only of them. Its shape follows Common Lisp's `uiop:run-program`:
`(run-program "git" "status")` runs a program to its end with its input closed
and answers its output as a string, and `(run-program/input text "sort")`
gives it `text` first. An exit code other than 0 is an error whose message
names the program and the code and quotes its error output (the first 500
characters, trimmed), with the code and the whole error output as irritants; a
program that did not start is an error in the bridge's words.
`process-start` answers a process record: `process-input` is a port to its
standard input (opened with `open-input-output-file`, so each write reaches the
program at once), `process-output` and `process-error` read its output as it
comes, `process-wait` reads `wait` and answers the exit code or `#f` when it
was killed, `process-kill` writes `kill`, and `process-close` closes the ports,
each whatever the others do, letting the run go and killing a program still
running. `process?` and `process-name` complete it. Chapter 17 of the manual
shows it; `docs/examples/proc.lisp` runs the computer's own `sort`.

## `/home` as a disk slot

`/home` is a slot, after Mini Micro's disks: `/` is the system disk, rebuilt at
every boot, and `/home` shows the app's own store (OPFS, or memory where there is
none) until a person points it at a folder on the computer. Pointing it is
`Vfs.remount`, which swaps the provider under a mount point and never copies: the
store's files stay in the store, and pointing the slot back shows them again. A
file already open keeps the disk it was opened on, because a handle holds the
mount entry it went through and `remount` puts a new entry in the table rather
than changing the old one.

`src/os/disk.js` is the slot, and a backend says where a folder comes from:

- In the browser, `showDirectoryPicker`, only inside a click or a key press. The
  folder is an `OpfsProvider`, because a picked directory and OPFS answer the same
  File System Access calls. Its handle is remembered in IndexedDB, but its
  permission is not: `queryPermission` comes first, so a grant the browser still
  holds is not a dialog, and a `prompt` at boot leaves the slot on the store,
  waiting for one click to reconnect.
- On the desktop, Rust. `home_choose` opens the native dialog on an async
  command's thread, keeps the path as a second root beside `/mnt/host`'s, and
  remembers it in `disks.json` in the app's config folder. The page reaches it
  through the same `fs_*` bridge with `disk: 'home'`, and never sees the path.

A cancel, a refusal and a shell with no picker are answers rather than errors —
`cancelled`, `denied`, `unsupported` — and the tree is untouched. Every change is
one line at the console, written through `/dev/console` like any program's output
(`home: the folder docs`, `home: unchanged, …`), and the line `/etc/store.txt`
holds, so the boot banner says what `/home` is.

It is reached from inside the machine by the **host key**, Right Ctrl unless the
person chose another (`src/os/host-key.js`; the page's **host key** button takes
the next key pressed and keeps it in `localStorage` as `wdos.host-key`): while it
is held, every key is the page's and none reaches the console, so host+O chooses
a folder and every other chord stays a program's.
The page also has a control at the bottom left, and the slot is `wdos.disk` for a
caller outside the console. It cannot be a Lisp command, because a picker answers a
promise and a Lisp call cannot wait.

Output while a prompt is open does not land on the line being typed. `TextDisplay`
takes the prompt off the grid, writes the text where the prompt was, and draws the
prompt and the typed line again below it — with the kernel's own `> ` in front,
because those cells are kept and moved with it. So the answer is a line of its own
above the prompt, and the line the user was typing is unchanged and still editable.

## The ABI: version 22, polled

OPFS is asynchronous and the ABI is integers in, integers out, on a kernel that
is synchronous. The machine already solved this for input: `read_line` returns
`0` while it waits and the kernel polls. Filesystem calls follow the same rule,
with a single status convention:

- a result `>= 0` is success, and means what the call says it means;
- `-1` is pending: the host is still working, so call again with the same
  arguments and the same handle; the retry is the poll;
- `-2` not found, `-3` not a directory, `-4` is a directory, `-5` no space,
  `-6` bad handle, `-7` invalid argument, `-8` busy or locked elsewhere,
  `-9` read-only filesystem.

| Number | Name | Arguments | Returns |
| ---: | --- | --- | --- |
| 8 | `open` | `path`, `flags` | a handle `>= 0`, or a negative status |
| 9 | `close` | `handle` | `0`, or a negative status |
| 10 | `read` | `handle`, `buffer`, `capacity` | bytes read (`0` at end of file), or pending |
| 11 | `write` | `handle`, `buffer`, `length` | bytes written, or pending |
| 12 | `seek` | `handle`, `offset`, `whence` | the new absolute offset, or pending |
| 13 | `scan` | `handle`, `index`, `buffer`, `capacity` | name bytes written (`0` at the end), or pending |
| 14 | `unlink` | `path` | `0`, or a negative status |
| 15 | `mkdir` | `path` | `0`, or a negative status |
| 27 | `control` | `handle`, `request`, `address`, `length` | `0` for mutation, query reply length, or a negative status |

ABI 21 also adds `wait_frame` (28) and `real_time` (29); they are not filesystem
operations. A frame wait uses the page/machine tick, not an asynchronous file
reply or a timer. ABI 22 adds `display_size` (30), also independent of files and
device handles. See [the syscall ABI](os.md#the-syscall-abi-version-22).

- `path` is UTF-8 bytes in the kernel's own memory, NUL-terminated. The host
  copies them out before it does anything asynchronous, so the kernel may reuse
  the buffer the moment the call returns.
- `flags` are the DOS bits that matter: `1` read, `2` write, `4` create, `8`
  truncate. `open` of a directory is legal and yields a handle `scan` can walk;
  `read` on it is `-4`.
- `read` and `write` move a per-handle offset, so a program that reads a whole
  file never names an offset; `seek` is there for the programs that do.
- `scan` is a directory listing by index, not a streaming iterator: index `0`
  is `.`, `1` is `..`, and the rest are the provider's entries in its own order.
  A kernel that keeps the index needs no state in the host between calls.

### When a call cannot answer at once

`-1` is a join, not a start. The first call starts the work, answers `-1` and
remembers the request under its identity: the call's number and the arguments
that call means. For `open` that is the copied path and the flags — not the
address it was staged at, so a kernel that restages a path asks for the same
open. The table is one machine's, so two machines on one mount never share a
request.

A retry with the same identity answers `-1` again and asks the provider nothing.
That is the whole rule a kernel follows: `open` until the answer is not `-1`. The
retry that finds the request settled takes the answer and drops the entry, so a
handle appears on a retry rather than on the call that started the wait, and it
is counted only for an open that succeeded.

- A machine may have 32 requests in flight. A call made while the table is full
  is `-8`: a kernel that is not picking its answers up should not start more.
- A halt clears the table. An answer nobody picked up is closed like any other
  fd, and a handle that arrives after the halt is closed as it arrives, so an
  open that was out when the machine stopped leaks nothing.
- All eight file calls join it, not just `open`: the async mount answers a
  promise for `read`, `write`, `seek`, `scan`, `close` and `unlink` too, and the
  host holds the bytes or the name until it settles.
- `src/os/requests.js` is not this table. It answers a request id that a caller
  polls by number, and a syscall has no second return value to spare: the one
  integer is the answer, so the retry is the poll.

### Who polls

A kernel polls by calling again. The two Lisp prompts do it in two ways.

**The compiled REPL waits.** Its machine runs in a worker, which can sleep: the
worker posts the call and waits in `Atomics.wait`, and the page makes the call
again each tick, joining the request in flight, until the answer comes and it
wakes the worker with it. A line never runs twice, so what it printed before the
call is printed once, and nothing bounds how many calls a line makes or how many
bytes they deliver ([runtime.md](runtime.md), "The machine in a worker"). The
price is the one this design once set aside: the page must be cross-origin
isolated for the shared memory, which `public/sw.js` arranges.

**The reference prompt replays.** `?kernel=cog` runs the reference evaluator on
the page's thread, which cannot suspend a form half-way. So the retry is the
datum: `src/cog/system.js` keeps a log of the file calls a datum has made, and a
datum that stops on `-1` (`Pending`, which no Lisp handler sees) is evaluated
again from the top on a later tick. A replayed call answers from the log instead
of asking the provider, which is what makes a write or an `unlink` happen
exactly once however many attempts the datum takes.

- An entry is the call's number, its arguments, its answer, and — for `read`
  and `scan` — the bytes it delivered. Those two move an offset and an index, so
  asking again would answer the *next* bytes; the replay puts the logged ones
  back into the machine's memory instead.
- A call whose number or arguments differ from the entry is a datum that is not
  making the same calls twice: the log from there on is dropped and the datum
  continues live.
- Each datum has a log of its own, so the data before it on the line are not run
  again, and what it printed is held until the attempt that finishes.
- Limits keep the log bounded: 256 calls and 1 MiB of `read` and `scan` bytes. A
  datum that outgrows either stops replaying, and from then on a `-1` is
  answered to the program as a file error rather than stopping the datum.

Either way, the bytes belong to the attempt that takes the answer, not the one
that started the work. A kernel rebuilds its buffer when it asks again, so the
host puts a `read` or a `scan` answer's bytes into the call that picks the answer
up, not into the attempt that was still out when they arrived. Without that,
`dir` over OPFS printed eight NULs: `note.txt` is eight bytes, they had been
delivered before the retry rebuilt the buffer, and only the length was left.

## What runs where

- `src/fs/` — path parsing and normalization, the mount table, the node and
  handle model. No DOM, no storage: given a provider, it works in a pace.
- `src/fs/root.js` and `src/fs/seed.js` — the tree a machine boots on and what a
  first boot writes into it.
- `src/fs/providers/` — `memory` (a Map of names to bytes, used by every pace),
  `console` (the device table above), `opfs` (the browser store, with the worker
  bridge and the lock manager handed in).
- `lib/compiler/runtime.lisp` — the compiled REPL's file builtins, `load` and
  `compile-file`, over the numbered calls; `src/wasm/` carries them to the page.
- `src/cog/system.js` — the same builtins for the reference evaluator, with an
  arena in the machine's memory for paths and byte runs, and the replay log.
- `src/cog/programs.js` — the programs `/bin` holds (`echo`, `ls`, `cat`, `cp`,
  `rm`, `mkdir`, `cd` and `pwd`) as cog-lisp source, and `/etc/init.lisp`,
  which loads them.
- `src/os/host.js` — the eight calls as syscalls, plus the handle table and the
  in-flight table a retried call joins.
- `src/core/sanity.js` — `cd` and `dir` on top of the same calls, the shell the
  OS paces drive.

Nothing in `src/fs/` may import from `src/display/`, and nothing there may
import a browser global it does not get as an injected provider. That is what
lets the same code run in Node for the paces and in the page for the shell.

## Verification

- **Path paces** — normalization table: `/`, `//`, `.`, `..`, `..` at root,
  relative paths against a known current directory, and the component and length
  errors.
- **VFS paces** — over the memory provider: create, write, read back, seek,
  truncate, list with `.` and `..`, remove, and the negative statuses for the
  wrong kind of node.
- **Device paces** — `/dev/null` swallows and reports success, `/dev/console`
  and `/dev/tty` write at the caret, `dir /dev` lists what the table says.
- **In-flight paces** — a fake asynchronous provider, headless: the first `open`
  answers `-1` and so does every retry, with one provider call for the whole
  request; the settled retry takes an fd; 32 unclaimed calls fill the table and
  the next is `-8`; and both halt orders — answer still out, answer waiting for
  a retry — leave no handle open.
- **Lisp file paces** (`tools/paces-cog-kernel.mjs`) — on both prompts: a
  program writing and reading the tree through the calls, a call that answers
  late, `echo`, `pwd`, `cd` and `ls` walking the tree, `cat`, `cp` and `rm`, a
  missing source leaving the target alone, a failed call as a file error a
  program can guard, `/etc/init.lisp` loading `/bin`, and a program edited on the
  machine being what loads.
- **Seed paces** (the same module) — a fresh root comes up with `/etc`, `/bin` and their files,
  and a second seed creates nothing and keeps an edited program.
- **OPFS paces** — the provider over a fake store, headless: a file written and
  read back through the async tree — its bytes in the store before any close — and
  through a worker's access handle, a
  directory listed once, `mkdir` and `remove` answering what memory answers, a
  held lock answering `-8` to a second opener and freeing on close, a quota
  refusal answering `-5` from both backends, and a machine whose `/home` is the
  provider taking its fd, its bytes and its close on retries across `-1`.
- **Browser paces** — still to come: the provider in the page, writing,
  reloading, reading back, and a second tab reporting "busy" on a locked file
  rather than hanging.

## Order of work

This design-stage sequence is historical. Its results and checks live in
[DONE.md](../DONE.md); [TODO.md](../TODO.md) keeps the remaining work. In short:

1. Path resolution, the mount table and the memory provider. **Done.**
2. The synthetic `/dev` provider, so `cd /dev` and `dir /dev` are real before
   anything is stored. **Done.**
3. ABI v5, synchronous at first, with the host's fd table and the six calls.
   **Done.**
4. `cd` and `dir` over the VFS, with case preserved and the drive letter gone.
   This is the last DOS-shaped code, not the first of a DOS file command set.
   **Done.**
5. The Lisp reader, evaluator and REPL, which need none of the above except the
   file primitives; `ls`, `cat`, `cp` and `rm` are Lisp, never
   `TYPE`/`DEL`/`COPY`. **Done**, and the file primitives with them: the
   programs are files in `/bin`, not kernel code.
6. The allocator and memory map the evaluator needs, then the port to `no_std`.
   **Done**, and retired with the Rust kernel in Track E9: the Lisp is cog-lisp
   now, compiled to WebAssembly by its own compiler.
7. OPFS behind `/home`, the pending convention, and the first program that edits
   and runs scripts. **Done**, but for the quota readout and the browser pace
   (D1): `/home` is its own mount, `createRoot({ home })` takes the OPFS
   provider, the page hands over its store, both evaluators poll a `-1` by
   replaying the line, and `load` runs a script.


## Private file-picker metadata

The two evaluators use `%picker-data` with exact read-only open modes 16385
(metadata) and 32769 (bounded directory). The descriptor contains a copy of
metadata, never a handle to the selected file. Stat replies distinguish a file,
directory, absence and an unsupported target; rejection is not absence. Tokens
are transient comparisons, not authority. Lists carry a one-character kind
prefix and a name per line; names containing controls are refused. The native
picker stops at entry 257 before filtering or returning any list. Ordinary
file opens, `directory?` and `directory-list` keep their existing semantics.
