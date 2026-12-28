# 4. Source files: loading and compiling

To ship a page that launches one application without the general REPL, see
[Chapter 15: standalone application pages](15-standalone-applications.md).

A source file is a text file of Lisp forms, usually with a name ending in
`.lisp`. `load` evaluates every form in order as if you had typed it at the
prompt. `require` imports a file once. `run-file` explicitly executes a program,
letting the file distinguish that execution from loading or importing.

## Optional system utilities

The EDIT text editor is bundled at **`/usr/util/edit`**, independently of your
home folder. At the standard compiled prompt, type:

```lisp
(edit)
```

The system defines this command before optional `/home/init.lisp`.
Boot does not load the editor or write to your home. Calling `(edit)` runs
`(run-file "/usr/util/edit")` and returns `"/usr/util/edit"` after Quit.
To open one existing file instead, use `(edit "README.md")`. The name is
relative to the current folder; absolute paths, `~/` and spaces also work.
This starts one clean, named buffer with the original file snapshot. A missing,
unreadable, invalid UTF-8, oversized or device path raises an error before the UI
opens. Nothing is created or saved by launching. Read-only files can be opened;
use Save As on a writable mount. Quit returns the same utility path.
There is no fallback to an editor in your home. A personal definition of `edit`
overrides the default. Switching homes in a live session retains the current
binding unless the new initializer replaces it. Reboot with a non-overriding
home to restore the default, or use the explicit `run-file` form directly.

Save under `/home` or another writable mount, never read-only `/usr`. Loading
or requiring the utility's `init.lisp` quietly installs definitions without
launching the UI. Interactive editing requires the compiled console; headless
hosts refuse missing capabilities. Bare sessions without startup do not install
this command. Physical EDIT acceptance remains pending.

The Bfxr-style sound workbench is bundled at **`/usr/util/bfxr`**, independently
of your home folder. Its code and private support files are system-owned and
read-only. In the compiled console:

```lisp
(run-file "/usr/util/bfxr")
```

It uses the `console-ui` and `sfx` standard libraries and `/usr/sounds` defaults.
Save generated effects under `/home`, not into the utility folder. `load`/`require`
of its `init.lisp` only install definitions; `run-file` selects that initializer
and invokes `bfxr-run!`. The reference evaluator supports model/authoring tests,
but the full UI is a compiled-console application because reference replay is
bounded.

Bfxr does not launch at system boot, install a `/bin` command, or define a global
`bfxr` procedure for every home. You can give your own `/home/init.lisp` a lazy
launcher:

```lisp
(define (bfxr) (run-file "/usr/util/bfxr"))
```

Defining it does not load or start the app. The utility uses the distinct
`bfxr-run!` entry, so it never replaces your launcher. The lisp-wdos example home
uses this form; homes that do not opt in are unchanged.

## Optional console games

Five games are bundled read-only, independently of your home and current directory:

```lisp
(run-file "/usr/games/breakout")
(run-file "/usr/games/jezzball")
(run-file "/usr/games/nibbles")
(run-file "/usr/games/pong")
(run-file "/usr/games/tetris")
```

Use the compiled console for interactive play. Shared support is under
`/usr/games/common`, with sound cues under `/usr/sounds`. Loading a game's directory
only installs definitions; `run-file` calls its distinct `name-run!` entry.
No game is loaded at system boot, and no `/bin` commands or global convenience
launchers are installed. The game loops, input and cleanup are game-owned;
they do not use `console-ui`.

Pong accepts an optional difficulty; Nibbles accepts an optional player count:

```lisp
(load "/usr/games/pong")
(pong-run! 'hard)
(load "/usr/games/nibbles")
(nibbles-run! 2)
```

`run-file` takes only a path. Optional home launchers can use `run-file` for
defaults and `require` plus `apply` for options, without being replaced by the
packaged entry:

```lisp
(define (pong . options)
  (if (null? options) (run-file "/usr/games/pong")
      (begin (require "/usr/games/pong/init.lisp") (apply pong-run! options))))
```

