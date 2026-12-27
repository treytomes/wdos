# The compiled runtime

What cog-lisp's language becomes when the compiler in `lib/compiler/` turns it
into WebAssembly (TODO.md, Track E). This is the design E5 builds and E7 boots.
Where something is not built yet, this document says what it will be, and
`tools/paces-wasm.mjs` checks that the engine can do it.

The reference for every behavior is cog-lisp itself, through the reference
evaluator in `src/cog/` and the transcripts in `tests/cog/transcripts/`. This
document only says how the compiled form keeps that behavior.

## Current console, input and graphics boundary

The integrated source uses ABI 26. F1 console state/drawing/batching, terminal
ports, frame/time and CSS page-size queries and F2 borrowed off/solid-color/text
layers work in both evaluators. G2 keyboard/resize/recovery, G3 pointer/wheel and G4
explicit Unicode commits/composition/edit/replacement share the terminal input
owner. Terminal requests 31–33 under syscall 27 handle position conversion,
candidate geometry and surrounding context. Graphics remains
syscall 31. No new value-type layout is required by these additions.

Compiler-owned prompt-symbol snapshots are transient trusted-read metadata,
not live per-key Lisp callbacks or an application editor API. Program layers
never become input owners. Images preserve ordinary color/prompt/event values,
not input queues, native proxy/context state, waits or opaque graphics handles.
Image save/restore remains compiled-only.

