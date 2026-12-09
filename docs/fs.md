# The filesystem

The shell behind the prompt has a current directory, and `cd` and `dir` walk it
through the file calls of ABI v6. This document settles what they stand on:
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
| file | a byte string with a length | yes, read and written |
| device | no storage; the provider supplies the bytes | yes, read and written |

There are no symlinks, no hard links and no permissions beyond DOS's read-only
bit. Those are all answerable when a program asks for them and none of them are
needed to run the first program, so none of them are invented now.

A node is never addressed by identity, only by path. A handle from `open` is an
index into a host-owned table, so a program holds a small integer that means
nothing outside the machine it came from, and the host can close every handle
when a machine halts.

## The mount table

The VFS is a table of mounts, each a normalized absolute path and a provider:

```
  /         root         the seeded system tree, in memory
  /dev      devices      synthetic; enumerated from the provider
  /dev/db   records      the platform's storage; one file per key
  /dev/net  net          a URL is a path; the desktop's `http_request`
  /home     opfs         its own tree; the provider when a browser passes one
    /mnt/host host           the desktop's own disk, through its `fs_*` bridge
  /mnt/<n>  picked         a directory the user chose with `showDirectoryPicker`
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
or the boot script survives every later boot. `/home` and `/tmp` need no entries:
they are mounts, and the table answers for them.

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
| `/dev/console` | never produces bytes | appends CP437 cells at the caret | the console `write` already reaches |
| `/dev/tty` | as console | as console | the same device under its Unix name |
| `/dev/null` | end of file | discarded, reports success | always exists |
| `/dev/random` | random bytes | discarded | later; needs no ABI change |

Devices are why the mount table earns its keep before OPFS exists: a memory-only
VFS with `/dev/console` already gives the shell something real to `cd` into and
`dir` to list, and a pace can prove it without a browser.

`src/fs/providers/console.js` is the rows above that the ABI can already serve:
`/dev/console`, the same device as `/dev/tty`, `/dev/null`, and the directory
itself. It stores nothing — a handle names a device and nothing else does
anything with it. Writing to the console calls the sink the machine was built
with, `(bytes) => host.printCells(bytes)`, so the bytes reach the caret by the
same path `write` uses and no provider ever knows what a screen is. Reading the
console is `-7`, `/dev/null` reads as end of file, `seek` succeeds and does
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

`src/fs/providers/net.js` takes one request as a promise — the page hands it
`native.httpRequest`, which is `http_request` in the desktop shell — so a pace
drives the real provider against a transport in memory and nothing here knows
Tauri, `fetch` or a global. A browser is not given the device in `fetch`'s place:
CORS would answer a program's read with a status it cannot see behind, so the
browser simply has no `/dev/net`.

The bridge answers a body and no offsets, so the whole body is read at `open` and
the handle serves it from there; a body over the device's `limit` (4 MiB) is `-5`
rather than a session that grows until it dies. `open` is the only call that
crosses the network, so the ABI's pending convention does its work once: the
kernel is told `-1`, and the retry finds the handle.

A response's status is the file's status: 2xx is the body, 404 and 410 are `-2`
because the name is not there, and anything else — including a request that could
not connect at all — is `-7`. Writing, `mkdir` and `remove` are `-7`, and so is a
path that climbs (`..`) or that has an empty component: a program names a URL the
way a person writes one, not a path that happens to parse.

A request that has not answered in ten seconds is `-8`, which a program reads as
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

There is nothing to list. `/dev/net` is a directory with no entries, because a
host is a URL a program already knows rather than a name the device could hand
back; `dir /dev/net` says so instead of pretending a tree is there. `/dev`'s
provider does list `net` — the wiring that mounts the device asks it to — so a
`dir /dev` shows the mount beside the console it also cannot read.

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

## A directory the user picked: `/mnt/<name>`

A browser can hand a page a directory outside its own storage — Documents, a
project, a folder on a stick — but only through `showDirectoryPicker` and only
inside a user gesture, so this mount cannot be in the boot path. `src/os/picker.js`
takes the picker as a function and mounts what it answers at `/mnt/<its name>` —
`/mnt/docs` for a directory called `docs` — as an `OpfsProvider`, because a picked
directory and OPFS answer the same File System Access calls. `/mnt` and the name
under it are made on the root tree first, the way `/mnt/host` is: a mount is not an
entry in a directory, and `dir /` has to reach it.

The permission is asked here rather than deeper. `queryPermission` comes first, so
a grant the browser remembers is not a dialog, and `requestPermission` only for a
`prompt` — which the picker's own gesture is what allows. A cancel, a refusal and a
browser with no picker are answers rather than errors: `{ mounted: null, reason }`
with `cancelled`, `denied` or `unsupported`, and the tree is untouched, because a
user closing a dialog is not something a program should see. A name that is already
mounted answers `{ mounted, already: true }`.

It is reached from inside the machine by **Ctrl+O**: the page listens for that chord
before the console does, and the console already leaves every ctrl chord alone, so
the line being typed is still there after the press. The result is one line at the
console, written through `/dev/console` like any program's output — `mounted
/mnt/docs`, `already mounted at /mnt/docs`, or `no directory mounted:` and why. The
same pick is `await wdos.mountPicked()` for a caller outside the console; it cannot
be a Lisp command, because a picker answers a promise and a Lisp call cannot wait.

Output while a prompt is open does not land on the line being typed. `TextDisplay`
takes the prompt off the grid, writes the text where the prompt was, and draws the
prompt and the typed line again below it — with the kernel's own `> ` in front,
because those cells are kept and moved with it. So the answer is a line of its own
above the prompt, and the line the user was typing is unchanged and still editable.

## The ABI: version 7, polled

OPFS is asynchronous and the ABI is integers in, integers out, on a kernel that
is synchronous. The machine already solved this for input: `read_line` returns
`0` while it waits and the kernel polls. Filesystem calls follow the same rule,
with a single status convention:

- a result `>= 0` is success, and means what the call says it means;
- `-1` is pending: the host is still working, so call again with the same
  arguments and the same handle; the retry is the poll;
- `-2` not found, `-3` not a directory, `-4` is a directory, `-5` no space,
  `-6` bad handle, `-7` invalid argument, `-8` busy or locked elsewhere.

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
- All seven file calls join it, not just `open`: the async mount answers a
  promise for `read`, `write`, `seek`, `scan`, `close` and `unlink` too, and the
  host holds the bytes or the name until it settles.
- `src/os/requests.js` is not this table. It answers a request id that a caller
  polls by number, and a syscall has no second return value to spare: the one
  integer is the answer, so the retry is the poll.

### Who polls: the line, replayed

A kernel polls by calling again, and both evaluators run a form to completion —
neither can suspend in the middle of one. So the retry is the *line*: the
filesystem primitives keep a log of the file calls the line has made, and a line
that stops on `-1` is evaluated again from the top. A replayed call answers from
the log instead of asking the provider, which is what makes a write, an `unlink`
or a console write happen exactly once however many attempts the line takes.

- An entry is the call's number, its four arguments, its answer, and — for
  `read` and `scan` — the bytes it delivered. Those two move an offset and an
  index, so asking again would answer the *next* bytes; the replay puts the
  logged ones back into the kernel's memory instead.
- The call the line stopped on is logged as `pending` and asked again live on
  the next attempt, where the host joins it to the request already in flight.
- A call whose number or arguments differ from the entry is a line that is not
  making the same calls twice: the log is dropped and the line continues from
  there, live. Nothing after such a point can be replayed, and nothing before it
  is replayed again either.
- A fresh line clears the log, and a retry rewinds to its first entry. The log
  belongs to the line, not the session, so a line that fails or finishes leaves
  nothing behind.
- Limits keep the log bounded: 64 calls and 32 KiB of `read` and `scan` bytes.
  A line that outgrows either stops replaying, and from then on a `-1` is
  answered to the program as `(errno pending)` rather than stopping the line. A
  line too big to run again must not be. The shell's own `dir` and `cat` are not
  lines: they carry on from where they stopped, so the bounds are a program's,
  not a command's.
- Measured in Chromium against the OPFS mount at `/home`, a line stops well
  inside the log's bounds, and at two different limits. A file meets the session's
  room: `(cat "/home/f")` prints 1,536 bytes — three 512-byte chunks — and answers
  `#t`, a 2,048-byte file prints all of its bytes and then the prompt answers
  `error: out of space: this session has no room left; type reset to start over`,
  and a 40 KB file stops at those same two kilobytes. A listing meets the
  evaluator's depth: `(ls "/home/d")` lists 20 names and answers `#t`, and 24
  names print their first 23 and then `error: too deep: this form nests more calls
  than the evaluator allows`, as eighty do. That cap is `MAX_DEPTH` in
  `kernel/src/eval.rs`, 24 nested calls, and the library's `ls` is a loop of them,
  one per name, so the 24th name is one too deep. The same module run in node over
  a directory of its own puts the edge there exactly — 22 names answer `#t`, and
  23 print all 23 and then fail — and a countdown defined at the prompt shows it
  with no file at all: `(down 23)` answers `0` and `(down 24)` answers the same
  error. The JavaScript port has no depth bound, and lists all eighty.
  `(errno pending)` was never the answer: it needs 31 chunks — 15,872 bytes — for
  `cat` and about thirty names for `ls`, past both limits, and the arena a line
  uses is never given back — a retry keeps the strings it built — so even three
  512-byte `cat`s in a row leave no room for a fourth. Neither error ends the
  session: after either `(+ 1 2)` answers `3` and a 512-byte `cat` prints again.
  Which is why a big file belongs in the shell's `cat`, which reads it a chunk at a
  time, or in a program that reads the handle itself.
