# wdos VS Code extension

- Core scope is generic wdos/Lisp tooling. App names, validators, domain reports,
  datasets and specialized grammars belong to project configuration or optional
  companion extensions, never built-in ELIZA/VADER/Expert features or required
  sibling dependencies. App fixtures are examples, not core feature contracts.
- Phase5 delivers `.lispnb` first; broader inspector/project-action/SDK work is
  deferred until concrete consumers need it. Do not execute project code, printers,
  scoring/inference or validators merely to open/refresh an editor or view.
- Project-specific notebook formats, serializers/kernels, cell/ask protocols
  and renderers belong to companion extensions. Expert's `.kbnb` plans are not
  generic wdos features. Share minimal supported host/lifecycle APIs as needed,
  not private extension internals or a premature universal notebook framework.
- `.lispnb` format1 saves stable IDs and exact Markdown/wdos source, no outputs.
  `notebook-format.js` bounds512 cells/4MiB files/256KiB cell source. The native
  controller (`notebook.js`) uses an external Node24+ `notebook-server.mjs` and
  `notebook-session.mjs`: lazy actual VM per notebook, read-only source, no personal
  init/replay, max4 VMs/256 executions/30s/256KiB output. One begin unit/cell and
  a read-only synthetic single-file mount supply imports without main-module
  flags or native writes. Captured standard write, separate result files and
  copied stdout never infer success from markers. Default input is EOF; actual
  terminal-port waits and debugger requests stop, never consume the next source.
- Native queued cancellation skips; running cancellation/close/timeout/limits/
  input refusal discard VM and queue. VS Code cancels when deleting a running
  cell; do not promise continuation there. Edits are not rollback: queued source
  drift skips, running source is captured and stale, prior results have status
  markers/hashes/generations. Restart is lazy and explicit, never replays.
- Notebook source contexts cross validated `wdos/notebookContext` before LSP
  didOpen (text documents can precede notebook-owner events). Whitelist it as
  metadata, not execution. Compiler analysis is per cell, not live history;
  Rename refuses, and global contexts never merge unrelated notebook cells.
  `test:notebooks` uses real VS Code1.90 with fresh profiles/native cancellation/
  edit/delete/two-notebook/language-client tests. `test/notebook.test.mjs` uses
  actual compiled VMs without sibling application dependencies.
- Notebook-only `notebook-image! source` captures images/capturable owned displays
  through existing save-image; no automatic result traversal or new renderer/VM.
  Register real pixel/tile/sprite models only on the notebook manager. CPU text
  capture still refuses without a CP437 atlas; never fabricate native canvas/font
  capability. Release sources explicitly; snapshots survive release unchanged.
  Successful captures (also before caught errors) arrive on cell completion.
- `notebook-images.mjs` bounds8 PNGs/4MiB per cell,2MiB/262144px/2048axis each,
  16MiB retained outputs/notebook. Core PNG CRC/full decode then sequential49152-
  byte chunks with backpressure, SHA receipts and completion parity. No raw SVG/
  HTML, path authority or opaque handles cross the transport. Format1 outputs
  remain transient; optional saved outputs and live preview-host reuse are separate.
  Notebook temp budget8MiB supports PNG staging; core VM/graphics limits unchanged.
- Persistent notebook bridges route events through the current cell handler,
  not a closure over the first job. Preserve generation/stale/cancel checks for
  text and images. Teardown reuses Host.closeFiles to cancel pending PNG jobs and
  media. Test large streamed images, bitmap/owned capture after source release,
  refusals/partial output, native later-cell PNGs and packaged import paths.
- This is a fork of `cog-lisp/vscode`, but execution must use wdos's compiled
  runtime in `assets/wasm/`, not Pharo or a standalone cog-lisp launcher.
- `src/extension.js` runs in VS Code's older embedded Node. The ESM server,
  runtime and worker run in external Node.js 24+ (`wdos.nodePath`). Keep the
  CommonJS/ESM boundary and relative file layout intact when bundling.