See [console.md](console.md), [input.md](input.md), [display.md](display.md) and
[os.md](os.md#the-syscall-abi-version-25) for exact packets and lifecycle rules.
Pixels/sprites/tiles/off-screen resource APIs, G3 pointer/wheel and H2–H6 audio
remain unimplemented in this source; [audio.md](audio.md) is an accepted H1
design, not a runtime API.

## The engine it needs

The runtime uses six features newer than WebAssembly's first version. Each one
has a probe in `src/wasm/probe.js`: a module of a few dozen bytes, built by hand,
that is validated, instantiated and run. A feature counts as present only when
its module gives the right answer, so an engine that parses an instruction but
runs it wrongly is caught too.

| Probe | What the runtime uses it for |
| --- | --- |
| `gc` | structs and arrays: every heap value |
| `i31ref` | fixnums, with no allocation |
| `tail-calls` | `return_call_ref`: a million calls deep, in a fixed stack |
| `exnref` | `try_table`, `catch_all_ref`, `throw_ref`: `guard`, restarts, `dynamic-wind` |
| `shared-types` | a line's module and the runtime agree on a GC type that each declares |
| `shared-table` | one table of `eqref` that the runtime exports and every line grows and reads |
| `jspi` | not needed; recorded because it is one way the break loop could wait for a line |

Results so far (2026-12-10):

| Engine | Needed features | `jspi` | Non-tail recursion depth |
| --- | --- | --- | --- |
| Node 24.15 (V8 13.6) | all | no | about 17,900 |
| Edge 158, headless (WebView2's engine, so Tauri on Windows) | all | yes | about 17,700 |

Browser versions that have shipped the features: WasmGC and tail calls in
Chrome 119/112, Firefox 120/121 and Safari 18.2, and `exnref` in Chrome 137,
Firefox 131 and Safari 18.4. Tauri on macOS (system WebKit) and on Linux
(WebKitGTK) has not been probed yet. To probe one, open `probe.html` in it: the
page is `public/probe.html`, served at the site root. It prints a verdict and a
JSON record to copy into [TODO-TAURI.md](../TODO-TAURI.md).

Before the page boots the compiled runtime, it runs `probe()` (E10,
`refuseMissingFeatures` in `public/app.js`), before it even reloads to be
isolated. If the engine lacks a needed feature, `missingLine`'s sentence, such
as `this engine cannot run the compiled runtime: it lacks exnref (does not
validate)`, takes the console's place, with the browser versions that have the
features and a pointer to `?kernel=cog`, the JavaScript evaluator, which needs
none of them. A person never sees a bare instantiation error.

## Values

Every Lisp value is an `eqref`. That is either an `i31ref` or a reference to one
of the runtime's structs or arrays. `eq?` is `ref.eq`, with one exception, given
below.

| Value | Representation |
| --- | --- |
| Fixnum | `i31ref`: -2^30 to 2^30 - 1 |
| Bignum | struct: sign (1 or -1), and the magnitude as a vector of 15-bit limbs, lowest first, each a fixnum. Arithmetic folds a result that fits back into an `i31ref`, so one integer has one representation. 15 bits keep every step of the arithmetic, which is Lisp, in a fixnum: a limb product plus two limbs is at most 2^30 - 1 |
| Ratio | struct: numerator and denominator, each a fixnum or a bignum, in lowest terms with a positive denominator |
| Float | struct: `f64` |
| `#t`, `#f`, `()`, eof, unspecified, unbound | one struct each, made once and held in an immutable global, so each is one reference |
| Character | struct: code point, made afresh where one is needed. `eq?`, `memq` and `assq` compare two characters by their codes, as they do bignums, so `eq?` on characters holds, as it does for cog-lisp's immediate characters. (The design interned them in a table made at boot; comparing codes needs no table, and the runtime's own code compares codes) |
| Pair | struct: mutable `car` and `cdr`, both `eqref` |
| Symbol | struct: name (a string), and the global cell it names, filled in when one exists. Interned in the runtime's symbol table, except what `gensym` makes |
| String | struct: one mutable field holding an `(array (mut i8))` until a character above 255 is stored, then an `(array (mut i32))`, as Pharo widens a `ByteString` |
| Vector | `(array (mut eqref))` |
| Hash table | struct: its equality, and a vector of the count, the buckets, and the entries in the order their keys were first put. The algorithm is Lisp. Keys hash by what they hold, as there is no identity hash: see "What the first slice compiles" |
| Procedure | struct: code (a typed function reference), arity, name, and where the code is: its module's codes and its index there (see "Images") |
| Closure | a subtype of procedure, adding its environment: `(array (mut eqref))` |
| Box | struct: one mutable `eqref`, for a variable that is both captured and assigned |
| Global cell | struct: value, symbol. The value is the unbound object until defined |
| Multiple values | struct holding a vector, used only when the count is not one |
| Record | struct holding a vector: the record's type, then its fields (see "Records") |
| Condition, restart, parameter, port | a struct type each |

`eq?` on two exact integers compares their values, so the 31-bit fixnum boundary
is never visible where cog-lisp's 61-bit one would not be. `eq?` is therefore
`ref.eq`, plus a slow path that runs only when both sides are bignums; `memq`
and `assq` follow it. Floats are boxed, so `eq?` compares two by value, as the
reference evaluator's `===` does: `0.0` is `eq?` to `-0.0`, and a NaN is not
`eq?` to itself. `eqv?` compares floats as JavaScript's `Object.is` does,
which tells the zeros apart and holds for a NaN. It compares ratios by their
parts.

### One recursive type group

All the runtime's types are declared in one recursive type group, and that group
is the first thing in every module the compiler writes: the runtime's and each
line's alike. WebAssembly makes two identical groups in different modules the
same types (`shared-types` proves it, and proves that a group differing by one
field fails to link). So a line takes a pair from the runtime and reads its
`car` with no type import, which WebAssembly does not have.

The one exception is the error tags' type, `(func (params eqref) (results))`. It
is written again after the group, as type 40, and the tags and a line's `rt.tag0`
to `rt.tag2` imports use that copy. WebKitGTK's JavaScriptCore links a tag import
whose type is a bare function type, but not one whose type is a member of a
recursive group, so a line written against type 16 of the group would not link
there; V8 accepts either. Indices 0 to 39 keep their meaning, and a change of
this layout needs the seeds rebuilt from the reference evaluator
(`npm run compiler -- --from-scratch`).

That makes the group part of the ABI between the runtime and every module and
image built against it. The compiler emits it from one definition, a module
records a hash of it, and adding a type means recompiling everything that
carries the old group. An image whose hash differs is refused (see "Images").

### Records

`define-record-type` is R7RS's, in both evaluators. wdos added it to cog-lisp's
dialect, which has none, so that a library's structured result is a type of its
own rather than a tagged vector each library spells its own way. `net`'s
response is one.

```lisp
(define-record-type <point> (make-point x y) point?
  (x point-x set-point-x!)
  (y point-y))
```

- **A type of its own.** A record is type 39 of the group: a struct holding one
  vector, whose slot 0 is the record's type and the rest its fields in order.
  `vector?` is `#f` of it, and it prints as `#<point>`: the type's name, without
  the angle brackets R7RS's examples put around it. A record type is a record
  too, with `#f` in slot 0, then its name and its fields' names, and prints as
  `#<record-type point>`. The reference evaluator holds both as a `Record`
  (`src/cog/values.js`).
- **Definitions.** The form expands to plain definitions: the type, then a
  constructor, a predicate, and for each field an accessor and the modifier
  when one is named. So a body may hold one as it holds a `define`, which is
  why the compiler's `%body` expands it in place, as the reference evaluator's
  body does any macro. A field the constructor does not name starts as `#f`.
- **Places worked out once.** The expansion has each field's place in it: an
  accessor is `(%record-ref type r 1 'point-y)`. The runtime's `%record`
  procedures check only that the record is of the type, and when it is not they
  say which procedure was given what: `point-x: not a record of type point: 5`.
  The compiler (`%record-definitions`) and the reference evaluator
  (`installDerivedForms`) expand it alike, and refuse the same forms in the
  same words: a field named twice, a constructor naming a field there is not.
- **Identity.** Each definition makes a new type, so defining `<point>` again
  makes records the old predicate refuses. `equal?` compares two records as
  `eqv?` does, without looking inside, so a record holding a port or a cycle
  costs nothing to compare; an `equal?` table keys a record by identity.
- **Images.** A record is numbered like a vector and made before what it holds,
  so one may hold itself. Its type is saved with it, as one object, so the
  restored predicate knows a saved record and a new one alike.
- **Not in it.** No `record?`, and no procedural interface to types: R7RS-small
  has neither. A procedure the form makes has no documentation string, so a
  library that documents its procedures keeps the record's own private and
  documents public ones that call them, as `net` does.

## Procedures and calls

All procedure code has one function type:

```
(func (param $self (ref $procedure))
      (param $argc i32)
      (param $a0 eqref) (param $a1 eqref) (param $a2 eqref) (param $a3 eqref)
      (param $rest (ref null $vector))
      (result eqref))
```

The caller passes the procedure, the argument count, the first four arguments
in parameters, and the rest in a vector, which is null when there are four or
fewer. Unused parameters are null. The callee checks the count against its own
arity, because only the callee knows it. A mismatch raises cog-lisp's error,
such as `car: expected 1 argument, got 2` or `procedure: expected 1 argument,
got 0` for an unnamed one. A procedure with a rest parameter builds its list
from the parameters and the vector.

A call:

1. evaluates the operator;
2. tests that the result is a procedure with `br_on_cast`. If not, it raises
   `object is not applicable: …`;
3. reads the code with `struct.get`;
4. calls it with `call_ref`. In tail position it uses `return_call_ref`
   instead, which is what makes every tail call proper: self, mutual, through
   `apply`, and through a closure alike.

A closure's code casts `$self` to the closure type once, and reads what it
captured out of the environment array by index.

`apply` takes exactly two arguments, a procedure and a list, as cog-lisp's
does. It spreads the list into the four parameters and the vector, and
tail-calls.

A procedure returns one `eqref`. `values` with one argument returns that
argument. With any other count it returns a multiple-values struct, which
`call-with-values`, `let-values` and the REPL unpack. That is cog-lisp's own
arrangement.

### Fast paths

Everything is a full call to begin with. Then the compiler inlines a small set
of primitives: fixnum `+`, `-`, `<` and `=`, `car`, `cdr`, `null?`, `pair?`,
`eq?` and `not`. Each inline path is guarded:

- by the operand types, falling back to the full primitive (a sum that leaves
  the fixnum range goes to the bignum path);
- by a `ref.eq` of the global cell's value against the original primitive.

The second guard exists because a cog-lisp program may redefine `car`, and from
then on the redefinition must be what runs. The guard keeps that true for the
price of one load and one compare.

A call to a procedure defined at top level is not made direct, because a later
line may redefine the name. Direct calls can come later under the same kind of
guard. Speed is not a goal of E5; matching cog-lisp is.

## Globals

A top-level variable is a global cell. The runtime keeps a symbol → cell map,
and a WebAssembly table of `eqref` (exported as `globals`) holds every cell at a
fixed index. When the compiler compiles a line, it asks the runtime for the
index of each global the line names. A name with no cell yet gets a fresh cell
holding the unbound object.

The module records those indexes. At instantiation its start function reads
each cell once (`table.get`, `ref.cast`) into a mutable module global. After
that, reading a variable is a `global.get` and a `struct.get`, plus a check
against the unbound object. That check raises `unbound variable: x` with the
`use-value` and `store-value` restarts, as the reference evaluator's does.
`define` stores into the cell, so every module holding the cell sees the new
value. The table only grows (`shared-table` proves that a line can grow it and
the runtime sees the growth).

## A line's module

At the prompt, each datum becomes one module, and the steps go like this:

1. The compiler (itself a module, once E6 has it compile itself) reads the
   datum, expands it, analyses it, and writes the module's bytes into a vector
   of integers. cog-lisp has no bytevectors, so this is the only container
   both dialects share.
2. The runtime copies the bytes into its staging area in linear memory and
   makes one host call, `link_module(buffer, length)`.
3. The host compiles and instantiates the module synchronously, with the
   runtime's exports and the `globals` table as its imports.
4. The module's start function reads its cells, then hands its top-level
   procedure to the runtime through the imported `adopt`.
5. The host call returns `0`.
6. The runtime calls the adopted procedure inside the REPL's `abort` restart
   and prints the value in the reference evaluator's form.

The syscall ABI stays integers in and integers out. The value comes back through
the runtime's own call, never through the host. A refused or failing module is
a negative status, as `run_module`'s is now.

Line modules are small, well under the main-thread limit browsers put on
synchronous compilation. The runtime and the compiler are large, so the page
compiles them asynchronously at boot.

`compile` and `run` at the prompt use the same path, only with the bytes
written to a file instead of linked.

### As built so far

Separate compilation works, with the reference evaluator running the compiler
in the host until E6 gives the page a compiled one (`compile-runtime` and
`compile-line` in `lib/compiler/compile.lisp`; `startSession` in
`tools/cog-compile.mjs`).

- **The runtime's module** is the runtime alone. Its start puts every cell it
  made into the `globals` table, `%session-cell`'s first. It exports the
  table, its memory, the fixed globals 0 to 12 (`g0` … `g12`: the constants,
  the output position, the fuel, the stack's depth and mark, and the
  spill's flag and the two ends of its chain of frames) and the
  three exception tags (`tag0` … `tag2`).
- **A line's module** imports all of those as `rt.*`, so its index spaces
  start where a whole program's do and the same code serves both. Its own
  globals are mutable and start null. A prologue at the top of its `run`
  fills them in the order the compiler made them:
  - a cell is the runtime's `%session-cell` of its name, given as a string:
    the session's cell of that name, or a new one. The runtime keeps every
    cell by name, its own from the table and the ones lines make. A public
    name the runtime defines is a new cell set from the runtime's own value
    the first time a line names it, so a line that redefines `car` changes
    its own, as a whole program does. `%session-cell`'s own cell is the
    table's first, so a line reaches it without asking for it;
  - a symbol is the runtime's: `string->symbol` interns its name, so a
    quoted symbol on one line is `eq?` to the same symbol read or made on
    another;
  - a constant is built after the symbols it holds.
- Linking by name, not by index, is what lets more than one compiler link
  lines into one session: the host's, and lib/compiler/ itself once it is
  linked in (below). A line's bytes depend on its text alone.
- A line carries its own copies of the support functions, so a line module is
  about 1.7 to 2.3 KB, and compiles in about 4 ms in the reference evaluator.
  The runtime's module is about 300 KB and compiles in about half a second.
- **What a session keeps** between lines, in the compiler: the global macros
  and the libraries. The cells are the runtime's to keep.
- Each line's `run` catches what its forms leave uncaught, prints
  `error: …`, and answers 1, and the next line goes on. This is the shape a
  session in `startSession` uses; the REPL compiles its lines another way,
  below.

`tests/compiler/sessions/` holds sessions, one prompt line per source line,
each run linked line by line and compared with the reference evaluator
evaluating the same lines. cog-lisp writes the same runtime and line modules,
byte for byte.

### eval, and the compiler in the session

lib/compiler/ itself joins a session as a line of the runtime's own code
(`compile-runtime-line`): its names are the runtime's private ones, as
runtime.lisp's are, so what it uses no line can change, as Common Lisp keeps
its compiler in a package of its own. When it runs, it hands the runtime its
procedure through `%install-eval!`. From then on:

- `eval` compiles its datum with that compiler, as a line of the session, and
  links it: the bytes go to the host in syscall 17, the machine's
  `run_module`, which instantiates them against the runtime's exports and
  runs them. The value comes back through `%line-value`.
- The REPL compiles each typed datum the same way, through `eval`, rather
  than handing its text to the host.
- The compiler may be in the middle of compiling something else when `eval`
  is called: for `compile-files`, or for an outer `eval`, as when a
  `define-macro`'s expander is evaluated. So `eval` keeps the compiler's
  state aside and puts it back after, as Common Lisp's `compile-file` binds
  its special variables, and compiles with the live session's macros and
  libraries.
- The `syntax-rules` expander, `lib/compiler/syntax-rules.lisp`, which the
  compiler shares with the reference evaluator, is read when `compile.lisp`
  is expanded, by a `define-macro`, so its definitions are compiled into the
  compiler with the rest. The compiled compiler reads no file when it starts.

The compiler in the session compiles `runtime.lisp` to the bytes the
reference evaluator does. A pace types every session in
`tests/compiler/sessions/` and `tests/compiler/eval/` at such a session's
REPL, and checks those bytes.

### compile-file, and load of compiled code

As the standard's. `(compile-file "x.lisp")` reads the file and compiles its
forms with the compiler in the session, through a second procedure it hands
the runtime, `%install-compile-file!`. It writes the module's bytes to
`x.wasm` and answers that path in full.

- The forms are compiled as one line of the session, as `eval`'s are. So the
  module links against the runtime's exports by name and loads into any
  session of the same runtime, not only the one that compiled it.
- A macro the file defines is the session's from the compile on, as
  `eval`'s are.
- A `load` in the file stays a call. It reads its file when the module runs,
  as the standard's `compile-file` leaves it.
- `compile-file-pathname` answers the path it would write. The one option is
  `:output-file` and a path.

`load` tells the two kinds of file apart by what they hold, as the standard's
does. A file that starts with WebAssembly's magic, `\0asm`, is linked and run
through syscall 17. It needs no compiler, and its relative paths are relative
to its folder, as a source file's are. The value its last form leaves is not
`load`'s, which answers the path.

### The compiler compiles itself

In such a session the compiler also compiles `compile.lisp`, and so itself,
to the bytes the reference evaluator does. That is the fixpoint, and it is
reached at once: the reference evaluator's modules (stage 1) write
themselves again in a session (stage 2), and those do too (stage 3).

The result is committed as the seed, as the kernel is:

- `assets/wasm/wdos-runtime.wasm`, the runtime lines link against;
- `assets/wasm/wdos-compiler.wasm`, lib/compiler/ compiled as a line of the
  runtime's own code.

`npm run compiler` (`tools/build-compiler.mjs`) rebuilds both from the
committed seed. It writes them only when the rebuilt pair writes itself again
unchanged. `--from-scratch` starts from the reference evaluator instead, and
`--check` fails when the seed is not what lib/compiler/ builds. Two paces in
`tools/paces-wasm.mjs` hold this in CI: the reference evaluator writes the
seed, and the seed writes itself. So a change to lib/compiler/ fails the
paces until `npm run compiler` is run. cog-lisp, running the same source,
writes the same bytes.

When E6 began, the compiled reader read no floats, so `wasm.lisp` makes
negative zero with `(- (inexact 0))`, not the literal `-0.0`. It reads floats
now, but a runtime that uses a float literal must be rebuilt with
`npm run compiler -- --from-scratch`, because a seed older than floats cannot
read it.

### The compiled REPL

The REPL is Lisp, in the runtime (`%repl-line` and what follows it in
`lib/compiler/runtime.lisp`), and a kernel image drives it, its machine in a
worker ("The machine in a worker", below). At boot the kernel starts the
runtime, then links the compiler into its session (the seed, `assets/wasm/`),
so the runtime compiles its own lines and the host only links them. The line's
value comes back through a cell, not an `adopt` call as the plan above has it.

1. The runtime exports `repl(address, length)`. The kernel copies a typed
   line into the runtime's memory at 8192 and calls it. A length of -1 starts
   the REPL instead, after the kernel has printed the app's header.
2. `%repl-line` adds the line to a buffer and reads it with `read`. A datum
   left open answers 1, and the kernel hands it the next line without a
   prompt. A read error prints `error: …` and drops the buffer.
3. Each complete datum goes to `eval`. The compiler in the session compiles
   it as a line, and the bytes go to the host in syscall 17, `run_module`,
   which instantiates the module against the runtime's exports and calls its
   `run`. That leaves the value in the `%line-value` cell. A line compiled
   for the REPL catches nothing itself: its errors reach the REPL's handler.
   Without a compiler in the session, `eval` is an error that says so.
4. `%repl-eval` runs the line inside a `restart-case` with an `abort`
   restart, under `with-exception-handler`. The handler prints `error: …`
   and `restarts: …` (the active restarts, innermost first), then invokes
   that `abort`, as E3's prompt does. A Wasm exception passes through the
   host's frames to it.
5. The value, unless it is unspecified, is written, and `repl` prints `> `
   and answers 0. `exit` throws the exit tag, which `repl` catches and
   answers 256 plus the status, and the kernel halts the machine with it.

The kernel's syscall 1 prints through the terminal. Syscalls 8, 10 and 9 are
the machine's `open`, `read` and `close`, with addresses in the runtime's
memory: the kernel copies the path and the bytes through the arena E3's prompt
reads files in, and makes the machine's own call. So `load` at the compiled
prompt reads the machine's file and links each of its forms as a line. The E3
transcripts in `tests/cog/transcripts/` are typed into it by a pace, with the
committed seed as the page boots it, and print what cog-lisp printed, every
row.

The page boots it by default (`?kernel=compiled` names it too). It fetches
the runtime and the compiler, which the offline shell precaches, and boots in
under a second.
Before the first prompt the runtime loads the machine's `/etc/init.lisp`, as
E3's prompt does. The kernel hands it the path in the start call: a `repl`
length of -1 - n, with the path's n bytes at 8192. It loads as a typed line
would run, so what it prints and raises is reported the same way. The boot
script loads `/bin`, and those programs then run compiled. A pace boots both
prompts on a seeded machine and types a session that uses every one of them,
and they print the same. The transcripts are typed on a bare session, with no
boot file, as cog-lisp's REPL has none.

### The machine in a worker

On the page's thread nothing can wait. A file in the browser's store answers
its first call with `-1`, pending, and a prompt there could only report
`no answer yet`. So the runtime runs in a worker, which can wait, and nowhere
else.

- The worker half is `src/wasm/repl-worker.js`. It holds the runtime and the
  compiler and runs the REPL as a loop: read a line, run it, read the next.
- The page half is `src/wasm/repl-worker-kernel.js`. It keeps the console and
  the machine's files, the calls only the page can make.
- **Output** is posted to the page without waiting.
- **Every other call** (`read_line`, the eight file calls) is posted, and the
  worker sleeps in `Atomics.wait` on a shared `Int32Array`.
  - The page makes the machine's call, staging paths and bytes through the
    arena E3's prompt reads files in.
  - On `-1` it makes the same call again each tick, which joins the request
    in flight, until the answer comes.
  - Then it writes the answer, and any bytes it delivers, into shared memory
    and wakes the worker.
  - A line never has to be run again, so what it printed before the read is
    printed once.
- `math` and `run_module` never leave the worker.
- `exit` halts the machine and stops the worker.
- A loop that never ends leaves the page's thread free.

Isolation comes from the COOP and COEP headers. `public/sw.js` adds them to
everything it serves, since GitHub Pages cannot send them, so a page is
isolated from its second load on. The desktop app sends them itself, through
`tauri.conf.json`'s `app.security.headers`; in development `tools/dev-server.mjs`
serves `dist/` with the same headers, since the Tauri CLI's own dev server sends
none and its page could not start the REPL.

`canRunInWorker` is strict for every page that is not the desktop window: it
asks for cross-origin isolation *and* a `SharedArrayBuffer`. WebKitGTK on Linux
is why both are asked for. It honours the headers over http, as the development
server serves them, but ignores them on the app's `tauri://localhost`, where
`crossOriginIsolated` stays false; and it hands out no `SharedArrayBuffer` even
on an isolated page until the web process sets JavaScriptCore's
`useSharedArrayBuffer`, which `src/main.rs` of the desktop app asks for before
the window opens. So the window is the one shell that is relaxed: its page is
not isolated and has the buffer, a worker takes it and blocks on it as one does
in a browser, and there the engine's own answer decides — the buffer either
constructs or it does not.

A first visit is not isolated, so `app.js` (`isolate`) waits for the service
worker to take control and reloads the page, once per tab. A `sessionStorage`
flag keeps a browser that will not isolate the page from reloading it again
and again. In headless Edge a first visit reloads and boots isolated in about
a second. Where the page cannot be isolated (`file://`, plain http, no
service worker) `app.js` says so in place of the console: there is one way
the REPL runs, not a second one on the page's thread.

Paces in `tools/paces-cog-kernel.mjs` run the worker
under Node's `worker_threads` (`tools/repl-worker-node.mjs`), on a store that
answers every call late, and the transcripts are typed into it there too.

## Conditions

The protocol is cog-lisp's, and the reference evaluator implements it in
`src/cog/interpreter.js`. The compiled form keeps its shape.

- **Handlers do not unwind.** The handler stack is a Lisp list in a global.
  `raise` and `raise-continuable` call the innermost handler in the frame that
  raised, with that handler removed from the stack while it runs, as R7RS
  says. A handler that returns from `raise` is an error. A handler that
  returns from `raise-continuable` gives `raise-continuable` its value.
- **Unwinding is one exception tag**, tag 1, whose payload is a pair: a target
  and a value. The `%catch-unwind` intrinsic catches it, compares the target
  with its own by `ref.eq`, and rethrows one that is not its own.
  - `guard` expands to a call of the runtime's `%guard` with two procedures:
    the body, and a chooser made from the clauses. Its handler runs the
    chooser where the condition was raised. When no clause matches, the
    chooser answers `#f`; the handler declines, and the search goes on
    outward, as R7RS's re-raise would. When a clause matches, the chooser
    answers a thunk for that clause, and the handler throws the thunk to the
    guard, which calls it once unwound.
  - `restart-case` makes one target for all its restarts. `invoke-restart`
    throws the restart and its arguments to that target. The restart's
    procedure is applied there.
  - An unbound global's bound check calls the runtime's `%unbound-variable`,
    which raises the error inside a `restart-case` of `use-value` and
    `store-value`. The bound check takes the value a restart answers.
- **`dynamic-wind`** runs its before thunk, then the body under `%protect`: a
  `try_table` with `catch_all_ref`. On a normal return it runs the after thunk
  and returns the value. On any exception it runs the after thunk and rethrows
  with `throw_ref`. Every change to the handlers, the restarts or the current
  output port is undone the same way, and so are `parameterize`'s
  parameters.
- **Two more tags.** Tag 0 carries a raise that no handler took to the top
  level. Tag 2 carries `exit`'s status, so after thunks run on the way out.
  The module's `run` catches both and answers 1 after printing `error: …`, or
  the status.
- **The top level** of the REPL (E7) enters the break loop, as Common Lisp's
  debugger does, and as cog-lisp's REPL does at a console. It is a REPL
  nested where the error was raised (`%break` in `runtime.lisp`), with the
  stack still live.
  - It prints the error, then the restarts on offer, numbered:
    `restarts: [0] use-value [1] store-value [2] abort`.
  - It reads lines at a prompt that shows its level, `1> `, through
    `read_line` (6), which in the worker blocks until the console hands a
    line over.
  - A number or a restart's name chooses that restart. `use-value` and
    `store-value` ask for the value at a `value: ` prompt, as Common Lisp's
    interactive restarts do. Anything else is a form, run as at the top,
    and the computation's dynamic state is still in force.
  - Each form, at the top or at a break, runs inside an `abort` restart back
    to its level's reader. The standard says `abort` invokes the most
    recently established restart named abort, and that the ABORT restart
    returns to the innermost command level. So `(abort)` in a form typed at
    a break ends that form, and the break stays.
  - An error in a form opens the next level. Its list holds the abort back
    to each level above it, innermost first, so `abort`, or its number,
    climbs one level, as SBCL lists "return to level 1" before "return to
    the top". cog-lisp's `(abort)` goes straight to the top; where the two
    differ, the standard decides.
  - The break puts back what it changed (the output port, the level, the
    datum left open) however it is left. A restart that returns, such as
    `continue` or `use-value`, goes on with the computation.
  - Where the console gives no lines there is no break: `read_line` with a
    capacity of 0 answers -1, the restarts are listed unnumbered, and the
    REPL goes back to its prompt. Input that is piped behaves this way in
    cog-lisp, so the transcripts, typed into a worker that is not
    interactive, still print what cog-lisp prints. So do the Node hosts in
    `tools/cog-compile.mjs`.

Three kinds of failure are not Lisp conditions, and no Lisp handler sees them:

- **Interrupt.** As in Common Lisp, there is no step budget: a loop runs until
  a person interrupts it. A browser cannot preempt a loop, so the machine runs
  in a worker ("The machine in a worker", above).
  - Every procedure's entry counts down a fuel global, `g7`, which the
    runtime exports and every line imports. A Lisp loop is a tail call, so
    this covers every loop; the compiler's own Wasm loops are all bounded.
  - When the fuel is spent, every 100,000 entries, the support function
    `%f-poll` fills it again and asks the host, in syscall 24 (`interrupted`,
    ABI 17), whether an interrupt was requested (Host+C on the page). A host with no console answers 0.
  - Host+C on the page calls the machine's `interrupt`. While a line runs,
    the worker kernel sets a flag in shared memory (`control[2]`), which the
    worker reads and clears when asked. At the prompt Host+C does nothing.
  - When it was pressed, the runtime's `%interrupt` runs where the
    computation stands. It enters the break loop with a `continue` restart,
    which returns there so the computation goes on, as SBCL's interactive
    interrupt does. The report reads as cog-lisp's: `error: interrupted`.
    At a break's prompt there is nothing running, and Host+C does nothing.
  - No handler sees it: `guard` and `with-exception-handler` do not.
    `abort` unwinds as it does from any break, so after thunks run and
    parameters are put back.
- **Traps.** WebAssembly cannot catch a trap, so a stack overflow, or a bug the
  compiler let through, ends the call into the runtime with a JavaScript
  error. The worker catches it and stages its words: `stack overflow` for the
  engine's own, else the engine's message (`unreachable`, `illegal cast`, …).
  It then calls the runtime's `reset` export, `%repl-reset`, beside `repl`.
  - It prints `error: ` and the words after what the line printed before the
    trap, then the prompt.
  - It clears the handlers, the restarts and the datum left open, puts back
    each parameter a `parameterize` in force had changed, and sends output
    to the console again. The session's definitions stay.
  - After thunks between the trap and the prompt do not run. That is the one
    place the compiled runtime is weaker than the evaluator.

## Stack depth

Proper tail calls make loops free, but non-tail recursion uses the engine's
stack, which a page cannot enlarge. cog-lisp, whose contexts live on Pharo's
heap, recurses a million deep, and since E11 so does the compiled REPL: past
a depth mark of 16,000, set by default, its frames spill to the heap (the
next section). The transcript session `deep` (`tests/cog/transcripts/`)
recurses a million deep in each shape below, writes a list nested a million
deep, compares two with `equal?` and raises from the bottom of one, and the
compiled REPL prints what cog-lisp printed. E3's prompt, the reference
evaluator on the engine's stack, leaves that session out, and there a
program that goes too deep still gets `error: stack overflow` and keeps its
session.

The page runs the REPL in a module worker, and a browser gives a worker a
smaller stack than its page. Measured on 2026-12-11 with
`node tools/stack-depth.mjs --browser`, which runs the compiled REPL's own
worker, in Node and in headless Edge. With the mark lifted, it counts how
deep each procedure got before the engine's stack overflowed:

| Recursion | Edge 158, the page's worker | Node 24, a worker |
| --- | --- | --- |
| `(+ 1 (down (+ n 1)))` | 1,566 | 12,445 |
| `(cons n (down (+ n 1)))` | 1,567 | 12,445 |
| three locals live across the call | 1,160 | 9,218 |
| a nested list `write` prints, of 1,000, 2,000, 5,000, 10,000, 20,000, 50,000 | 1,000 | 10,000 |
| a minimal Wasm function (`stackDepth()` in the probe) | 9,054 | 597,437 |
| the same, on the main thread | 17,919 | 17,855 |

So in the page a non-tail recursion over a list of about 1,500 elements
fills the engine's stack, and fewer when the procedure keeps more live.
(Before the depth was counted, in the next section, it was about 1,800:
1,844, 1,845 and 1,334 in Edge's worker, 14,643, 14,643 and 10,592 in
Node's. Before a frame could spill it was 1,694, 1,695 and 1,229, and
13,455, 13,455 and 9,761; before it could resume, 1,489, 1,489 and 947,
and 11,850, 11,850 and 7,541.) With the default mark, which the tool puts
back next, the frames go to the heap first, and each of the three
recursions and `write` go a million deep, in both workers: five seconds
for all four in Node's, eleven in Edge's. A pace in
`tools/paces-cog-kernel.mjs` holds Node's worker to both. (`write` went
20,000 deep before its cycle check walked the whole list, below; with the
mark, that check costs nothing in depth.) Edge's worker has
about half its main thread's stack, and a compiled frame is about five times
a minimal one. (Node's minimal figure in a worker is so large that the probe
must be optimised there; the compiled figures are the ones to read.) The
built-ins go along a list's cdr in loops, so `map`, `append`, `length`,
`equal?` and the printer take a list of any length; only nesting along the
car recurses. A pace (`tools/paces-cog-kernel.mjs`) holds Node's worker to
about four fifths of these figures, so compiled frames cannot grow unnoticed.
Making frames smaller is the compiler's speed work (known calls, inlined
fixnum arithmetic), deferred from Track E. Lifting the limit is E11's work,
settled on 2026-12-11: past a depth mark the frames spill to the heap and the
computation resumes from them on an empty stack, as Pharo's contexts do (the
next section).

