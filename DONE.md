# What wdos has built

This is the record of finished work: what exists, what it does, and how it is
checked. [TODO.md](TODO.md) carries what is still open; the design notes live in
[docs/display.md](docs/display.md), [docs/core.md](docs/core.md) and
[docs/os.md](docs/os.md).

wdos began as a display experiment — can a browser page reproduce a DOS console
faithfully? — and now boots a small machine behind that console: a kernel in the
page, a prompt, a line editor and a shell that answers the line you type. Nothing
is emulated hardware; the browser replaces it, and every surface is sized to the
page rather than to a fixed video mode.

## The display system

The presentation layer came first, because everything else draws through it. It
is a host-side compositor of eight layers, numbered 0 (front) to 7 (back), over
black, with six modes per layer: `off`, `solidColor`, `text`, `pixel`, `tile` and
`sprite`. All six are implemented, and a slot swaps in a display of the new type
when you assign `display.mode`, detaching the object you were holding — so the
pause scripts re-read the display after every mode change to prove it.

A color is a plain `{ r, g, b, a }` object with 0–255 channels, the same units as
`ImageData`; the palette is shared and frozen, `equals()` makes dirty checks
value-based, and `toCss()` is the only place a color becomes a string. There are
no hex strings anywhere in the layer code.

The page is the surface. A `page` descriptor carries width, height and DPR from
`visualViewport` where it exists, the canvas backing store is that size times the
DPR, and every display implements one `layout(page)` hook: the text grid
recomputes its columns and rows, the pixel buffer resizes and keeps its overlapping
corner, the tile layer recomputes its visible grid, sprites keep world
coordinates. One size change runs one layout pass over every slot's reserve, so no
layer is ever left at the old geometry. A zero-sized page paints nothing instead
of dividing by zero.

Compositing is strictly back to front, and every layer draw gets a clean context —
transform, layer alpha, `source-over`, smoothing off — so leaked state cannot
reach the layer above. A frame over the 16 ms budget warns once a second, and the
DPR is capped at 2. The loop sleeps: with nothing dirty or animating there is no
pending frame and no timer, a layer change wakes it, and a blinking cursor costs
one timer per phase flip rather than a frame per tick.

Text is a CP437 grid of 8×12 cells with per-cell foreground and background, an
inverse mode, wrapping and scrolling, the control codes 0x01–0x1F mapped to their
glyphs, and a line editor (`input()`) with Backspace/Delete/arrow/Home/End
editing, wrapping at the right edge, masking and Enter/Escape. The pixel layer has
the full primitive set with alpha blending and scrolling; sprites are centred,
scaled, rotated and tinted with culling and an `overlap()` helper; tiles support
odd-row and odd-column offsets, overlap and viewport culling.

All of that is held by paces rather than by hope: draw-call assertions, resize
survival, a leaked-context test, frame timing, and a browser mode that rasterises
real glyphs at the current DPR and drives the editor with real key events.

## The font, and owning it

The console draws from a 16×16 atlas of 8×12 cells, one cell per CP437 byte, white
on transparent, with the descriptor committed and a SHA-256 of the pixel buffer
inside it. The atlas image is generated, never committed, so it cannot disagree
with a checksum.

The face started as a vendored BDF that stated no licence. It has since been
replaced by the project's own sheet, `assets/fonts/oem437_12.png` — pixel for
pixel the same glyphs, so the console renders identically, but with no third-party
terms to track. `tools/glyph-sheet.mjs` decodes that PNG with nothing but
`node:zlib` and the five PNG filters, and feeds both the atlas generator and the
glyph paces, so `npm run atlas -- --check` compares the descriptor against the
sheet it was built from.

## The machine behind the console

The console stopped being a picture of a boot and became a machine running one.

**The host boundary.** `src/os/` defines `Memory` (a paged buffer with a
little-endian `DataView` ABI and UTF-8 helpers), `Host` (one numeric `syscall`
entry point) and `Machine` (a lifecycle of `off` → `running` → `halted` with an
exit code, and a host that refuses syscalls after exit). The ABI is numbered so a
JavaScript kernel and a compiled one call the same numbers, and the loader checks
the version before boot.

**The kernel.** It exists twice, in `src/core/sanity.js` and in `kernel/` as
`#![no_std]` Rust for `wasm32-unknown-unknown`, built by `npm run wasm` into
`assets/wasm/wdos-kernel.wasm` — about seven kilobytes. Both versions paint the
same screen, and a pace compares them cell by cell and color by color on a short
grid and a tall one, so drift between them fails the build.

**ABI v2, the plane.** The kernel asks the console for its size, paints a
characters plane and an attributes plane in its own memory and hands `present` two
addresses, so per-cell color costs no syscall per cell. Attributes are VGA bytes:
foreground low nibble, background high, sixteen CGA colors.

**The sanity run.** One step per 200 ms tick: a blue banner bar, a run of glyphs, a
double-line frame, a scroll done by moving cells, the verdict `sanity: ok`, and a
prompt with a blinking block cursor. A resize makes the kernel lay its plane out
again and replay, rather than stretching what is on screen.

**ABI v3, the line.** `read_line(buffer, capacity, origin)` is the console's line
editor as a polled syscall: `0` while a line is in progress, the byte count once
Enter is pressed, `-1` when the terminal has no editor, `-2` for a cancelled or
empty line. The bytes are CP437 cells and `origin` places the caret, so the kernel
describes its prompt once. After the prompt the kernel hands the caret over and
paints nothing while you type; without a keyboard it keeps blinking, so a headless
boot still ends the same way.

