# 4. Source files: loading and compiling

A source file is a text file of Lisp forms, usually with a name ending in
`.lisp`. `load` evaluates every form in order as if you had typed it at the
prompt. `require` imports a file once. `run-file` explicitly executes a program,
letting the file distinguish that execution from loading or importing.

## Getting files onto the machine

wdos doesn't have a built-in text editor yet. There are three ways to put a
source file on the machine:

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

A symbol names a library in `/lib`. Five are supplied (see the
[glossary](08-glossary.md#not-listed-here)):

| Library | What it adds |
| --- | --- |
| `(require 'cl)` | Common Lisp names: `defun`, `setf`, `dolist`, `handler-case`, `unwind-protect` and more |
| `(require 'test)` | A test framework: `define-test`, `check`, `run-tests/report` |
| `(require 'pretty)` | `pretty-string` |
| `(require 'net)` | `net-request` and the response procedures, which reach a URL through `/dev/net` ([Chapter 3](03-files-and-directories.md#sending-a-request)); the desktop app only |
| `(require 'regex)` | Regular expressions, from `regexp` to the match's own procedures ([Chapter 11](11-regular-expressions.md)) |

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
In wdos, Lisp is the machine, so this halts the VM. The missing prompt after its
summary is deliberate, not a computation still running. Use the **reboot** menu
or reload the page to start again; `/home` files remain, but unsaved definitions
are lost.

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