## Frames on the heap

TODO.md's E11, finished on 2026-12-11. Calls run on the Wasm stack; past
a depth mark the stack unwinds into frames on the heap, and the computation
resumes from those frames on an empty stack. This is the protocol, as
`tools/heap-frames/prototype.lisp` writes it by hand, and each part as the
compiler emits it.

- **A procedure's modes.** The calling convention's argument count doubles
  as a mode. A count of 0 or more is a call. -1 resumes a frame with the
  value its call site answers, -2 with an exception thrown at that site, and
  -3 makes the site's call again. A resume passes the frame where the first
  argument goes and the value or the boxed `exnref` in the second.
- **The depth.** A global counts the calls since the nearest trampoline. A
  non-tail call site adds to it before calling and takes off after; at the
  mark it unwinds instead of calling. A procedure remembers the depth it
  began at and a catch puts it back, since an exception skips the sites that
  would have taken theirs off. A resumed procedure began at 0.

  As built: the depth and the mark are the fixed globals 8 and 9 (`g8`,
  `g9`), which the runtime exports and every line imports, the compiler's
  included. A non-tail call adds its caller's weight: 8 and the number of
  its function's locals, filled in once the function is written, since a
  frame's size grows with its locals. Past the mark it spills, below.
  `%catch-unwind`, `%protect` and the catches of a
  module's run put the depth back; `repl` and `reset`, the outermost
  entries, start it at 0, which also clears what a trap left. A module
  starts with the mark at 16,000 (`%default-mark` in
  `lib/compiler/compile.lisp`). The depth counted at the engine's own
  overflow is about 44,000 in Edge's worker, the shallowest stack the
  runtime runs on (it runs only in workers), and between 60,000 and
  100,000 on Node's main thread, where the tools run it: so the mark
  leaves the stack more than half empty. `(%runtime.%stack-mark n)` sets a
  mark and answers the old one, and `(%runtime.%stack-depth)` answers the
  depth, for the paces; a mark of 1,073,741,823, the largest fixnum, is
  never reached, and lets the engine's stack overflow.

  At the engine's own overflow the depth counted was 42,695, 42,720 and
  45,830 in Edge's worker for the three recursions of "Stack depth", and
  336,720, 336,720 and 361,514 in Node's: weighing a frame by its locals
  tracks its size to within 7 percent. The spill's mark is 16,000, under two
  fifths of what Edge's worker holds. Counting costs 4 to 12 percent of a
  compiled program's time (`(fib 25)`, building and summing lists, `sort`),
  about a tenth of the depth today's frames reach, and 12 percent of the
  runtime's bytes and 19 of the compiler's. (Measured when the count came
  after the arguments, as first built; the figures above are since it
  moved before them, with the operands in locals.)
