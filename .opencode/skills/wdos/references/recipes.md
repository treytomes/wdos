# Small wdos program recipes

These are templates, not additional built-ins. Lisp blocks contain source,
without transcript prompt markers. VM paths and host paths are distinct:
save a file in a chosen host project folder, mount that folder as `/home`,
then use its `/home/...` name in wdos. Preserve existing files.

## Reusable program with explicit entry

Save as `square-demo.lisp` in that folder:

```lisp
(define (demo-square n)
  "(demo-square n)
Answers n multiplied by itself."
  (* n n))

(define (demo-main)
  (display (demo-square 12))
  (newline))

(when (main-module?)
  (demo-main))
```

At the wdos prompt:

```lisp
(load "/home/square-demo.lisp")
(demo-square 5)
(run-file "/home/square-demo.lisp")
(compile-file "/home/square-demo.lisp")
(run-file "/home/square-demo.wasm")
```

The first load defines procedures without running `demo-main`. The explicit
call returns `25`; each `run-file` prints `144` and returns the executed path.
`compile-file` returns the output path. Keep `.lisp` source even when distributing
a `.wasm` file. If a file requires siblings, keep the compiled module beside them
or adjust dependencies: nested relative loads use the executed file's folder.

## Interactive tests without halting the VM

Save this next to the first file as `square-tests.lisp`:

```lisp
(require 'test)
(require "square-demo.lisp")

(define-test demo-arithmetic
  (check (demo-square 12) 144)
  (check (demo-square 0) 0)
  (check (demo-square -3) 9))

(when (main-module?)
  (run-tests/report))
```

Run it at the wdos prompt:

```lisp
(run-file "/home/square-tests.lisp")
```

`run-tests/report` prints PASS/FAIL and a summary, returns `(passed total)` when
called directly, and leaves the VM running. The outer `run-file` returns its
path. `run-tests` is a batch runner that **calls exit and halts the machine**.
Do not use it in a session the user wants to keep.

Requiring the suite only registers its tests. Dependencies are cached;
`load` a changed dependency explicitly when working in an existing session.
Use a fresh VM when cached imports or old record types would obscure a result.

## Device programs

Read the complete examples in manual chapter 12 rather than guessing API
signatures. Keep device ownership and presentation scoped:

- `with-console-state` restores caret/style, not text or file changes.
- `with-input-events` restores ownership; handle timeout `#f` and recovery
  before reading key fields or using edge-derived state.
- Bound frame/event loops for unattended checks. Use `wait-frame` for updates
  and `console-flush` before non-yielding work.
- Keep `display-layer` handles local; don't return or globally retain them.
  Layer mode changes and image restore invalidate attachments.
- For HTTP, use chapter 13's response-cleanup pattern. Close the body through
  `dynamic-wind`, check status and enforce a size bound. Do not retry mutating
  requests blindly.

## Validation in this repository

External shell commands below are **not Lisp**. Choose relevant existing checks:

```sh
npm run paces -- --list
npm run paces -- --module main-module
npm run paces -- --module cog-kernel --check "last interactive result"
```

For a new pure-Lisp example, `typeLines` from `tools/cog-transcripts.mjs` can run
forms against virtual `files`, with `compiled: true` for the default worker
runtime and `lib: true` to seed libraries. Its terminal is a recorder: it does
not prove rendered colors, DOM focus or native network behavior. Read the
helper and nearby checks before extending them; don't launch an unrelated
standalone cog-lisp/Pharo image to claim a wdos integration passed.

For implementation edits, use focused paces during development and follow
`AGENTS.md` for `npm run compiler`, `npm run typecheck` and wider validation.
Skill-only documentation does not require rebuilding the compiler or site.
