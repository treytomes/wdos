# EDIT — project roadmap

> Historical source roadmap. Shared EDIT migration is now authorized under
> [#25](https://github.com/treytomes/wdos/issues/25); its issue owns current work
> status. The earlier phase hold below does not authorize deleting the original
> source or switching its personal launcher. Physical acceptance remains pending.

Build a full EDIT-inspired console text editor here, then migrate it into wdos
when the application and its acceptance tests are ready.

## Project boundaries

- Development home: `lisp-wdos/util/edit/`.
- Target: the compiled wdos runtime, initially tested in Tauri.
- Reuse `(require 'console-ui)` and `(require 'editor-file)`; do not copy the
  standard libraries or make the application depend on the console-ui demo.
- Use Lisp for application logic and model tests. Host tooling may drive the
  real compiled application, but must not reimplement editing in JavaScript.
- One application/input loop, callback dialogs, restoring console presentation.
  No pixel/tile UI, competing readers or JavaScript popup dialogs.
- Preserve Unicode text independently of CP437 display limitations.
- Keep limits explicit and refusal non-destructive. Increasing document limits
  is a separate measured decision, not an automatic VM-budget increase.
- File selection returns paths; the application owns explicit file I/O.
  Preserve current snapshots, backups, verification and close-failure policy.
  Do not claim atomic replacement, locking, rollback or crash safety.
- Loading definitions must be quiet. Explicit execution uses `run-file` and a
  `(when (main-module?) ...)` guard; no automatic home-init edits or boot loading.
- Preserve existing personal launchers and unrelated project work.
- Migration, installation and publishing require a later explicit decision.

## Starting point

wdos already supplies a bounded gap-buffer editor, selection/undo/redo,
native text and clipboard integration, file dialogs, safe-save services,
scrollbars, literal search/replacement and cached Lisp coloring.

The console-ui workbench passed the user's practical Tauri walkthrough:
scrollbars/outside release, resize/focus recovery, search/replacement,
syntax-state repair, Save/Save As, external-change refusal, clipboard editing,
BOM/CRLF/no-final-newline preservation and backup inspection.

**Known defect:** Continue after Host+C preserves text and input, but does not
fully redraw the editor. This was deferred during workbench acceptance; it is
not accepted visual recovery and must be addressed for EDIT.

That acceptance is scoped to the tested setup. Physical IME/dead keys,
zoom/DPR variants and other platforms remain unqualified.

## Phase 0 — scope and project setup

- [x] Create the independent `util/edit/` development folder.
- [x] Establish this phased task tracker.
- [x] Choose the historical EDIT reference/version and document the desired
      layout, menus, shortcuts and intentional wdos-specific differences.
- [x] Separate required clone behavior from optional modern enhancements.
- [x] Define document count, scalar/line limits and supported encodings.
- [x] Add `README.md` with development launch, module layout and test commands.
- [x] Plan `init.lisp`, application/model modules, `tests/` and acceptance docs.
- [x] Record user-confirmed Tauri/OS/input evidence and explicitly unverified
      exact build/OS/engine-version fields for prior workbench acceptance.

Phase 0 planning is complete: [scope](docs/scope.md),
[architecture](docs/architecture.md), [tests](tests/README.md) and
[acceptance profile](docs/acceptance.md). Baseline is EDIT2.0 with documented
wdos differences; required release scope is nine documents/four panes,
65536 scalars/4096 lines per document and strict UTF-8/BOM/EOL preservation.
No application implementation or runtime acceptance is implied.

## Phase 1 — standalone EDIT shell and reliable presentation

- [x] Add a quiet entry module and explicit `edit-run!` application entry.
- [x] Build an EDIT-style full-window layout: menu bar, document area,
      scrollbars and status line; remove demo buttons and fixed small viewport.
- [x] Define resize/minimum-size behavior, clipping and focus ownership.
- [x] Route native text, keys, pointer and wheel through one existing UI loop.
- [x] Install File/Edit/Search/View/Help menu scaffolding; enable Phase 1 commands
      and disable later-phase file/search/workspace/clipboard commands explicitly.
- [x] Preserve caller screen/input/style on normal exit, refusal and Abort.
- [x] Reproduce the known Host+C Continue redraw defect in a focused fixture.
- [x] Repair full application presentation on Continue without losing text,
      selection, modal state or pending operations; retain incremental repaint
      during ordinary editing.
- [x] Test repeated launch/quit and partial startup/cleanup failures.

Phase 1 implementation/automated checks are complete:45 model checks per VM,
six compiled-host groups and the compiled CLI. The recovery fix belongs to
EDIT's application callback; the old workbench is unchanged. Document/modal
presentation is fully invalidated on recovery, with line-local ordinary edits.
Physical Tauri acceptance is still pending; see [acceptance](docs/acceptance.md).

Follow-up: user reported menu flashing and slow startup. Shared wdos menu chrome
now emits final cells only; EDIT avoids redundant full-grid initial staging/fill
and defers unused optional imports. Small/large-grid menu regressions pass.
Cold source compilation remains a measured cost, not a closed performance issue.
- [ ] Retest heading flash and startup in the user's Tauri build.
- [ ] Evaluate a versioned precompiled development/release entry before claiming
      instant cold startup; retain source and explicit rebuild/freshness policy.

## Phase 2 — document lifecycle and file safety

- [x] Give each document explicit identity, generation, path, format,
      saved revision and pending-operation state.
- [x] Implement New/Open/Close/Quit with consistent unsaved-change prompts.
- [x] Implement direct named Save, Save As and overwrite confirmation.
- [x] Preserve UTF-8 BOM, LF/CRLF/CR and missing final newline.
- [x] Confirm mixed-ending normalization explicitly, defaulting to Cancel.
- [x] Preserve text/path/selection on malformed input, overflow and cancellation.
- [x] Retain raw snapshots and refuse external modifications/new target races.
- [x] Surface verified backup locations and partial-write/close failures.
- [x] Mark the captured saved revision, never a later edit or new document.
- [x] Add regression tests for refusal and late-completion paths.

Phase 2 is implemented for one document: Close leaves a fresh untitled document,
and Save All aliases its Save. Dirty actions offer Save/Discard/Cancel.
Generation tokens guard native fields and delayed read/save completions.
The existing editor-file service owns bytes/backups/close-failure blocking;
no atomic-write or lock guarantee was added. There are130 checks per VM and
eight compiled-host groups. Physical Tauri acceptance remains pending.
The pre-Phase 2 `util/edit/` checkpoint is commit `4d6fa92`.

## Phase 3 — complete editing and navigation

- [x] Integrate selection, replacement, drag selection and edge autoscroll.
- [x] Preserve grouped undo/redo, redo-branch invalidation and saved checkpoints.
- [x] Implement the agreed EDIT navigation and editing shortcuts.
- [x] Add Go To Line with validated input and visible caret-follow.
- [x] Complete indentation/unindentation and tab-display policy.
- [x] Implement the Phase 0 insert/overwrite policy, with visible status.
- [x] Integrate Copy/Cut/Paste without duplicate native/API insertion.
- [x] Keep Cut transactional with respect to accepted Copy and target identity.
- [x] Test wide selections, unsupported glyphs and native context boundaries.
- [x] Check caret, selection, scrollbars and line/column status stay synchronized.

Phase 2 checkpoint: `1932fd7`. Phase 3 adds `app/editing.lisp` and79 finite
checks, for209 checks per VM and ten compiled-host groups. Existing controls
own navigation/selection/drag/indent/history; EDIT adds Go To Line, INS/OVR
commit policy and explicit clipboard routing. Native Ctrl+V never also reads
the API. Pending Continue joins, Abort clears, and stale Cut/Paste refuses.
64K host selection/windows and scalar retention pass. Physical Tauri/OS
clipboard qualification remains separate and pending.

## Phase 4 — search and presentation features

- [x] Integrate Find/Next/wrap, Match case, Replace next and Replace All.
- [x] Preserve cancel/no-match/refusal semantics and single-operation undo.
- [x] Require backwards literal search and whole-word matching for release;
      semantics are defined in the Phase 0 scope.
- [x] Implement backwards search and whole-word matching with bounded regressions.
- [x] Expose syntax coloring as an optional view preference, never evaluation.
- [x] Preserve lexical checkpoints and downstream repair after multiline edits.
- [x] Add agreed display preferences without silently changing saved data.
- [x] Build concise Controls/help content and consistent disabled menu states.
- [x] Verify dialogs, menus and status repairs do not flash or clear unrelated UI.

Phase 3 checkpoint: `dc53204`. Phase 4 adds document-owned literal search,
single-loop staged replacement dialogs, case/whole-word options, backwards/wrap
search and source-preserving tab markers. Shared syntax checkpoints/history
remain authoritative. There are288 finite checks per VM (79 new search checks)
and eleven compiled-host groups. Recorder tests retain no-clear/final-cell
chrome and modal Continue guarantees; no physical flicker/Tauri certification.
Search/workspace settings are not automatically persisted.

## Phase 5 — document/window management

Required release scope is nine documents and four non-overlapping panes;
Phase 1 starts with one of each. See the Phase 0 ownership/scope documents.

- [x] Specify bounded multiple-document/pane scope and shared-buffer ownership.
- [x] Implement bounded document switching and pane selection.
- [x] Implement split views with independent viewport/caret policy.
- [x] Keep dirty state, history, format, search and pending I/O document-owned.
- [x] Ensure inactive documents cannot receive stale native text or clipboard jobs.
- [x] Define Close All/Quit ordering and cancellation without losing documents.
- [x] Test focus/recovery and resource cleanup across switches and modal dialogs.

Phase 4 checkpoint: `44460dc`. Phase 5 adds workspace model/commands and124
finite checks (412 total per VM/compiled CLI). Thirteen compiled-host groups
cover shared/different-document panes, native switching/picker, ordered Close All,
outside pointer release, four-pane resize recovery and full Continue/Abort data.
New/Open adds a document; pane splits share one canonical buffer/history.
Close All stages removals until every dirty approval succeeds; cancellation
retains documents and completed saves. Save All stops on refusal.
`edit-workspace-result` preserves access to all open documents after Abort.
Physical Tauri acceptance and Phase 6 scale/resilience work remain pending;
no migration, home launcher or publishing was performed.

## Phase 6 — scale, resilience and acceptance

- [x] Keep general full-text materializers off ordinary edit/paint/native-context paths;
      document explicit syntax-row cache copies separately.
- [x] Retain line-local damage; measure full repaint and syntax propagation.
  - [x] Measure four-pane full paint and line-local edit at aggregate limits.
  - [x] Measure syntax propagation separately at the declared large-document limits.
- [x] Pace large/long-line/tab-heavy documents at the declared limits.
- [x] Exercise malformed UTF-8, scalar/line/history limits and allocation refusal.
- [x] Add Lisp model tests and real compiled host integration fixtures.
- [x] Test both VMs where meaningful; do not claim reference interactive parity
      merely from model tests.
- [ ] Pass physical Tauri keyboard/pointer/resize/focus/Continue/Abort checks.
- [ ] Pass fresh mounted-filesystem save/conflict/backup tests.
- [ ] With explicit consent, test real clipboard and relevant IME/dead keys.
- [ ] Record zoom/DPR and other platform results separately, not as inferred passes.
- [ ] Resolve release-blocking defects, especially incomplete Continue redraw.

Phase 5 checkpoint: `e915761`. Phase 6 has begun, not completed. The new
`tests/scale.lisp` has61 checks: compiled uses64K documents/140 history edits;
reference uses2048 scalars/40 edits for equivalent bounded ownership/failure
checks without increasing its time budget. Maximum-scale evidence is
compiled-only. There are473 finite checks per evaluator/compiled CLI and14
compiled-host groups.

The native aggregate fixture holds589824 scalars in nine distinct buffers and
four panes, including4096 lines and65536 tabs. Ordinary edit/navigation/render
paths make zero full-text copies; cleanup makes one explicit result copy.
One64K replacement repairs79 document cells and zero unrelated-pane cells.
Inactive staged panes now skip even scroll-range/view preparation. Tests also
cover both history caps, overflow preservation, injected document allocation
refusal and borrowed-view restoration after an injected painter failure.
These are automated VM/Node-host observations, not measured RSS, physical
latency, real heap exhaustion, native filesystem/clipboard/IME or Tauri acceptance.
Syntax propagation timing and the physical/release gates above remain open.

Phase 6 automated completion follow-up (after checkpoint `dd1f450`):
`tests/syntax-scale.lisp` adds30 checks, for503 total per evaluator/compiled CLI.
Compiled uses65536 scalars/4096 lines and a65536-scalar line; reference uses64
lines and2048 scalars, without a larger VM budget. Fifteen compiled-host groups
cover cold syntax paint, whole-document state propagation, Undo and local rejoin.
Fresh-cache oracles match; unchanged row checkpoints reuse identity; lexical
chunks stay<=4098 scalars including prefix. Syntax caches copy complete physical
rows (one64K row in the long-line case), never invoke the general text materializer,
and do not reparse stable frames. This is an explicit cache cost, not zero-copy syntax.

An observed Node run:4096-line propagation288.9ms/1738 visible cells, Undo227.6ms,
local rejoin51.1ms/79 cells;64K-line propagation194.5ms/79 cells, Undo122.8ms,
local repair92.2ms/79 cells. No physical latency/RSS guarantee.
The remaining syntax timing task is closed; physical acceptance is not.
[The physical card](docs/phase6-acceptance.md) and quiet memory-only
`dev/physical-context.lisp` provide exact user-operated preparation and results.
The user chose to finish Phase 6 before Phase 7: migration remains on hold until
the physical groups and explicit scope/deferrals are reviewed.
Final automated validation passes503/503 checks in both VMs/compiled CLI,15
compiled-host groups,14 shared editor regressions and typecheck. File/resize
fixtures use semantic completed-frame readiness, not just a drawn context/title.
No physical gate is closed by that result.

## Phase 7 — migration into wdos

- [ ] Review the completed app and acceptance record with the user.
- [ ] Choose the packaged destination/entry and optional launcher explicitly.
- [ ] Inventory exact source/help assets; avoid importing personal home content.
- [ ] Add read-only packaging, host seeding and offline/site inventories.
- [ ] Add quiet-load, explicit-launch, repeated-run and cleanup pacing checks.
- [ ] Update manual/API metadata only for new public application/library APIs.
- [ ] Refresh compiler artifacts only if compiler/runtime changes require it.
- [ ] Run focused regressions, typecheck, offline/site checks and release validation.
- [ ] Verify migrated behavior in Tauri and retain a clear development-source policy.

## Working convention

Implement one phase-sized increment at a time. Check off tasks only when their
implementation and relevant tests are complete; record remaining defects and
physical qualification separately. Shared toolkit fixes belong in wdos, while
EDIT-specific application code stays here until migration is approved.
