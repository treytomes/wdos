---
name: wdos
description: Use the wdos console and its cog-lisp dialect; write, run, compile, test and debug wdos Lisp programs; work with files, images, startup, console layers, keyboard input and desktop networking. Consult the project's user manual before choosing APIs or applying generic Scheme/Common Lisp advice.
---

# wdos: manual-first Lisp assistance

Use this skill for operating wdos, explaining its Lisp, and developing programs
that run inside it. For changes to the implementation, also follow the project's
`AGENTS.md`; this skill is not a replacement for the contributor guide.

## Locate the sources

This skill lives at `.opencode/skills/wdos/`. The repository root is `../../../`
relative to this directory. Resolve paths from that root, not from an assumed
working directory. Paths starting with `/home`, `/lib` or `/dev` below are
**wdos virtual paths**, not paths on the agent's Linux machine.

1. Read `../../../docs/manual/README.md` for the current chapter index.
2. Read `references/manual-map.md`, then the relevant local manual chapter.
   Read only the sections needed; search the large glossary for specific names.
3. Verify exact procedure names, signatures, results, required libraries and
   host restrictions in `../../../docs/manual/08-glossary.md`. Its source is
   `../../../lib/documentation.lisp`, also used by the running documentation API:

   ```lisp
   (display (documentation 'compile-file))
   (documentation-category 'compile-file)
   (documentation-categories)
   ```

4. If the documentation is unclear, inspect the corresponding `lib/` code and
   focused pacing checks. Distinguish documented behavior, observed behavior
   and a proposed feature. Report discrepancies rather than silently assuming
   another Lisp's semantics.

Use the local manual for this checkout; the published manual may describe a
different build. The published entry point is
<https://treytomes.github.io/wdos/docs/manual/> when local files are unavailable.
Do not fetch the web copy unnecessarily. Cite the relevant manual file/section
in explanations of non-obvious behavior.

## Workflow

1. Establish the target: browser/PWA or Tauri desktop; default compiled prompt
   or experimental reference prompt (`?kernel=cog`); existing session or fresh
   VM; how the user's source folder is mounted. Ask only when a difference
   affects the solution.
2. Choose the smallest supported API after reading the manual. Start with a
   finite, reproducible example. Use `references/recipes.md` for file and test
   structure, and the manual for device-specific examples.
3. Keep reusable definitions separate from execution. Use `require` for
   dependencies, `load` to refresh definitions, and `run-file` to start guarded
   programs. Put `(when (main-module?) ...)` at file top level; no procedure
   named `main` is called automatically.
4. Validate in the target wdos runtime when available. Pure Lisp checks do not
   prove browser presentation or desktop device behavior. For headless
   integration, reuse the existing repository harness or committed headless
   runner, `node bin/wdos.mjs script.lisp`. See the testing notes in the recipes.
5. State what ran, which evaluator/host was used, and what remains unverified.
   Provide runnable Lisp without transcript `>` markers; label external shell
   commands separately. Never claim an example was executed when only reviewed.

## Dialect guardrails

- wdos is a DOS-style environment, **not MS-DOS or an x86 emulator**. Its shell
  is Lisp: `(ls)`, `(cd "/home")`, `(cat "notes.txt")`, not DOS/Bash commands.
- cog-lisp is Scheme-like, with exact unbounded integers and rational division,
  hygienic `syntax-rules`, non-hygienic `define-macro`, generalized `set!`,
  parameters, records, hash tables, and Common Lisp conditions/restarts.
  Only `#f` is false; `'()` is true. Keywords such as `:output-file` evaluate
  to themselves. Do not assume every R7RS or Common Lisp facility exists.
- `call/cc`, bytevectors and promises are not available. Common Lisp aliases
  such as `defun`, `setf` and `unwind-protect` require `(require 'cl)`.
  Prefer documented Scheme-style forms unless that dependency is intentional.
- Libraries add global names, not namespaces. `require` is cached; loading a
  record definition again creates a new type, whose predicate rejects old
  instances. Records compare by identity; use `color=?` for color channels.
- `display` writes ordinary output with no automatic newline. It is never a
  layer selector. Use `display-layer` for handles and `console-*` for the console;
  ANSI strings and the removed `/dev/console-ctl` are not control APIs.
- `_` holds the last printed interactive result. Unspecified results and
  errors leave it unchanged; results inside loaded files do not update it.
  Do not return opaque layer handles to the prompt and accidentally root them
  in `_`.

## State and capability guardrails

- Keep persistent work under VM `/home` or an available mounted folder; check
  the actual home backend first. `home: memory only` is not persistent. `/tmp`
  is ephemeral; system `/etc`, `/bin`, `/lib` and `/usr` are read-only.
  Paths are case-sensitive. Relative nested loads resolve from the active
  file's directory, not necessarily the current directory.
- `/home/init.lisp` contains ordinary setup forms and loads after system init.
  Boot enters available `/home`; warm mounts do not force a directory change.
  Do not overwrite an existing init file or `.wdos.json` to install a recipe.
  JSON settings use `"tab-width"`; `*env*` uses symbol keys such as `'tab-width`.