- **Unwinding.** The site at the mark sets the global `unwinding` flag, saves
  its frame and returns. Every non-tail call site tests the flag when its
  call returns, and saves its frame and returns too. A frame is the
  procedure, the site's number, the function's locals and its caller's
  frame, which is filled as the next frame out is saved. Nothing is thrown,
  so a `try_table` the stack returns through, an `unwind-protect`'s
  included, sees nothing.

  As built: the flag is the fixed global 10, and the chain's innermost
  and outermost frames are 11 and 12, both null when nothing is spilled.
  A frame is type 35, `(struct (ref 2) i32 (ref 0) (mut eqref))`: the
  procedure, the site's number, an array of the locals, and the caller.
  The locals saved are the arguments' locals that fixed parameters use
  (up to four) and every `eqref` local after the rest vector; an `exnref`
  local goes in a box, type 36. The `i32` temporaries need no saving, nor
  does a scratch local, typed `(ref null eq)`: the bound check's, and a
  call's procedure when it is a variable's value, read again on a resume.
  The save sets the unwinding flag. A procedure with sites numbers them
  in post order, so each subtree's are a run, and has one more local, the
  site it is leaving by. Its body sits in a block whose end saves the
  frame, appends it at the chain's outer end with the support function
  `%f-append`, and returns null; a site leaves by setting that local and
  branching out of the block, from however deep it is.

  The flag's test and the block cost about 10 percent of `(fib 25)`'s
  time, 5 to 9 percent of building lists and nothing measurable of
  `sort`'s; 14 percent of the runtime's bytes (654,817 to 744,764) and 21
  of the compiler's (539,375 to 650,578); and about an eighth of the
  native depth, a fifth with three locals live ("Stack depth"). The
  depth counted at the engine's overflow is now 39,070, 39,070 and 36,354
  in Edge's worker, so the mark of 16,000 keeps its margin. (Measured as
  the spill was first built, when a spill ended in `stack overflow`.)