**ABI v4, output, and the shell.** `write_cells(buffer, length)` prints cells at
the console's caret — the same encoding `read_line` returns — so a program writes
to the prompt the console owns. On top of it sits the shell: a command table with
`cd` and `dir`. `cd` tracks a virtual path (`cd` alone prints it, `..` lifts a
level, a leading `\` roots, a name is uppercased), `dir` prints
` Directory of C:\…` and `(no files)`, and anything else answers
`Bad command or file name`. Because output goes through `write_cells`, the console
scrolls like a DOS one instead of the kernel repainting its plane.

## The filesystem, started

The filesystem behind the prompt has its first layer, checked headlessly and not
yet reachable from a syscall. `src/fs/path.js` normalizes and validates a path:
empty components and `.` drop, `..` pops but clamps at the floor, `/a/b/` and
`/a/./b/../b` both become `/a/b`, case is preserved, and a component over 255
UTF-8 bytes or containing NUL is an error. `src/fs/vfs.js` is a table of mounts
resolved by longest *whole-component* prefix — `/dev/console` belongs to `/dev`,
`/development.txt` to `/` — and a provider only ever sees the subpath, so `..`
cannot climb out of a mount. `src/fs/providers/memory.js` is the `Map`-backed tree
`open`, `read`, `write`, `seek`, `scan`, `mkdir` and `remove` operate on, with a
modified timestamp, a read-only bit and the negative statuses from
`src/fs/status.js`. `tools/paces-path.mjs` holds the normalization tables and
`tools/paces-vfs.mjs` the provider and the mount routing; [docs/fs.md](docs/fs.md)
is the design and [TODO.md](TODO.md) what comes next.

## The filesystem, from Lisp

ABI v5 is reachable from the prompt. `src/lisp/fs.js` binds `open`, `close`,
`read`, `write`, `seek` and `scan` as Lisp procedures over one machine's syscall
surface, staging paths and byte runs in a 4 KiB arena inside that machine's
memory, and adds `cd`, `cwd`, `pwd`, `current-output`, `set-output!`, `errno?` and
`errno-symbol`. Nothing throws for a disk: a negative status is the value
`(errno not-found)`, so a program guards a call once and carries on.

`src/fs/providers/console.js` is the device tree v5 can serve — `/dev/console`,
`/dev/tty` and `/dev/null` over a sink the machine hands it — and
`src/fs/root.js` is the tree a machine boots on when nobody passes one: memory at
`/`, devices at `/dev`. Text is bytes to a descriptor, so `(write (current-output)
"x")` and a script's redirect are the same call, and the console prints through
`host.printCells` at the same caret `write` uses.

The library is files: `src/lisp/library.js` holds `echo`, `ls`, `cat`, `cp`, `rm`,
`with-output` and the flag names as Lisp, `installPrograms` writes them into
`/bin`, and the REPL lists `/bin`, reads each `.lisp` and evaluates it before its
first prompt — a machine without `/bin` evaluates the same text from
`STANDARD_LIBRARY`, so both paths run one implementation. `rm` opens its target
with `truncate`, because v5 has no `unlink`: the entry stays and the bytes go.
The shift from `cd`/`dir` to `ls`/`cat`/`cp`/`rm` is the DOS command set leaving
the kernel. `tools/paces-lisp.mjs` drives it against a real tree.

## A filesystem that exists at boot

The machine no longer starts on an empty disk. `src/fs/root.js` mounts `/` on a
memory tree, `/home` and `/tmp` on trees of their own, and `/dev` on the console
provider, then seeds the root through `src/fs/seed.js`: `/etc`, `/bin`,
`/etc/init.lisp` and the seven programs `/bin` holds. Every write is preceded by
an existence check, so a second boot creates nothing and an edit to a program or
the boot script survives — the seed reports `{ created, kept, failed }` rather
than throwing.

`/etc/init.lisp` is the boot script and the library is what it loads:
`(load "/bin/cat.lisp")` and six more, each `read` plus `eval` over a file, so a
program is a file a person can read, edit or stop loading. `(load "/home/x.lisp")`
runs a script anywhere the machine can read. The REPL runs the boot script before
its first prompt, falls back to scanning `/bin` when there is no script, and to
`STANDARD_LIBRARY` when there is no tree at all; a machine that was never seeded
prints `error: /etc/init.lisp: not-found` once and boots anyway. The kernel's own
`cd`/`dir` are the fallback reference now, not the prompt. `tools/paces-lisp.mjs`
holds the boot group.

## History at the prompt

`TextDisplay.input` remembers what it accepted. The layer keeps a ring of the
last `historyLimit` lines (64 by default, and validated), Up walks it from the
newest, and Down walks back — with the half-typed line held as a draft while a
recalled line is in the editor and put back when the walk passes the newest.
Accepting a line remembers it unless it is empty or repeats the one before, so Up
stays useful; a recalled line is a copy, and editing it and pressing Enter adds a
new line instead of changing the old one. Escape, a resize and an empty Enter
remember nothing. `history` reads the ring out for a pace, and the REPL gets the
feature for free because the console keeps one text layer for every prompt.
`tools/paces-input.mjs` holds the five checks.

## The Lisp port begins

`kernel/src/reader.rs` is the Lisp reader and printer, rewritten for the kernel:
`no_std`, no allocation, no panics. Values sit in a flat table of slots and text
in one byte arena, both `static` below `MAP_BASE` so they cannot land on the
screen; `wdos_in()`, `wdos_out()` and `wdos_parse(len)` are the whole interface,
numbers and the module's own memory like every other kernel call. It prints the
representation `repr()` produces, so the parity check in `tools/paces-lisp.mjs`
is a string comparison: fifteen sources — atoms, lists, quote sugar, characters,
strings with escapes, a comment — read the same on both sides, and the errors
the reader can answer (an unclosed list or string, an unknown character name)
are codes, never traps. What is not ported yet — brackets, quasiquote, dotted
pairs — answers an error until it lands.

Then the evaluator, in `kernel/src/eval.rs`: special forms, closures over a
linked chain of frames, primitives bound by name in a root frame, and a
`wdos_eval` that prints each form's value. The same pace compares 83 programs
against `src/lisp/evaluator.js` — arithmetic, comparison, `let`/`let*`, `if`,
`cond`, recursion (a factorial, a captured adder), lists and the predicates —
and every value matches, procedures included. Errors are codes where the
JavaScript one throws, and for a runaway form the kernel is the better of the
two: it answers an error where JavaScript exhausts its native stack.

Reals followed: `3.5` and `1e3` read as reals, `(/ 7 2)` is `3.5` while
`(/ 8 2)` still prints `2`, a fold stays exact until a real joins it, and the
printer writes `core`'s shortest round-trip form through a `core::fmt` sink, so
`1/3` prints the same sixteen digits JavaScript prints. A value that leaves the
finite reals is an error where the prototype writes `+inf.0` — an infinity
nobody can print helps no one.

Templates and text followed. The reader reads `` ` ``, `,` and `,@` as the forms
they abbreviate, and `quasiquote` fills a template in — `unquote` evaluates in
place, `unquote-splicing` splices, and a nested `quasiquote` puts the template
one level further out. Strings are bytes with the prototype's primitives over
them: append, length, substring, case, split, join, ref, the symbol conversions,
and `string->number`/`number->string`, with a 128-byte limit on what one call
builds.

Loops and recovery came next: a named `let` builds its procedure in a frame that
binds the name and calls it, `do` repeats test, body and step until the test
holds, and `guard` catches the body's failure code, binds an error object and
tries its clauses in order, raising the original failure when none matches. The
kernel's failures are codes, not messages, so a guard's object carries the
words the failure wrote into the module's failure buffer: `car: empty list`,
`unbound variable: foo`, `list-ref: index 4 out of range`, and whatever
`(error …)` was given. Printing followed: `display` and `write` append a line to
a separate output buffer and `newline` the empty line between, read through
`wdos_stdout()` and cleared per call, so a host sees what a program printed
without the printed values mixed in. Type errors name the primitive that asked
(`+: not a number: "a"`), and a value that leaves the finite reals prints the
way `repr()` prints it (`+inf.0`, `-inf.0`, `+nan.0`) rather than failing — a
NaN prints but no numeric primitive takes one, as the prototype's `num` refuses
it. A string counts characters: `(string-length "héllo")` is 5, `(string-ref
"héllo" 1)` is `#\é`, `#\😀` is one character, and `substring`, `string` and
`string-split` walk code points out of the UTF-8 bytes. What the port still does
less of than the prototype is case mapping, which here knows ASCII only.

The compiled shell followed: `lisp` at its prompt blanks the console into a Lisp
prompt of its own — `wdos lisp 0.1.0`, `> ` — and every typed line runs through
`wdos_repl`, the ported evaluator over a session that remembers its definitions
from line to line. Output lines come first, then the value, definitions stay
quiet, and a failure prints `error: <words>` and returns to the prompt; `exit`
hands the console back to the shell. The pace types a session into it and
compares every row with what `LispSession` answers for the same text, so the
screen is the measure.

The files came next, and with them the page. The prompt's session is given the
fourteen calls `src/lisp/fs.js` gives it — `open`, `close`, `read`, file `write`,
`scan`, `unlink`, `load`, `current-output`, `set-output!`, `errno?`,
`errno-symbol`, `cd`, `cwd` and `pwd` — each one a syscall away from the same
tree the JavaScript
bridge used: a path is
resolved against the session's directory, a failure answers `(errno not-found)`
rather than throwing, and `load` reads a file into the heap and evaluates it in
the session's own frame, so a definition outlives the script that made it. The
heap takes as much as the file is — its size comes from a seek to the end — so a
large script loads whole, and only one over a megabyte is refused. A provider
that refuses that seek is read forward instead, into a block that doubles. The
console is a file like any other, so output has a descriptor from the first line.
`cd` moves that directory with the shell's own probe — resolve the path, open it,
list it, close it, so a file answers not-a-directory and the directory stays —
and answers the path it moved to; `cwd` answers it as a string, and `pwd` prints
it and returns the empty list, which the prompt's quiet list keeps off the
screen. A pace walks `/` to `/etc`, reads a file by a relative name from there,
checks that a missing directory and a file are both errnos that leave the
directory alone, and walks back to the root.

Boot is then the prototype's three steps: `boot_lisp` reads `/etc/init.lisp` into
the input buffer and evaluates it — the seed's script loads the programs in `/bin`
— and a machine with no boot script loads every `.lisp` in `/bin`, and one with
neither evaluates the standard library, which `npm run wasm` generates from
`src/lisp/library.js` so the two cannot drift. Boot prints output lines only, so
the screen is the banner and the prompt with the programs behind them.

`public/app.js` now fetches `assets/wasm/wdos-kernel.wasm` and boots the compiled
kernel with `{ entry: 'lisp' }`, so the page has no page-side Lisp runtime and
`src/core/repl.js` is gone: the screen paces that booted it now boot the compiled
prompt, and the offline shell precaches the module instead of a source file. A
session that fills its arena or its bindings answers `error: out of space: this
session has no room left; type reset to start over` instead of an empty `error:`,
and a pace fills one to prove it.

`reset`, typed at the prompt, is the way back. It is the reset the host exposes —
the heap and the tables that index it go back to what they were before boot —
followed by the filesystem bindings and the boot scripts, so the next line
evaluates in a fresh session with the standard library behind it, and the editor
gets a new line buffer from the heap. The console keeps what it printed; before
this, a full session answered nothing until the page was reloaded. A pace fills
the tables, has a definition refused, types `reset`, and checks that a new
definition computes and that `echo` from the boot scripts is back.

A name can leave its directory now. ABI v6 added one call, `unlink` (`14`), the
syscall `Vfs.remove` had been waiting for: the host copies the NUL-terminated
path out of memory and hands it to the tree, so `-2` is a name that is not there
and a non-empty directory or the root is `-7`. The prompt binds `unlink` over
it, and `rm` in `/bin` is that call instead of an open-for-truncate that left an
empty file behind. A pace writes `/tmp/gone.txt`, lists it once, removes it,
checks the listing no longer holds the name and that opening it answers
`(errno not-found)`, and removes it again to see the same answer.

A filesystem call that cannot answer at once now says so without losing its
place. The ABI has one integer to return, so a retried `open` could not tell
"still working" from "start again": the host starts the work, answers `-1`, and
remembers the request under the call and the arguments that mean it — for `open`,
the copied path and the flags, not the address they were staged at. Every retry
with the same identity answers `-1` and asks the provider nothing; the retry that
finds the request settled takes the fd it produced and drops the entry, so a file
that was not there yet arrives on a later tick and a handle is counted only for
an open that succeeded. The table holds 32 calls per machine and answers `-8`
past that, a halt clears it, and a handle that lands after the halt is closed as
it arrives. Seeding says plainly that it needs a provider which answers at once.
Paces hold a fake asynchronous provider open, prove one provider call across
retries, take the fd, fill the table, and check both halt orders leave nothing
open.

`/home` has a store. `src/fs/providers/opfs.js` is the Origin Private File System
behind the mount the table reserved for it, and `createRoot({ home })` puts it
there without any other path moving. Its browser surface is handed in — a
directory handle, `navigator.locks`, a worker bridge — so the real provider runs
headless against a fake tree, and the DOMExceptions OPFS throws become the
numbers the ABI speaks: `NotFoundError` `-2`, `QuotaExceededError` `-5`, a lock
held elsewhere `-8`, `InvalidModificationError` `-7`. A file opened for writing
takes the Web Lock named `wdos:<path>` with `ifAvailable` and frees it on close,
so a second tab is told busy instead of hanging.

Two backends sit behind that one interface. With a worker's sync access handle
every call answers at once; without one the provider reads a `getFile()` snapshot
and writes through `createWritable()`, so every call answers a promise and the
kernel sees `-1` until the host hands it the answer. A write commits in one
staging of its own, because `createWritable()` shows its bytes to nobody until it
is closed and a program that writes a file and walks away never closes it: the
name holds what was written as soon as the call answers, so a script written at
the prompt (`(write (open "/home/s.lisp" 14) "…")`) is one the next `compile`
reads. A read handle still reads the snapshot it was opened on, so a program that
writes a file and reads it back uses two handles, and `mkdir` asks before it
creates, because OPFS would call an existing directory
a success where the memory provider answers `-7`. The page asks
`navigator.storage.getDirectory()` for the origin's tree, hands it and
`navigator.locks` to the provider, and passes the result to `createRoot` as
`home`: a program that writes `/home/notes.txt` writes the browser's own store,
and the file is still there after a reload. A browser with no OPFS keeps `/home`
in memory and says so once.

The page says what the store is. `src/os/home.js` decides once, before the machine
boots: a browser with no `getDirectory`, one the origin refuses its tree, or one
whose file handles have no `createWritable` keeps `/home` in memory, and every
case ends in one console line — the origin, the room
`navigator.storage.estimate()` reports, and whether one `persist()` was granted:

    home: 127.0.0.1:3061, 0.0 MB of 276.5 GB used, not persisted

The line goes into `/etc/store.txt`, and the seeded `/etc/init.lisp` prints it
when it is there, so it lands between the banner and the prompt and a prompt can
`cat` it later; a machine with no store prints nothing. The page takes no worker:
a provider in a worker still answers over `postMessage`, so the kernel polls it
the same way and the sync-access-handle backend buys only the browsers without
`createWritable` — which the page refuses instead, rather than mounting a store
that answers `-7` to every program. `tools/paces-browser/store.js` is the check
for the claim none of the headless paces can make: served from the repository
root, it writes a token through the page's own `/home`, reloads, reads the token
back, removes the file, and reports `pass`. It passes in Chromium — 53 bytes
written, the same 53 read after the reload, the origin's tree empty afterwards.

The desktop shell has its computer's disk on the same table. `src/os/native.js`
already carried the six `fs_*` commands — stat, list, read bytes, write bytes,
mkdir, remove — each an async IPC call into a root the app scoped for itself;
`src/fs/providers/host.js` is the provider that makes them a mount, and
`createRoot({ host })` puts it at `/mnt/host` with an empty `/mnt/host` directory
on the root tree so a `dir` can walk to it. Only the desktop passes a bridge:
in a browser there is no `/mnt` at all. The bridge is whole-file, so a handle
keeps the file and commits it on `close`, `create` writes nothing until then, and
only open, scan, close, mkdir and remove are round trips — a listing asks once
per handle, not once per name. Failures arrive as the strings Rust's `io::Error`
prints, and `hostStatus` reads them into `-2`, `-3`, `-4` or `-7`; `mkdir` and
`remove` are stricter than `create_dir_all` and `remove_dir` for one reason, so a
program cannot tell the mounts apart. `tools/paces-host.mjs` drives the real
provider against a tree in memory that throws those same words — seven checks,
none of which needs Tauri — including one that opens, reads and closes a host
file through a machine's own syscalls, waiting out the `-1` the open answers
with and taking the read from the bytes that open brought in.

The network is a device too. `src/fs/providers/net.js` mounts at `/dev/net` and
makes the path the URL — the first component is the host, the rest is the request
path, so `(cat "/dev/net/example.com/docs/index.html")` reads
`https://example.com/docs/index.html` — and takes `native.httpRequest` as one
promise, which is `http_request` in the desktop shell. The body of one request is
the file: it is fetched at `open` and served from the handle, so open is the only
call that crosses the network and the kernel's pending answer does its work once.
A response's status is the file's status — 2xx the body, 404 and 410 `-2`,
everything else including a refused connection `-7` — and writing, `mkdir`,
`remove` and a climbing path are `-7`. There is nothing to list under `/dev/net`,
because a host is a URL and not a name, but `/dev`'s provider lists `net` so the
mount shows up beside the console. A browser is not offered its own `fetch` in
its place: CORS would hide the status a program is meant to read. Seven checks in
`tools/paces-net.mjs` run the real provider against a transport in memory — the
URL a path builds, a body read in pieces and seeks, 404/410/500/refused, the
read-only refusals, the size limit, and a machine reading a URL through its own
syscalls with one `-1` and no second request.

The device also bounds the wait. A request that has not answered in ten seconds
is `-8`, `(errno busy)` to a program — something to try again — where the
bridge's default would have left a `(cat ...)` answering pending for thirty, which
no program can tell from a stopped machine. The same deadline goes down to the
bridge as `timeout_ms`, so the desktop's `reqwest` request is abandoned and not
just ignored, but the answer is the device's own timer either way: a transport
that ignores the field, or one that never settles at all, still gets the program
its error. A bridge that gives up before the device does is `-8` too: the words
`http_request` rejects a timed-out request with are read as the same status, while
a refused connection keeps its `-7`. Three checks hold it: a stalled transport
answers `-8` in a few milliseconds with the deadline on the request; a machine
that opened the URL through its own syscalls sees `-1` and then `-8` instead of a
hang; and a rejection that names the wait running out — `operation timed out`, or a
`TimeoutError` — is `-8`, where one that names a refusal is still `-7`.

The reading is a flag and not a sentence now. `http_request` rejects a failed
request with `{ timed_out, message }`, because `reqwest::Error` has `is_timeout()`
and a message cannot carry an answer, and `httpFailure` turns that — or a `fetch`
its abort signal ended — into an error with `timedOut` on it. `/dev/net` answers
`-8` for the flag and `-7` for everything else, and a pace holds the other side of
it: a failure whose message says "timed out" but carries no flag is `-7`, so no
message can ever become `busy`.

Records outlive the machine in a device too. `/dev/db/<key>` is one record, read
and written like a file, `dir /dev/db` is the list of keys, and
`src/fs/providers/db.js` takes a `Store` — `get`, `set`, `remove`, `keys`, all
promises — so the page hands in `src/os/store.js` over `localStorage` and a pace
hands in a map. It is the one device a browser gets as well as the desktop, because
the storage is the platform's own on both. Keys are flat by design: one path
component each, `mkdir` is `-7`, `/dev/db/a/b` is `-2`, and the root cannot be
removed, since a key that is also a parent could be a file or a directory and not
both. A write reaches the store on `close`, as on the host mount, so a program that
writes a record and reads it back uses two handles, and a `truncate` is staged the
same way instead of emptying the record the moment it is opened. `webStore` keeps a record as
base64 under a `wdos.db.` prefix, so a `0x00` in a record survives a text-only
storage and another key in the same storage is not a record. Seven checks in
`tools/paces-db.mjs`: the mount and its place in `dir /dev`, the staged write, the
`-2` until a create, the sorted listing asked for once per handle, the remove and
the refusals, a slow store waited out by a machine's own `open` and `close`, and the bytes round trip through `localStorage`.

A directory the user picks is a mount too, in the browser. `src/os/picker.js`
takes the picker as a function, asks the permission inside the picker's own gesture
— `queryPermission` first, so a remembered grant is not a dialog, and
`requestPermission` only for a `prompt` — and mounts what it answers at
`/mnt/<its name>` as an `OpfsProvider`, because a picked directory and OPFS answer
the same File System Access calls. `/mnt` and the name under it are made on the
root tree first, the way `/mnt/host` is, since a mount is not an entry in a
directory. A cancel, a refusal and a browser with no picker are answers and not
throws: `{ mounted: null, reason }` with `cancelled`, `denied` or `unsupported`,
and the tree is left exactly as it was; picking the same name twice answers
`{ mounted, already: true }`. The page offers it as `await wdos.mountPicked()`,
because the gesture has to be the caller's. Six checks in
`tools/paces-picked.mjs` run the real mounting against a fake picker and the fake
directory tree the OPFS paces already use: the mount under its own name and a file
in it read through the tree, a cancel, a refusal and a grant, the second pick of a
name, a file written through the mount while holding its Web Lock, and a missing
picker or a name that is not one path component.

It is reachable from inside the machine: **Ctrl+O** opens the picker. The console
already leaves every ctrl chord alone — `_inputKey` returns early on one — so the
line being typed survives the press, and the page listens for the chord before the
console does. The result is one line at the console, through `/dev/console` like
any program's output: `mounted /mnt/docs`, `already mounted at /mnt/docs`, or `no
directory mounted:` and the reason. `isPickKey` and `pickedLine` are the two pieces
of that, both paced headlessly; the page's own `await wdos.mountPicked()` is the
same pick for a caller outside the console.

Printing while a prompt is open no longer lands on the line being typed. It did,
and a browser check was not possible here, so the case was reproduced through the
real kernel and console in Node first: `print` now takes the prompt off the grid,
writes the text where it was, and draws the prompt and the typed line again below
it. The cells in front of the editor's own prompt — the kernel's `> `, which the
editor does not own — are kept and moved with it, so the marker is not lost either.
An answer therefore appears as a line of its own above the prompt, the line the
user was typing is unchanged and still editable, and the editor's origin moves so
the next key repaints in the new place. Two checks in `tools/paces-input.mjs` (the
open prompt, and the bottom row where the print scrolls) and one in
`tools/paces-lisp.mjs` (a real REPL with half a line typed and a line written to
`/dev/console`) hold it.

That was then tried in a real browser — headless Firefox through geckodriver,
because the page tools were not available — and the page did not boot at all:
`navigator.storage.persist()` never settles there, so `openHome` waited forever
and the prompt never appeared. `openHome` now waits two seconds for the store's
directory, estimate and persistence ask; an ask that has not answered makes the
line read `not persisted`, and a directory that has not answered leaves `/home` in
memory with the reason. With that fixed the browser shows the whole thing: typed
`dir /m` at the prompt, pressed Ctrl+O, and got
`no directory mounted: there is no picker here` on the line above, with `> dir /m`
still on the prompt and `x` typed onto its end. Firefox has no
`showDirectoryPicker`, so its message is the no-picker one; a Chromium cancel is
covered by the paces, not by a browser I could open.

A form is no longer one line. The prompt keeps what has been typed in a 1 KiB
heap buffer and asks the reader whether it stops in the middle of a form; while it
does, the prompt prints `.. ` and waits for another line, and the whole source is
evaluated once when the last line closes it. The kernel reader grew `-4` for
"unfinished", apart from `-1` for "not a form", and remembers where it stopped so
the prompt can say `missing ) at end of input`, `unterminated string` or
`unexpected end of input after #` — the same words the JavaScript reader gives, so
the prototype and the compiled prompt answer a given text alike. An empty line at
`.. ` gives the form up with that error, which is the way out of a mislaid
parenthesis, and a source over 1 KiB says `error: form too long` instead of being
cut. A grid change in the middle of a form keeps the source and the `.. ` prompt:
the console ends its editor on the resize and the read that answers with no line
is no line of a person's, so the prompt writes the continuation prompt again
rather than the shell prompt, and never reports a form that nobody gave up. Paces
type a definition over two lines into the compiled prompt, read the value it
produces, resize the console in the middle of a second one, give a third up with
an empty line, and check that a stray `)` is still an immediate error rather than
a form to finish.

