# wdos Lisp for VS Code

A fork of `cog-lisp/vscode` (MIT, Trey Tomes), rebuilt for **wdos**. It does not
start Pharo, use a cog-lisp image, or depend on the cog-lisp checkout.

## Features

- `.lisp` syntax highlighting, parentheses, comments, built-in hover and
  completion. Documentation and spelling vocabulary come from wdos's
  `lib/documentation.lisp`, the same source as manual chapter 8.
- Compiler-owned definitions, documentation strings, lexical-scope completion
  and Go to Definition, including dependencies and generated definitions.
- Live read diagnostics and **compiled WebAssembly compiler analysis**. Checks
  compile source without executing ordinary top-level forms. Macro definitions
  can run during compilation: checks have their own VM, memory filesystem,
  output bounds and timeout, never the user's running REPL.
- **Run File** executes `run-file` in a persistent compiled wdos REPL. Entry
  guards work; imports resolve relative to their files. **Ctrl+Enter** evaluates
  the selection or top-level form at the cursor in that same VM.
- Integrated terminal REPL, Ctrl+C interruption and resumable break-loop
  commands, explicit restart with a warning about unsaved state.
- Macro expansion with source provenance in an isolated compiled VM, beside the
  source file. Structured results are separate from macro stdout.
- Conservative document formatting: reindent without rewriting tokens, moving
  comments or changing string contents. This is an editor formatter, not the
  Pharo-only `format-source` procedure.
- Bundled **user manual**, optional Code Spell Checker dictionary, and six MCP
  editor tools for VS Code's agent: `lisp_check`, `lisp_hover`, `lisp_definition`,
  `lisp_completion`, `lisp_expand_macro`, `lisp_format`.
- **Rebuild Compiled Runtime** when `wdos.runtimeRoot` points to a wdos checkout.

## Requirements and setup

VS Code 1.90+ and **Node.js 24+** on the extension host's PATH (or set
`wdos.nodePath` to its executable). The runtime uses external Node, not VS Code's
older embedded Node, to support Wasm GC, tail calls and exception references.
MCP registration additionally needs a VS Code version with the MCP API.

Open a local workspace and trust it before running Lisp or compiler macros.
Untrusted workspaces receive only offline editing/help. Disable the old cog-lisp
extension in this workspace if it also claims `.lisp` files.

The VSIX bundles wdos's runtime, compiler, libraries and manual. No running
browser, Tauri installation or source checkout is needed. To develop against
another build, set `wdos.runtimeRoot` to the wdos checkout and rebuild its compiler
as described by `AGENTS.md`. Restart an existing REPL after changing settings.

## Files and session state

The selected workspace folder is mounted as writable **VM `/home`** in run/REPL
sessions. A program can create, replace or delete files there; run trusted code
and keep backups. `/tmp` is memory-only; system files remain protected by wdos's
normal user-view permissions. Symlinks are not mounted, and host file reads and
writes are limited to 4 MiB per file. Additional workspace folders have separate
identities: restart before changing the folder used by a REPL.
Writable memory mounts share an 8 MiB quota, with 4 MiB per file and bounded
node/handle counts, so an analysis macro cannot exhaust the host by growing `/tmp`.

The normal boot loads `/home/init.lisp` in trusted interactive sessions. Compiler
analysis does not run user init or mount the host filesystem. It follows literal
sibling/library imports in a bounded source snapshot, overlays unsaved buffers,
and invalidates changed files and their dependants. Source mode installs only
procedure/record declarations and literal macro-helper data; ordinary initializers and
program forms are not run. `wdos.analysisMode` can instead select the compile-file
(`module`) context. Dynamic imports are not guessed.

The REPL reuses wdos's trusted symbol snapshots for **Ctrl+Space** completion and
the shared token helper for **Ctrl+Left/Right**. Application and continuation
input never inherit completion. An application `read-line` keeps its original
evaluation request pending; debugger suspension is reported separately.

`run-file` runs programs with `(when (main-module?) ...)` guards, unlike the
desktop app's older file-opener `load` convention. `require` remains cached in
the persistent REPL. Save/restore and explicit `compile-file` use the real wdos
runtime. Restart discards unsaved definitions and `/tmp`, not workspace files.

## Host differences and limits

This is a **text terminal host**, not the browser canvas or Tauri desktop:

- Ordinary output and console state/cell operations run against wdos's text
  display. Program layers are available to Lisp, but browser-style composited
  rendering is not reproduced in the terminal.
- The host advances frames at approximately 60 Hz; dimensions derive from the
  terminal grid (8×12 logical CSS pixels per cell). This is host geometry, not a
  measurement of the browser page.
- Terminal key input cannot provide genuine physical key releases/held-key
  state. Raw key events are synthesized down/up. Use the browser for games or
  focus/recovery behavior requiring physical keyboard semantics.
- No `/dev/net`, native audio, native text/IME proxy, folder picker or browser toolbar.
- Reader occurrences and compiler failures carry source spans, converted from
  scalar offsets to VS Code's UTF-16 coordinates. Macro-produced syntax inherits
  its use site's provenance; generated identifiers may not have a literal token.
- Workspace indexing is bounded to 200 Lisp files, 4 MiB total and eight
  directory levels, excluding hidden/generated/dependency directories.
- Reflection, dynamic imports and macro-generated lexical bindings cannot always
  be resolved statically. Navigation does not guess unknown local identities.
  Formatting remains a conservative, token-preserving editor operation.

## Build, test and install

From `src-vscode-ext/`:

```sh
npm ci
npm test
npm run bundle
npm run package
code --install-extension wdos.vsix
```

`npm run generate` regenerates committed editor metadata from wdos. Bundle and
package run it automatically, verify the compiler fixpoint, and include the
current Wasm seed. Clean staging avoids stale files; a manifest fingerprints
every bundled runtime file and is verified before boot.
No font atlas/site build is needed for this terminal host. Changes to
`lib/compiler/` still need `npm run compiler` in the wdos root before packaging.

`npm test` runs editor, compiled runtime, LSP and MCP checks without VS Code.
The root pacing suite also runs them as `--module vscode-ext`, without installing
the extension's npm dependencies.
`npm run test:vscode` additionally downloads/runs VS Code for extension-host
checks (a display or Xvfb is needed). Generated `dist/`, `runtime/`, `manual/`,
dependencies and the VSIX are not committed.

After installing an updated VSIX, reload the VS Code window. The extension ID
is `treytomes.wdos`; uninstall with `code --uninstall-extension treytomes.wdos`.
