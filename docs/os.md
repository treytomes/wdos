# The virtual machine

wdos boots a kernel into the display layer. `src/display/` is the machine's
screen; `src/os/` is the machine itself: paged linear memory, a syscall host, and
a kernel image that runs on both. This document covers the stage-1 boundary — the
part that has to be right before the kernel is compiled to WebAssembly.

The whole point of this stage is that the boundary is numeric. The kernel does
not hold a reference to the display or the clock. It writes arguments into linear
memory and calls a number; the host turns that number into an effect. A
`wasm32-unknown-unknown` kernel implements the identical sequence, so the only
thing that changes when the kernel becomes WASM is where the instructions come
from.

## Lifecycle

A machine moves through three states and never goes back:

```
  off ──boot()──▶ running ──exit(status)──▶ halted
```

- `boot()` runs the kernel's `boot(host)` once. A kernel that calls `exit` during
  boot leaves the machine `halted` instead of running.
- `tick()` advances one unit of machine time. A halted machine refuses, so a
  render loop cannot keep asking a dead kernel to work.
- `exitCode` is the status the kernel halted with, or `null` while it runs.

`Host` refuses every syscall after `exit`, which is what keeps a kernel that
wanders past its halt from printing into a console the user has already been told
is gone.

## Linear memory

One `ArrayBuffer`, addressed by byte offset, with values written little-endian as
WASM mandates.

| Property | Value |
| --- | --- |
| page size | 4096 bytes, the ABI's page |
| initial size | 16 pages (64 KiB) |
| growth | `grow(pages)`, byte-for-byte, old addresses stay valid |
| reads and writes | bytes: `readU8`/`writeU8`; 32-bit words: `readU32`/`writeU32` |
| byte runs | `readBytes` (a copy), `writeBytes` |
| text | `writeString` stages UTF-8 and returns the byte length; `readString` decodes |

The ABI page is deliberately smaller than a WebAssembly page (64 KiB): a JS
kernel counts its heap in 4 KiB pages, while a compiled kernel brings the memory
it was linked with and the loader adopts that image as-is, so an adopted image is
counted in the same 4 KiB pages but grows in whole WebAssembly pages.

Every accessor is bounds-checked by `DataView`, so a bad address raises a
`RangeError` naming the address instead of quietly reading `undefined` into a
kernel's arithmetic.

## The kernel's memory map

A compiled kernel owns its image and lays it out on a map fixed in absolute
addresses, so an image is portable: what a snapshot carries is the heap and the
filesystem, never the screen geometry, so restoring it into a window of another
size is legal. `kernel/src/memory.rs` is the map:

| Address | Region |
| --- | --- |
| `0x000000` | shadow stack and data, placed by the linker |
| `0x020000` | the characters plane: 65,536 bytes, one cell code per byte |
| `0x030000` | the attributes plane: 65,536 bytes, one CGA attribute per byte |
| `0x040000` | the heap: bump-allocated upward, never freed |

Two planes of 65,536 cells is a grid of up to 256x256, larger than any console a
2560-wide window gives. A grid that does not fit paints nothing rather than
running one plane into the other: the band is a fixed region, not something that
stretches with the geometry. Boot grows memory to the heap base — four
WebAssembly pages — and no further until something asks.

The stack has to sit below the map rather than at the linker's one-megabyte
default, so `kernel/.cargo/config.toml` pins it at 64 KiB; `npm run wasm` builds
from the crate for exactly that reason. `boot` refuses a module whose linked image
reached into the map, because that is a build that broke the layout rather than a
program that ran out of room: a crate that grows its statics past the boundary
fails on its first boot instead of overwriting a plane.

### Images

The session of the Lisp prompt can be written out and read back: `wdos_image`
copies it into a staging area, and `wdos_image_load` puts it back in a fresh
prompt. An image is

- a four-byte magic and thirteen little-endian words — the ABI version, the
  heap's mark, the session's counters and root frame, the directory its file calls
  resolve against, the buffer and length of a form that was being typed, the
  address of the record of loaded scripts, and how many scripts that record
  refused —
- that directory's bytes,
- and the heap from `0x40000` up to its mark, byte for byte.

The record of loaded scripts is a heap block the session fills as it loads: one
entry per script, with the path and where its text sits in the heap. It is part
of the heap, so an image carries it without another section, and the header only
says where the block is. A boot records `/etc/init.lisp` and every `/bin` program
it read, and `load` records each script a program reads, so what an image carries
is the scripts the session's programs came from.

The record holds twelve, which is the boot scripts and the ones a program loads on
purpose. A thirteenth is not carried, and that must not pass in silence: the
prompt answers `script not recorded: /home/x5.lisp` at the moment it gives the
script up, and `save` adds the count to its own line,
`saved /home/lost.img: 2031 bytes (2 scripts not carried)`. A line that names what
an image lost is the difference between an image that is smaller than the session
and one that looks complete.