A session can leave as an image. `wdos_image` writes the heap and the words that
index it — the counters, the root frame, the directory the file calls resolve
against, and a form that was still being typed — into a staging area above the
heap's limit, and `wdos_image_load` puts them back into a freshly booted prompt,
which carries on with the definitions and the directory. The screen and the open
handles are deliberately left out: an image fits a window of another size, and a
file a program had open is not open in the machine that loads it. The fixed map
is what makes this work at all: a boot allocates the same buffers at the same
addresses, so the image's bytes land where its addresses expect them. A bad image
is refused with `-7` rather than loaded, and a session with a file call still out
refuses to be taken at all (`-8`). `src/os/image.js` is the host's side;
`tools/paces-lisp.mjs` saves a session, loads it into a fresh machine, and calls
what the saved one defined, with the directory it had left the session in.

The prompt reaches it two words at a time: `save /home/session.img` writes the
session to a file the machine can see and says how much it wrote, and
`restore /home/session.img` reads it back and says how much it read. A missing
file is one line, `error: cannot restore /home/nope.img: -2`, not a halt.

The record holds twelve scripts, and a thirteenth used to go quietly. It does not
now: the prompt answers `script not recorded: /home/x5.lisp` at the moment it gives
the script up, and `save` adds the count to its line, `saved /home/lost.img: 2031
bytes (2 scripts not carried)`. A person can see that the image is smaller than the
session it came from, instead of finding out at the next restore.