- **Nothing only on the operand stack.** A value computed before a call
  site and used after it is in a local, which the frame saves. A constant or
  a local's own value is pushed again by the rewind, and needs none.

  As built: a call's operands before the last one that makes a call (a
  call, a non-tail `apply`, or the try of `%catch-unwind` or `%protect`)
  are computed into locals first, unless they are constants or variables
  nothing assigns; the procedure is in a local already. An intrinsic whose
  argument makes a call has each such argument in a local first, as some
  generators compute their arguments out of order or use one twice. What an
  assignment pushes before its value, a cell or a box, never changes.

  A call counts its frame, and meets the mark, before its own arguments are
  computed. So a call is a site with its arguments inside it: when it is
  made again on a resume, nothing of it has run, and its arguments need no
  locals. In `(cons (car x) (f x))` only `(car x)` goes in a local.
- **Rewinding.** A resumed procedure restores its locals and sets the site
  it is going back to. Until it gets there, each test is skipped and the
  branch holding the site is taken, and each computation whose value the
  frame holds is skipped. At the site the resume's value stands in for the
  call, or the exception is thrown there, inside the same `try_table`s as
  when it was saved, or the call is made again, and rewinding ends.

  As built: a procedure with sites tests for a resume in its arity
  check's failing branch, as a negative count fails it. A resume keeps
  the value in a scratch local, puts the site in the site local, which
  is 0 when not rewinding, puts the saved locals back, and skips binding
  the parameters. Then the body runs as it does, but for these:

  - Work before a later site is skipped while the target is past it: a
    `begin`'s forms, a `let`'s inits, operands kept in locals, and a
    callee that is not a variable. A variable's value, a constant, and a
    stable `let` init are computed again, as they need no local.
  - An `if` whose arms hold sites does not test again: the target's
    number says which arm, as sites are numbered in post order.
  - Each site is a block. The site that is the target stops the rewind
    and calls the support function `%f-rewound`, which answers the value
    (-1), throws the exception (-2), or answers null (-3), when the site
    goes on to make its call.
  - `%catch-unwind` and `%protect` go straight to their handler's or
    `after`'s call when the target is there, with the unwinding, value or
    exception their frame holds.
  - A resumed procedure never spills, rewinding or not: its callees
    spill instead. So each resume gets further, at any mark, even 1.
