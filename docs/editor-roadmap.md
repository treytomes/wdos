# Console editor implementation order

The small `ui-editor-application` remains an explicit console-ui demo. Keep one
restoring screen and one general-input owner, preserving legacy field/game/dialog
behavior. This roadmap records implementation checkpoints, not native certification.

## 1. Editing model and keyboard routing — implemented

- [x] File lists recognize native `page-up`/`page-down` names.
- [x] Scalar anchor/caret selection, Shift navigation, Ctrl+A and replacement.
- [x] Primary drag selection with capture and event-driven edge autoscroll;
      focus/recovery cancel gestures without losing selection.
- [x] Tab/block indentation, Shift+Tab unindent and Ctrl+Tab focus traversal
      through an opt-in `'editor` view; legacy `'field` behavior is unchanged.
- [x] Bounded patch undo/redo, typing/deletion grouping, branch invalidation,
      atomic limit refusal and saved-revision checkpoints.
- [x] Explicit control limits up to65536 scalars/4096 lines and cached line indexes.
- [x] Both-VM model checks and compiled console keyboard/pointer/Save checks.

The demo now uses65536-scalar/4096-line Open/control limits. The legacy workbench stays
key-only; `ui-editor-text-application` explicitly opts into stage2 below.

## 2. Native text and explicit clipboard integration — implemented

- [x] Adapt normalized text/composition/edit/replacement events and assemble
      complete bounded transactions once; reject stale context revisions.
- [x] Publish bounded selection context and candidate-caret geometry. Preedit
      must not insert, and key/text paths must never insert twice.
- [x] Define text ownership across editor focus, menus and modal fields **before**
      enabling TEXT in the application loop: dialogs must remain editable and
      there must not be a competing reader or leaked native proxy.
- [x] Connect Copy/Cut/Paste to the now-implemented `(require 'clipboard)` API.
      No background reads, permission fabrication or clipboard polling.
      Cut deletes only after successful copy; failure preserves selection/text.
- [x] Treat native paste ingress separately from OS clipboard API operations.
      Mock-backend/VM tests must not access the real OS clipboard.

`ui-text-input` is opt-in on an application. Legacy apps retain their existing
scope. The native variant selects one general scope, publishes750-scalar
windows under monotonic context revisions, and maps wide selections through a
range-only context. Native out-of-window edits are refused rather than guessed.
Multipart transactions validate identity/epoch/source/revision/part and the
64KiB UTF8 bound before applying once. Native Enter/deletion key edges do not
also edit; Undo/Redo stays on application keys with native history intentions
unselected. Injected adapters may handle edit intentions instead. Stale text
cannot transfer to a new modal/document.

`set-input-text-cell-caret!` additively uses terminal32's coordinate-space flag,
with the host's actual measured cell geometry. No ABI/syscall/input-reader change
or CSS/font/DPR estimate. Clipboard operations are explicit: F4 Copy, F5/Ctrl+X
Cut, F6 Clipboard Paste (Ctrl+C and Ctrl+Shift+C also copy). Host+C interrupts;
Ctrl+V in TEXT mode is native paste, not a second API read.

The model, compiled host, Unicode/modal/cancellation and injected-clipboard tests
are automated evidence only. Real IME/browser/native clipboard behavior remains
subject to the editor-specific physical acceptance card in stage5.

## 3. Document lifecycle and save safety — implemented

- [x] New/Open/Save/Save As and consistent unsaved-change workflows, with shared
      File/Edit menu descriptors and explicit command shortcuts.
- [x] Preserve detected UTF-8 BOM and LF/CRLF/CR convention; define mixed-line/
      malformed-text policy instead of silently rewriting source.
- [x] Keep an opened-file snapshot and detect external modification before
      writing. A check is not an atomic filesystem snapshot.
- [x] Implement an explicit fresh-backup/failure policy and test close/write
      failures. The VFS currently has no general atomic rename/replace API;
      do not advertise atomic saving or silently overwrite a backup.

`editor-file` owns scoped binary I/O and strict UTF-8, not the control or picker.
Read snapshots preserve raw bytes and encoding metadata; malformed UTF-8/control/
oversized files refuse before buffer replacement. Mixed endings may be opened,
but saving edits requires explicit normalization confirmation (default Cancel).
New resets to LF/no BOM. The editor has File/Edit menus, Ctrl+N/O/S,
Ctrl+Shift+S or Shift+F3 Save As, direct named Save, and default-Cancel unsaved
prompts. A saved checkpoint marks the captured revision, not later edits; a
completed earlier save cannot replace a newly opened document.