That count is in the image as well (header word 12), so `restore` says what the
image was saved without: `image was saved without 2 scripts`, on its own line
after `restored /home/short.img: 2031 bytes`. The machine that loads an image
learns what it lacks without having been there to see the line the save printed.

The page has the same two words as a control beside the console: `save image`
hands the session to the browser as a download and writes the same bytes to
`/home/session.img`, where the browser's store keeps them, and says both at the
console: `saved session.img: 133017 bytes and /home/session.img`. The list beside
the button offers the images `/home` already holds, so a restore needs no dialog,
and `from a file` takes one from the disk. The list is filled when a person reaches
for it as well as at start, because the store answers asynchronously and a stale
list of images is worse than none. The button does not load an image raw; it calls
`wdos_image_resume`, which is the prompt's own path — the image is checked, its
scripts go back into the tree, the session starts over, the lines are printed —
so a session that has been typed at restores the way the word does and the line
reads `restored image: 2031 bytes`, because a button has no path to name.

A count is not much to act on, so the record now names what it refused: the block
carries up to eight paths after its entries, and the restore prints one line each,
`load again: /home/x5.lisp`, so a person knows what to load again. A session that
lost more than eight ends the list with `and 2 more, not named`, because a count
that hides behind a list is the silent loss again. The block starts with `SCR2`,
so an image saved with the first layout is refused instead of being read as this
one.