- **The trampoline.** Whatever calls Lisp from outside it tests the flag when
  the call returns. When it is set, it takes the chain and runs it: the
  innermost frame makes its call again, each value goes to the next frame
  out, and an exception out of a frame goes to the next frame as its
  exception, so handlers and `unwind-protect` among the saved frames see it
  as they would have on the stack. A frame that unwinds again puts its new
  chain in front of the rest. The last frame's value is the call's.

  As built: the support function `%f-resume`, which a module's run calls
  after a site whose call returns unwinding, and `%call-runtime` after
  its call (the support functions' way into Lisp, `repl` and `reset`
  among them). It takes the chain into its locals and clears the
  globals, so a trampoline inside a resumed frame starts its own. Each
  frame is called with the frame and the value, from a depth of 0, in a
  `try_table` whose `catch_all_ref` boxes an exception for the next frame.
  Once the chain is run, the depth is the one its caller kept: a run's
  site keeps it in a local of its own, and `%call-runtime` in one its
  function gives it.

  A pace in `tools/paces-wasm.mjs` sets the mark to 30, which nearly every
  call passes, with the compiler in the session compiling each line. A
  recursion 3,000 deep answers. Across thousands of resumed frames, these
  give their usual answers: `guard` around `dynamic-wind`, a raise caught
  2,000 frames down, 2,000 nested `dynamic-wind`s, `restart-case`,
  `raise-continuable`'s handler, and `parameterize`. An error no handler
  takes still ends the line. The same lines gave the same answers at
  marks 1, 200 and 5,000. With the mark at 5,000, a recursion 100,000
  deep returns on Node's main thread, where the stack holds about 1,000
  compiled frames.

  Against the spill as built, the rewind's code costs about 20 percent of
  a compiled program's time: the least of five runs was 70 ms against 57
  for `(fib 25)`, 389 against 332 for building lists, 69 against 59 for
  `sort`. Leaving the guards out saved a tenth of `fib`'s time and
  nothing of the others'; moving each site's test into the branch past
  the mark saved nothing measurable. Fewer call sites, the compiler's
  deferred speed work, is what would win it back. The runtime is 889,355
  bytes (179,000 compressed), and the compiler 812,016 (159,000), against
  744,764 (149,000) and 650,578 (126,000) for the spill, and 584,351
  (116,000) and 439,033 (83,000) before E11. The native depth grew
  ("Stack depth"), as fewer locals are saved; the depth counted at the
  engine's overflow is 44,229, 44,257 and 46,793 in Edge's worker.
- **What else meets a spill.** Most of the machine needs nothing of its
  own, as these are Lisp frames like any other, or boundaries with their own
  trampolines. With the mark at 30, `tools/paces-cog-kernel.mjs` checks each
  in a worker:

  - Host+C. The fuel poll is at a procedure's entry, before a resume's
    test, and `%f-poll` enters Lisp through `%call-runtime`. So an
    interrupt breaks into a recursion that keeps spilling, the break's
    lines can recurse deep themselves, and `continue` and `abort` leave
    as they do on the stack.
  - Restarts and conditions. `%handlers` and `%restarts` are globals,
    which a spill leaves alone, and a handler runs where the raise is,
    deep or not. `use-value` and `store-value` offered 2,000 frames down
    answer there, and a handler that recurses 3,000 deep, called by a
    raise 2,000 down, answers too.
  - `eval`, `load` and `save` called 2,000 frames down. A module's run is a
    boundary, and so is the compiler's own work. An image saved deep is
    like any other: the frames are in a trampoline's locals, not in it,
    and restoring it brings the session back.

  Two limits stay. A recursion that never ends would fill the heap, so a
  trampoline counts what its chain holds, in the depth's units: 8 and the
  locals each frame saves. Past 24,000,000 (`%held-limit`), about 2.7
  million frames of a procedure that saves one local, the runtime's
  `%too-deep` raises `stack overflow` as the innermost frame's
  exception. So `guard` takes it and `dynamic-wind`'s after thunks run.
  On Node's main thread, 5 million such frames fit in a 512 MB heap and
  10 million do not, and a million spill and resume in about half a
  second. A recursion the counter misjudges still meets the engine's
  own overflow, which `reset` reports as before. A recursion through
  `eval` is one: each module's run counts afresh. `repl` and `reset`
  also clear the unwinding flag and the chain, in case a trap leaves
  them set.

  One cost was the printer's own, which the engine's stack had hidden.
  `write` looks for cycles before it prints. Its first walk gave up 400
  deep and handed the value to the second, which kept the path as a list
  and searched it at every node: quadratic in the nesting, six seconds for
  a list nested 64,000 deep and far too long for a million. The first walk
  now runs Brent's algorithm along the walk's path, through cars and cdrs
  alike, to any depth, so a value with no cycle is cleared in one walk: a
  list nested a million deep writes in about a second. Only a value with a
  cycle takes the second walk.
- **What E11 cost the build.** The compiler's rebuild of itself
  (`node tools/build-compiler.mjs --check`, which compiles the runtime and
  the compiler twice and compares them) took 6.0 seconds before E11 and
  10.5 after: 6.6 once the depth was counted, 6.8 with operands kept in
  locals, 8.0 with the spill and 10.6 with the resume (the least of three
  interleaved runs at each commit, on 2026-12-11). The default mark costs
  it nothing. The runtime grew from 584,351 bytes (116,009 compressed) to
  889,852 (178,720), and the compiler from 439,033 (83,809) to 816,091
  (161,517). As with a compiled program's time, fewer call sites (known
  calls, inlined fixnum arithmetic) are what would win it back.

Measured on 2026-12-11 with `node tools/heap-frames.mjs --browser`, which
writes the prototype through `wasm.lisp` and runs it in a Node worker and in
the page's module worker in Edge. The prototype's recursion is
`(if (= n limit) 0 (- n (down (+ n 1))))`, beside the same procedure as the
compiler emits it today. A handler and an `unwind-protect` around it give
the same answers with the mark at 1, 2, 7, 100, 1,000 and never: 210 checks
for each method in each worker.

| | Edge 158, the page's worker | Node 24, a worker |
| --- | --- | --- |
| today's code, deepest | 4,872 | 38,911 |
| resumable, the mark at 1,000 | 10,000,000 (the most tried) | 10,000,000 |
| ns a call, 1,000 deep, today's code | 4.1–4.6 | 3.9–4.5 |
| ns a call, 1,000 deep, resumable, never spilling | 4.6–5.2 | 4.4–6.6 |
| ns a frame, spilling, by the flag | 70–81 | 76–80 |
| ns a frame, spilling, by exception | 663–803 | 1,177–1,195 |

So a call that never spills costs 10 to 35 percent more, in a procedure that
does almost nothing else; a compiled procedure does more (the fuel poll,
type checks), and pays a smaller share. A spilled frame costs about 75 ns,
whatever the mark, so a recursion a million deep spends a twentieth of a
second spilling. Unwinding by exception, each frame catching and rethrowing,
was the other way measured: ten times slower to spill, and an
`unwind-protect`'s `catch_all_ref` would take a spill unless a catch before
it passed the spill on. The flag needs neither.

## Staging bytes for the host

The host's file and console calls take addresses in linear memory, as they do
for every kernel. The compiled runtime keeps its heap in GC objects, so it has
a linear memory only for staging:

- **Out:** a path is copied into it as NUL-terminated UTF-8, a file's text
  for `write_file` as UTF-8, and text for `write_cells` as cells. A character
  above 255 becomes `?`, as the console folds it.
- **In:** the bytes `read_line`, `read` and `scan` deliver are copied out into
  new strings.

As built, in the first page: output is buffered at 0 to 4095, the `math`
call's two operands and answer are at 4096 to 4119, a typed line or a line's
source is staged at 8192, a path at 12288, and `read` delivers up to
16384 bytes at 16384. A file is read whole, its chunks one after another from
16384, and then decoded as UTF-8, Common Lisp's usual external format. A byte
that starts no well-formed character is a character of its own, so a Latin-1
file the machine wrote reads back. A file is written whole from 16384 too, and
a directory's entry is scanned there. A module `eval` links is staged at
65536.

WebAssembly has no bulk copy between a GC array and linear memory, so the copy
is a loop of `array.get` and `i32.store8`. The memory starts at one page and
grows only when one call needs more. Nothing in it outlives the call that
staged it, so it is never part of an image.

## Images

The heap is the engine's, not linear memory, so an image (E8) is a
serialization, not a copy. `(save path)` writes the session to a file and
says how many bytes, `saved /home/s.wdimg: 31396 bytes`. `(restore path)` puts
the session back from one, in place of the session it is typed into:
`session started over`, then `restored /home/s.wdimg: 31396 bytes`. Both are
the runtime's procedures and need the compiler in the session, as the
prompt's is. An image is, in order:

- `WDL1`, then a version, the type group's hash and the stamps of the
  runtime and the compiler it was saved with. An image whose hash or stamps
  differ is refused, so is one of another layout, such as the retired Rust
  prompt's `WDI1`;
- the bytes of every module `eval` and `load` linked into the session, in the
  order they were linked;
- every public cell that holds a value, by name, and its value;
- the compiler's macros and libraries, the current directory and the count
  `gensym` is at.

Numbers are written seven bits a byte, lowest first, and signed ones zigzag.

### A procedure

A procedure is written as its module, its index in that module's codes, its
arity and name, and, for a closure, what it captured. It can be, because each
module keeps its codes:
global 14, an array of every procedure's function in the order the compiler
made them, and global 15, its stamp, a hash of those procedures' arities and
names. A procedure holds its module's codes and its index there, beside the
function itself. A module's run says it is linked as it starts, after its
prologue, with its codes and stamp (`%module-linked`), and the runtime keeps
that list, newest first, with each module's bytes as `eval` and `load` linked
them. The runtime is first; it says so as its last form. The compiler, which
the host links at boot, is second. Neither has bytes kept: every session has
both, and an image names them as modules 0 and 1, by their stamps. A
procedure of a module whose bytes were not kept cannot be saved.