The lisp-wdos example home opts into all five lazy launchers. Pure Lisp tests
live in the wdos checkout's `tests/games/`; run `npm run paces -- --module games`.
Reference testing covers models, not full interactive replay or physical devices.

## Running from a native terminal

The Node.js 24+ CLI runs the **compiled** evaluator once, without opening a REPL:

```sh
wdos [--timeout MS] [--max-output BYTES] [--writable-home] [--] file-or-directory [args...]
node bin/wdos.mjs docs/examples/cli-arguments.lisp Ada λ > actual.stdout
printf 'hello\n' | node bin/wdos.mjs docs/examples/cli-stdin.lisp > actual.stdout 2> actual.stderr
```

`wdos` is the executable supplied by the installed npm package. In a checkout,
use `node bin/wdos.mjs` or `npm run cli -- file.lisp`; npm's own status lines are
not script output, so use the direct Node command for exact captures.

The target is a native absolute or relative path, with no extension guessing.
A directory runs its exact `init.lisp`, through the same `run-file` rules below;
supported `.wasm` targets use the existing compiled-file loader. The file's
folder (or the selected directory itself) becomes virtual `/home`, and the VM
starts in `/home`. Relative sibling loads, `~/`, directory entry, cached
`require` and `main-module?` retain their ordinary meanings. No procedure named
`main` is called implicitly.

`(command-line)` returns a fresh list: the virtual entry path, then the exact
arguments in order. Options are recognized only before the target; use `--`
before a target whose name begins with `-`. Paths and arguments are data, never
evaluated as Lisp.

Ordinary `display`, `write`, `newline` and the current output port write UTF-8
to stdout. There is no banner, prompt, filename echo, implicit result or ANSI
decoration. Literal prompts, ANSI bytes, tabs, CR/LF and missing final newlines
are preserved. `(current-error-port)` writes to stderr. The devices
`/dev/stdin`, `/dev/stdout` and `/dev/stderr` support textual ports and existing
binary file-port operations: binary octets are not decoded as text. Input reads
consume a single shared stream, do not echo, and recognize pipe EOF.
Textual `read-line` removes its LF delimiter, retaining a preceding CR as in
ordinary file input; the CLI does not normalize line endings.
Closing a VM device handle does not close Node's global stream. Explicit string/file
redirection retains its normal behavior.

The source folder is read-only unless `--writable-home` is supplied; `/tmp`
is bounded, ephemeral storage, and system files remain read-only. Symlink
components are refused, even links inside the selected folder. This is a
scoped testing host, not a security boundary against hostile compiler/VM bugs
or concurrent native filesystem changes. User `/home/init.lisp` and
`.wdos.json` are **not** loaded automatically. Console drawing, raw/native
input, page geometry, audible audio and native networking are unavailable; explicit
console output is not silently turned into stdout.

Native file snapshots and temporary files each have an 8 MiB aggregate host
buffer budget, a 4 MiB per-file budget and at most 128 open handles; temporary
storage also limits its tree to 4096 entries. Quotas bound owned buffer sizes:
rewriting existing bytes does not consume another copy of the buffer. A new
file whose quota-refused write never accepted a user write is discarded on
close; normal empty creation, existing-file truncation and earlier accepted
data are preserved. The worker's JavaScript heap limit is 256 MiB; this is not a precise
whole-process RSS or Wasm-GC memory guarantee.

Normal completion returns 0. Unhandled load/read/runtime errors and native
worker traps report plain stderr and return 1, without entering a debugger;
caught conditions retain their normal semantics. `(exit n)` uses statuses
0–255; an out-of-range status becomes 1. CLI usage errors return 2.
Ctrl+C cancels the worker with 130 and SIGTERM with 143; cancellation/traps
terminate the isolated VM, so Lisp cleanup is not guaranteed on those paths.
Ordinary condition unwinding still performs dynamic cleanup.