- The wait is not a Lisp condition. It unwinds as `PendingCall`, a plain `Error`
  in the JS port and `ERR_WAIT` in the kernel, so `guard` — which catches
  `LispError` alone — cannot swallow it.
- An operation that makes more than one call has to stop at the wait itself, not
  only at the end of the line. `cd` opens a directory, lists it and closes it, and
  a `scan` that has not answered means the `close` must not run: the retry asks
  for that listing again, and a handle closed under it answers `bad-handle`. The
  JS bridge gets this for free because every call goes through the log; the
  kernel's `load` and `cd` call `file_now`, which returns `ERR_WAIT` the moment a
  call is still out, and its failure paths leave the handle to the replay.
  The kernel's *shell* screen meets the same waits and answers them two ways,
  because it can. `cd` is three calls — open, list, close — so it replays from the
  log like a prompt line: `read_command` keeps the typed line and runs it again.
  `dir` and `cat` are loops with no fixed size, and a loop is what the log's bounds
  forbid, so they carry on instead of replaying: the kernel keeps the command it
  was in the middle of, the handle it opened and the name it is waiting for in its
  own state, and the attempt that asks again resumes there. `dir` scans the name
  that has not arrived and `cat` reads the bytes that come next — the handle's
  offset has already moved past the chunks it printed — so a hundred names or a
  megabyte of bytes is one call at a time and never touches the log. Their console
  writes are direct rather than logged for the same reason: nothing in a `dir` or
  a `cat` prints between two calls of a line that runs again, so nothing needs
  answering from the log.