The staging area is `IMAGE_STAGE` (`0x01000000`, the heap's 16 MiB limit), so the
heap can never reach it and an image never lands on the bytes it carries. Both
calls grow memory to cover what they need and answer `-5` when they cannot, `-7`
for an image that is not one (`WDI1`, this ABI, a mark inside the map, a length
that does not match, a form buffer outside the heap), and `-8` for a session with
a file call still out, which is not a moment to take a picture of.

`restore` writes those scripts back into the tree from the staged image before the
session starts over, which is what makes an image an image of the machine and not
only of the prompt: a tree that never had `/etc` gets it made, and the boot the
restore runs finds `/etc/init.lisp` there instead of failing to read it. A script
the tree will not take costs one line, `could not write scripts: 1`, and the
restore goes on. That is why the ABI has `mkdir`: a restore cannot put a script
under a directory it cannot make.

The files a session wrote travel with it as well, as a section after the session
part. The header cannot say where the tree lives, so the section describes
itself: how many files it had no room for, a little-endian count, then for each
entry its kind — a file, a directory the session made, or a name it removed — its
path and, for a file, its bytes. The host builds it, because the host is the one
that sees every write: an `open` that asks for writing, a `mkdir` and an `unlink`
each record what happened to the path, and `/dev` is skipped so a device never
becomes a file. ABI 9 added the two calls that carry it: `image_files` (`18`)
stages the section after the session part, and `image_apply` (`19`) writes it back
into the tree before the session starts over. ABI 10 gives the section its first
word, the count of files it could not hold. Both go through the host's join for a call that is still out, so a
retry joins the request already in flight rather than writing the tree twice. `check_image`
walks the section before anything uses it — a count too large for the bytes, a
kind above 2, an empty or over-long path, a run that does not end exactly at the
image's last byte — so a cut or padded image is refused with `-7` like any other
bad one. A save that wrote nothing appends nothing, and the image's own file is
left out, so an image never carries the image before it.

The section has a room of 1 MiB (`IMAGE_FILES_ROOM`), and a session that wrote
more than that does not lose its image: the files that fit travel, in the order
the session wrote them, and the section counts the rest. The save line says so,
and its number is the whole image, the section included:
`saved /home/big.img: 972953 bytes (1 file not carried)`. A restore says
`image was saved without 1 file`, the same way the script record answers a
session that loaded more scripts than it holds. A file too large for the room on
its own is left out and counted like any other, so a save never fails for being
too big.

The count of scripts the record refused is in the image too, so a person who
restores it learns what it was saved without: after `restored /home/short.img:
2031 bytes` comes `image was saved without 2 scripts`. An image that gave up
nothing says nothing.

The record also names what it refused, so the restore says which scripts to load
again:

```
> restore /short.img
session started over
restored /short.img: 2031 bytes
image was saved without 2 scripts
load again: /home/x5.lisp
load again: /home/x6.lisp
```

The record starts with `SCR2`, so an image from a record of another layout is
refused rather than read as this one. It names up to eight scripts and counts the
rest; a session that lost more than eight ends the list with `and 2 more, not
named`, so the count never hides behind the names.

Two things travel as nothing. **The screen does not**, so an image restored into a
window of another size is legal, and the machine that loads it keeps its own
banner and scrollback. **A handle does not** either: an image carries what the
session knew, so a file a program had open is not open in the machine that loads
it, and the restored session's `/dev/console` descriptor is the one its own boot
opened. A handle the machine still has open on a file the section carries is
closed before the bytes go back, because a store locks a file for writing: a
program that wrote a file and left its handle open would otherwise stop the image
from putting that file back (`-8`, busy).

An image is loaded into a freshly booted prompt, never into a session that has
been used: the boot's own allocations — the typed line's buffer, the reader's
tables — are the addresses the image's bytes expect, which is what the fixed map
buys. `reset` makes the same allocations in the same order, so its prompt is laid
out like a freshly booted one and takes an image too. `src/os/image.js` is the
host's side of both calls.

`wdos_image_resume` is the third call a host has: it takes an image it has already
staged and puts it back the way the prompt's `restore <path>` does — the image is
checked, its scripts go back into the tree, the session starts over, and the lines
are printed. Its line names no path, so it reads `restored image: 2031 bytes`. A
caller that restores an image into a session a person has typed at needs this one;
`wdos_image_load` alone is the raw load and expects a fresh session. The page's
control beside the console is that caller: `src/os/image.js` exports
`restoreImage(machine, bytes)` over it, and `saveImage(machine)` over
`wdos_image`. Save writes the same bytes to `/home/session.img` as well as
handing them to the browser, and restore offers that list before a file from the
disk: the store is where a session outlives the tab, and a file is where it leaves
the machine.

The prompt answers two words of its own for this, beside `exit` and `reset`:

```
> (define (twice n) (* n 2))
> save /home/session.img
saved /home/session.img: 1312 bytes
> (define (other n) (+ n 1))
> restore /home/session.img
session started over
restored /home/session.img: 1312 bytes
> (twice 21)
42
```

`restore` starts the session over, whether it has to or not: an image's bytes are
at the addresses a boot hands out, so the prompt puts the heap back where a boot
leaves it and only then loads. What the session had made since is gone, which is
why the prompt says so in a line of its own — a person can see the price instead
of meeting it as a `malformed form` three lines later.

The image is checked before that happens, so a file that is not one costs a line
and nothing else: `error: cannot restore /home/notes.txt: -7`. A path the words
cannot stage, or a file that will not open, is one line too
(`error: cannot restore /home/nope.img: -2`), with the status the syscall
answered. Neither word is a Lisp symbol, because the prompt answers first, and a
line inside a form is not one of them either.

The heap is a bump allocator. Nothing is freed, and only a boot or an image reload
empties it. An allocation that will not fit grows memory a page at a time, and one
that reaches the 16 MiB limit answers `None`, which the caller turns into an error
value — a program that allocates in a loop is told, not trapped. The allocator
takes the memory size as an argument instead of reading it, so it is plain Rust
that runs anywhere: `rustc --test kernel/src/memory.rs` runs its unit tests. No CI
job does, because the build image has no Rust toolchain, which is also why the
compiled module is committed.

## The syscall ABI, version 17

`host.syscall(number, first, second, third, fourth)` — integers in, integers out.
A compiled kernel imports this one function, with its fourth argument the
capacity `scan` needs and 0 everywhere else.

| Number | Name | Arguments | Returns |
| ---: | --- | --- | --- |
| 0 | `exit` | `status` | `0`, and the machine halts |
| 1 | `write` | `address`, `length` | the number of bytes printed |
| 2 | `timeMs` | — | whole milliseconds since boot |
| 3 | `clear` | — | `0` |
| 4 | `consoleSize` | — | columns in the low 16 bits, rows in the high |
| 5 | `present` | `chars`, `attrs` | `0` |
| 6 | `read_line` | `buffer`, `capacity`, `origin` | a line's length, or a `READ_LINE` code |
| 7 | `write_cells` | `buffer`, `length` | the number of cells printed |
| 8 | `open` | `path`, `flags` | a handle at or above zero, or a negative status |
| 9 | `close` | `handle` | `0`, or a negative status |
| 10 | `read` | `handle`, `buffer`, `capacity` | bytes read, `0` at the end, or a negative status |
| 11 | `write_file` | `handle`, `buffer`, `length` | bytes written, or a negative status |
| 12 | `seek` | `handle`, `offset`, `whence` | the new absolute offset, or a negative status |
| 13 | `scan` | `handle`, `index`, `buffer`, `capacity` | name bytes, `0` at the end, or a negative status |
| 14 | `unlink` | `path` | `0`, or a negative status |
| 15 | `mkdir` | `path` | `0`, or a negative status |
| 16 | `compile` | `source`, `length`, `buffer`, `capacity` | the module's byte count, or a negative status |
| 17 | `run_module` | `buffer`, `length` | `0` once the answer is printed, or a negative status |
| 18 | `image_files` | `stage`, `capacity`, `path` | the section's byte count, or a negative status |
| 19 | `image_apply` | `stage`, `length` | `0`, or a negative status |
| 20 | `write_value` | `low`, `high`, `mode` | the number of bytes printed |
| 21 | `pow` | `at` | `0` |
| 22 | `format_value` | `low`, `high`, `mode`, `at` | the number of bytes written |
| 23 | `math` | `op`, `at` | `0` |
| 24 | `interrupted` | — | `1` once after Ctrl+C, else `0` |

- `write` reads `length` UTF-8 bytes from `address` and appends them to the
  console. The text layer folds anything outside its CP437 code page to `?` on its
  own, so the ABI does not care what the console can draw.
- `write_value` prints a value, its 64 bits split into two integers, low half
  first: a string as its text, a number as the evaluator writes it, a list as
  `(1 2 "three")`. Mode 0 prints the display form and mode 1 the written form,
  which quotes a string. The host reads the value out of the module's memory, so
  only a compiled program can make this call.
- `format_value` writes a value's text at `at` in the module's memory, at most
  256 bytes, at a character's edge when the text is longer, and answers the byte
  count. Mode 0 writes the display form and mode 1 the written form, as
  `write_value` prints them, so a failure message built from it reads as the
  evaluator's does.
- `pow` raises the `f64` at `at` to the `f64` at `at + 8` and stops the answer
  at `at + 16`, all in the module's memory. WASM has no power instruction and a
  routine in the module would round differently from the `**` the evaluator
  uses, so a compiled program's `expt` asks the host.
- `math` is the same idea for compiled cog-lisp (`lib/compiler/`). It applies
  a float function to the `f64`s at `at` and `at + 8` and stores the answer at
  `at + 16`. The functions are 0 `exp`, 1 `log`, 2 `sin`, 3 `cos`, 4 `tan`,
  5 `asin`, 6 `acos`, 7 `atan`, 8 `atan2` and 9 `pow`, each JavaScript's
  `Math`, as the reference evaluator computes them (`src/wasm/math.js`). The
  runtime stages its operands at 4096.
- `interrupted` answers whether Ctrl+C was pressed since it was last asked:
  `1` once, then `0`. Compiled cog-lisp asks every 100,000 procedure entries,
  and on `1` enters the top level where it stands (docs/runtime.md,
  "Conditions"). A host with no console to interrupt answers `0`.
- `timeMs` comes from an injected clock, so the pacing checks drive time instead
  of waiting for it.
- `consoleSize` and `present` are the core's first pair: the kernel asks how many
  cells it has, paints a characters plane and an attributes plane in its own
  memory, and hands over the two addresses. `src/core/screen.js` copies the grid
  into the text layer, one CGA attribute byte per cell.
- `read_line` is the console's own line editor, polled rather than blocking. The
  first call puts the editor at `origin` — column in the low 16 bits, row in the
  high — and starts reading; every call until Enter answers `0`, and a finished
  line comes back as its byte count, written at `buffer`. The bytes are CP437
  cells, exactly the codes the console drew, so a kernel copies them onto its
  characters plane instead of decoding UTF-8; `capacity` cuts a longer line. The
  negatives say why nothing arrived: `-1` the console has no line editor (a
  headless terminal, so stop asking and carry on without input), `-2` the line was
  cancelled or came back empty. A kernel that gets `0` paints nothing: presenting
  its plane would erase the caret and the echoed line the editor is drawing.
  A kernel that only prints passes `CARET_ORIGIN` (`-1`) instead of a cell, and
  the editor opens where the console's caret already is: `write_cells` owns the
  caret, so such a kernel never learns — or needs — the grid. A caret with no
  cell after it (a prompt that filled the last row of a very narrow grid) answers
  `0`, and the next poll tries again once the grid has room.
- `write_cells` prints `length` cells at the console's caret — the same CP437
  encoding `read_line` hands back, so a program's output lands where its prompt
  is and reads back exactly what was written. Nothing is decoded: a cell byte is
  drawn as that glyph. The console keeps the caret, wraps the row and scrolls at
  the bottom, so a program never touches the frame.
- The seven file calls are the filesystem's (`src/fs/`, documented in `fs.md`).
  `open` copies a NUL-terminated UTF-8 path out of the kernel's memory — at most
  4096 bytes, so a kernel that forgets the terminator gets a status instead of a
  host walking off its image — and touches the filesystem only afterwards, so a
  kernel may reuse the buffer the moment the call returns. `flags` are `OPEN`'s
  bits: `read` 1, `write` 2, `create` 4, `truncate` 8; 0 means `read`, and any
  other bit is invalid.
- A handle is the host's integer, not the provider's: each machine keeps its own
  table, so a number means nothing to another machine on the same filesystem, and
  `exit` closes every handle the halting machine still holds. What a handle may
  do is the provider's call — a write-only handle refuses `read` — and the host
  only checks that the fd exists and that the buffer fits in memory.
- Every failure is a status, never an exception: `-2` not found, `-3` not a
  directory, `-4` is a directory, `-5` no space, `-6` bad handle, `-7` invalid
  (missing NUL, empty path, a component over 255 bytes, bad flags), `-8` busy.
  `STATUS`, `OPEN` and `SEEK` live in `src/fs/status.js`. The one exception is a
  machine wired without a filesystem, which is a wiring bug and says so.
- `compile` is where a program leaves the interpreter: the host reads the Lisp
  text at `source`, compiles it with `src/lisp/compile.js`, and writes the
  `wasm32` module at `buffer`. A program the compiler refuses is `-7` and a
  module that does not fit `capacity` is `-5`, so the kernel learns why rather
  than holding half a module. There is no toolchain behind the call.
- `run_module` instantiates the module at `buffer` against the same host and
  calls its `run_bits`; what it answers is printed at the console as `display`
  would print it, and the call answers `0`. Bytes that are not a module, a module
  without `run_bits`, and a module that traps are all `-7`: a syscall has one
  integer to give, so a value never comes back through it. The compiled program's
  own `syscall` import is this host's function, so a program it runs reaches the
  console and the files by the same numbers the kernel does.
- `-1` is pending, and the same call with the same arguments joins the request
  already in flight: the retry takes the answer when it arrives, so an `open`
  that had to wait hands its fd back on a later tick instead of opening the file
  again. All seven file calls answer it. [fs.md](fs.md) settles the shape: a
  synchronous evaluator cannot wait inside a form, so the prompt stops the *line*
  and evaluates it again, replaying the file calls it already made — the log in
  `src/lisp/fs.js` for the JS primitives, and `ERR_WAIT` with the same log in
  `kernel/src/lib.rs` for the compiled prompt. The kernel's shell screen does the
  same for its own commands. The retry is what takes an answer that carries
  bytes: `read` and `scan` are delivered into the call that picks the answer up,
  because the buffer a stopped attempt used has been rebuilt by then.
- `scan` walks a directory by index: `.` is 0, `..` is 1, then the names in the
  order the provider keeps them, written as UTF-8 bytes; `0` means the end of the
  listing. `read` on a directory is `-4`, `scan` on a file is `-3`.
- `unlink` takes the same NUL-terminated path `open` does and removes the entry
  it names, so the path no longer lists or opens; `-2` is a name that is not
  there, and a non-empty directory or the root is `-7`. An empty directory goes,
  as `Vfs.remove` does.
- `mkdir` makes one directory below a parent that is already there; a name that
  exists is `-7`, as the memory mount answers, and a missing parent is `-2`.
- A machine built without a `vfs` gets its own root (`src/fs/root.js`): a memory
  filesystem at `/` and `/dev` over its console, whose sink is the host's
  `printCells`. So a kernel prints to a descriptor rather than through a special
  call, and `/dev/console` is the same path a script redirects away from.
  `createRoot({ home })` is the seam a browser passes an OPFS provider through,
  so `/home` is the store and no other path moves.
- An unknown number is a `RangeError`, never a silent no-op: a kernel compiled
  against a newer ABI should find out immediately.

`ABI_VERSION` is exported from `src/os/abi.js` and reported in the kernel banner.
The loader accepts a kernel built against an ABI no newer than the host's, so an
older module keeps booting while a module built against a newer ABI is refused
before anything runs.

## The kernel that ships, and its reference

Stage 1 settled the ABI with the kernel as a plain ES module (`src/os/kernel.js`),
and that module is still the reference: it owns its memory, stages a data
segment, and prints the banner through syscall 1.

The compiled kernel is a shell, not the demo: `boot` opens a prompt, `cd` and
`dir` answer, and `sanity` runs the five-step program in `src/core/sanity.js` as a
command. That is the demo leaving the boot path — it is a program the shell can
run, and the JavaScript file is still the same program, so a pace runs the two
side by side and compares every cell and color step for step: the cheapest proof
that a compiler did not change the behavior.

`lisp` hands the console to the Lisp prompt, and that prompt is the ported
evaluator: the shell blanks the console, prints `wdos lisp 0.1.0` and `> `, and
every typed line goes through `wdos_repl` — the reader, the evaluator and the
printer from `kernel/src/`, over a session that keeps its definitions from one
line to the next. The prompt prints what a form displayed and then the value it
produced, stays quiet about a definition, reports a failure as `error: <words>`
and asks again; `exit` is the one word this prompt knows that the prototype's
machine does not, and it hands the console back to the shell. The pace types a
session into it and compares every row with the lines `LispSession` answers for
the same text, so the screen is the parity measure rather than a copy of it.

A grid change is not a reboot. `tick` lays the plane out again for the new grid
and carries on: the shell keeps its path and its typed line, a demo in progress
repaints what it had already painted and finishes with the steps it had left, and
`draw_prompt` puts the prompt back at the column the next line is typed from.
The compiled prompt never asks for the grid at all, so a resize costs it nothing
but a caret clamp, which is what the JavaScript prompt did when it was the
page's kernel.

### The Lisp port: the reader, then the evaluator

`kernel/src/reader.rs` is where Track C3 started: the Lisp reader and
printer from `src/lisp/` written the way the kernel has to be written — `no_std`,
no allocation, no panics. Values live in a flat table of slots and text in one
byte arena, both `static`, and every access goes through `addr_of!`/`addr_of_mut!`
so no reference outlives a call. The buffers are small on purpose: they sit below
`MAP_BASE`, because the kernel's planes own everything above it.

A host asks it a question the same way it makes every other call — through
numbers and its own memory. `wdos_in()` and `wdos_out()` name the buffers, and
`wdos_parse(len)` reads `INPUT[..len]` and prints every form into `OUTPUT` in the
representation `repr()` in `src/lisp/values.js` produces, answering the byte
count or a negative code. That is what makes a parity check a string comparison:
`tools/paces-lisp.mjs` hands both readers the same source and compares the text.

`kernel/src/eval.rs` takes the next step: it evaluates the forms that reader
produced. A frame is a linked chain of frames, each holding a linked chain of
bindings, all in two flat `static` tables; a closure is a slot that carries its
parameter list, its body, the frame it was made in and its name; the primitives
are integers, bound by name in a root frame. A `let` and a closure call each make
one frame, `set!` walks the chain to the binding it changes, and `equal?`
compares structure to a fixed depth. `wdos_eval` reads the source, evaluates every
form in the root frame and prints each value, so the same pace can compare 136
programs — recursion, closures, `let*`, `cond`, lists, reals, templates, strings,
loops — value for value against `src/lisp/evaluator.js`.

A number is an integer or a real. Integers stay exact in a fold; one real makes
the fold real, and `/` is true division, so `(/ 7 2)` is `3.5` while `(/ 8 2)` is
`2` — printed the way the prototype prints its one number type. A real is stored
as its `f64` bits in a slot and printed through `core`'s shortest-round-trip
formatting, which agrees with `String(n)` wherever a form can reach: `1/3` is
`0.3333333333333333` on both sides. A value that leaves the finite reals prints
the way `repr()` prints it — `+inf.0`, `-inf.0`, `+nan.0`, and `1e999` reads as
one — while `number->string` answers `String(n)` for the same value, which is
`Infinity` and not `+inf.0`. A NaN is a value a fold can make and the printer
writes `+nan.0`, but no numeric primitive takes one, exactly as the prototype's
`num` refuses it: `(+ (- 1e999 1e999) 1)` reports `+: not a number: +nan.0`.

A template is filled in by `quasiquote`: `unquote` evaluates the place it stands
in, `unquote-splicing` splices a list there, and every nested `quasiquote` puts
the template one level further out. The reader reads `` ` ``, `,` and `,@` as
the forms they abbreviate, so a program can write the template it means.

A string is its UTF-8 bytes and its characters are code points, which is how the
prototype counts with `[...text]`: `(string-length "héllo")` is 5, `(string-ref
"héllo" 1)` is `#\é`, and `(substring "héllo" 1 3)` is `"él"`. A character is
stored as its code point, so `#\😀` reads as one, and the printer and `string`,
`string-split` and `string-append` write the bytes back out. One call builds at
most 128 bytes. `string-append`, the case primitives, `string-split` and
`string-join`, `string->number` and `number->string`, and the symbol conversions
all print the text `repr()` prints; case is mapped for ASCII only, since the
prototype's `toUpperCase` knows every script and a table that big has no place in
a kernel.

Loops are two forms and one trick. `(let loop ((i 0)) body…)` builds the procedure
in a frame that already binds `loop`, then calls it — recursion written as a
loop. `do` initialises its names in the enclosing frame, then repeats test, body
and step until the test holds, answering its result; a name with no step keeps
its value, and each round spends a step of the budget.

`guard` is recovery without an exception table: the body's failure is an error
code, so `guard` catches that code, binds an error object to its variable and
tries its clauses in order, and a clause that matches none raises the original
failure again. A code cannot carry words and a message threaded through every
signature would cost every caller that never fails, so a failure writes its
message into the module's failure buffer and unwinds with the code; a `guard`
reads the words back, and `error-object-message` reports them — `car: empty
list`, `unbound variable: foo`, `list-ref: index 4 out of range`, and whatever
`(error …)` was given. A type error names the primitive that wanted the type and
the value it was handed, which is how the prototype words it: `+: not a number:
"a"`, `string-length: not a string: 5`, `list-ref: not a whole number: 1.5`.

Printing leaves the evaluator the same way: `display` and `write` append a line
to a separate output buffer, and `newline` appends the empty line between them, so
a host reads what a program printed from `wdos_stdout()` and
`wdos_stdout_length()` without the printed values getting in the way. The buffer
is cleared at the start of every call, so each evaluation starts with an empty
screen.

The port still answers an error rather than a guess where it has nothing to
offer: macros and the output primitives (`display`, `write`, `newline`), which
need a console. Forms are capped at sixteen elements and calls at twenty-four deep,
sized to the 64 KiB shadow stack the crate's `.cargo/config.toml` pins below the
data segment. A runaway form is where the two evaluators part company in the
kernel's favour: JavaScript runs out of native stack with a `RangeError` nothing
can catch, where the kernel answers its own error code — the pace asserts both.

## The same program, compiled

`kernel/` is that program in Rust: `#![no_std]`, no dependency beyond `core`, and
a module of under nine kilobytes for `wasm32-unknown-unknown`. It imports one
function, `syscall`, and exports `memory`, `abi_version`, `boot` and `tick`.
`npm run wasm` builds it and writes `assets/wasm/wdos-kernel.wasm`, which is
committed, so a checkout and CI need no Rust toolchain. Building it needs `cargo`
and the target (`rustup target add wasm32-unknown-unknown`). The committed module
is what the paces boot, so the checks compare against exactly those bytes; the
page itself boots the JavaScript REPL and ships no module, and the deployment
comes back to this binary when the evaluator is ported (Track C3).

`src/os/wasm.js` is the loader the ABI always promised. It instantiates the
module with `Host#syscall` bound as the import, refuses a module built against a
newer `ABI_VERSION` before anything boots, and hands the machine the module's
own memory, so `write` reads the bytes the kernel staged:

```js
const { kernel, memory } = loadWasmKernel(bytes);
const machine = createMachine({ terminal, memory, kernel, screen });
machine.boot();
```

The machine does not care which kernel it is running: `boot` and `tick` are the
same two entry points, reached through the same numbered syscalls.

A pending file call is handled the same way in both kernels, because the
constraint is the evaluator and not the language: neither can suspend a form
half-way, so the prompt stops the line and runs it again. In the crate a `-1`
logs the call and unwinds `Machine::step` with `ERR_WAIT`, which only
`lisp_tick` catches; it rewinds the log and replays the line, so `guard` in the
program sees nothing. The log is 64 calls and 32 KiB of delivered bytes, past
which the line runs on with `(errno pending)`. The shell's own `dir` and `cat` are
loops rather than forms, so they do not replay: they keep the handle and the place
they reached in the kernel's state and carry on from there, which is what makes a
long listing or a big file safe on a mount that answers late. The wasm build's sha
and the paces that read `/home` through this path are in [fs.md](fs.md).

`public/app.js` boots the deployed console with this module:
`loadWasmKernel(bytes, { entry: 'lisp' })` instantiates it, answers a `boot_lisp`
call with the prompt's boot (the shell's screen, then the Lisp session, its
filesystem primitives, the page's OPFS store at `/home` and `/etc/init.lisp`),
and a kernel without that export
still boots through `boot`. The shell stays reachable — `lisp` enters the prompt
and `exit` leaves it — so one module covers both screens. `createConsole` puts a
`TextScreen` behind the machine, so a kernel that presents a plane paints the
console and one that only prints writes at its caret.

### The cog-lisp prompt

The page boots cog-lisp compiled to WebAssembly by default, whose runtime
compiles each line with the compiler linked into it (docs/runtime.md, "The
compiled REPL"), its machine in a worker; a page that cannot be
cross-origin isolated, as the worker needs, says so instead. `?kernel=cog`
boots this prompt instead: `src/cog/kernel.js`, which runs the cog-lisp
evaluator in `src/cog/`
(TODO.md, Track E3), the reference the compiled one is checked against.
`?kernel=rust` boots the older compiled prompt, on an unseeded tree. That is where `save` and
`restore` still live until Track E8 brings images to cog-lisp; it leaves in E9.
cog-lisp's `compile-file` and `load` take the place of its `compile` and `run`. When E is
done, cog-lisp's is the only Lisp. The cog-lisp prompt is a kernel image like
any other. It prints with `write_cells`,
reads with `read_line` at the console's caret, and reaches the files through the
numbered file calls, so the same console, filesystem and frame loop carry it.
Before it boots, the page fetches the language's own files from `lib/` (the
macro expander and the `cl` and `test` libraries), because the evaluator reads
them synchronously.

The prompt behaves as cog-lisp's REPL does. `> ` is printed only when no datum
is open, and a line that leaves one open is read on to the next. Each datum runs
as soon as it is complete, inside an `abort` restart back to the prompt. A value
is echoed in `write`'s form, followed by a newline, unless it is unspecified, so
`(define x 1)` echoes nothing. Nothing is printed to start a row: output that a
program leaves unfinished runs straight into the value or the next `> `. A
failure prints `error: <words>`, then `restarts:` with the restarts that were
active where it was raised, innermost first. A read error drops the rest of the
line. `tools/cog-transcripts.mjs` checks all of this against cog-lisp itself. It
types each session in `tests/cog/transcripts/` into this prompt and compares
the output with what cog-lisp printed for the same text, which is committed
beside the session.

At boot the prompt loads `/etc/init.lisp`, when the tree has it. The seeded tree's
copy loads each program in `/bin` (`echo`, `ls`, `cat`, `cp`, `rm`, `mkdir`, `cd`
and `pwd`, from `src/cog/programs.js`) and prints the store line the page leaves
in `/etc/store.txt`. The programs are ordinary documented procedures. Edit one
on the machine and the edit is what loads next boot. They are built on the file
builtins and on `current-directory`, `change-directory`, `directory-list`,
`directory?` and `make-directory`. A failed call raises a `file-error?`
condition whose message is `<call>: <reason>: <path>`.

A late file call is handled as it is for the other prompts. A `-1` from the host
stops the datum (`Pending`, which no Lisp handler sees), and the next tick runs
it again while `src/cog/system.js` answers the calls it already made from a log.
Each datum has a log of its own, so the data before it on the line are not run
again, and what it printed is held until the attempt that finishes. A datum may
run for 5 seconds before it is interrupted (`Interrupt`, which no handler catches
either), because a browser tab cannot preempt a loop. `(exit n)` halts the
machine with status `n`.

## A Lisp program, compiled

A program can also leave the interpreter. `src/lisp/compile.js` reads a source
string with the reader the prompt uses and writes a whole `wasm32` module for it:
the module imports `syscall` from `env` — the same five-argument numeric call
every kernel is built against — and exports `memory`, `run`, `run_bits` and
`abi_version`, so a host loads a compiled program the way it loads the kernel.
No toolchain is involved and none is needed: the encoder for types, imports,
functions, memory, exports and code is this project's own, and the only
dependency is the reader.

Values are `f64`. A number is its own value, and the three non-numbers — `#t`,
`#f` and the empty list — are NaN payloads that no fold produces, so `(if 0 1 2)`
is `1` on both sides and `(and 1 #f 3)` is `#f`. Truth is "not the `#f` bit
pattern", which is one `i64.reinterpret_f64`, one `i64.eq` and one `i32.eqz`;
the empty list stays true, as the dialect says it is.

What one program compiles: integer and real literals, `#t` and `#f`, `if`,
`begin`, `let`, `let*`, `cond`, `and`, `or`, `when`, `unless`, top-level `define`
of a value or of a procedure, calls to those definitions as direct WASM calls, so
`fact` and `fib` recurse without a heap, and the numeric primitives the evaluator
binds — arithmetic, the five comparisons, `quotient`, `remainder`, `modulo`,
`abs`, `min`, `max`, `sqrt`, `floor`, `ceiling`, `round`, `zero?`, `even?`,
`odd?` and `not`. `equal?` walks two lists cell by cell, as the evaluator's
`equal` does, so `(equal? (list 1 2) (list 1 2))` is `#t` where `eq?` of the two
is `#f`; `cadr` and `caddr` answer the second and third item, failing a shorter
list with `cadr: list too short` or `caddr: list too short`, and `member`
answers the rest of a list from the first item `equal?` matches, or `#f`. `sort`
places each item before the first item its procedure puts after it, so an item
that ties stays behind the ones before it, and its procedure is a top-level
definition of two arguments, a `lambda` of two or a two-argument primitive.
`iota` counts from a start to an end, up or down, failing a step of zero with
`iota: step cannot be zero`. `find`, `any` and `every` stop at the first item
that decides the answer and give that item, `#t` or `#f`; `fold` carries an
answer through the list from its initial value, `delete` keeps the items that
are not `equal?` to its first argument, and `remove` keeps the items its
procedure refuses. `number?` is true for a value that carries no tag, so a NaN
that arithmetic makes is a number, as the evaluator counts it; `integer?` is true
for a whole number and no infinity; and `boolean?` is true for `#t` and `#f`
only. `string-upcase` and `string-downcase` change ASCII letters and leave a
letter outside ASCII as it is, because the module has no table of case pairs;
`string-split` cuts on a separator, on runs of whitespace when it has none, and
between characters for an empty one; `string-join` puts a list of strings back
together; `number->string` prints a number as `String` does, with the two
infinities by name; and `string->number` reads a sign, digits with an optional
point and an optional exponent, or hex, octal and binary after a `0x`, `0o` or
`0b` prefix, and answers `#f` for anything else. `guard` catches a failure in its body — `car` or `cdr` of
something that is not a pair, or `(error text)` — and runs its clauses with the
message bound. `(time-ms)` asks the host through syscall 2, which is the ABI
boundary proved by running a form rather than by reading the module.

The value a program answers is also readable as its 64 bits, through `run_bits`.
A host that decoded a NaN payload through a JavaScript number could see it
canonicalised, so the checks read the bits and compare them with the value the
evaluator answered for the same source.

The prompt reaches it without a toolchain and without leaving the machine.
`compile <script> <module>` reads the script into the staging area above the
heap, asks the host to compile it, and writes the module to the second path,
saying `compiled /home/twice.wasm: 137 bytes`; a script that is not there is
`error: cannot compile /home/twice.lisp: -2` and a program the compiler refuses
is `-7`. `run <module>` hands a module back to the host, which instantiates it,
calls it, and prints the value at the caret — the answer is a number or a
boolean, so it is `display`'s text and not the prompt's line. A file that is not
a module answers `error: cannot run /home/twice.lisp: -7`, and the session
carries on either way. Both words answer before the evaluator sees the line, as
`save` and `restore` do, and neither takes a script over 8 KiB or a module over
16 KiB: the staging area is above the heap's 16 MiB limit, so a compiled program
can never land on the session it was compiled from. Both words wait for a mount that answers late. Their file calls go through
`file()`, the same logged call a line of Lisp uses: a call that answers `-1`
stops the word with `ERR_WAIT`, the prompt keeps the line and paints nothing, and
the next tick runs the line again from its start while the log answers every call
already made — the `open` with the handle it returned, a `read` with the bytes it
gave — and asks again only the call that is out, which joins the request the host
already has in flight. So `/home` on OPFS, the store a page mounts, compiles and
runs a script exactly as `/tmp` does; the word is finished once, so nothing is
printed twice and no file is opened twice. The two limits are the log's: a script
of 8 KiB and a module of 16 KiB are the most one line can keep while it waits,
and a larger file is `-5` rather than a wait that cannot be replayed.

`save` and `restore` wait the same way, and they are the pair where a wait matters
most: `/home` is where a session image is worth keeping, and it is the store that
answers late. `save <path>` takes the image before it touches the file, so a retry
takes the same picture of an unchanged session and writes the same bytes; the write
is one call, so an image of any size can wait.

`restore <path>` opens the image through the log, then reads it in 4 KiB chunks the
way the shell's `cat` reads a file: the handle and the place it has read to are in
the state, so a read that is still out costs one tick, nothing is read twice, and
the image is landed only after the last read has answered — an attempt that stopped
short has changed nothing. It cannot go through the log as a whole, because a
session that has booted writes an image of about 94 KiB and the log's arena is 32
KiB; a chunk per tick is what makes an image of any size a file the prompt can
restore from `/home`.

A `lambda` is a value anywhere in a program, not only at the head of a
definition: it becomes a block that names its function, its arity and its name,
with a copy of every local of the body around it that it mentions. The module's
dispatch reads that block, checks the count the call gave — `lambda: expected 1
arguments, got 2` — and calls the function, so a procedure can be held in a
name, returned, passed to another procedure and called: `(let ((f (lambda (x) (*
x 2)))) (f 21))` is 42 and `((lambda (x) x) 5)` is 5. `procedure?` tests one, and
`apply` calls one with the items of a list. A local a lambda body mentions lives
in a cell — a small block that holds the value — so the closure copies the cell's
address, not the value, and a `set!` on either side changes the one value the
evaluator shares: `(let ((n 1)) (let ((f (lambda () n))) (set! n 2) (f)))` is 2
and so is `(let ((n 1)) (let ((f (lambda () (set! n 2)))) (f) n))`. A closure can
keep a count between calls: `(define (counter) (let ((n 0)) (lambda () (set! n (+ n
1)) n)))` answers 1, 2 and 3 for three calls. A primitive is a value as well: it names a
wrapper the dispatch calls with the count it was given, so `(apply + (list 1
2))` is 3 and `(map car (list (list 1)))` is `(1)`. The table of primitives a value may name
holds 81 of them, each with the smallest and the largest count it takes: the
numbers and comparisons, the list primitives including `member`, `map`,
`for-each`, `filter`, `remove`, `delete`, `fold`, `sort`, `find`, `any` and
`every`, the strings including `string-ref`, `string-upcase`, `string-downcase`,
`string->number`, `string`, `iota`, `substring`, `string-split` and
`string-join`, the characters, `procedure?`, `apply`, the output primitives
`display`, `echo`, `write` and `newline`, and `error`. A count outside a
primitive's two fails as the evaluator fails it — `substring: expected 2..3
arguments, got 1` — and a primitive the table does not name is refused as a
value. The output primitives print through a value the way they print where they
stand, so `(map echo (list 1 2))` writes both lines and answers `(#t #t)`, and an
`error` value joins the display text of its arguments with a space, as the
evaluator joins them, so `(apply error (list "a" 2))` reports `a 2`. The one
name left outside the table is `error-object-message`: a guard binds the message
text itself and the module has no error object, so a value form could not tell
one from any other string. The pace holds each name and count in that table against the arity the
evaluator declares, so the two cannot drift apart. A count that does not fit fails as the
evaluator fails it: `car: expected 1 arguments, got 0` and `=: expected 1..n
arguments, got 0`. `apply`, `map`, `for-each`, `filter` and `remove` read
their list before they look at their procedure, as the evaluator does, so
`(apply 1 1)` reads `apply: not a list: 1`, and `char=?` checks that both of its
operands are characters, as the evaluator does. The operands of a call are read
left to right, as the evaluator reads them, so a `set!` or a `display` in one
happens before the next: `(let ((k 0)) (list (begin (set! k 1) k) k))` is `(1 1)`
and `(let ((k 0)) (list (display k) (display (+ k 1))))` prints `0` then `1`. A call through a value carries
any number of arguments: the call fills a vector with them, the dispatch hands
the vector to the function, and the function reads the ones it takes, so a
lambda of five parameters is a value and `(apply + (list 1 2 3 4 5))` is 15. A
primitive that takes any count folds the vector one item at a time — the numbers
add, the comparisons test each pair in turn, and the lists and strings build up —
so `(apply string-append (list "a" "b" "c" "d"))` is `"abcd"` at any length. A
program that prints a
procedure prints it as the evaluator does — `#<procedure lambda>`, `#<procedure
sq>` and `#<primitive car>` — because the host reads the block a procedure value
names, not a number it cannot see.

A `define` in a body makes a local, as the evaluator does: the name reaches the
end of that body only, a `set!` changes it and a closure shares it. Every name a
body defines is made before any of them runs, so one definition can call another
written above it or below it — `(define (parity n) (define (e? k) … (o? (- k 1)))
(define (o? k) … (e? (- k 1))) (e? n))` works — and a helper lives where it is
used: `(let () (define (double n) (* n 2)) (double 4))` is 8. A `define` answers
the empty list, and a name read before its own `define` has run answers the empty
list too, where the evaluator says the name is unbound.

A `define` at any depth in the same scope binds there as well. The run of forms a
`begin`, a `when`, a `cond` clause or a `guard` body holds is not a scope of its
own, so `(if #t (define x 1) 2) x` is 1, `(when #t (define x 1)) x` is 1, and
`(define (f) (if #t (define y 3) 0) y)` is 3. A name a form inside a form defines
at the top level lives in a slot, filled where its `define` stands, and a
procedure among those names holds a procedure value there, so `(if #t (define (g)
5)) (g)` is 5 and `(if #t (define (g n) (* n 2))) (map g (list 1 2))` is `(2 4)`.
A name whose `define` never ran answers the empty list, where the evaluator says
it is unbound.

A top-level procedure a `set!` reaches lives in a slot that holds a procedure
value, so the `set!` changes the procedure every call reaches, as the evaluator's
binding changes: `(define (f) 1) (set! f (lambda () 2)) (f)` is 2, a later `set!`
changes it again, and a procedure that calls `f` calls what the slot holds when it
runs. A `set!` of anything that is not a procedure answers the new value, so
`(define (f) 1) (set! f 5) f` is 5 and `(f)` fails with `not a procedure: 5`, as
the evaluator fails it. A program that never sets a procedure keeps the direct
call, so a definition still reaches its own body without reading the slot.

A form the compiler cannot take is refused with its own name rather than
miscompiled: a primitive outside the table used as a value. The list,
string and numeric primitives check what they
take, as the
evaluator does, and name the value they cannot use: `(+ 1 #t)` reads
`+: not a number: #t`, as `abs`, `min`, `sqrt`, `expt`, `quotient`, `remainder`,
`modulo` and the five comparisons word their own. A divisor of zero fails as
well: `(/ 1 0)` reads `division by zero` and `(quotient 1 0)` reads
`quotient: division by zero`, checked after its type and before the dividend's,
as the evaluator orders them. A range and a whole number fail as the evaluator
fails them too: `(sqrt -1)` reads `sqrt: negative number: -1`, a power that is
not a real number reads `expt: result is not a real number`, and `even?` and
`odd?` fail a fraction, so `(even? 1.5)` reads `even?: not an integer: 1.5` and
`(odd? 1.5)` reads `odd?: not an integer: 1.5`. Both refusals and silences are in
[TODO.md](TODO.md), which keeps what is left of the port.

`guard` catches a failure without an exception table. `car` and `cdr` check the
pair tag, `list-ref` checks that the list still has a cell at the index, and
`(error text)` sets a failure flag and the message, so the guard's body branches
to its clauses with the message bound to the variable. A failure inside a
procedure the body calls returns from that procedure with the flag set, and the
caller's check after the call catches it, so a guard catches a failure however
deep it happened. The variable is the message string, not an error object, and
`error-object-message` is the identity, so a clause reads the text the
evaluator's object carries. The module has no printer, so it asks the host for a
value's text (`format_value`) and joins that with the fixed words: a `car` of
something that is not a list says `car: not a list: 5`, a `list-ref` of one says
`list-ref: not a list: 5`, an index that is not a number says `list-ref: not a
number: "a"`, and one out of range says `list-ref: index 4 out of range`, as
the evaluator words them. A call to `error` reads its operands left to right,
then joins their display text with a space between two, so `(error "x" 2)`
reports `x 2` as the evaluator does; a call with no operand is refused.

A failure with no guard returns the empty list from the function that saw it,
and from `run` when no caller catches it, so the program stops there and answers
the empty list. The message is lost: the host prints the empty list, not the
text a guard would have read.

`quasiquote` fills in a template: a literal is its own value, a list is built
cell by cell, `(unquote x)` is `x` at the first level, and `(unquote-splicing x)`
splices the list `x` answers. A symbol in the template is a symbol value. A
`quasiquote` inside a template keeps its form and fills what it holds one level
deeper, and an `unquote` deeper than the first level keeps its form and fills its
part one level shallower, so `` `(1 `(2 ,(+ 1 2))) `` is
`(1 (quasiquote (2 (unquote (+ 1 2)))))` and `` `(a `(b ,,(+ 1 2))) `` is
`(a (quasiquote (b (unquote 3))))`, as the evaluator builds them. A splice that
is not a list fails with `unquote-splicing: not a list: 5`, as the evaluator
words it.