An image carries the scripts its programs came from. The session records each one
as it loads — the boot scripts as a copy in the heap, because the input buffer is
filled again by the next one, and each `load` at the address its text already sits
at — in a heap block that travels with the heap section. `restore` writes those
files back into the tree from the staged image before the session starts over, so
a machine whose tree has nothing in it boots the image's own `/etc/init.lisp` and
`/bin` programs rather than failing to read them, and a session that resets
afterwards still has the library. A tree that will not take a script costs one
line and the restore goes on; a script under a directory that is not there needs
the directory, so the ABI gained `mkdir` (version 7) and the restore makes each
prefix it needs.

`restore` starts the session over before it loads, so it means the same thing
whatever the prompt had done before it: an image's bytes are at the addresses a
a boot hands out, and a prompt that has been used since holds its buffers
somewhere else. The prompt says so in a line of its own, `session started over`,
so the price of an image landing where its addresses point is visible and not a
`malformed form` three lines later. The image is checked before anything is
started over, so a file that is not an image costs a line and nothing else. The
path is copied out of the input buffer first as well: the boot scripts read their
own text into that buffer, and the first version of this printed the restore's
answer with a path taken from `/etc/init.lisp`. Taking
the prompt words made a real fault show: `reset` allocated its typed line after
the boot scripts instead of before, so a reset prompt's heap was not laid out like
a freshly booted one and an image loaded into it read a definition of the wrong
shape. `reset` now allocates the line first, exactly as a boot does, and a pace
saves, resets, restores across the reset and calls the definition the file
carried.