- `restore` replaces the session and can restore written files; it is not a
  merge or a harmless preview. Reboot loses unsaved definitions; `exit` halts
  the machine. Explain these effects before using them on the user's session.
  Preserve source and backups; images/modules depend on runtime compatibility.
- Images are supported by the compiled prompt. Close live terminal/network
  ports first. Opaque graphics handles, including stale ones, cannot be
  reachable from an image. Keep them local and reacquire after mode changes or
  restore. Images do not preserve screen contents, input queues or active waits.
- Console/text-layer coordinates are zero-based cells, column then row.
  `display-size` is whole CSS pixels, not cells or DPR-scaled backing pixels.
  Use `with-console-state` for temporary presentation, scoped input for keys,
  and `wait-frame` for animation. Flush before long non-yielding computation.
- New keyboard programs should use `with-input-events` with
  `input-read-event`, exact `input-event-matches?` and recovery handling.
  Legacy raw scopes use `console-read-event`. Never mix competing readers;
  guard `#f` timeout results and bound unattended waits/loops.
- Public Lisp graphics expose off/solid-color/text/pixel/tile/sprite layers; layer 3
  is protected console text. Pixel signatures and native clipping/limits are in
  manual 12; owned bitmap/sprite APIs and lifetimes are documented there too.
  Tile maps/owned tile sets and narrow CPU compose-image are in manual12;
  F7 owned make-display/install-display!/resize/uninstall/release and portable
  CPU captures are documented in manual12; text capture needs actual CPU atlas
  data. Consumers retain snapshots, not live display dependencies.
  Host demos alone do not certify physical rendering.
  Line/debugger input suppresses program overlays, not their contents.
  General pointer/wheel and opt-in Unicode text/composition/replacement input
  are implemented. Finite audio clips and tracked voices are implemented;
  pure seeded synthesis requires `(require 'audio-synth)`. OS clipboard
  query/read/write APIs require explicit `(require 'clipboard)`; see manual12
  "OS clipboard text". Tauri is automatic, browsers need a genuine external
  operation action and engine permission. Real OS tests require separate consent.
  Native REPL Ctrl+V/Meta+V/Shift+Insert stages one bounded multiline block until
  Enter (Shift+Enter adds LF). Ctrl+C/Meta+C copies editable input, not output;
  4096 UTF8 bytes/65536 visual cells, no application/debugger paste or IME editor.
  See manual2 "Copying and pasting at the REPL". Never simulate pasted key events.
- Drawing beyond the native shapes: pixel layers also have `draw-circle`,
  `fill-circle`, `draw-arc`, `draw-bezier` and `draw-thick-line`, and
  `rgba->image` makes an owned image from computed RGBA bytes (manual 12).
  `(require 'raster)` draws anti-aliased paths, fills and strokes into
  off-screen rasters, then `raster->image` (manual 19). `(require 'svg)` reads
  standard SVG files, such as `/usr/images/*.svg`, within a stated subset and
  refuses anything else at load; `svg-render` and `svg->image` draw them, with
  `'id` for one layer or frame and `'view-box` for one cell (manual 20).
  `(require 'xml)` reads any XML into SXML lists (manual 18). Render at load
  time, keep the images, and release them; in the reference evaluator one
  typed line journals at most 256 calls, so long animations belong in the
  compiled prompt.
- Supported networking requires Tauri and the compiled evaluator, plus
  `(require 'net)`. Use `net-request`, not the currently problematic URL
  shorthand through ordinary Lisp ports. Check HTTP status, bound buffering,
  close response bodies on unwind, and distinguish JSON/NDJSON/SSE framing.
  It is text-oriented, bounded HTTP I/O, not raw sockets or a binary downloader.
  Keep downloaded data untrusted; never automatically `load` a remote reply.
- No full built-in text editor is available yet; the console-ui demo has a
  bounded multi-line `ui-text-editor` control and explicit Open/Save workbench.
  Native paste ingress belongs to
  opted-in application TEXT scopes, not the ordinary CP437 prompt. For
  substantial code, edit a host file and mount its folder rather than simulating
  paste or assuming the agent's filesystem is already visible inside the VM.

## Diagnose without destroying state

Read manual chapters 6 and 7 before recommending a reset. Distinguish an
unfinished form, pending input/frame/network read, paused break loop, and an
intentionally halted VM. The compiled prompt offers resumable restarts; the
reference evaluator does not retain the same nested debugger. Choose from the
restarts actually offered. `continue` retains suspended scopes; `abort` unwinds
cleanup. A `guard` does not swallow Host+C (Right Ctrl+C by default). Ordinary
Ctrl+C/Ctrl+Z remain application Copy/Undo keys; terminal CLI SIGINT is unchanged.

Do not apply generic browser-cache deletion or session restore as the first
fix. Protect persistent files and unsaved definitions, and reproduce with a
small example before changing user configuration.