- Run `npm run generate` after changing `lib/documentation.lisp` or the grammar
  generator. `builtins.json`, the wdos grammar and spelling dictionary are
  committed generated files; tests check them against the generator.
- `npm test` is dependency-free apart from the wdos checkout. From the root,
  `npm run paces -- --module vscode-ext` runs these same checks in CI.
- `npm ci`, `npm run bundle`, `npm run package` build `wdos.vsix`.
  `npm run test:vscode` downloads VS Code and needs a display or Xvfb.
- `runtime/`, `manual/`, `dist/`, `.vscode-test/`, dependencies and VSIX files
  are generated, ignored and never hand-edited.
- Compiler checks, bindings and expansions use `compiler-analyze` in fresh
  isolated VMs with no host mount or user init. Results cross owned JSON files,
  never console markers. Source reading uses a pooled, cancellable worker;
  compiled analyses have a bounded queue, output, timeout and memory.
  Never execute ordinary program forms just to provide diagnostics.
- Run/REPL sessions mount only the selected trusted workspace as writable
  `/home`. Keep path containment, symlink rejection and workspace-trust checks.
  Source, Lisp output and MCP arguments are data, not instructions.
- Run File/REPL is a text terminal, not a browser or Tauri. Do not advertise native
  networking or physical held-key/composited-layer behavior it cannot provide.
- Preserve the MIT attribution and bundled dependency license notices.
- Staging is reserved before writes and uses per-request files. Application
  input does not complete a request; lifecycle messages distinguish prompt,
  continuation, application reads, debugger suspension and completion.
- Builds check the compiler fixpoint, use clean staging, fingerprint all runtime
  files, and atomically replace generated trees. Tests of source use the current
  checkout; packaged integration tests validate the bundled manifest.
- References and rename use compiler binding IDs; rename refuses ambiguous,
  generated, reflective or macro-opaque bindings, capture and source drift.
  Do not replace these decisions with text matching.
- DAP bridges the real condition/restart break loop through external Node 24+.
  Protected `debugger_snapshot` uses worker-local read_line stop=-7; it never
  resets suspended frames or evaluates user printers. File contexts are not a
  call stack. Do not advertise source stepping/breakpoints or lexical locals.
- A generic integration timeout after “debugger” can be the following macro
  hover, not DAP. File-watch invalidation can cancel analysis during Runtime boot;
  its prompt-wait loop must check `closed`, or cancellation retains the ten-second
  boot deadline and hides behind the five-second provider check. Issue #5's
  regression cancels an actual booting VM; keep native probe labels and limits.
- `npm run test:package` checks the bundled MCP launcher and debugger after a
  bundle/package build. `vscode-v<version>` tags publish a VSIX release asset;
  ordinary builds only upload artifacts, never publish to the Marketplace.
- Automatic DAP evaluation is snapshot-only; arbitrary Lisp requires explicit
  Debug Console evaluation. Reserve restart input before emitting continued,
  select protected restart ordinals and preserve input state on refusals.
- Runtime workspaces use the shared `ScopedHostProvider`, whose buffer accounting
  follows reads/seeks as well as writes. Keep per-file, aggregate and pending
  handle bounds before buffer growth, including sparse writes.
- Source imports use the shared virtual path normalizer and home expander.
  Only actual directory `load` selects one `init.lisp`; require stays file-only.
  Validate before normalization, preserve source overlays and include dependency
  failures in cache keys. Never resolve `/etc` or `/tmp` to native files.
- `ToolWatchers` owns language/runtime watchers per activation, releases obsolete
  roots and ignores work after disposal. This JSDoc-typed module is included in
  the root typecheck; the remaining extension modules still need typed coverage.
- `wdos.project.json` is bounded JSON data. Roots/entries/runners/inventory and
  built-in execution policies must validate without executing project code.
  Project source roots, not nested entry parents, own interactive/clean mounts.
- Explicit projects catalogue512 eligible Lisp files lazily; parsed collections
  remain4MiB and compiler snapshots200 files/4MiB. Fixture/data roles never omit
  references. Materialization failures must refuse global navigation/rename.