The prompt polls. Neither evaluator can suspend inside a form, so the retry is
the line: the file primitives log the calls the line made — number, arguments,
answer, and the bytes a `read` or `scan` delivered, since those two move an
offset — and a line that stops on `-1` is evaluated again from the top. Replayed
calls answer from the log, so a write or an `unlink` happens exactly once; the
call that stopped is logged as pending and asked again live, where the host joins
the request already in flight. `src/lisp/fs.js` unwinds with `PendingCall`, a
plain `Error` a `guard` cannot catch, and `LispSession.evaluate(source, {
retry: true })` runs the line again; `kernel/src/lib.rs` does the same with
`ERR_WAIT` out of `Machine::step` and the log in `lisp_tick`. 64 calls or 32 KiB
of replayed bytes is the limit: past it the line stops replaying and a `-1`
reaches the program as `(errno pending)`, because a line too big to run again
must not be stopped. One pace reads `/home` through the OPFS provider from the
Lisp prompt and another from the compiled one, and both list the file, read it,
see the errno for a name that is not there and unlink it.

That was proved in a real browser, and the first run found something the paces
did not. Typed at the page's prompt, `(open "/home/notes.txt" 14)` answered an
fd, `(write fd …)` and `(close fd)` committed it, and the origin's tree held the
file; after a reload `(cat …)` gave the bytes back. But `(cd "/home")` answered
`(errno bad-handle)`, and the syscalls under it said why: the kernel's `cd`
opened the directory, asked it for a listing that was still out, and then closed
the handle anyway, so the retried `scan` found a dead fd. `file_now` in
`kernel/src/eval.rs` answers `ERR_WAIT` the moment a call has not settled, and
`cd` and `load` — the two operations that make several file calls — go through
it, leaving the handle open for the attempt that asks again. Both paces now
`(cd "/home/docs")` and assert the path comes back, which is the shape this bug
had.

The shell screen ran its own `cd`, `dir` and `cat` once, so a wait there printed
`cannot cd: -1` and left the handle open. It waits now, the way the prompt does:
`read_command` keeps the typed line when a file call is still out, the commands
stop at the wait with the handle open, and `cat` is a command the shell did not
have at all.