A symbol is a value: `'a` and a symbol in a template are the block of the name
under a tag of their own, so a program can hold `'a`, compare it and pass it
around. `symbol?` tests the tag, `symbol->string` reads the name as a string, and
`string->symbol` makes one from a string; two symbols of one name are `eq?` and
`equal?` however each was made. The host prints a symbol as its name, so
`(display 'a)` prints `a` and a failure names it that way: `car: not a list: a`.
A value that is not a symbol fails the conversion as the evaluator does:
`symbol->string: not a symbol: 5` and `string->symbol: not a string: 5`.

A character is its code point in a NaN payload of its own, so `#\a` is a value
like any other: `char?` tests the tag, `char=?` compares two of them,
`char->integer` reads the code point and `integer->char` makes one — a number
that is not a character code fails with a message a guard catches. The host
prints a character as `display` and `write` do — the character itself, or
`#\a`. `string-ref` and `string` count characters, not bytes, so a non-ASCII
character is one of each. `string-ref`, `list-ref` and `substring` check the
index before they use it: a fraction, a negative number or a number past the
range fails with the message a guard catches, where the evaluator names the
index. A `substring` start past the end, or an end past the string, is a bad
range too, so the nearest `guard` reads the same `substring: bad range 4..2`
the evaluator words. A value of the wrong type is named first, as the evaluator
names it: `string-ref: not a string: 5`, `list-ref: not a number: "a"`,
`string-length: not a string: 5`, `string-append: not a string: 5`,
`string=?: not a string: 5`, `string: not a character: 5`,
`char->integer: not a character: 5`, `length: not a list: 5` and
`cons: not a list: 5`, as `append`, `reverse`, `map`, `filter` and `for-each`
word their own. `eq?` compares two
strings by their text, as the evaluator compares JavaScript strings, and every
other value by its bits. An empty list is a fresh value each time one is made,
as the evaluator's arrays are, so two empty lists are `eq?` only when one value
is held in two names.

