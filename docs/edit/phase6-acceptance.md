# Phase 6 — user-operated acceptance card

**Status: not run.** Automated VM/Node evidence does not fill this card.
The owner approved optional source migration under
[#25](https://github.com/treytomes/wdos/issues/25) on 2026-12-22 while keeping
this physical card pending. Migration does not fill any result below.
Do not launch the personal Tauri instance automatically or automate OS clipboard
reads/writes, native file edits, sleep/focus actions or IME input.

## Record the actual test build

| Field | Actual observation |
| --- | --- |
| Date / tester | Not recorded |
| Actual EDIT packaged source snapshot and dirty changes | Not recorded |
| wdos runtime/build commit; installed vs development build | Not recorded |
| OS / Tauri / WebKit versions | Not recorded |
| Home backend and scratch directory's actual virtual/native paths | Not recorded |
| Keyboard layout / pointing device | Not recorded |
| VM toolbar zoom / browser or OS zoom / display scaling | Not recorded |
| Clipboard consent and chosen harmless scratch content | Not recorded |
| IME / dead-key profile, or explicit deferral | Not recorded |

Record revisions with `git rev-parse HEAD` and scoped `git status --short --
usr/util/edit` in wdos outside the VM, plus the source provenance in
[migration.md](migration.md). A nearby checkout is not proof of the running build.
Save existing work before starting a fresh compiled session. `require` caches
modules: do not mix old/new EDIT definitions while validating.

Use a fresh scratch directory in a confirmed writable mounted filesystem.
Do not test against personal documents. Keep failed/partial targets and backups
for inspection; never delete them automatically. No fixture writes on loading.

## A. Keys, panes, syntax and recovery

Load the test-only helper from a deliberately mounted development checkout
(adjust its virtual path if needed). It is not part of the shipped utility:

```lisp
(load "/home/tests/edit/physical-context.lisp")
(define my-edit (edit-acceptance-application))
(ui-run! my-edit)
```

1. Edit the supplied Unicode/tab/multiline context. Check selection, Ctrl+A,
   indentation, Undo/Redo, Go To Line, INS/OVR and native caret placement.
   Unsupported glyphs may display `?`; copied result data must retain scalars.
2. Toggle syntax colors and tab marks. Delete the opening quote and Undo:
   continuation rows must change/repair without evaluating the text. Try Find,
   previous/wrap, whole-word and Replace All followed by one Undo.
3. New/Open two more documents. Switch with Ctrl+F6/Shift+Ctrl+F6 and Documents.
   Check independent history, dirty flags, search settings and selection.
4. Split to four panes on a sufficiently large surface. Show shared and different
   documents. Move each caret/viewport independently, edit and Undo a shared
   document, and check the other panes repair without changing unrelated data.
5. Drag selection and scrollbar beyond the pane/window; release, return and type.
   No stuck capture, repeated cut/paste or unexpected selection should remain.
6. Shrink below the split minimum. Expect a too-small notice and retained data.
   Close Pane to recover, then enlarge. Do not expect hidden/clipped editing.
7. At the document, a menu, and an edited Find/Replace/file modal, use Host+C
   (Right Ctrl+C by default), then `continue`. Verify complete glyph/color/chrome
   repair, retained modal fields/selection and no repeated I/O/action. Alt+Tab
   away/back must cancel gestures but not silently accept/cancel the modal.
8. Use Host+C, then `abort`. Inspect all retained documents:

   ```lisp
   (edit-workspace-result my-edit)
   ```

   Confirm caller input/screen restoration. Repeat a normal launch/Quit too.

For an optional maximum-size *compiled-only* walkthrough:

```lisp
(define my-large-edit (edit-acceptance-large-application))
(ui-run! my-large-edit)
```

This constructs nine memory documents with no file/clipboard access. Use
Documents to select the `a`, `b` (4096-line), and tab documents; split explicitly.
Check responsiveness, capacity refusal and retained data, recording actual
observations rather than inferring latency from Node timings.
After Abort, inspect sizes without printing all589824 scalars:

```lisp
(map (lambda (result) (string-length (vector-ref result 0)))
  (edit-workspace-result my-large-edit))
```

## B. Fresh mounted filesystem and document ordering

Use only verified-new filenames under the scratch directory. Replace the example
path below with its actual writable virtual path. The directory must already
exist; `#f` expected snapshot refuses an existing target.

After loading EDIT, explicitly prepare a new format fixture if desired:

```lisp
(editor-save-document! "/home/EDIT-SCRATCH/format.txt"
  "first\nsecond" 'crlf #t #f)
```

1. F2/Open that fixture. Confirm UTF-8+BOM/CRLF in status. Edit and Save; inspect
   actual bytes externally: BOM, CRLF and no invented final newline.
2. Inspect the reported fresh `.wdos-editor-backup-N/original/target.txt`;
   it must contain the pre-save bytes. Save again: existing backups stay intact.
3. Save As to a new scratch name. For an existing scratch target, Cancel the
   overwrite confirmation: buffer/path/target bytes remain unchanged.
4. While EDIT holds an opened file, alter it externally using a separate tool.
   EDIT Save must refuse the changed snapshot, retain edits and leave the
   external contents intact. Record the exact external edit and error.
5. Test new-name appearance, malformed UTF-8 and mixed LF/CRLF only with fresh
   scratch files. Open refusal retains all documents; mixed-ending Save defaults
   to Cancel. Explicitly accepted normalization is not an atomic-save promise.
6. Create several dirty documents. Close All: Discard one, Cancel the next;
   every document must remain. Retry with Save/Discard; removal happens only after
   all approvals. Completed saves are not rolled back by later cancellation.
7. Save All: cancel Save As or introduce an external conflict for an early
   document. Later documents must not be saved/closed silently. Quit has the
   same creation-order dirty prompts and default Cancel.

A partial write or close refusal is a failure to record, not a reason to retry
unsafe descriptors. Preserve results/files before reboot. No atomic replacement,
locking, crash durability or hostile-concurrency guarantee is being certified.

## C. Clipboard — only with explicit consent

Use harmless scratch text; do not read a personal clipboard merely to test it.

1. F4/Ctrl+C Copy and F5/Ctrl+X Cut: check Unicode/multiline data. Cut deletes only
   after accepted copy; a refused operation retains selection/text.
2. F6 explicitly reads once. Native Ctrl+V is native text ingress, not a second
   clipboard API read. Check multiline/Unicode paste and no duplicate insertion.
3. With multiple/shared panes, verify the action affects only its captured target.
   If an operation waits, Continue joins it; Abort retains document data and does
   not later insert the reply into another pane.
4. Clear or replace scratch clipboard contents only through an explicit user
   action. An issued write can complete after cancellation; no rollback promise.

## D. Zoom and optional IME/dead keys

1. At VM toolbar 1x, then 2x and a larger integer zoom that still fits the task,
   check clicks, wheel, selection drag and caret/IME candidate alignment. Toolbar
   zoom changes logical layout; it is not browser zoom or DPR multiplication.
   Too-small split surfaces must retain data, not stretch the old layout.
2. Record browser/OS zoom and display scaling separately. Untested monitors/DPR
   combinations remain untested; one passing profile is not universal coverage.
3. Only for the selected/consented IME or dead-key profile: compose and cancel,
   commit Unicode, replace a selection, change focus and invoke a modal. Verify
   one committed insertion and no stale composition after recovery.
4. If no relevant IME/dead-key profile is tested, record **deferred by user**,
   not Pass. Broader platforms/engines/hardware can likewise be explicitly deferred.

## Results and release decision

| Group | Pass / Fail / Not run / Deferred by user | Evidence / limitations |
| --- | --- | --- |
| A — keys/panes/syntax/recovery | Not run | |
| A — optional maximum-size walkthrough | Not run | |
| B — mounted formats/backups/conflicts/order | Not run | |
| C — consented clipboard | Not run | |
| D — toolbar zoom / selected IME profile | Not run | |
| Caller restoration / no unsaved data loss | Not run | |

For failures, record the exact steps, expected/observed behavior and retained
data. Keep scope-specific passes separate from explicit deferrals. The user must
review this record before declaring Phase 6 accepted or approving Phase 7;
agents do not check off physical gates from synthetic tests.