A module hands over its docs with its codes and stamp: its documented
procedures, each as its index in the codes and the string that came before
the rest of its lambda's body. `procedure-documentation` finds a procedure's
module by its codes, and its documentation there by its index, so a procedure
holds no documentation of its own and an image writes none: a restore links
the modules again, and they hand their docs over again. A line makes its docs
in its run, where it knows them all; the runtime and a whole program keep
theirs in a global filled in last, as their codes are. `getter-with-setter`'s
copy, a procedure made after its module, is given its getter's documentation
in a list the runtime keeps beside them.

### The graph

Values are written as a graph, so shared structure and cycles come back as
they were. Every object that may be shared (a pair, string, vector, gensym,
procedure, box, hash table, multiple values, record, condition or port) is numbered
the first time it is written, and written again as that number. WebAssembly
gives no address to number by, so the host does it: the `identity` import
(`src/wasm/identity.js`) keeps a `Map` from each object to the order it was
first seen in, as an address-based `eq` table would, and forgets it when the
image is done. Every module imports it, beside `syscall`, so every module's
function indices start at the same place.

- A run of pairs, each the last one's cdr, is written as one list: the reader
  makes them all, then their cars, so a list a million long is no deeper
  than one.
- A vector, a box, a hash table, multiple values, a record and a closure's
  environment are made before what they hold, so what they hold may hold them.
- A condition and a port are made after what they hold. One that holds itself
  cannot be saved, and `save` says so.
- Fixnums, characters, floats (their eight bytes), bignums and ratios (their
  digits) and interned symbols are written by value. A restart, and a
  module's codes, cannot be saved.
- What the runtime and the compiler made before any line ran is written by
  name, not by value: the runtime notes it at boot, as each private cell's
  value then. Every session has its own, and a value restored must be the
  session's, so a saved `eq?` is still `eq?` to the session's, which
  `make-hash-table` asks for, and a saved console port is the console.
- A parameter is a closure the runtime's `make-parameter` made, so an image
  carries whether one was, and a restore makes it a parameter again.

### Restoring

Restoring an image checks its header, then links the modules again in their
order. `%module-linked` answers whether to run a module: during a restore it
answers `#f`, and the module returns after its prologue, so it is linked
again with nothing in it run. Then every value is read. Only then does the
session start over: every public variable it defined is unbound, and a name
the runtime defines has the runtime's value again. Then the image's values
are put back. So an image cut short, padded, or not an image at all is
refused with the session as it was.

### The files a session wrote

The files travel in the section docs/os.md describes ("Images"), after the
session part. `save` asks the host for it
(`image_files`, 18) with the image's own file left out, and a session that
wrote nothing adds nothing. The host fits what it can in 1 MiB and counts the
rest, and `save` says so: `saved /home/big.wdimg: 972953 bytes (1 file not
carried)`. `restore` checks the section's shape with the rest of the image,
puts the files back (`image_apply`, 19) before the session starts over, and
says what the image went without: `image was saved without 1 file`.

The worker's page stages only 3840 bytes a call, so the two calls cross it in
pieces. For `image_files` the page gathers the whole section once, answers
its length with the first piece, and answers each later piece by its offset.
For `image_apply` the worker sends the section a piece at a time, and the
page puts the files back once it has the last.

### The page's buttons

With the compiled REPL the buttons beside the console type for the person, at
an empty prompt, what the person would type, so the console shows the Lisp
that ran. Save types `(save "/home/session.wdimg")` and, once it ends at the
top level, hands the file to the browser as a download. The list of images
in `/home` types `(restore "/home/…")`. A file from the disk is written to
`/tmp/restore.wdimg` and restored from there. A line still running, or one half
typed, is the person's, and the button says so instead of typing.

## Where the runtime's code comes from

The runtime is Lisp: `lib/compiler/runtime.lisp`, compiled into every module
ahead of the program. Bignum arithmetic, string widening, hash tables, the
printer, `read`, the condition protocol and the REPL are to be written there
too.

What Lisp cannot express is reached through intrinsics, such as `%car`,
`%fx+`, `%string-ref`, `%catch-unwind` and `%protect`:
- The compiler expands each one inline to a few instructions.
- An intrinsic assumes its arguments' types, so the runtime checks them first
  and raises cog-lisp's error in cog-lisp's words.
- Only the runtime's own source uses intrinsics.

Besides the encoder, the only WebAssembly the compiler writes directly is a
handful of support functions, the same in every module:
- building a rest list;
- `apply`'s spreading of a list into the four parameters and the vector;
- calls to the runtime's procedures that raise the not-applicable, arity,
  unbound-variable and fixnum-overflow errors;
- staging bytes for `write` and flushing them.

## What the first slice compiles

`compile-program` turns a list of top-level forms into one module that runs
them in order. Its three passes are written in `lib/compiler/compile.lisp`:
- **expand:** the derived forms become a few core forms.
- **resolve:** variables become records, and each lambda learns what it
  captures.
- **generate:** the tree becomes WebAssembly instructions.

As built so far:

- Constants (quoted data, strings, symbols, characters) and procedures that
  capture nothing are module globals, made once by constant expressions.
- A global variable's cell is a module global as well. E7 changes where cells
  come from, to the shared table, and nothing else.
- `((lambda (x ...) body) arg ...)`, and so `let`, binds locals without
  making a closure.
- A variable that is both captured and assigned is boxed.
- Output goes to the current port: the console, or a string port. Console
  output is staged in the first 4,096 bytes of linear memory and leaves
  through syscall 1, `write`.
- The condition protocol, as described under Conditions: `raise`,
  `raise-continuable`, `with-exception-handler`, `guard`, `error` and the
  error-object procedures, `restart-case` and the restart procedures,
  `dynamic-wind`, `abort` and `exit`. Every error the runtime raises is a
  condition of cog-lisp's kind, with its message in cog-lisp's words, and
  values in a message are cut at 60 characters as the reference evaluator
  cuts them.
- Macros, hygienic as the reference evaluator's are. See "Macros" below.
- Strings hold bytes until a character past 255 is stored, then wide
  characters: the string's array is replaced by a wide copy. The console gets
  UTF-8.
- Cycles print with labels, `#0=(1 2 . #0#)`, as the reference evaluator
  prints them, and `equal?` ends on them. The runtime has no identity hash
  yet, so it finds cycles without sets, in two steps:
  - one walk proves most values acyclic, with Brent's algorithm along each
    `cdr` chain, so printing an acyclic value costs nothing more;
  - only a value that walk cannot clear is walked again, tracking the path.
  - `equal?` compares without remembering anything until it has visited a
    million nodes, then starts again, assuming pairs equal as it compares
    them, as the reference evaluator does.
- Lists, characters, strings and vectors have the reference evaluator's
  procedures (`src/cog/builtins.js`), with its checks and its words:
  - a list argument is checked whole first (`map: not a list: (1 . 2)`);
  - an index is checked as an index, and a range is checked as a range
    (`substring: bad range 2 to 9 for length 5`);
  - an optional argument past the last is an arity error, in the reference
    evaluator's words (`delete: expected 2 to 3 arguments, got 4`);
  - the c[ad]r names carry their own names into their errors.
- Literal strings and vectors are immutable, as in the reference evaluator:
  `vector-set!: vector is immutable (a literal); copy it first`. A literal is
  a final subtype of the string or vector type (types 27 and 28), so every
  other procedure takes it as it is, and a change is refused with one
  `ref.test`. A symbol's name is a literal, so `symbol->string` answers it
  without copying.
- `string->symbol` interns. The module's symbols are in a vector made when
  the program starts, and a symbol made at run time is kept after it, so
  `(eq? (string->symbol "a") 'a)` holds.
- Input string ports, `read` and `string->number`. The reader is
  `src/cog/reader.js` as Lisp: what the reference evaluator reads, and its
  read errors in its words. A program's current input is the console's: a
  read with no port waits for a line typed at the prompt, through the same
  `read_line` call the prompt's own read makes, and the line is then read as
  a port's text is. A line emptied with Enter alone is `""`, and a session
  with no line editor answers the eof object.
- Exact integers of any size. The arithmetic is Lisp on fixnum limbs:
  schoolbook multiplication, and Knuth's algorithm D for division. `expt`,
  `gcd`, `lcm`, the truncate and floor divisions, `exact-integer-sqrt` and
  `number->string` in every radix take bignums, and the compiler writes a
  bignum constant as the struct itself.