## Verification

`npm run paces` runs `tools/paces-os.mjs` last, after
`tools/paces-lisp-compile.mjs` compiles a program and compares its answer with the
evaluator's bit for bit. `tools/paces-os.mjs` covers the ABI, the planes, the
clock, the file table, and both kernels:

- byte and 32-bit word accessors with the little-endian layout, byte runs, and
  that `readBytes` copies rather than exposing the image;
- growth keeping old bytes and zeroing new pages, and out-of-bounds access
  raising `RangeError` instead of returning `undefined`;
- UTF-8 staging and decoding, including multi-byte characters;
- a boot of the reference kernel that clears the console and prints the banner,
  memory size and all, in the text layer's own cells;
- `consoleSize` packing the grid, and `present` copying both planes into cells
  and attributes, refusing a plane outside memory;
- the page console (`src/os/console.js`) booting a painting kernel, presenting its
  plane, and laying the plane out again for a new grid after a resize;
- the sanity kernel's five steps, on a fake clock: a tick before the deadline
  paints nothing, each tick after it paints one step, and the prompt blinks;
- the compiled Rust kernel booting through the loader on the same ABI to a shell
  prompt, running the `sanity` command to paint the same screen as the JavaScript
  program step for step, re-laying its plane on a grid change instead of
  restarting the run, keeping its path across a resize, a tick reaching it through
  the `syscall` import, and the loader refusing a module without the ABI's
