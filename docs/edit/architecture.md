# Phase 0 — module and ownership plan

> Retained phase architecture. Runtime paths now resolve under `usr/util/edit/`;
> tests, tooling and docs are split as recorded in [migration.md](migration.md).
> [#25](https://github.com/treytomes/wdos/issues/25) owns migration status.

All paths below are relative to `util/edit/`. Runtime modules listed here are
the full project plan. Phase 1 implements `init.lisp`, `model/document.lisp`,
`app/application.lisp`, `app/chrome.lisp`, `help.lisp`, `tests.lisp`,
`tests/shell.lisp` and `dev/run-tests.mjs`. Phase 2 adds `app/files.lisp` and
`tests/files.lisp`, extends document metadata and routes modal native text in
the existing application module. Phase 3 adds `app/editing.lisp` and
`tests/editing.lisp`: application overwrite/Go To Line/clipboard policy, with
navigation/selection/history retained in shared controls. Phase 4 adds
`model/search.lisp`, `app/search.lisp` and `tests/search.lisp`.
Phase 5 adds `model/workspace.lisp`, `app/workspace.lisp` and `tests/workspace.lisp`.
Phase 6 begins with `tests/scale.lisp` and a compiled maximum-aggregate fixture.
Its follow-up adds `tests/syntax-scale.lisp`, native syntax timing and quiet
`dev/physical-context.lisp` constructors for the user-operated acceptance card.
Other modules remain planned.
Create them when their phase begins;
do not add empty import shims solely to match the tree.

| Planned path | Responsibility |
| --- | --- |
| `init.lisp` | Quiet dependency orchestration, public `edit-run!`, explicit main-module guard |
| `model/document.lisp` | Document identity/generation/path, canonical editor, saved revision and format/snapshot |
| `model/workspace.lisp` | Bounded documents, active document, pane associations and close/quit planning |
| `model/search.lisp` | Document-owned search options and Find/Replace planning |
| `app/application.lisp` | One console-ui application, command dispatch, startup and unwind cleanup |
| `app/chrome.lisp` | Full-surface layout, menus, status, pane chrome and theme |
| `app/editor-view.lisp` | Pane presentation, scrollbars, damage, focused document target |
| `app/dialogs.lisp` | Standard callback dialogs and their document-generation guards |
| `app/files.lisp` | Explicit editor-file operations, snapshot/backup notices and captured-revision completion |
| `app/editing.lisp` | INS/OVR commit policy, validated Go To Line and explicit clipboard commands |
| `app/search.lisp` | Staged native Find/Replace dialogs, target guards and search/view commands |
| `app/workspace.lisp` | Workspace commands, staged Open and ordered Save All/Close All/Quit dialogs |
| `app/text-input.lisp` | Native target publication and clipboard command integration |
| `help.lisp` | Original Controls/About text and implemented-shortcut descriptions |
| `tests.lisp` | Quiet finite-suite loading; explicit CLI/model test execution |
| `tests/*.lisp` | Model, lifecycle, search, failure and ownership regressions |
| `dev/run-tests.mjs` | Actual-VM/compiled-host test driver, never a JS editor implementation |
| `dev/fixtures/` | Isolated browser/host fixture support, no personal-home/native auto-launch |
| `docs/acceptance.md` | Scoped build/profile/evidence and unresolved release gates |

## Dependencies and naming

Require wdos services rather than copying their implementations. New application
names use `edit-*`; private helpers use `%edit-*`. Do not define generic `edit`
or overwrite a personal convenience launcher. The console-ui demo is a behavioral
reference only, not an application dependency.

Keep modules single-purpose. If a planned adapter turns out to be a trivial
pass-through, merge it into its real owner rather than proliferating wrappers.
No JavaScript dependency belongs in runtime Lisp.

## Ownership

- **Document:** one canonical gap buffer, history, mutation/saved revision,
  path/raw snapshot/format, search state, generation and pending I/O.
- **Pane:** a document identity and lightweight viewport/caret/selection snapshot;
  never a duplicate text/history store. Focus activation restores the pane's
  view on the canonical editor. Shared edits map sibling offsets through tracked
  patches; grouped typing/deletion and Undo/Redo are covered. Arbitrary untracked
  replacements clamp offsets rather than inventing an edit mapping.
- **Workspace:** ordered bounded documents/panes, active focus, open/close/quit
  intent. Close ordering is deterministic; cancellation does not destroy later
  documents or silently revert saves already accepted.
- **Application:** one restoring console scope and one general input subscription.
  Menus/modal dialogs route through the same loop; no nested event reader.
- **Native target:** only the focused editor or eligible modal field. Target
  identity includes a freshly rotated pane-focus token plus document mutation;
  document generation guards modal/file operations. Inactive/replaced/closed
  documents cannot receive a stale text or clipboard completion.
- **File operation:** captured document identity/generation/revision/raw snapshot.
  A late completion may report its own result but cannot retarget another document
  or mark intervening edits saved.

## Presentation and recovery

Ordinary edits use existing lightweight presentation snapshots, line-local
damage and syntax checkpoints. Scroll/layout/focus and shared-document changes
invalidate the necessary pane regions. Menu/status damage must not force a
full background clear on every event.
Unrelated staged pane bands skip the entire pane preparation path, including
scroll-range computation and borrowed view setup. This matters for64K tab-heavy
lines; skipping only terminal cell writes is insufficient.
Syntax uses the shared row-checkpoint cache. A changed lexical state may reparse
all4096 rows, but only visible rows are damaged; stable outgoing state rejoins
without rebuilding the tail. This cache stores copied complete physical rows
(up to64K for one long line), then parses in<=4098-scalar prefixed chunks.
It avoids the general full-text materializer, not all source copies; long-line
cache costs and measured propagation are explicit acceptance evidence.

Resize/recovery cancels gestures, retains content/selection and forces the
required layout repair. Continue must repair the entire application's owned
presentation after debugger output, while retaining modal state and document
data. Do not "fix" it by replaying I/O, dropping input, reopening descriptors or
swallowing delivery refusals.

Abort/quit/refused startup release only acquired resources and restore caller
presentation/input. Keep final document data inspectable through an explicit
application result/accessor even after cleanup; define that API in Phase 1.

## File and clipboard boundaries

Use existing VFS browser callbacks and `editor-file` for strict binary snapshots,
normalization confirmation, verified backups and readback. A refused close
blocks further file-service I/O as documented; preserve editing data for explicit
recovery. Do not retry inaccessible descriptors unsafely.

Native Ctrl+V is text ingress, not an extra clipboard API read. F6 is an explicit
read command. Copy/Cut writes are explicit; Cut deletes only after accepted Copy
and a matching target snapshot. No polling, ambient clipboard reads or automatic
OS clipboard access in tests.

The document model adds a private editing-state vector at slot5:
overwrite preference, pending clipboard job and show-tabs preference. Each new
document starts fresh; switching preserves it. Cut writes once, then validates
the captured pane/document/mutation/selection before deletion. Paste captures
pane identity/generation/mutation/caret/anchor, reads once,
then applies EDIT's bounded overwrite policy only if that snapshot still matches.
Dynamic unwind releases pending state; Continue joins the original device call.
Native target publication remains in `app/application.lisp`, avoiding a trivial
extra adapter module. Go To Line uses the existing native modal-field route and
generation guards, not a separate reader.

Slot6 owns `#(query replacement match-case? whole-word?)`, reset on New/Open.
The literal scanner reuses the shared KMP failure table and indexed gap reads,
carrying fallback state across overlapping matches; it does not copy the document.
Forward/backwards queries select only after locating a result. Whole-word
replacement collects non-overlapping positions, preflights scalar size and makes
one bounded replacement through the shared model, which validates line limits
before effects. Dialogs stage fields locally and capture identity/generation/
mutation/caret/anchor/options. Cancellation does not commit search settings.
Tab markers walk only visible indexed tabs and honor existing staging clips,
caret/selection colors and four-cell positions; no source edit or font inference.

## Implemented workspace schema and transitions

Document slot7 points to the shared workspace:
`#(documents panes active-pane serial epoch pending-plan)`.
Each pane is `#(id document view input-token revision)`, where view is
`#(caret top left preferred-column anchor)`. Only the focused pane's view is
installed on the document editor outside painting. Inactive painting borrows
the canonical editor briefly under `dynamic-wind`, restoring its original
view and application model even on refusal. No second gap buffer or history
is allocated for a pane.

Horizontal pane bands partition the usable rows with no overlaps. Single-pane
layout retains the original full-window field. Multiple panes add a title row
and one scrollbar row; three text rows per pane are mandatory. Pointer focus
transfers capture to the new active view so outside drag release still terminates.
Ctrl+Tab uses the existing focus traversal; the application activates its pane
before the next native-target publication.

New/Open allocates a validated document before adding it to the ordered catalog.
Open captures the workspace epoch, pane token and document revision; late reads
cannot publish into another workspace state. File jobs retain their original
metadata/editor references. An accepted inactive save updates only the captured
document's path/format/saved revision; it never runs a destructive continuation
against the current pane.

Close/Close All/Quit capture identities/generations/mutations for the full catalog.
They visit dirty documents in creation order, with one callback modal at a time.
Discard approvals are staged: no document removal until the final approval.
Cancellation/stale capture stops the plan with every document retained; previous
saves remain committed. Save All uses the same ordering and stops on the first
refusal. Cleanup clears pending plans and per-document jobs and leaves every
open document available through `edit-workspace-result`.

## Integration boundaries

Phase 0 does not change `lisp-wdos/init.lisp`, `.wdos.json`,
`wdos.project.json`, wdos runtime inventories or installed utilities.
Register launch/test entries only after their files and contracts exist.
Shared toolkit defects are fixed and tested in wdos; keep EDIT application code
here until Phase 7 is approved.
