# wdos Lisp for VS Code

A fork of `cog-lisp/vscode` (MIT, Trey Tomes), rebuilt for **wdos**. It does not
start Pharo, use a cog-lisp image, or depend on the cog-lisp checkout.

This is a **generic wdos/Lisp extension**, not an ELIZA, VADER or Expert editor.
Application examples exercise the runtime and configurable workflows; names,
validators, domain reports and specialized formats belong to projects or optional
companion integrations. See [core scope and phase5 direction](docs/core-scope.md).
Larger projects can own separate extensions and notebook formats/controllers,
reusing supported wdos host facilities without putting their domain semantics
into the generic Lisp extension.

## Features

- `.lisp` syntax highlighting, parentheses, comments, built-in hover and
  completion. Documentation and spelling vocabulary come from wdos's
  `lib/documentation.lisp`, the same source as manual chapter 8.
- [`.lispnb` Lisp notebooks](docs/lisp-notebooks.md): Markdown and ordinary Lisp,
  explicit serialized execution in one isolated compiled VM per notebook,
  streamed text/last values, explicit inline PNG snapshots through wdos capture,
  native cancellation and stale-result status.
  No personal initialization, automatic replay, saved outputs or live graphical/input
  notebook host. Start with [the example notebook](examples/experiment.lispnb).
- Compiler-owned definitions, documentation strings, lexical-scope completion
  and Go to Definition, including dependencies and generated definitions.
- Signature help, Find References and conservative Rename using compiler binding
  IDs. Rename refuses generated/read-only bindings, incomplete indexing,
  ambiguous globals, macro/reflection uncertainty and capture/collisions.
  Syntax-keyword/literal capture is conservatively refused until the compiler
  can prove those edits safe.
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
- Bundled **user manual**, optional Code Spell Checker dictionary, and nine MCP
  editor tools for VS Code's agent: `lisp_check`, `lisp_hover`, `lisp_definition`,
  `lisp_completion`, `lisp_expand_macro`, `lisp_format`, `lisp_references`,
  `lisp_rename`, `lisp_signature`.
- **Rebuild Compiled Runtime** when `wdos.runtimeRoot` points to a wdos checkout.
- **[Run in wdos Preview](docs/application-preview.md)** uses the actual canvas
  Host/input owner and the unchanged compiled Node worker. Fresh read-only
  development and exact production modes are separate; debugger and audio
  activation are explicit.
- **[Configured Test Explorer suites](docs/test-explorer.md)** discover explicit
  Node runner invocations without executing them, serialize selected runs and
  retain bounded output, failure locations, hashes and runtime context.
- **[Controlled benchmarks](docs/benchmarks.md)** reuse explicitly configured
  runners, preserve copied evidence and show measurement scopes without
  automatic retries, comparisons or generalized performance claims.
- **[Inspect/build/preview exact applications](docs/application-packaging.md)**:
  shared authoritative packager preflight, advisory literal dependencies, fresh
  output, complete shipping inventories and captured production previews.
  JSON tooling alone never builds; publishing remains separate and explicitly gated.
- **[Publisher dry-run/live confirmation](docs/publishing.md)** freezes accepted
  shipping files and the configured generic runner. No repository is inferred;
  successful dry-run and separate modal approval gate one live attempt.
  Cancellation cannot roll back an issued remote operation.
- Explicit [project configuration](docs/project-configuration.md), named
  applications, fresh execution profiles, lazy512-file source catalogues and
  visible index/runtime/host status. The compiler's dependency budgets are unchanged.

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
Workspace handles share an 8 MiB owned-buffer budget and a 128-handle limit.
Writes, including sparse writes after seeking, are refused before growing
buffers beyond those limits, rather than failing only on close.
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

The Run File/REPL surface is a **text terminal host**, distinct from the canvas
preview and Tauri desktop:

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
- Legacy workspace indexing is bounded to 200 Lisp files, 4 MiB total and eight
  directory levels, excluding hidden/generated/dependency directories.
  An explicit project config enables a lazy512-file catalogue with bounded
  parsed sources and visible incomplete-coverage refusals.
- Reflection, dynamic imports and macro-generated lexical bindings cannot always
  be resolved statically. Navigation does not guess unknown local identities.
  Formatting remains a conservative, token-preserving editor operation.