- The bytes belong to the attempt that takes the answer, not the one that started
  the work. A kernel rebuilds its buffer when it runs a line again, so the host
  puts a `read` or a `scan` answer's bytes back into the call that picks the
  answer up, not into the attempt that was still out when they arrived. Without
  that, `dir` over OPFS printed eight NULs: `note.txt` is eight bytes, they had
  been delivered before the retry rebuilt the buffer, and only the length was
  left.

The cost is explicit: file effects are exactly once, Lisp-level effects before a
wait can run again (there is no per-form memoisation), and a program at the prompt
that spends more than 64 calls on a slow mount gets an errno instead of a wait.
This is why the prompt's unit of work is a line and not a file: the prompt is what
retries.

Polling is the whole trade. The alternative — moving the machine into a worker
and giving the kernel real blocking `read` on a sync access handle — is faster
and more faithful, and it costs the console and the render loop their place on
the main thread. The polled calls keep one machine implementation, work on every
browser that has OPFS at all, and need no `SharedArrayBuffer`, no COOP/COEP
headers and no changes to the page.

## What runs where

- `src/fs/` — path parsing and normalization, the mount table, the node and
  handle model. No DOM, no storage: given a provider, it works in a pace.
- `src/fs/root.js` and `src/fs/seed.js` — the tree a machine boots on and what a
  first boot writes into it.
- `src/fs/providers/` — `memory` (a Map of names to bytes, used by every pace),
  `console` (the device table above), `opfs` (the browser store, with the worker
  bridge and the lock manager handed in).
- `src/lisp/fs.js` — the file calls, `cd`, `pwd`, `current-output`,
  `set-output!` and `load` as Lisp primitives over one machine's syscall surface,
  with an arena in that machine's memory for paths and byte runs. `load` is
  `read` plus `eval`: a script anywhere the machine can read is a command list.
- `src/lisp/library.js` — the programs `/bin` holds (`echo`, `ls`, `cat`, `cp`,
  `rm`, `with-output` and the flag names) as Lisp source, and the writer that
  seeds them.
- `src/os/host.js` — the seven calls as syscalls, plus the handle table and the
  in-flight table a retried call joins.
- `src/core/sanity.js` and `kernel/src/lib.rs` — `cd`, `dir` and the file
  commands on top of the same six calls, so the two kernels stay comparable.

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
- **Lisp file paces** — every call's value and every errno, a file written and
  read back through the calls, `cat` reaching the console in chunks, `ls`
  skipping `.` and `..` and printing nothing for an empty directory, `cp`, `rm`,
  a redirect through `set-output!`, `cd` refusing a file, and the REPL loading
  its programs from `/etc/init.lisp` before its first prompt.
- **Boot paces** — a fresh root comes up with `/etc`, `/bin` and their files, a
  second seed creates nothing and keeps an edited program, a boot script that
  leaves a program out leaves it unbound, `(load "/home/x.lisp")` defines what
  the file defines, and a machine whose root was never seeded prints one line
  and stays usable.
- **Kernel parity** — the same script through the JS kernel and the compiled
  kernel, comparing screens as the existing `os` paces do.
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

The full sequence, its reasoning, and what each step is checked by live in
[TODO.md](TODO.md). In short:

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
7. OPFS behind `/home`, the pending convention, and the first program that edits
   and runs scripts. **Done**, but for the quota readout and the browser pace
   (D1): `/home` is its own mount, `createRoot({ home })` takes the OPFS
   provider, the page hands over its store, both evaluators poll a `-1` by
   replaying the line, and `load` runs a script.