exports;
- the compiled kernel's fixed map: the planes at `0x20000` and `0x30000`, boot
  growing memory to the heap base, the typed line allocated above the band, and a
  resize re-laying the same map rather than appending to it;
- `read_line` refusing a buffer outside memory or a capacity below one, reporting
  a console with no line editor, arming the editor at the caret it was handed,
  returning the typed line once Enter is pressed, and answering `-2` for Escape
  and for an empty Enter while arming the next line;
- the sanity kernel running a typed line and asking for the next one, and the
  compiled kernel reading a line exactly as the JavaScript one does;
- the shell's command table: `cd` moving the prompt into a real directory and
  printing the path when it has no argument, `..` lifting a level and staying at
  the root there, a leading `/` starting from the root, a mixed-case name
  surviving `cd`, a missing name answering `cannot cd: -2` and a file `-3`, `dir`
  listing the names `scan` returns with no header, an empty directory printing
  nothing and succeeding, an unknown command answering `Bad command or file name`,
  a command read regardless of case, and an empty line asking again without a
  complaint;
- `write_cells` printing the cells it is given rather than decoding them, printing
  nothing for a zero length, and refusing a buffer outside memory;
- both kernels running the same commands and leaving the same screen;
- `write` printing exactly the bytes it was given and reporting the byte count;
- `timeMs` counting from boot with a controlled clock;
- `clear` blanking the console;
- `exit` halting the machine, preserving the exit code, and refusing later ticks
  and syscalls;
- unknown syscalls raising, and two machines not sharing an image.

## Next

Programs that can be loaded from the filesystem the shell now walks, and a Lisp
that reaches it directly: [TODO.md](TODO.md) carries the sequence from here.
[core.md](core.md) is the design note for the core this stage built, and for the
timer and input signals the shell inherits.
