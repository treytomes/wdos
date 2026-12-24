# VS Code extension roadmap

Evolve `src-vscode-ext/` into a **generic wdos/Lisp development workbench**.
`../lisp-wdos` applications and validation workflows are practical examples,
not built-in feature contracts or required project dependencies.
wdos remains the single runtime authority: no parallel interpreter, renderer,
NLP engine or domain-validation implementation.

Remaining work is tracked in GitHub:
[#27 — VS Code extension roadmap index](https://github.com/treytomes/wdos/issues/27),
with the `vscode-ext` label. The issue links below replace the remaining local
checklists; GitHub owns their work status. This migration is not implementation
approval or completion. Completed checklists and historical evidence are retained.

Core features are Lisp editing/compiler tools, runtime/debugger/value inspection,
console/graphics preview and configurable test/build/publish workflows. Application
names, file types, validators, reports, datasets and domain policies belong to
project configuration or separate optional integrations. Do not build ELIZA,
VADER or Expert commands, grammars, scoring, inference or authoring models into
the extension. Existing app fixtures remain useful acceptance examples.

## 1. Project configuration, execution and indexing

- [x] Define explicit project configuration for the runtime checkout, source
  root, application entries, test runners and code/fixture/data inventories.
- [x] Add interactive, clean-test and packaged-application execution profiles.
  Make initialization, writable mounts and session lifetime explicit.
- [x] Preserve project-root mounts for sibling dependencies, including
  ELIZA/VADER and word-bag's `data-table.lisp`; do not blindly launch deeply
  nested files with a narrower CLI mount.
- [x] Add lazy package indexing and visible coverage/incomplete-index status.
  At planning time, lisp-wdos has 210 Lisp files against the extension's
  200-file index limit. Separate host indexing policy from VM analysis budgets;
  do not silently omit references or weaken safe-rename guarantees.
- [x] Display the selected runtime fingerprint and host capabilities.
- [x] Validate this configuration against lisp-wdos's ELIZA, Expert and
  word-bag layouts without changing its personal `init.lisp`.

Implemented with bounded `wdos.project.json`, schema/example configuration,
named run/status/reload commands and lazy512-file catalogues. Parsed sources
remain4MiB per collection; compiler snapshots remain200 files/4MiB. Clean runs
reuse the authoritative Node runner with a project-root mount. Packaged runs are
exact-bundle **text-host smoke runs**, not the graphical preview in phase2.
Runtime/core merge work temporarily blocked the normal packaging gate; a
reference-bootstrap isolated snapshot passed the real VS Code project
reload/fresh-run checks, and normal working-tree packaging later passed after
the concurrent runtime work was updated. System inotify exhaustion required explicit reload;
automatic filesystem notifications remain environment-dependent.

## 2. Real wdos application preview

- [x] Add **Run in wdos Preview**, using a VS Code webview with the actual
  compiled worker, canvas renderer and input system.
- [x] Reuse wdos host services and standard libraries rather than reproducing
  console UI, graphics or input behavior inside the extension.
- [x] Default to a fresh isolated VM, with explicit source-root mounting and
  no automatic personal initialization or dataset writes.
- [x] Expose restart, interrupt and the existing condition/restart debugger.
  Do not advertise source stepping or breakpoints without runtime support.
- [x] Keep development preview separate from production packaged-app preview:
  their initialization, storage, failure and debugger policies differ.
- [x] Require genuine user activation for preview audio, with bounded cleanup
  on stop, disposal and loss of the relevant host lifecycle.
- [x] Test ELIZA chat/authoring, console dialogs and a finite graphics example.
  Webview tests do not certify physical browser/Tauri input or audio behavior.

Implemented with the unchanged compiled Node worker and actual browser
Host/renderer/input, because VS Code1.90 webviews lack SharedArrayBuffer.
The independent `test:preview` covers actual pixels/keys, debugger actions,
exact bundles, genuine no-tone audio activation and hide cleanup, modal ownership
and optional staged ELIZA chat/authoring. The older combined DAP/project-run
integration has intermittent stalls, recorded separately rather than skipped.
The existing debugger integration blocker is tracked in
[#5](https://github.com/treytomes/wdos/issues/5), also tagged `vscode-ext`.
Cold ELIZA/VADER starts have taken40–54 seconds through the external relay;
full application/console-UI test startup is bounded at60 seconds. Small fixtures
and interactive debugger actions retain20-second deadlines.

## 3. Test Explorer and controlled experiments

- [x] Integrate existing Lisp suites and `lisp-wdos/dev/nlp/` runners with
  VS Code's Test Explorer; do not replace their independent reference fixtures.
- [x] Discover explicitly configured suites/files and support selected runs.
  Start with ELIZA, VADER, lemma/POS, delivery and Expert.
- [x] Present compiled and reference evaluator results separately, including
  unsupported cases and failures rather than treating them as equivalent hosts.
- [x] Report assertion locations when available, and retain runner output,
  runtime fingerprints and source hashes.
- [x] Serialize expensive suites and provide bounded cancellation/cleanup.
- [x] Add benchmark actions around existing controlled runners, showing timing,
  memory and structural counters with their workload and runtime context.
- [x] Preserve failed experiments; never retry silently or turn a scoped
  improvement into a general performance/native-certification claim.

Initial slice: `testSuites` exposes explicit Node invocations in Testing,
without executing discovery. Selected runs serialize and retain stdout/stderr,
status, wall time, explicit file hashes and runtime fingerprint; failure locations
are attached when present. Mixed runner summaries remain labeled evidence,
not independent VM verdicts. `test:explorer` independently checks the real VS
Code API. The lisp-wdos example declares existing ELIZA/VADER/lemma/POS/delivery/
Expert runners. Controlled benchmark actions now share the bounded queue but
never run in Test Explorer Run All. They retain original/copied report evidence
and declared measurement scope; missing metrics fail, with no retry or general
performance claim. Backward-8 compiled/reference and compiled rete-8 structural
attribution have passed actual retained-runner checks. Broader suite/unsupported-
host handling now uses explicit skipped reasons, never pass. Actual lemma,
Expert names, VADER, POS and delivery checks pass in the selected VMs. Full
ELIZA returned successful summaries but its207-second run is retained as failed
because runtime/input hashes changed; no retry or override. A later runtime-only
snapshot also correctly failed when ELIZA source/docs changed. Both records are
preserved. The explicit `test:eliza` runtime-and-selected-source snapshot then
passed the full retained suite, CLI/console/debugger/image checks in202 seconds:
`/tmp/opencode/wdos-eliza-acceptance-sY0DPv/records/run-sZBufo/result.json`.
This closes phase3's practical adapter acceptance, not native OS certification.

## 4. Package, inspect, preview and publish

- [x] Add schema completion and validation for standalone application manifests.
- [x] Validate listed entry points, dependencies, data files and notices using
  wdos's existing exact-allowlist packager.
- [x] Explain missing literal dependencies without automatically broadening the
  allowlist or copying the whole project/personal home.
- [x] Build into a fresh output directory and offer local packaged-app preview.
- [x] Show the exact shipping inventory, runtime fingerprint and license notices.
- [x] Integrate lisp-wdos's generic publisher as an explicitly configured action.
  Keep publishing dry-run separate from packaging/local preview.
- [x] Require explicit confirmation for commit/push, with an explicit repository
  and the publisher's existing destination/concurrency safety checks.
- [x] Demonstrate the complete ELIZA edit/test/package/preview workflow without
  publishing anything automatically.

`packages` now exposes shared core prepareApplication inspection, real-reader
literal advisories, fresh exact packaging, complete inventories/notices and
captured-bundle/frozen-runtime production preview. Node jobs are bounded,
cancellable and serialized against tests/benchmarks; no publisher is called.
`test:packaging` and actual `test:package-eliza` pass. The latter edits only a
scratch comment, runs compiled EOF, preserves ELIZA/VADER allowlist/notices and
reaches real chat with observed page ticks. Reports/preview use fixed columns;
the former endless Beside layout suppressed rAF and stalled the app.
Publisher integration now uses explicit runner/package/repository/appName data,
local exact shipping/runner snapshots, modal dry-run network consent and a recent
successful dry-run plus one-use live commit/push grant. Generic destination/Pages/
concurrency checks are unchanged. No default repo, no automatic retry/rollback.
VS Code1.90 extension tests refuse dialogs: preserve/test that boundary, never
bypass it. Synthetic approval/routing/cancel and seven original generic offline
safety tests make no real GitHub calls/commits/pushes. Authenticated deployment
and actual modal approval remain explicit user operations, not certification.
Phase4 implementation is complete with these limits.

## 5. Generic Lisp authoring and inspection

### 5a. Lisp notebooks — first implementation slice

- [x] Add a versioned `.lispnb` format and VS Code notebook serializer/controller
  for Markdown and ordinary `wdos` Lisp cells. Keep source/narrative portable;
  do not serialize VM images, opaque resources or implicit executable metadata.
- [x] Give each notebook a fresh isolated compiled VM with shared definitions
  across its explicitly executed cells and one cell running at a time. Opening
  never executes cells or personal init; restart does not replay cells.
- [x] Record actual execution order, stream output/results/errors through the
  real runtime and define interruption/cancellation/restart/close semantics.
  Re-execution may change state; deletion/editing is not rollback.
- [x] Preserve notebook source locations/import context and ordinary Lisp cell
  evaluation semantics. Cells are not implicitly `run-file` main modules.
  Input requests must never consume later cell source.
- [x] Start with bounded text/standard-value outputs and isolated per-cell
  compiler/dependency diagnostics. Runtime receipts retain cell/source identity
  and synthetic load path; condition reports do not invent precise source spans.
- [x] Add independent generic fixtures and actual VS Code tests for round trips,
  two-notebook isolation, multiline/order, native queued/running cancellation,
  restart, stale edits/deletion, transient outputs and notebook language context.
- [x] Add explicit inline image/display snapshots through existing wdos
  rendering/capture and standard VS Code PNG outputs—not a second renderer/VM.
  Keep source ownership, bounds, generation/stale status and specialized notebooks
  project-owned; no capture merely to paint/refresh a view.
- [#28: Define optional saved PNG and text outputs for Lisp notebooks](https://github.com/treytomes/wdos/issues/28)
- [#30: Define single-VM interactive graphics for Lisp notebooks](https://github.com/treytomes/wdos/issues/30)

Format1 fixes stable IDs,512 cells/4MiB files/256KiB source and transient outputs.
Lazy compiled sessions have read-only source/no personal init, four live VMs,
256 executions/30s/256KiB output. Default input is EOF; live terminal/debugger
requests stop and cancel the queue. One begin unit and a synthetic source mount
preserve ordinary imports, not `run-file` main flags. Changed queued cells skip,
running edits produce stale captured-source receipts. Native deletion cancels a
running cell and discards the VM; completed deletion is not rollback. Restart
never replays. See `src-vscode-ext/docs/lisp-notebooks.md`.

Inline snapshots add notebook-only `notebook-image!`, existing save-image/CPU
display models, separate validated PNG receipts and bounded chunks with real
backpressure. Eight PNGs/4MiB per cell,2MiB/262144px each,16MiB retained/notebook;
temporary storage8MiB, unchanged core graphics/VM budgets. Sources can release
after capture; borrowed/stale/oversized/unsupported sources refuse visibly.
Owned text capture still requires CPU CP437 support (not faked here). The example
notebook includes a plot. Format1 image/text outputs remain transient.

Validation: sixteen headless notebook checks cover bitmap/owned-pixel snapshots,
released-source immutability, captured
partial output, dimensions/count/byte refusals, malformed/reordered/incomplete
transport and multi-megabyte external chunks pass in actual compiled hosts.
The native VS Code image run displayed multiple PNGs in later cells of one VM.
Current root typecheck passes. The broader headless run passed101 checks; its existing
optional sibling-application check currently fails at the expected multiple
literal dependencies for `lisp-wdos/nlp/eliza/init.lisp` (imports now occur under
conditional preparation). That unrelated fixture/project was left untouched,
so this is not a claim that unfiltered `npm test` or the pacing module is green.
The previous basic notebook VSIX was rebuilt locally. Final snapshot packaging/
latest native rerun is currently blocked by unrelated concurrent
`lib/compiler/runtime.lisp` changes making the committed seed stale. Preserve
that work and the compiler-fixpoint guard; rebuild/revalidate once the seed is
current. No installation, publication or push is performed.

### 5b. Follow-up generic authoring and inspection
- [#31: Improve compiler-owned Lisp authoring metadata and diagnostics](https://github.com/treytomes/wdos/issues/31)
- [#29: Add bounded read-only inspection of standard Lisp values](https://github.com/treytomes/wdos/issues/29)
- [#34: Keep explicit evaluation separate from observational inspection](https://github.com/treytomes/wdos/issues/34)
- [#32: Define a versioned project action and result protocol](https://github.com/treytomes/wdos/issues/32) — existing deferred roadmap item.
- [#33: Apply bounded execution and lifecycle policies to configured actions](https://github.com/treytomes/wdos/issues/33)
- [#35: Present structured project diagnostics and reports without implicit execution](https://github.com/treytomes/wdos/issues/35)
- [#36: Keep non-Lisp syntax support opt-in and project-owned](https://github.com/treytomes/wdos/issues/36)
- [#37: Define a minimal companion-extension integration surface](https://github.com/treytomes/wdos/issues/37) — existing deferred roadmap item.
- [#38: Keep domain-specific notebook protocols in their owning extensions](https://github.com/treytomes/wdos/issues/38)
- [#39: Validate generic extension features with independent Lisp fixtures](https://github.com/treytomes/wdos/issues/39)

App-specific profile authoring, conversation/scoring analysis, KB validation and
proof/inference viewers are deliberately removed from the core roadmap. A project
can later expose them through the generic protocol or a separate extension.
Expert's Phase13/14 `.kbnb` protocol/editor goals are a concrete companion-
extension use case, not a reason to make knowledge notebooks a core feature.
Larger projects can maintain their own extensions and use wdos as a backend.
The generic `.lispnb` notebook is a core feature because its cells are ordinary
Lisp, not a domain language. See `src-vscode-ext/docs/lisp-notebooks.md` for the
v1 contract and implementation limits. Broader inspector/action/SDK work is not
part of this first notebook delivery.

## 6. Generic artifact and session visibility

- [#40: Show generic project artifact metadata, hashes and provenance](https://github.com/treytomes/wdos/issues/40)
- [#43: Distinguish loaded snapshots from newer on-disk artifact receipts](https://github.com/treytomes/wdos/issues/43)
- [#42: Expose explicit project verification actions through the generic protocol](https://github.com/treytomes/wdos/issues/42)
- [#41: Show runtime identity, capabilities and actual VM input state](https://github.com/treytomes/wdos/issues/41)
- [#44: Route network operations only to explicitly selected capable hosts](https://github.com/treytomes/wdos/issues/44)
- [#45: Preserve non-executing artifact views and explicit data/publication authority](https://github.com/treytomes/wdos/issues/45)

## Delivery order and foundations

Recommended order: project configuration/indexing → real preview → Test
Explorer → package/preview workflow → Lisp notebooks → generic Lisp inspection →
generic artifact/session visibility.

- [#46: Consolidate shared Node-host lifecycle and capability policies](https://github.com/treytomes/wdos/issues/46)
- [#47: Extend typed coverage across VS Code extension boundaries](https://github.com/treytomes/wdos/issues/47)
- [#48: Cache immutable metadata with fingerprint and source invalidation](https://github.com/treytomes/wdos/issues/48)
- [#49: Add multi-root MCP support and a protected-snapshot restart picker](https://github.com/treytomes/wdos/issues/49)
- [#50: Retain regression, packaged and native VS Code evidence for each increment](https://github.com/treytomes/wdos/issues/50)