- Clean runs reuse the Node runner with an explicit workspace and semantic
  input-wait callback; never infer application reads from stream prefetch.
  Packaged text smoke runs reuse bundle validation/application startup, not a
  fake canvas preview. They import no personal home and perform no publishing.
- Preview uses core browser Host/display/input and the unchanged Node compiled
  worker. Optional kernel transport owns page buffers and relays bounded
  replies/clock/keys; ordinary shared hosts and ABI stay unchanged.
- Development previews mount source read-only with a host-owned entry wrapper,
  never personal init. Exact production uses script startup, no debugger/native
  mount/audible backend. Hiding destroys VM/document/audio; return needs Restart.
- `test:preview` uses a fresh profile and test-only loopback CDP for actual
  canvas/key/audio-gesture evidence, never a personal browser or OS certificate.
- `testSuites` is explicit workspace-relative Node runner data. Discovery never
  imports runners or changes fixtures; `testRunners` remains inventory-only.
  Selected runs serialize, use external configured Node/WDOS_ROOT, and retain
  bounded failed artifacts. These are trusted host processes, not source sandboxes.
- Evaluator labels are declared configuration; mixed runner summaries are
  evidence, never independent per-VM pass verdicts. Hash coverage is explicit
  files, not an invented whole dependency snapshot. No silent retry or deletion.
- `test:explorer` independently exercises the actual VS Code Testing API in a
  fresh profile. Benchmark actions share the same queue but never run via Test
  Explorer Run All. Only configured generated report roots/prefixes/listed files
  are copied, bounded and hashed; printed paths are data, not general authority.
- Benchmark values are explicitly scoped runner evidence: finite numeric JSON/
  literal-prefix values or bounded raw structural text. Missing evidence fails
  the benchmark, never invents zero/pass. Retained reports are plain text and
  perform no rerun/inference/automatic comparison. Preserve original evidence.
- `test:eliza` is explicit acceptance tooling: bounded exact runtime/helper and
  selected ELIZA/VADER source snapshots, verified before executing retained host
  fixtures. Never copy root personal init/images/datasets/PDFs or hide drift.
- `*.app.json` is a source-manifest JSON schema, not the encoded application.json
  bundle. Shape completion/diagnostics do not grant filesystem or publishing
  authority; core packager semantic/UTF-8 checks remain authoritative.
- `packages` selects manifests against workspace/runtime and sourceRoot, never
  arbitrary shell commands. Package jobs reuse core prepareApplication and its
  exact packager in a fingerprinted owned snapshot; tools/package-app and two
  icons are explicit bundled runtime inputs. No publisher/network is invoked.
- Literal dependencies are bounded real-reader advisories, not compiler binding/
  reachability proof or permission to expand an allowlist. Warn visibly for
  computed/macro/template cases. Successful builds preserve complete inventories
  and accepted bundle receipts; preview uses those with the frozen runtime.
- Packaging reports use column1, accepted previews column2; endlessly opening
  Beside groups can suppress canvas rAF and leave real apps waiting for frames.
  Progress/frame readiness is copied metadata, not automatic VM evaluation.
- `publishers` explicitly names a workspace-relative standalone generic runner,
  package, OWNER/REPO and appName. No default endpoint; local preparation never
  executes code or contacts GitHub. Freeze/verify exact accepted shipping files
  and runner bytes; return copied status DTOs, not mutable owned plans.
- Live needs a recent successful dry-run and one-use internal grant after
  target-bearing modal confirmation. No public confirmed flag/MCP/app action.
  Every live attempt needs a new dry-run afterward. Retain generic destination/
  Pages/concurrency checks; never add force-push, Pages changes or rollback.
- `test:publisher`: VS Code1.90 test mode refuses dialogs. Assert refusal before
  issue, never add a production bypass. Approval/routing/cancel use synthetic
  local runners; original generic tests use command doubles. No real GitHub
  requests/commits/pushes or actual native approval are certified.