The default deadline is 30000 milliseconds and the default combined
stdout/stderr budget is 4194304 bytes. `--timeout` accepts 1–2147483647 ms;
`--max-output` accepts 1–67108864 bytes. Neither limit can be disabled.
Deadline expiry returns 124; output overflow returns 125. Already-delivered
output remains visible; capture is not a whole-program transaction. Limit and
host diagnostics are additional stderr, outside the script-output budget.
Writes await stream completion, preserving byte order and backpressure; a
broken pipe reports failure (1), not an uncaught Node exception. Input waits,
including terminal input, remain subject to the deadline.

After worker cleanup on a host failure, cancellation, limit or native trap, the
CLI allows **at most 250 additional milliseconds** to flush accepted stdout and
its stderr diagnostic, then terminates even if either pipe remains unread.
Pending bytes and even the diagnostic may be lost on these failure paths;
already-delivered bytes cannot be rolled back. Normal completion (including an
explicit program exit status) still waits for ordinary stream backpressure,
without forced early termination. The library host does not destroy its
caller's streams: disposal releases VM waits/handles/listeners, with one shared
late-error guard per stream only while accepted Node writes remain outstanding,
removed when they finish or the stream closes.

For repeatable tests, compare both streams and the process status:

```sh
node bin/wdos.mjs docs/examples/cli-arguments.lisp Ada λ > actual.stdout 2> actual.stderr
cmp actual.stdout tools/fixtures/cli/arguments.stdout
test ! -s actual.stderr
npm run paces -- --module cli
```

## Getting files onto the machine

Use `(edit)` at the standard compiled prompt to create a source file in `/home`.
Here are three alternatives:

