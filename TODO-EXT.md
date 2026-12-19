# VS Code extension roadmap

Evolve `src-vscode-ext/` into a wdos development workbench, using the current
`../lisp-wdos` applications and validation workflows as practical examples.
wdos remains the single runtime authority: no parallel interpreter, renderer,
NLP engine or domain-validation implementation.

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

## 5. Domain-specific authoring and inspection

### ELIZA profiles

- [ ] Use existing ELIZA validators to report capture-reference, group, template
  and version errors with source locations where available.
- [ ] Preview a short conversation through the real engine in an isolated
  session, without installing a profile or altering a live conversation.
- [ ] Display matching, reflection, response rotation and existing trace evidence.
- [ ] Display VADER's existing per-message scoring evidence without rescoring
  merely to paint a view or inventing psychological interpretations.
- [ ] Keep preview, profile installation and session reset distinct, following
  `nlp/eliza/docs/AUTHORING.md`.

### Expert `.kb` domains

- [ ] Add dedicated `.kb` syntax support; these documents are not Lisp source.
- [ ] Use existing Expert parsers/validators for location-bearing diagnostics
  and schema/predicate navigation.
- [ ] Add read-only proof, provenance, confidence and temporal-evidence viewers.
  Preserve the selected engine's documented aggregation and inference policies.
- [ ] Make queries and forward inference explicit actions. Opening a file or
  refreshing a view must not load/mutate a KB or trigger inference.
- [ ] Keep editor adapters separate from the core engine and its ongoing
  redesign/acceptance work; do not imply broader parity from adapter tests.

## 6. Dataset and session visibility

- [ ] Show active WordNet/POS release metadata and bundled-fallback status.
- [ ] Distinguish a loaded model snapshot from newer activation receipts.
- [ ] Offer explicit verification using the existing dataset verification API.
- [ ] Show runtime version/fingerprint, host capabilities and current VM/input
  state, including application reads and debugger suspension.
- [ ] Route network-dependent operations only to a supported, explicitly chosen
  host; do not pretend the extension's Node terminal supplies Tauri networking.
- [ ] Never automatically download/activate datasets, clean staging directories,
  replace loaded models or invent a trusted publishing endpoint.

## Delivery order and foundations

Recommended order: project configuration/indexing → real preview → Test
Explorer → package/preview workflow → domain tools → dataset/session visibility.

- [ ] Consolidate shared Node-host lifecycle and capability policies where
  appropriate, retaining distinct batch and interactive behavior.
- [ ] Extend typed coverage to compiler results, host lifecycle events,
  debugger snapshots and the remaining extension modules.
- [ ] Cache immutable metadata and coordinate indexes with correct
  fingerprint/source invalidation.
- [ ] Add multi-root MCP support and a restart picker based on actual protected
  runtime restart snapshots.
- [ ] Keep regression, packaged-extension and real VS Code tests for each
  delivered increment; record physical/native acceptance separately.