## Debugging

Choose **wdos condition/restart debugger** in Run and Debug (or use the supplied
launch configuration). The saved file executes in a fresh compiled VM, with the
trusted workspace writable as `/home`, including normal user init.

Errors and Pause open the real resumable break loop. The Debug Console evaluates
explicit expressions there; **Continue** invokes only an offered `continue`
restart. **wdos: Abort Paused Computation** selects an offered `abort`.
**wdos: Send Debug Input** answers an application input line. Stop/disconnect
terminates the VM and loses unsaved definitions.

Inspection is a bounded, shallow protected snapshot: up to 64 globals, 32 active
file contexts and 64 restart names. It does not automatically evaluate or
recursively print user values. File contexts are **not a call stack**; there are
no line locations, lexical locals, source breakpoints or stepping. Breakpoints
are explicitly unverified and stepping requests fail rather than pretend.
Debug Console expressions can have effects, including file writes.
Automatic Watch/hover evaluation is snapshot-only: a global name may return its
captured value, but arbitrary expressions are rejected without executing Lisp.
Invalid application input leaves the input boundary available for a retry.

## MCP in other agents/editors

The VSIX includes `bin/wdos-mcp.mjs`. Locate the installed extension directory,
or build this source folder, then configure a classic MCP stdio client to run:

```sh
node /absolute/path/to/wdos-extension/bin/wdos-mcp.mjs --workspace /absolute/path/to/project
```

Use Node.js 24+ on the client's machine; no VS Code process is required. The
launcher finds its bundled server/runtime relative to itself, independent of
the client's working directory. `examples/mcp.json` uses the common
`mcpServers` configuration shape; adapt it to your client's documented schema.
`examples/opencode.jsonc` is for OpenCode V2's `mcp.servers`, with
`protocol: "legacy"` to skip its newer protocol probe. Merge only the `wdos`
entry into existing configuration; preserve other servers/settings. Check
`opencode mcp list` after configuring it. No global configuration is changed by
building/installing this extension.

All nine tools use source text and file URIs; positions are zero-based UTF-16.
Checks and macros run in isolated VMs without a writable workspace mount.
`lisp_rename` returns edits, never applies them: the client should review and
apply them against the unchanged source snapshot. Treat macro code as trusted
code even though execution is bounded. This MCP interface is editor tooling,
not remote access to a live REPL or debugger.

The source reader and RPC dispatcher bound pending requests and retained UTF-8
input bytes. Cancellation releases reservations; overflowing document
notifications stop the server instead of silently losing buffer updates.
Editor dependency snapshots honor leading `~`/`~/` and explicit directory
`load` entry points, with unsaved initializer overlays and initializer-relative
siblings. `require` remains file-only.

## Build, test and install

From `src-vscode-ext/`:

```sh
npm ci
npm test
npm run bundle
npm run package
npm run test:package
code --install-extension wdos.vsix
```

`npm run generate` regenerates committed editor metadata from wdos. Bundle and
package run it automatically, verify the compiler fixpoint, and include the
current Wasm seed. Clean staging avoids stale files; a manifest fingerprints
every bundled runtime file and is verified before boot.
Bundle generates/includes the atlas for preview; no site build is required. Changes to
`lib/compiler/` still need `npm run compiler` in the wdos root before packaging.

`npm test` runs editor, compiled runtime, LSP and MCP checks without VS Code.
The root pacing suite also runs them as `--module vscode-ext`, without installing
the extension's npm dependencies.
`npm run test:vscode` additionally downloads/runs VS Code for extension-host
checks (a display or Xvfb is needed). Generated `dist/`, `runtime/`, `manual/`,
dependencies and the VSIX are not committed.
`npm run test:preview` independently validates the real webview with a fresh
profile; physical/native qualification remains separate.

`.github/workflows/vscode.yml` builds/tests/packages a clean checkout separately
from Pages, uploading a downloadable `wdos.vsix` artifact. A `vscode-v<version>`
tag matching this package's version additionally publishes a GitHub release
asset; it does not publish to the VS Code Marketplace. No release is created
by local builds.

After installing an updated VSIX, reload the VS Code window. The extension ID
is `treytomes.wdos`; uninstall with `code --uninstall-extension treytomes.wdos`.
