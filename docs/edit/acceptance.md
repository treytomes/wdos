# EDIT acceptance and profile

> Historical phase evidence, preserved from the source snapshot. Current
> migration measurements and blockers live on [#25](https://github.com/treytomes/wdos/issues/25).
> The owner approved optional source migration on 2026-12-22, **not physical
> qualification or completion**. Prior migration-hold statements below are
> historical; no physical results are filled by this migration.

## Current status

Phase 4's single-document search/presentation is implemented and automatically exercised
in both actual VMs and the compiled host/CLI. **Physical Tauri acceptance of EDIT
is pending.** The earlier workbench is baseline evidence, not EDIT release acceptance.

## User-confirmed workbench profile

| Field | Recorded evidence |
| --- | --- |
| Walkthrough date | 2026-12-19 |
| Application | Existing wdos console-ui editor workbench, not EDIT |
| Runtime/host | Compiled wdos in Tauri |
| Operating system | Ubuntu, user confirmed; exact version not supplied |
| Keyboard | Standard QWERTY, user confirmed |
| Pointing device | Bluetooth trackball, user confirmed |
| File backend | Native host folder mounted as VM `/home`, user confirmed |
| Installed build | User reported latest build; exact revision/hash not supplied |
| Tauri/WebKit versions | Not supplied |
| Monitor, zoom, DPR, IME | Not supplied/unqualified |
| Clipboard | User-operated practical tests approved and reported passing |

Do not substitute the agent's Linux distribution, current Git HEAD or connected
Chromium user agent for the user's installed Tauri profile. Exact OS/build/engine
versions remain unverified and must be captured for the first EDIT release run.
No agent OS clipboard access is authorized by this record.

## Prior scoped evidence

User-reported passing workbench groups:

- Vertical/horizontal arrows, track/thumb movement and outside release.
- Resize/focus switching, selection retention and fresh typing/undo after return.
- Find/Next/wrap, Match case, Replace next/all, undo and dialog cancellation.
- Lisp colors, multiline lexical repair and color toggles.
- Save/Save As, cancelled Save As and reopening saved files.
- Mounted-file external modification refusal and Save As recovery.
- Native multiline paste, Copy/Cut/Undo and explicit F6 without duplication.
- BOM/CRLF/no-final-newline preservation and original-backup inspection.
- Continue/Abort retained data/input, **with incomplete redraw after Continue**.

Detailed original record:
`wdos/tools/browser/editor-acceptance.md` in the sibling wdos checkout.
That document is historical evidence, not a runtime dependency.

## Open defect — release blocking

**EDIT-RECOVERY-001: incomplete presentation after Host+C Continue.**

The user found that text and input survived, but the workbench did not fully
redraw, making the test difficult. They allowed deferral during workbench
acceptance. EDIT must reproduce, fix and regression-test this before release;
do not mark it resolved from model tests or ordinary resize repaint.

### Phase 1 automated result — 2026-12-20

The compiled-host fixture reproduced the old workbench's incomplete repaint
after Continue (changed-cell count depends on where interruption lands).
EDIT's recovery callback now invalidates its complete owned surface, retaining
document/modal data. Completed-render cell/glyph/color comparisons pass for
both the document and an open Controls modal. Modal entry/exit also repairs
the document caret, avoiding a stale focus-colored cell.

This closes the **automated EDIT regression**, not physical Tauri acceptance,
and does not change the old demo or certify every later file/modal workflow.
The user's new EDIT Continue/Abort retest remains a release gate.

- 45/45 Lisp shell checks in each actual evaluator;45/45 through the compiled CLI.
- Six compiled-host groups: quiet load/headless refusal; historical reproduction;
  document/modal Continue and Abort; repeated launch/resize/refusal/restoration;
  native pointer/wheel and79-cell local edits; startup/final-cell menu chrome.
- All tests use fresh memory/staged input and no OS clipboard/native home bridge.
- No compiler changes, deployment or automatic Tauri launch. The follow-up menu
  fix updates the shared wdos Lisp painter, not the VM ABI.

### Menu/startup follow-up — 2026-12-20

The user reported slow startup and flashing menu headings. The compiled fixture
reproduced a heading being written as space32, then its label glyph105.
Shared menu staging now emits only final cells and ignores unrelated base damage.
Small/large-grid open/switch tests and caret-only no-heading-write checks pass.
EDIT no longer clears menu-owned row0 or fills/stages the entire grid twice on
an unobscured full repaint; modal/uncover/partial repairs retain staging.

One post-change Node-host run (not physical Tauri timing):

| Grid | Cold definition load | Construction | Start/first paint | Warm edit-run! |
| --- | --- | --- | --- | --- |
| 80x25 | 5984ms | 58ms | 76ms | 57ms |
| 200x100 | 5926ms | 55ms | 210ms | 197ms |

These wall times include fixture scheduling/transport and are observations, not
performance guarantees or a controlled percentage-speedup claim.
Cold source compilation still dominates. Precompiled distribution is a future
explicit build/freshness decision. Physical Tauri flash/startup retesting is pending.

### Phase 2 automated result — 2026-12-20

The pre-phase checkpoint for `util/edit/` is commit `4d6fa92` in lisp-wdos.
Phase 2 adds explicit file/lifecycle services without deploying or changing
personal launchers. Its current implementation is one document: Close creates a
fresh untitled document and Save All saves that document.

- 130/130 Lisp checks per actual evaluator;130/130 through the compiled CLI.
  The isolated file/lifecycle suite accounts for85 checks.
- Eight compiled-host groups pass, including native file-dialog typing,
  strict saved/backup-byte verification, overwrite cancellation, external-edit
  refusal, Save As, dirty-action choices and mixed-ending normalization.
- Generation identities protect document replacement and native targets;
  late reads/pickers refuse, and late saves mark only their captured revision.
- Mocked partial writes and close refusals preserve document data and retain
  original backups. Close refusal latches file I/O off; New/Undo/text remain
  available, without unsafe descriptor retry or false close receipts.
- Aborting an unissued mixed-ending confirmation clears its pending job without
  writing the file. Cancelled file dialogs repair the visible caret row even
  when it lies outside the modal's uncover rectangle.
- File tests use fresh memory VFS fixtures; no OS clipboard/native home bridge
  or automatic Tauri launch is involved.

The original Continue/modal and menu-flash regressions still pass. Physical
Tauri testing of these new document workflows remains pending, as do later
editing/search/workspace features. Non-atomic-save and source-compilation
limitations remain unchanged.

### Phase 3 automated result — 2026-12-20

Phase 2 is committed as `1932fd7`. Phase 3 remains a development increment;
no deployment or launcher changes.

- 209/209 Lisp checks per VM and compiled CLI:45 shell,85 lifecycle,79 editing.
- Ten compiled-host groups, retaining Phase 1/2 recovery/menu/file regressions.
- INS/OVR applies the agreed scalar/physical-line policy to native, key-only
  typing and explicit Paste. Selection, multiline/Enter and indentation retain
  shared controls/history. Status/menu/caret/scrollbar damage remains incremental.
- Go To Line validates decimal1..line-count, follows the caret, preserves
  selection on cancel/invalid input, and ignores replaced-document results.
- Copy/Cut/Paste mocks and an injected production-provider backend pass
  refusal/target-change/overflow and native/API separation. Continue joins one
  pending read; Abort clears its job without applying a late reply.
- The actual compiled64K application passes750-scalar window movement, wide
  selection replacement, capacity refusal and non-BMP scalar retention.
- Shared console-ui editor regressions:14 passed; wdos typecheck passed.

No real OS clipboard, physical IME, Tauri launch or new physical acceptance is
claimed. Search/workspace phases, physical retests and cold-load costs remain.

### Phase 4 automated result — 2026-12-20

Phase 3 is committed as `dc53204`; Phase 4 is committed as `44460dc`.
No launcher/deployment changes.

- 288/288 finite checks per VM and compiled CLI, including79 search checks.
- Eleven compiled-host groups retain lifecycle/clipboard/recovery/header checks.
- Forward/backwards literal search wraps once and supports Unicode case and
  letter/digit/underscore boundaries. Dense overlaps retain linear KMP gap reads.
- Replace next/all use the shared bounded editor history; no-match, scalar/line
  refusal and identical output preserve text/selection/history. One Undo repairs
  Replace all. Staged cancel/stale dialogs do not commit search settings.
- Native Find/Replace fields, scope controls, case/word menus, cancellation and
  modal Continue pass through the production worker/UI path.
- Show tabs retains source/offsets/history. Native syntax continuation colors
  repair after removing an opening quote and Undo; model caches match fresh
  lexical parsing. Search/menu/modal flows issue zero console clears.
- Controls stay bounded so the title/buttons remain visible at80x25.

These are VM/recorder observations, not physical Tauri/IME/GPU/flicker acceptance.
Cold source compilation, workspace phases and physical qualification remain.

### Phase 5 automated result — 2026-12-20

Phase 5 is committed as `e915761`; no installation/migration/publishing.

- 412/412 finite checks per actual VM and compiled CLI, including124 workspace checks.
- Thirteen compiled-host groups retain the earlier shell/file/edit/search evidence.
- Nine documents/four horizontal panes enforce bounded refusal without replacement.
  Shared panes reuse one buffer/history with independent caret/selection/viewport;
  grouped typing/deletion and Undo/Redo map sibling offsets.
- Native focus tokens rotate even across same-document panes. Stale text,
  clipboard Cut/Paste and modal targets refuse; late saves update only their
  captured document/revision and never authorize a destructive current action.
- Strict Open adds a validated document, retaining originals on cancellation,
  malformed bytes, limits and late completion. Close redirects affected panes.
- Close All/Quit visit dirty documents in creation order, default Cancel, with
  removal deferred until every approval succeeds. Cancellation/stale mutation
  retains all documents; accepted saves remain committed. Save All stops on refusal.
- The real compiled host drives nine-document selection, shared/different-document
  panes, zero unrelated-pane writes, outside pointer release, four-pane shrink/
  Close Pane recovery, complete cell/color Continue repair and all-document Abort
  inspection through `edit-workspace-result`.
- JavaScript syntax, scoped diff whitespace and wdos typecheck pass.

No physical Tauri/OS clipboard/IME/flicker/performance qualification is inferred.
Cold source compilation and Phase 6 scale/resilience qualification remain open.

#### Pending physical workspace card

Use a fresh mounted scratch folder and retain the application for Abort inspection.
Do not launch the personal Tauri instance automatically.

1. New/Open three documents, edit independently, switch with Ctrl+F6 and Documents.
   Verify selection, history, search and file formats stay document-owned.
2. Split to four panes, show shared and different documents, edit/Undo, scroll and
   drag beyond the viewport; verify independent views and release/focus behavior.
3. Shrink below the split minimum, close panes, enlarge and use Host+C Continue.
   Verify complete chrome/text/modal repair and no unsaved data loss.
4. Close All: Discard one, Cancel the next; verify every document remains. Retry
   with Save/Discard; inspect saved bytes/backups. Test Save All refusal/Cancel.
5. Host+C Abort; inspect `edit-workspace-result` and confirm caller input/screen.
   Real clipboard/IME testing still requires its separately scoped consent/card.

### Phase 6 initial automated result — 2026-12-20

Phase 6 is in progress, not released or physically accepted.

- 61 scale/resilience checks: compiled/CLI at65536 scalars/140 history edits;
  reference at2048 scalars/40 edits. The unreduced reference workload exceeded
  its existing time budget; no VM/journal/application limit was increased.
  Maximum-scale evidence is compiled-only.
- Scalar/line refusal preserves buffer/history/selection;128-entry and262144-
  scalar history caps remain bounded. Injected allocation failure preserves
  New/Open/last-Close workspaces and clears jobs/plans. Injected inactive painter
  failure restores the borrowed editor view/application model.
- Native maximum aggregate: nine distinct65536-scalar buffers (589824 total),
  four panes,4096-line document and65536-tab document. Ordinary paths have zero
  full-text copies; cleanup has one explicit active-result copy. Native windows
  remain at most750 scalars. Abort preserves every document.
- One observed compiled Node run: nine-document preparation1400.5ms,
  four-pane first paint199.4ms (including input readiness),64K equal-length
  edit56.3ms,79 document-cell writes and zero unrelated-pane writes.
  These are end-to-end fixture observations, not physical latency measurements
  or a performance SLA.
- Unrelated staged panes now skip scroll-range/view preparation entirely.

The finite total is473 checks per evaluator/compiled CLI; the host suite has14
groups. Syntax propagation timing at declared limits, RSS/real heap exhaustion,
physical Tauri/input/clipboard/IME/native filesystem and release sign-off remain
unverified. This increment does not authorize migration or publishing.

### Phase 6 syntax/preparation follow-up — 2026-12-20

Initial Phase 6 work is committed as `dd1f450`. The user chose to finish Phase 6
before migration; physical gates remain pending, with no inferred sign-off.

- 30 additional finite checks (503 total): compiled/CLI at4096 lines/65536
  scalars and a single65536-scalar line; reference at64 lines/2048 scalars.
  Maximum-size evidence remains compiled-only without widening budgets.
- Full lexical-state propagation and Undo match fresh-cache oracles. Local
  rejoin parses one row and retains unchanged checkpoint identity. Stable cache
  queries do not parse again. Prefixed lexical chunks remain<=4098 scalars.
- Syntax explicitly caches copied physical rows: a single long line can cost one
  complete64K source copy. It never calls the general full-text materializer.
  Earlier zero-ordinary-copy aggregate evidence used syntax-off presentation;
  it must not be generalized into zero-copy syntax or zero allocation.
- Fifteen compiled-host groups include actual syntax/cell timing. One observed
  Node run:

  | Compiled fixture | First syntax paint | State propagation | Undo | Local repair |
  | --- | --- | --- | --- | --- |
  | 65536 scalars /4096 lines | 252.5ms | 288.9ms /1738 cells | 227.6ms | 51.1ms /79 cells |
  | Single65536-scalar line | 140.7ms | 194.5ms /79 cells | 122.8ms | 92.2ms /79 cells |

  First paint includes input readiness; these are end-to-end Node observations,
  not physical latency measurements or an SLA. There are zero console clears.
  Parse counts and retained text are checked after Abort.
- Quiet memory-only small/maximum context constructors are available in
  `dev/physical-context.lisp`. They perform no UI/file/clipboard work on loading.
  [The physical acceptance card](phase6-acceptance.md) specifies fresh mounted
  files, keys/panes/syntax, recovery, consented clipboard, logical toolbar zoom
  and selected IME/dead-key tests. Every physical result is **Not run**.

Automated syntax timing is complete. Physical Tauri/filesystem/clipboard/IME/zoom
and build-profile/release review still require user observations or explicit
scope deferrals. No physical gates or migration tasks are checked off here.

The first full follow-up regression run passed both503-check VM suites and14
host groups, then exposed a file-fixture readiness race: F2 was submitted after
Close pixels/context but before completion of its old input batch. The fixture
now waits for the Host's actual application frame wait plus completed Close
chrome/modal removal. Two independent focused reruns pass. This changes test
readiness, not application key routing or I/O, and adds no arbitrary delay.

The final full host rerun passes all15 groups. It also waits for one complete
resized menu caption (old small-window caption erased) and the actual application
frame wait before the pre-Continue cell snapshot. Two independent focused
workspace reruns pass. A misplaced readiness guard was caught during reruns and
corrected before the final pass. No application routing, drawing or I/O behavior
was changed by these fixture corrections.

Final validation:503/503 checks in both actual VMs and compiled CLI;15 compiled-
host groups;14 shared console-ui editor regressions; wdos typecheck, JavaScript
syntax and scoped diff whitespace checks pass. Physical results remain Not run.

## EDIT release checklist

- [ ] Record exact source/runtime/installed build and Tauri/WebKit/OS versions.
- [x] Pass isolated finite models and injected file/clipboard failure fixtures.
- [x] Pass actual compiled-host shell/document/native-input/recovery checks.
- [ ] Pass user-operated full-window keys/pointer/focus/resize tests.
- [ ] Verify complete Continue presentation and data-preserving Abort.
- [x] Pass automated bounded multiple-document/pane switching, stale targets and close/quit.
- [ ] Pass strict format/snapshot/backups/external-writer cases on fresh native files.
- [ ] With separate consent, pass relevant physical clipboard/IME cases.
- [ ] Record zoom/DPR and other platform variants as tested or explicitly untested.
- [ ] Review the remaining limitations and migration decision with the user.

Each run should record date, exact fixture/steps, expected and observed results,
source/build identifiers, backend/profile and pass/fail/not-run status.
An issue can be deferred explicitly, but remains a failure/open limitation rather
than a pass. Tests must never read/write personal files or the real clipboard
without separate permission.