- Ratios and floats, as `src/cog/numbers.js` has them.
  - Representation: a ratio is a numerator and a denominator in lowest terms,
    the denominator above 1. A float is an `f64` in a struct.
  - Arithmetic stays exact until a float joins it. Exact division by zero is
    an error, and float division by zero is IEEE's answer.
  - The arithmetic, rounding and `sqrt` of floats are WebAssembly's
    instructions. `exp`, `log`, the trigonometry and a float `expt` come from
    the host, through the machine's `math` call (23, docs/os.md). It answers
    with JavaScript's `Math`, as the reference evaluator does.
  - An exact number becomes the nearest float, a tie going to the even one.
    That holds for a ratio, a bignum and a decimal being read.
  - A float prints in the shortest digits that read back as it, as JavaScript
    chooses them. It is plain from 1.0e-4 to below 1.0e6, and has an exponent
    outside that, as cog-lisp writes it.
  - `exact` gives a float's exact value, so `(exact 0.1)` is a ratio with a
    power of two below.
- Hash tables keep their keys in the order first put, as the reference
  evaluator's do. The runtime has no identity hash, so a key hashes by what
  it holds: a number, a character, a symbol's name, and in an `equal?` table
  a string's characters and the first items of a pair or vector. Any other
  key shares a bucket with its kind, which is slower but still right.
- Case, letters, digits and white space cover every code point.
  `tools/unicode-tables.mjs` writes the tables `%code-upcase`, `%code-downcase`,
  `%code-alphabetic?`, `%code-digit` and `%code-whitespace?` search, from the
  data the reference evaluator asks, V8's own: runs of `(lo hi delta)` for the
  case mappings, and `(lo hi)` for the letters, the digits and the spaces. A
  digit's value is its distance from the start of its run modulo ten, since
  Unicode's decimal digits come in sets of ten. A mapping that answers two
  characters, such as `ß`'s `SS`, is left out, since a character cannot become
  two, and `string-upcase` makes that one itself. `digit-value` still answers
  for the ASCII ten, as the reference evaluator's does.
- The compiler's derived forms (`cond`, `case`, `do`, `let-values`,
  `restart-case`, `parameterize` and the rest) and the runtime's procedures
  are the compiled side's own implementation of `lib/core.lisp`, which the
  reference evaluator loads at boot. The vendored suites hold the two to the
  same behaviour.
- The runtime's names are its own. Every global the runtime defines has a
  private cell, which the runtime's code uses. A program that refers to one
  of those names gets a cell of its own, set from the runtime's when the
  program starts. So a program that redefines `car`, `display` or
  `%equal?` changes its own, and the runtime's printer and error reports go
  on as before, as the reference evaluator's built-ins do. The program
  reaches the intrinsics only through the derived forms' own identifiers.
- A form that does not compile is an error when it runs, a
  `LispCompileError`, as in the reference evaluator, where each form is
  compiled just before it runs. What came before it still runs.
- A whole program is one module, so four things happen at compile time:
  - a top-level `load` of a literal path puts the file's forms in place;
  - a top-level `(require 'name)` puts `lib/name.lisp` in place, once, and
    tells the runtime it is loaded;
  - `(eval 'datum)` of a constant compiles the datum where it stands, in
    the global environment, as such a program has no compiler when it runs.
    A line of a session does not: its `eval` compiles when it runs, as the
    standard's does, so a macro defined before then is used;
  - `library` declares only its name, so `lib:name` is `name`.

Reading files: `load` and `require` read a file whole, through the staging
area, and fail in the reference evaluator's words. `open-input-file`,
`call-with-input-file` and `with-input-from-file` read theirs as it is used,
a refill at a time, because a file may still be arriving: `/dev/net` answers a
body as it comes (docs/fs.md), so a `(cat ...)` of a local model's reply shows
its tokens as they come rather than once the reply has ended. The port's
state, kept in `%file-inputs` beside it, is the fd, the bytes of a character
cut between two reads, and whether the last read filled the room it was given.
A read that came back short says the file is arriving, so `read-string`
answers what came rather than waiting to fill, `char-ready?` is true only
while text is waiting, and the console's pending output is shown before the
next read, which may wait. A file on the disk always fills the room, so its
`read-string` still answers exactly k characters. A file is closed at its end,
by `close-input-port` or `close-port`, and by `call-with-input-file` as it
returns or unwinds, which is what stops a request a program left early. Host+C
reaches a read that is waiting: the page answers it busy, and the runtime,
seeing the interrupt, enters the break loop, whose continue reads again. An
open that is waiting, such as `/dev/net`'s `body` awaiting a server's head, is
answered the same way: `%open-or-interrupt` sees the interrupt behind the
failed open, enters the break loop, and a continue opens again, which the host
joins to the open still under way.
`file-exists?` opens the file and closes it again, reading nothing. A relative path is relative to the folder of the file being
loaded. A whole program starts in its own folder, and a `load` the compiler
puts in place enters the file's folder while its forms run. `require` loads
a file once: a symbol names `/lib/name.lisp` on the machine, a string a path as
`load` takes it. The runtime itself ends with `(require 'format)` and
`(require 'json)`, so cog-lisp's built-in libraries are in every session, their
names the runtime's own, and a program's `require` of either does nothing.

Writing files, as the reference evaluator writes them: `open-output-file`,
`call-with-output-file` and `with-output-to-file` give a string port that
gathers its text, and `close-port` or `close-output-port` writes the file,
made or replaced, as UTF-8. A failed write is `close-port: …: path`.
`delete-file` removes a file.

Reading and writing one file, which the reference evaluator cannot, since it
reads a file whole and holds no fd: `open-input-output-file` and
`call-with-input-output-file` open a file that is there to read and write
(flags 3, neither made nor emptied), for a device whose file is a
conversation, such as `/dev/net`'s `ctl` (docs/fs.md). The port is a file
input port, read as one is, and its output is not buffered: each call that
writes to it — a `write-string`, a `display`, a `newline` — is one write to the
file, sent before the call returns. So a command has reached the device before
the program opens the next file, a `ctl` line refused is that call's error
(`write-string: refused: /dev/net/clone`), and there is nothing to flush.
Reading to the end of what the file holds does not close it, as it does an
input file, since a write may still come: `ctl` answers its number and then
end of file, and takes its commands after. Closing either side, `close-port`, `close-input-port` or `close-output-port`,
closes the file. A disk file's reads and writes share the one offset the
filesystem keeps.

The machine's directories are E3's procedures, cog-lisp having none:
`current-directory`, `change-directory`, `directory-list`, `directory?` and
`make-directory`. They fail naming the path in full, as `src/cog/system.js`
does. The machine's calls take whole paths, so the runtime keeps the current
directory and resolves against it, after the folder of the file being loaded.
`load` answers the path resolved against that folder only, as cog-lisp's
does. In `tools/cog-compile.mjs` the repository is the machine's root.

Not yet compiled:
- in a whole program, `eval` of anything but a constant, as a whole program
  has no compiler in it; so there a `load` that runs only reads its file.
  This is deliberate. Common Lisp's answer is to load compiled code into an
  image that has its compiler, so `eval` works there. A file compiled as a
  line and linked into a session with lib/compiler/ in it is that image, as
  the prompt is. cog-lisp's vendored suites run that way in
  `tools/paces-wasm.mjs`.
- libraries' private names;
- symbol interning across modules: each module has its own symbol table
  until E7 moves it into the shared runtime.

`tests/compiler/programs/` lists what does work. Each program there is
compiled, run, and compared with the reference evaluator.

cog-lisp runs the same compiler and writes the same bytes: a program compiled
by both is byte for byte the same module.

## Macros

`syntax-rules` is `lib/compiler/syntax-rules.lisp`, the same file the
reference evaluator runs, not a copy. It calls its host through `lc-*`
procedures and three others. Both dialects that run the compiler already
define those for their own macros, so the compiler reads the file and
evaluates it under other names (`sr-x` becomes `%csr-x`, `lc-x` becomes
`%clc-x`). It then defines those names on its own identifiers and
environments.

- **Aliases.** A template's identifiers become aliases. An alias means what
  its identifier meant where the macro was defined.
- **Locals are renamed.** Expansion renames every local variable to a fresh
  symbol. So in the core forms a local never collides with another local or
  with a global, and the passes after expansion need not know about
  hygiene.
- **Derived forms are hygienic too.** `cond`, `case`, `do`, `guard` and
  the rest are written with identifiers that always mean the global form. A
  local binding of `if` or `let` therefore does not capture them, as in the
  reference evaluator.
- **`define-macro`.** Its expander is a procedure that runs at compile time,
  in the Lisp that runs the compiler. For it to call the program's own
  helpers, a top-level procedure definition in the program is also defined
  in that Lisp. The compiler skips a name that Lisp already binds.
  Defining a procedure runs nothing, so only procedures are defined this
  way.