1. **Point `/home` at a folder on your computer (recommended).** Press
   **Right Ctrl+O** or choose **choose a folder…** from the **/home** menu,
   choose your project folder, and `/home` shows it
   ([Chapter 3](03-files-and-directories.md#mounting-a-folder-from-your-computer)).
   Edit files in your usual editor and load them from wdos. A change you save
   in your editor is visible the next time you load the file. This needs
   Chrome, Edge or the desktop app.
2. **The desktop app's `/mnt/host`**, which works the same way for the folder
   the app was started in.
3. **Write the file from the prompt.** This is fine for a few lines:

   ```lisp
   > (call-with-output-file "/home/hello.lisp"
       (lambda (out)
         (write-string "(define (greet name) (string-append \"Hello, \" name \"!\"))" out)))
   ```

To copy a file from a mounted folder into `/home`, use
`(cp "/mnt/projects/hello.lisp" "/home/hello.lisp")`.

## Loading a file

```lisp
> (load "/home/hello.lisp")
"/home/hello.lisp"
> (greet "world")
"Hello, world!"
```

- `load` answers the path it loaded: at the prompt, the path as you gave it;
  in a file, the name you gave, resolved against the file that holds the load.
- Anything the file prints appears before that value.
- Everything the file defines stays defined in the session, as if you had
  typed it.
- **If a form in the file raises an error, loading stops there.** The break
  loop opens, the definitions made before that form remain, and the forms
  after it never run. Fix the file and load it again. Loading again simply
  redefines everything.

### Loading or running a directory

`load` and `run-file` also accept an **existing directory**. They execute its
exact, case-sensitive `init.lisp` file:

```lisp
> (load "/home/proj")        ; evaluates /home/proj/init.lisp
"/home/proj"
> (run-file "~/proj/")       ; the initializer's entry guard sees #t
"/home/proj/"
```

The initializer is required. A missing one raises a file error naming the
loader and the resolved initializer, for example
`run-file: file not found: /home/proj/init.lisp`. An `init.lisp` that is itself
a directory is refused; there is no recursive lookup, extension guessing or
fallback to `init.wasm`. A regular file without an extension is still loaded
as a file. A nonexistent path is still a missing-file error, not a guessed
directory.

Relative directory paths, `.`, `..`, trailing or repeated slashes and leading
`~`/`~/` follow the usual virtual path rules. This does **not** change the
current directory. Inside the initializer, sibling loads start from its real
folder, and `current-load-path` names the executed `init.lisp`. The returned
value follows the existing argument-path contract above, not the appended
initializer filename. Directory source executes again on every call; only
`run-file` makes that initializer's innermost frame main, and neither operation
automatically calls `main`. `require` remains a cached file/library import,
not a directory-entry API.

### Relative paths inside a file

A relative path given to `load` at the prompt starts from the current
directory. **A relative path in a file that is being loaded starts from that
file's own folder**, wherever the current directory is. Because of this, a
project can load its own parts by name:

```lisp
;; /home/proj/main.lisp
(load "util.lisp")              ; loads /home/proj/util.lisp
(define (main)
  (display (double 21))
  (newline))
(when (main-module?)
  (main))
```

```lisp
> (run-file "/home/proj/main.lisp")
42
"/home/proj/main.lisp"
```

While a file loads, `(current-load-path)` answers its full path.

Leading `~` or `~/` always starts at virtual `/home`, even inside a file in
another folder: `(load "~/hello.lisp")` loads `/home/hello.lisp`, and
`(run-file "~/proj/main.lisp")` runs `/home/proj/main.lisp`. String paths to
`require` follow the same rule; symbolic library names still refer to `/lib`.

### A convention for programs

A file that *defines* things is a library. A file that *does* something is a
program. Programs usually define a `main` procedure and guard its call at the
end of the file, as `main.lisp` does above. Start the program with `run-file`;
you can also call `(main)` again without reloading the file.

### Entry guards: `run-file` and `main-module?`

The shipped [console-drawing.lisp](../examples/console-drawing.lisp) and
[binary-octets.lisp](../examples/binary-octets.lisp) are complete guarded programs:
`load` defines them quietly, while `run-file` executes their finite demonstrations.

A file can define reusable procedures without automatically starting its
program whenever another file imports it:

```lisp
;; /home/proj/game.lisp
(define (game)
  (display "Game starting!")
  (newline))

(when (main-module?)
  (game))
```

These operations are intentionally distinct:

| Operation | Evaluates the file | `main-module?` in that file |
| --- | --- | --- |
| `(require "game.lisp")` | Once per required path | `#f` |
| `(load "game.lisp")` | Every call | `#f` |
| `(run-file "game.lisp")` | Every call | `#t` |

```lisp
> (load "/home/proj/game.lisp")       ; defines game, does not start it
"/home/proj/game.lisp"
> (run-file "/home/proj/game.lisp")   ; defines game and starts it
Game starting!
"/home/proj/game.lisp"
> (main-module?)
#f
```

`run-file` follows `load`'s path resolution, returned path, definitions and error
behavior. Neither is cached: an explicit run still executes a file that was
previously required. It does not automatically find or call a procedure named
`main`; the file's guard chooses what to run.

The flag belongs to the **innermost active file-execution frame**. A `load` or
`require` inside a running program temporarily makes it false in the dependency;
returning to the program restores true. A nested `run-file` gives the nested
program its own true frame. Return, errors and unwinding restore the caller.
The flag is not saved as image state.

This is a dynamic execution-context query, **not Python's stored module-name
attribute**. Use it at a file's top level. A procedure call or `eval` inherits
the current file frame, regardless of where that procedure was defined.
Calling a procedure after `run-file` has finished sees `#f`, just like the
prompt.

## Compiling a file

Every form you type or load is already compiled to WebAssembly before it runs.
`compile-file` goes one step further. It compiles a whole file into a
WebAssembly module and writes the module to disk, so the file doesn't have to
be read and compiled again each time:

```lisp
> (compile-file "/home/proj/main.lisp")
"/home/proj/main.wasm"
> (run-file "/home/proj/main.wasm")
42
"/home/proj/main.wasm"
```

- By default the module is written next to the source, with `.wasm` in place
  of `.lisp`. To write it somewhere else, give `:output-file`:
  `(compile-file "main.lisp" :output-file "/home/build/main.wasm")`.
- `(compile-file-pathname path)` answers the path `compile-file` would write,
  without compiling anything. It expands leading `~`/`~/` in the source or
  explicit output path: `(compile-file-pathname "~/hello.lisp")` answers
  `"/home/hello.wasm"`. Other relative paths stay relative in this pure helper;
  file operations resolve their directory when used.
- **`load` runs a module.** It recognises a module by its contents, not by its
  name, and links the module into the session and runs it as it would run the
  source. Loading a module doesn't need the compiler.
- **Entry guards work in compiled files too.** `(run-file "game.wasm")` makes
  the guard true; `load` and `require` leave it false. The choice happens when
  the module executes, not when `compile-file` compiles it. Both `load` and
  `run-file` recognize modules by their contents and need no compiler to run
  an already compiled file.
- Macros the file defines become available in the session as soon as the file
  is compiled.
- **A `load` inside a compiled file still happens when the module runs, and
  is relative to the module's folder.** If `main.lisp` loads `"util.lisp"`,
  keep `main.wasm` in the same folder as `util.lisp`. If you move the module to
  `/tmp`, it looks for `/tmp/util.lisp` and fails:

  ```lisp
  > (compile-file "/home/proj/main.lisp" :output-file "/tmp/main.wasm")
  "/tmp/main.wasm"
  > (load "/tmp/main.wasm")
  error: file not found: util.lisp
  ```

- **A module belongs to the version of wdos that compiled it.** It loads into
  any session of the same wdos, but after wdos is updated you should compile
  it again. Keep your `.lisp` files: they are the copy that lasts.

### When to compile

At the prompt, loading the source is almost always enough. Compile when a file
is large and you load it often, or when you want to hand someone a program
without its source.

### Compiler-owned source analysis

The compiled evaluator provides `(compiler-analyze request)` for editor and
agent integrations. It returns structured diagnostics, definitions, lexical
binding identities and references, scopes, macro expansions and dependencies.
Its ranges count **Unicode scalars**, not UTF-8 bytes or JavaScript UTF-16 units.
Source metadata is transient; it does not alter ordinary Lisp values or images.

`request` is a hash table with string keys:

- `"entry"`: the URI of the entry source.
- `"mode"`: `"source"` for sequential source-loading analysis, or `"module"`
  for the compile-file context.
- `"documents"`: a vector of objects with `"uri"`, `"source"` and `"imports"`.
  Imports map a canonically printed literal `load`/`require` form to another
  source URI in the snapshot. The editor supplies a bounded, read-only snapshot
  and overlays unsaved buffers; the compiler never chooses a host folder.

Source mode installs procedure/record declarations and literal data as macro helpers,
but **does not run ordinary initializers, tests, input or output forms**.
Module mode does not install those declarations. Macro bodies can still run:
the VS Code extension uses an isolated VM with memory-only files and cancellation,
not the live REPL. Requests are bounded to 200 documents and the reader limits
syntax-node counts. Host integrations must enforce byte, time and memory limits.

The result's `"version"` is 1. Arrays under `"diagnostics"`, `"definitions"`,
`"references"`, `"scopes"` and `"expansions"` carry source URIs and scalar ranges;
`"dependencies"` names the imported sources. Compiler failures are collected at
the same expansion/error hooks used by normal compilation. A deferred failure
still has its ordinary runtime behavior under `load` or `compile-file`.

This API requires the compiled compiler; the reference evaluator reports that it
is unavailable. The extension uses it for both LSP and MCP, rather than parsing
error text out of the console.

## Libraries and `require`

`require` loads a file **once**. If the file has already been required, a
second `require` of it does nothing. That makes `require` the right way for
files to depend on each other without loading anything twice:

```lisp
(require "util.lisp")     ; a file, relative to the file doing the require
(require 'pretty)         ; /lib/pretty.lisp
```

A symbol names a library in `/lib`. These optional libraries are supplied (see the
[glossary](08-glossary.md#not-listed-here)):

| Library | What it adds |
| --- | --- |
| `(require 'cl)` | Common Lisp names: `defun`, `setf`, `dolist`, `handler-case`, `unwind-protect` and more |
| `(require 'test)` | A test framework: `define-test`, `check`, `run-tests/report` |
| `(require 'pretty)` | `pretty-string` |
| `(require 'net)` | `net-request` and the response procedures, which reach a URL through `/dev/net` ([Chapter 3](03-files-and-directories.md#sending-a-request)); the desktop app only |
| `(require 'regex)` | Regular expressions, from `regexp` to the match's own procedures ([Chapter 11](11-regular-expressions.md)) |
| `(require 'zip)` | Safe binary ZIP extraction into a fresh directory with `unzip` ([Chapter 3](03-files-and-directories.md#extracting-zip-archives)); no download/extraction on require |

`format`, the JSON procedures, standard color records, console/input procedures,
prompts and the display-layer library are already loaded at boot, so you don't
need to require them. `(require 'display)` is harmless but redundant; the
available layer methods are listed in [Chapter 12](12-console-input-and-layers.md#program-layers).

wdos has no namespaces. Everything a library defines becomes a global name,
just as `load` would make it.

### Running tests at the prompt

Use **`run-tests/report`** when you want to keep working after the tests:

```lisp
> (require 'test)
> (define-test arithmetic (check (+ 1 2) 3))
> (run-tests/report)
```

It prints the PASS/FAIL lines and the `== RESULT: ... ==` summary, returns
`(passed total)`, and gives you the next prompt. This also applies to regex tests.

**`run-tests` is the batch runner.** It prints the same report, then calls
`exit`: status 0 when all checks pass and at least one ran, otherwise status 1.
In wdos, Lisp is the machine, so this halts the VM and closes the Tauri console
window. In a browser, the missing prompt after its summary is deliberate, not a
computation still running. Relaunch Tauri, or use the browser's **reboot** menu
or reload the page to start again; `/home` files remain, but unsaved definitions
are lost. Use `run-tests/report` to retain the session and window.

Some suite files end with `(run-tests)` themselves. Loading one also halts the
VM after its report; use a copy in `/home` ending in `(run-tests/report)` for
interactive work.

For a reusable suite file, register its tests normally and guard the report:

```lisp
(require 'test)
(define-test arithmetic (check (+ 1 2) 3))
(when (main-module?)
  (run-tests/report))
```

`require` imports its test definitions without running the suite. `run-file`
executes the file and prints the report without halting the REPL.

## Macros in files

A file can define macros with `define-syntax` (hygienic) or `define-macro` (not
hygienic). Forms later in the same file, and later lines at the prompt, can use
them:

```lisp
> (define-syntax swap!
    (syntax-rules ()
      ((_ a b) (let ((tmp a)) (set! a b) (set! b tmp)))))
> (define p 1)
> (define q 2)
> (swap! p q)
> (list p q)
(2 1)
```

`(macroexpand '(swap! p q))` shows what a macro call expands to.

## The boot script, `/etc/init.lisp`

Before the first prompt, wdos loads `/etc/init.lisp`. As supplied, it loads
each program in `/bin` and prints the `home:` line:

```lisp
;; /etc/init.lisp: what this machine runs before it asks for a line.
;; Every line here is a file: delete one and that program is gone.
(load "/bin/echo.lisp")
(load "/bin/ls.lisp")
...
(if (file-exists? "/etc/store.txt") (begin (cat "/etc/store.txt") (newline)))
```

The boot script and the programs in `/bin` are **read-only** from the prompt.
They are rebuilt every time the page loads. To customize a program, copy it to
`/home`, edit your copy and load that file. To start with your own setup every
time, do one of these:

- keep your setup in a file in `/home`, and load it after the page starts:
  `(load "/home/setup.lisp")`;
- or put ordinary setup forms in `/home/init.lisp`, which loads automatically
  after system initialization on boot/reboot and safe warm home mounts
  ([session initialization](03-files-and-directories.md#session-initialization)).
  Boot enters available `/home` first, even without this file; a warm mount
  does not automatically change directory;
- or set the session up once, then save it as an image and restore it next
time ([Chapter 5](05-images.md)).

For persistent console preferences rather than Lisp startup code, use
[`/home/.wdos.json`](02-the-prompt.md#user-settings-homewdosjson).
For example, `{"tab-width":4}` initializes `*env*` with four-column tab stops on the next reboot.
For a Lisp startup recipe with a colored prompt and dark backdrop, see
[Chapter 12](12-console-input-and-layers.md#startup-and-prompts).