That last part needed a fix in the host. A `read` or a `scan` delivered its bytes
when the provider's promise settled, and a kernel rebuilds its buffer when it runs
a line again: `dir` over OPFS listed eight NULs where `note.txt` belonged, with
the right length and no bytes. The bytes are now put back into the call that
takes the answer (`Host#_join`'s `deliver`), which is where the ABI always said
they would be. Two paces run the shell screen against the OPFS mount — one
straight from `boot()`, one reached with `exit` from the prompt as the page
reaches it — and both count that a name and a file's text appear exactly once.

A `dir` or a `cat` is a loop, though, and a loop is exactly what the line log
cannot hold: replaying one spends an entry per name and a run of bytes per chunk,
so a listing stopped at about thirty names and a file at 32 KiB, with an
`(errno pending)` from then on. They carry on instead of replaying. The kernel
keeps the command it was in the middle of in its state — which command, the handle
it opened, and the next name to ask the directory for — and the next attempt
resumes there: `dir` scans the name it was waiting for, and `cat` reads the bytes
that come next, because the handle's offset has already moved past the chunks it
printed. `write_cells` is a direct call for the same reason, and the `scan` and
`read` buffers are one heap buffer rather than a frame's array: a call's identity
includes the buffer's address, and a resumed command reaches its next call from a
different frame. `cd` keeps the replay, being three calls. One pace lists eighty
names and prints 35 KB over the OPFS mount, asserting the last name, the last line
and the prompt, so both bounds are crossed rather than approached.

The session's tables moved above the map. The arena, the value table, the frames
and the bindings used to be `static` arrays in the data segment, so growing the
arena for the standard library pushed the linked image into the plane band and
the shadow stack had to be trimmed to 48 KiB to make room. They are allocated
from the heap above `MAP_BASE` on first use now — `table` in `kernel/src/lib.rs`,
forgotten on every heap reset — so what sits under the map is the stack and the
data segment alone, and the stack is back at its 64 KiB: the map pace checks the
sum, and nothing was given up to make it fit.

## Lisp, compiled to WASM

A program can be compiled instead of walked. `src/lisp/compile.js` reads a source
string with the prompt's reader and writes a `wasm32` module of the program: one
`env.syscall` import, and `memory`, `run`, `run_bits` and `abi_version` exported,
so a host loads it the way the machine loads the kernel. There is no toolchain in
the loop — the section encoder is this project's own — and the compiled module
answers the same value the evaluator answers for the same source.

Values are `f64`, with `#t`, `#f` and the empty list carried as NaN payloads no
fold produces, so `#f` is not `0` and the empty list is still true. It compiles
literals, `if`, `begin`, `let`, `let*`, `cond`, `and`, `or`, `when`, `unless`,
top-level definitions with direct WASM calls (so `fact` and `fib` recurse), and
the numeric primitives; `(time-ms)` reaches the host through syscall 2, which is
the ABI boundary proved by running one form. A form it cannot take — characters,
`quote` of a symbol, closures, `define` inside a body, `set!` of a top-level
procedure and `quasiquote` — is refused by name.

`tools/paces-lisp-compile.mjs` holds it: the module's import and export surface,
the arithmetic and every special form against the evaluator, two recursions, a
syscall's round trip, 121 programs compared value for value, and sixteen
refusals checked by their words.

Loops and mutation came next. `set!` of a local, a named `let` and `do` compile
to a `block`/`loop` pair: a call to the loop's name moves its arguments into the
loop's locals and branches back to the top, so an iteration costs no stack. The
compiler tracks the labels it opens, so a branch finds its loop through the `if`s
and `let`s between them, and it emits `unreachable` after a loop's end because
the validator still counts that fallthrough. The pace caught an older bug on the
way: `let` assigned its bindings in reverse, which a sum of two values could not
show, and `(let ((a 1) (b 2)) (- a b))` now answers -1 on both sides.

Strings and lists came next, so a compiled program can do real work. A string is
a block of `[u32 length][UTF-8 bytes]` and a pair is two `f64`s, each carried in
a NaN payload of its own whose low 32 bits are the address: a value is still one
`f64`, and the module still needs no table. A literal sits in the data segment,
so it costs no allocation and two mentions of the same text are the same block;
everything else comes from a bump heap that grows the memory when it passes the
end. The compiler takes `string-length`, `string-append`, `substring`,
`string=?`, `string?`, `cons`, `car`, `cdr`, `list`, `null?`, `pair?`, `list?`,
`length`, `append`, `reverse`, `list-ref` and `quote` of a list of literals.
`string-length` and `substring` count code points, as the evaluator does, so a
non-ASCII character is one and not its bytes. The pace compares 121 programs with
the evaluator and checks 16 refusals.

Printing came with them. `display` and `echo` write a value and a newline, so a
compiled program can print what it builds and what it computes; `display` answers
the empty list and `echo` answers `#t`, as the library's `echo` does. The
evaluator had no `echo` of its own — `/bin/echo.lisp` is a program that writes
through the current output — so the base environment gains one, and the library
still replaces it where `/bin` is loaded, so a redirect keeps working. A compiled
program's memory is its own, so the host reads the bytes a write names from the
module's memory and not from the kernel's.

A value's text is not something the module can write: JavaScript's shortest
round-trip form is what the evaluator prints, and no small WASM routine matches
it. So ABI 11 adds `write_value` (`20`), which prints a value's display form from
its 64 bits split into two integers, and the host reads the value out of the
module's memory and prints it with the same printer the evaluator uses. A string
reads as its text, a number as the evaluator writes it, and a list as
`(1 2 "three")`, quotes and all. Version 13 gives the call a mode, so `write`
asks for the written form, which quotes a string, and `newline` prints an empty
line. The kernel was rebuilt for the new version. `for-each` walks a list and
calls a procedure once for each item, so a program can print what it built: a
top-level procedure, a lambda whose body is emitted in the loop, or a
one-argument primitive like `display`. `map` and `filter` build a new list the
same way, from the front and reversed once at the end. A top-level value lives
in eight bytes of the data segment and is stored where its `define` is, so
`set!` of it keeps state between forms. `expt` asks the host through syscall 21,
because WASM has no power instruction and a routine in the module would round
differently from the `**` the evaluator uses. `guard` catches a failure without
an exception table: `car` and `cdr` check the pair tag, `list-ref` checks the
cell at the index, and `(error text)` sets a failure flag, so the body branches
to the clauses with the message bound, and a failure inside a called procedure
returns from it and is caught on the way out. A failure with no guard returns
the empty list from the function that saw it, and from `run` when no caller
catches it, so the program stops and answers the empty list. `quasiquote` fills
in a template: a literal is its own value, a list is built cell by cell,
`(unquote x)` is `x` at the first level, and `(unquote-splicing x)` splices the
list `x` answers; a symbol in the template, or a nested `quasiquote`, is refused
by name. A character is its code point in a NaN payload of its own, so `#\a` is
a value, `char?` tests the tag, and the host prints a character as `display` and
`write` do; `eq?` compares two strings by their text and every other value by
its bits, and an empty list is a fresh value, so two are `eq?` only when one is
held in two names. `char=?`, `char->integer`, `integer->char`, `string-ref` and
`string` are compiled too, the last two by code point. A `string-ref`,
`list-ref` or `substring` index that is not a whole number from zero fails to
the nearest `guard` instead of trapping the module, a `substring` start past the
end or an end past the string is a bad range, and `integer->char` rejects a
fraction as the evaluator does. A value of the wrong type is named first, as
the evaluator names it: `list-ref: not a list: 5`, `list-ref: not a number:
"a"`, `string-length: not a string: 5`. A failure message carries the value the
evaluator names: ABI 15 adds `format_value` (`22`), which writes a value's text
into the module's memory, so `(car 5)` reads `car: not a list: 5` and a
`list-ref` out of range names its index, `(string 5)` reads `string: not a
character: 5`, `(char->integer 5)` reads `char->integer: not a character: 5`
`(length 5)` reads `length: not a list: 5`, `(cons 1 5)` reads `cons: not a
list: 5` and `(+ 1 #t)` reads `+: not a number: #t`, as the evaluator words them
— `append`, `reverse`, `map`, `filter` and `for-each` name their own, and every
numeric primitive, the five comparisons and `zero?`, `even?` and `odd?` number
their arguments. A divisor of zero fails as the evaluator fails it: `(/ 1 0)`
reads `division by zero` and `(quotient 1 0)` reads `quotient: division by
zero`, while `(sqrt -1)` reads `sqrt: negative number: -1` and `even?` and
`odd?` fail a fraction: `(even? 1.5)` reads `even?: not an integer: 1.5` and
`(odd? 1.5)` reads `odd?: not an integer: 1.5`, and a power that is not a real
number reads `expt: result is not a real number`. `equal?` walks two lists cell
by cell, as the evaluator's `equal` does, so `(equal? (list 1 2) (list 1 2))` is
`#t` where `(eq? (list 1 2) (list 1 2))` is `#f`; `cadr` and `caddr` answer the
second and third item, failing a shorter list with `cadr: list too short` or
`caddr: list too short`, `member` answers the rest of a list from the first item
`equal?` matches or `#f`, `sort` places each item before the first item its
procedure puts after it so ties keep their order, `iota` counts from a start to
an end either way, failing a zero step with `iota: step cannot be zero`, and
`find`, `any` and `every` stop at the first item that decides the answer, `fold`
carries an answer through a list from its initial value, `delete` keeps the
items that are not `equal?` to its first argument, and `remove` keeps the items
its procedure refuses. `number?` reads a value's tag, so a NaN that arithmetic
makes is a number and `integer?` is false for an infinity; `boolean?` is true for
`#t` and `#f` only. `string-upcase` and `string-downcase` change ASCII letters
and leave the rest, `string-split` cuts a text on a separator, on runs of
whitespace or between characters and `string-join` puts the pieces back,
`number->string` prints a number with its two infinities by name, and
`string->number` reads a sign, digits, a point and an exponent, or hex, octal and
binary digits after a `0x`, `0o` or `0b` prefix, answering `#f` for anything
else. A `lambda` is a procedure value anywhere, with a copy of the locals of the
body around it, so `((lambda (x) x) 5)`, a name holding one, `apply` and
`procedure?` all work; the `set!` of a copied name is refused rather than
miscompiled, as is a definition of five or more arguments used as a value. A
primitive is a value as well, through a wrapper the dispatch calls with the
count it was given, so `(apply + (list 1 2))` and `(map car (list (list 1)))`
work; a primitive the table does not name is refused as one. The table names 81
of them, the numbers, lists, strings, characters, the output primitives and the
ones that take a procedure included, each with the smallest and the largest
count it takes, so
`iota`, `substring`, `string-split` and `string-join` are values too. The pace
holds each name and count in it against the evaluator's own declaration. A symbol
is a value as well: `'a` and a symbol in a template are the block of the name
under a tag of their own, `symbol?`, `symbol->string` and `string->symbol` work on
them, two symbols of one name are `eq?`, and the host prints one as its name. A
call through a value carries any count: the call fills a vector with the
arguments, the dispatch hands it to the function, and a primitive that takes any
count folds it one item at a time, so `(lambda (a b c d e) …)` is a value,
`(apply + (list 1 2 3 4 5))` is 15 and a list of fifty items goes through `apply`
as easily as a list of two — the pace sends fifty to `+`, `*`, `list` and
`string-append` and a lambda of nine parameters through the same path. A local a
lambda body mentions lives in a cell, so the closure copies the cell's address
and a `set!` on either side changes one value: `(let ((n 1)) (let ((f (lambda ()
n))) (set! n 2) (f)))` is 2, and a closure can keep a count between calls. The
operands of a call are read left to right, as the evaluator reads them, so
`(let ((k 0)) (list (begin (set! k 1) k) k))` is `(1 1)`. A `define` in a body
makes a local of the name, and one definition can call another written above it
or below it, so a helper lives where it is used. A define at any depth in one
scope binds there too — inside an `if`, a `when`, a `cond` clause, a `guard` body
or a call's operand — so `(if #t (define x 1) 2) x` is 1 at the top level and in
a body, and a procedure among those names is a procedure value in a slot. A
top-level
procedure a `set!` reaches lives in a slot that holds a procedure value, so the
`set!` changes the procedure every call reaches, and a procedure value of an
earlier definition names its own function. A primitive is a
value too: `display`, `echo`, `write`, `newline` and `error` are as holdable as
`car`, so `(map echo (list 1 2))` prints both and `(apply error (list "a" 2))`
reports `a 2`, the display text of each argument joined by a space as the
evaluator joins it, and a call to `error` joins its operands the same way. It
compares 1677 programs with the evaluator, output included, and checks 53
refusals. A printed procedure reads as the evaluator prints it, `#<procedure
sq>` or `#<primitive car>`, because the host reads the block its value names.

A person reaches it without a pace. ABI 8 adds two syscalls, `compile` (`16`) and
`run_module` (`17`), and the prompt adds the two words that use them:
`compile <script> <module>` reads the script into the staging area above the
heap, has the host compile it, and writes the module to the second path, saying
`compiled /home/twice.wasm: 137 bytes`. `run <module>` hands the module back to
the host, which instantiates it against the same machine, calls it, and prints
the answer at the caret — `42`, or `#t`, as `display` prints it. A missing script
is `error: cannot compile /home/twice.lisp: -2`, a program the compiler refuses
is `-7`, a file that is not a module is `error: cannot run …: -7`, and the
session carries on either way. A script over 8 KiB or a module over 64 KiB is
`-5`, never a cut one.

`tools/paces-lisp.mjs` types both words into the compiled prompt and reads the
rows: the module's answer matching the interpreter's, a compiled program's own
`(time-ms)` reaching the host, and every refusal line.

The words wait. Their file calls are the line's logged calls, so a mount that
answers later than one tick stops the word with `ERR_WAIT`, the prompt keeps the
line, and the next tick runs it again from its start while the log answers the
calls already made — the same `open`, with the handle it returned, and the same
`read`, with the bytes it gave — and asks again only the call that is out. So
`/home`, the page's own store, compiles and runs a script the way `/tmp` does, and
the line is finished once: one `compiled /home/s.wasm: …`, one value. The pace
mounts the fake store at `/home`, types both words, and ticks until the prompt
answers: one compiled line, no failure line, and `42` from the module. A second
pace writes the script itself at the prompt on the same store — `(write (open
"/home/w.lisp" 14) …)` — and compiles and runs what it wrote. A script
of 8 KiB and a module of 16 KiB are the most a waiting line can keep, and a
larger file is `-5`.

The image words wait too, and they are the pair where a wait matters most, since
`/home` is where a session image is worth keeping. `save` takes the image before
it touches the file, so a retry writes the same bytes, and its one write is a
single call, so an image of any size can wait. `restore` opens the image through
the log, then copies it in 4 KiB chunks from the handle and the place it keeps in
the state, the way the shell's `cat` reads a file: a read that is still out costs
one tick, nothing is read twice, and the image is landed only after the last read
has answered. The chunks are what make an image work at all — a booted session
writes about 94 KiB, and the log's arena is 32 KiB. The pace saves a session to
the fake store at `/home`, restores it, and reads the definition back as `42`.

An image carries the files a session wrote, not only its heap and its scripts, so
a restored session finds its data again. The host is the one that sees every
write — an `open` that asks for writing, a `mkdir` and an `unlink` each record
their path, and `/dev` is skipped so a device never becomes a file — and it
builds the section that follows the session part: a little-endian count, then for
each entry its kind (a file, a directory, a name removed), its path and, for a
file, its bytes. ABI 9 adds the two syscalls: `image_files` (`18`) stages the
section, and `image_apply` (`19`) writes it back before the session starts over.
Both go through the join, so a retry joins the request that is already out, and
`check_image` walks the section — count, kind, path length, bounds, and a run
that ends exactly at the image's last byte — so a cut or padded image is refused
with `-7` like any other bad one. A session that wrote nothing appends nothing,
so an image without files is byte for byte the image it was, and the image's own
file is left out, so an image never carries the image before it. On the host side
`src/os/image-files.js` collects, encodes and applies the section, with a
synchronous path for a tree in memory so a save on one still finishes in a line;
`saveImage` and `restoreImage` in `src/os/image.js` and the page's two controls
are async over it. `tools/paces-lisp.mjs` writes a file at the prompt on `/home`,
saves, deletes the file behind the machine's back, restores, and reads the bytes
back through `cat`.

A session that wrote more than an image's section can hold used to lose the whole
save to a plain `-5`. It does not now: the section has a room of 1 MiB
(`IMAGE_FILES_ROOM`), the host carries the files that fit in the order the session
wrote them, and the section's first word counts the rest. The save line gives the
whole image's size and `(1 file not carried)`, and a restore says
`image was saved without 1 file`, which is the answer the script record already
gave a session that loaded more scripts than it holds. `check_image` walks the new
first word and the entries after it, so a cut or padded image is still refused
with `-7`; the header did not change, but the section did, so the image's ABI is
10 and an image of the older shape is refused rather than misread. The pace writes
three files of two fifths of the room each, saves, restores into a tree that never
had them, and finds the two that fit back with their bytes and the third absent.

Nothing of the prompt's file work reads a raw call now.

## The site and the installed app

The console is published: `.github/workflows/ci.yml` verifies the atlas against
the sheet, regenerates it, runs every pace, typechecks, assembles `dist/` and
deploys to Pages, so <https://treytomes.github.io/wdos/> is the machine itself.
`demo.html` shows each display mode on its own and all of them together, from a
toolbar or keys 1-6.

`public/manifest.webmanifest` makes the console installable, with icons generated
from a 16×16 art grid by `tools/make-icons.mjs`. `public/sw.js` is the offline
shell: it precaches the page, the demos, the modules, the atlas and the kernel,
answers navigations from the network first so a deploy is picked up on the next
load, and answers everything else from the cache first. Its cache version is
derived from the precached files by `npm run shell`, so editing a precached file
or adding one to the list moves the version without anyone remembering to bump it,
and a stale version fails the paces.

## How it is checked

`npm run typecheck` runs `tsc --noEmit` over every `src/` and `tools/` module with
`checkJs` in full `strict` mode and `noUncheckedIndexedAccess`: no `any`, no
`@ts-ignore`, and `@ts-expect-error` only where a test deliberately passes an
invalid argument to prove a runtime guard.

`npm run paces` runs the pacing modules headlessly — the display checks, the
layers, compositing, reactivity, the line editor, the glyph sheet, tiles, the
installed app, the path tables, the VFS and its provider, and the OS: memory and
its bounds, the boot path, the syscalls, the clock gate, every step's cells and
colors, both kernels painting the same screen, the loader's ABI window,
`read_line` and `write_cells`, and the shell's `cd` and `dir` in both kernels. Each check reports pass or fail and the command exits
non-zero on failure. `npm run paces -- --browser` serves the browser-only checks:
real raster output, a glyph in its device-pixel cell at the current DPR, the 256
glyphs with their joins and blocks tiling seamlessly, and real keydown events in
the editor.

The published site is the same code path: the workflow runs the paces before it
uploads, so a deployment cannot ship a console the checks would reject.