Existing data is copied/verified into fresh sibling
`.wdos-editor-backup-1..32` directories (`original` bytes and `target.txt` manifest).
Known entries are never overwritten or automatically pruned. Callers must not
run competing backup writers: absence/content checks are not filesystem locks
or exclusive-create/CAS guarantees. Target bytes are checked before backup and
again before writing, then the closed output is read back and verified. A failed
write can leave a partial target; retained backup paths remain visible in model
metadata. No automatic rollback or crash/power-loss guarantee.

A refused binary close latches the file service off until a fresh Host/reboot,
instead of losing more inaccessible descriptors. Editing/clipboard remain
available; preserve the buffer before rebooting. This is not confirmation that
an OS descriptor closed. Both-VM service/model and compiled menu/format/conflict
tests are automated evidence, not physical native-filesystem certification.

## 4. Larger documents and efficient redraw — implemented

- [x] Adopt larger tested limits in the workbench and remove its small-file Open
      cutoff, while keeping visible bounded refusal and no truncation.
- [x] Replace whole-document copied snapshots/concatenation hot paths with an
      appropriate bounded editing buffer and lightweight revisions.
- [x] Compute line-level damage for edits, caret and selection; use full viewport
      for scroll/layout/focus/replacement or untracked changes. Pace larger files
      in the worker.

A fixed-capacity scalar gap buffer removes whole-document concatenation from
ordinary editing. Moving the gap costs its distance; local typing is bounded to
the inserted patch. Line/tab vectors update from insertion/deletion offsets
without rescanning document characters. Binary searches locate rows/tabs; visible
line rendering does not expand offscreen tails. History accounting is incremental,
and typing/deletion groups cap at256 scalars. These are algorithmic bounds, not
physical RSS/frame-latency certification.

`ui-text-editor-presentation-state`/`ui-text-editor-damage` avoid copied text in
the render path. One edit repairs affected lines; changed line counts repair the
shifted visible tail. Caret/selection endpoints repair their rows; scroll,
replacement, focus changes and untracked multiple edits can use the viewport.
The painter honors shared staging clips and skips unrelated rows.

Native targets may carry a750-scalar window plus origin/document length, retaining
seven-slot compatibility. The workbench uses these windows and mutation versions,
not whole-text snapshots. Its live model holds the editor in slot0; use
`ui-editor-application-text` for an explicit copy. Cleanup materializes the same
final `(text path dirty status format-info)` return model as before.

Both-VM string-oracle tests cover gap/index/undo/refusal behavior. Compiled tests
cover60K/64K buffers,4096-line limits, lazy paint/context, and a65536-scalar,
4096-line Open/Edit/Save cycle. The recorded72-cell edit and144-cell caret move
repair one/two72-column rows rather than the864-cell viewport; no-op movement and
over-limit native input write zero editor cells. File safety remains unchanged.

## 5. Navigation, search and presentation — implemented

- [x] Vertical/horizontal scrollbars and line/column status.
- [x] Find/Find Next/Replace using callback dialogs; replacements are undoable.
- [x] Cached source-preserving Lisp highlighting using existing lexical APIs,
      without reader/eval or per-frame reparsing.
- [x] A short editor-specific Ubuntu/Tauri keyboard/mouse/text/clipboard
      acceptance card, with explicit consent for real clipboard access.

Find uses bounded literal patterns and indexed scalar scans; Replace All is one
preflighted undoable edit. Dialog callbacks reject changed document targets.
Width caches and lexical row checkpoints update per mutation, not per frame.
Syntax uses bounded4096-scalar `pretty-syntax` chunks and stops downstream repair
when unchanged lexical state rejoins; overlong words use symbol/literal fallback.
Compiled host fixtures exercise native search dialogs, scrollbar clicks,
actual token colors and multiline-state repair without source evaluation.
`tools/browser/editor-acceptance.md` is a pending human checklist, not sign-off.

There is no requirement for a pixel UI or a new VM/input ABI. Broader platform,
IME/font and OS certification stays separate from these implementation stages.
