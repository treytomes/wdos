# EDIT

> Historical source README from `lisp-wdos/util/edit`, captured 2026-12-22.
> Current launch and migration boundaries are in
> [the shared utility README](../../usr/util/edit/README.md) and [#25](https://github.com/treytomes/wdos/issues/25).
> Original phase claims below are historical, not current verification or physical acceptance.

An independent Lisp console editor under development for wdos, inspired by
Microsoft MS-DOS Editor **EDIT 2.0**. The design uses that generation's full-screen,
menu-driven, multiple-document editing model, with explicitly documented wdos
differences. It is not an x86 emulator or a byte-for-byte historical port.

**Status: Phase 5 document/window management implemented.**
Phase 6 automated scale/resilience and syntax timing are implemented;
physical acceptance is pending, and migration remains on hold.
EDIT now supports nine documents and four shared-buffer panes, full-window chrome, native text,
Open/Save/Save As, verified backups, format preservation and safe dirty prompts.
Go To Line, insert/overwrite and explicit Copy/Cut/Paste are now enabled.
Literal Find/Previous/Replace and source-preserving display preferences are
enabled, alongside document selection, split/close panes and ordered Save All/Close All.
No application was installed or added to home
initialization. Physical Tauri acceptance for this new application is pending.
The Phase 1 folder checkpoint was committed as `4d6fa92`.
Phase 2 was committed as `1932fd7` and Phase 3 as `dc53204`.
Phase 4 was committed as `44460dc`; Phase 5 as `e915761`.
Phase 6 is the current uncommitted development increment.
Its initial scale checkpoint is `dd1f450`; the current follow-up completes
automated syntax timing and prepares the user-operated acceptance card.

- [Roadmap](TODO.md): implementation phases and task status.
- [Scope](docs/scope.md): required features, limits, shortcuts and differences.
- [Architecture](docs/architecture.md): planned modules and ownership.
- [Acceptance](docs/acceptance.md): evidence, profile and release gates.
- [Physical Phase 6 card](docs/phase6-acceptance.md): preparation, exact checks and
  unfilled results; no automatic Tauri/OS-device access.
- [Tests](tests/README.md): test layers and planned runner contracts.

## Development home and dependencies

Runtime source stays in `lisp-wdos/util/edit/` until migration is approved.
Use the current compiled wdos runtime and its `console-ui`, `editor-file`,
`clipboard` and `pretty` standard-library services. EDIT requires its used
console-ui components and file browser, still deferring unused Markdown imports.
Do not vendor those services
or load `/usr/examples/console-ui.lisp` to implement EDIT.

The sibling `wdos/` checkout owns shared toolkit/runtime fixes. EDIT-specific
logic, fixtures and help stay here. Preserve unrelated source, personal files,
existing launchers and the root `wdos.project.json` until explicit integration.

## Launch

With this repository mounted as VM `/home`, the interactive entry is:

```lisp
(run-file "/home/util/edit")
```

`run-file` selects `init.lisp`. The module defines `edit-run!`, with a
top-level main-module guard that runs it only on explicit execution.
`load`/`require` install definitions quietly, without opening files, starting
UI, reading the clipboard or writing settings.
`require` caches modules within a VM. After changing EDIT sources during
development, use a fresh wdos session to avoid mixing old/new module definitions;
save unsaved documents and other session work before rebooting.

The explicit API is:

```lisp
(load "/home/util/edit/init.lisp")
(edit-run!)
```

Initial behavior is a new untitled document. Ctrl+N creates a new document;
F2/Ctrl+O opens; F3/Ctrl+S saves; Shift+F3/Ctrl+Shift+S opens Save As.
New/Open adds a document without replacing unsaved work. File/Close removes the
active document; closing the last document leaves a fresh untitled document.
Save All saves dirty documents in creation order, stopping on cancellation/refusal.
Use File/Exit, Alt+X or Ctrl+Q to quit; dirty actions offer Save/Discard/Cancel
with Cancel focused. Cancelling Save As or a failed Save never completes the
pending destructive action.
Escape closes a menu/dialog, not the editor. F1 opens Controls.
The full viewport requires40x12 cells; smaller windows retain text and show a
notice. Recovery repairs the entire owned presentation, including modal dialogs.
Headless interactive execution refuses cleanly.

### Documents and panes

Ctrl+F6 / Ctrl+Shift+F6 switches to the next/previous document in the active pane;
View/Documents lists all open documents and their dirty flags. Document text,
history, saved revision, format, search and editing preferences stay with that
document. New documents start with fresh preferences. No settings file is written.

View/Split appends a horizontal pane showing the same document. Each pane has
its own caret, selection and viewport, but shares the document's single buffer,
history and format. Ctrl+Tab / Ctrl+Shift+Tab, View/Next/Previous Pane or a click
focuses another pane. Choose a different document independently in each pane.
Close Pane removes only the view, never its document, and refuses the last pane.
Each split needs three editing rows plus title/scrollbar chrome; at80x25 all four
fit. Shrinking below that bound retains every document/pane, disables editing
and permits Close Pane to recover.

Shared edits map sibling scalar selections through tracked patches (including
grouped typing/deletion and Undo/Redo); positions inside replaced text move to
its end. Viewports remain independent and are clipped by the shared painter.
Switching focus invalidates native/clipboard targets even between two panes of
the same document. Edits repair affected panes, not unrelated documents.

Close All and Quit prompt dirty documents in creation order, with Cancel focused.
Document removal waits until every approval/save succeeds. Cancelling or changing
any captured document retains all documents; completed saves are not rolled back.
Save All also stops at the first refusal. The active pane may show the document
currently being prompted. Closing a document redirects its panes to the first
remaining document.

### Editing and clipboard

Shift+navigation/drag selects; Ctrl+A selects all; Tab/Shift+Tab indents blocks.
Tabs use four-cell display stops without changing stored text. Ctrl+Home/End
goes to document ends, and Ctrl+G opens a validated one-based Go To Line prompt.
Navigation follows the caret; scrollbar/wheel scrolling preserves selection.
Ctrl+Z undoes grouped typing/deletion or an atomic replacement;
Ctrl+Y/Ctrl+Shift+Z redoes. Saved checkpoints survive undo/redo.

Insert toggles the visible INS/OVR mode (also available in Edit).
In OVR, collapsed single-line commits replace scalars only within that physical
line. Selected ranges replace normally; Enter/multiline paste inserts.
Tabs are one stored scalar; Tab itself retains indentation semantics.
Native text and explicit single-line Paste share this policy.

F4/Ctrl+C copies; F5/Ctrl+X cuts only after an accepted copy with an unchanged
target; F6 explicitly reads OS clipboard text. **Ctrl+V remains native ingress**,
never another API read. Empty clipboard/selection is a no-op. Refusal, changed
targets and overflow retain data; Abort clears pending jobs. Continue joins the
original access. An issued OS write can complete after cancellation and is not
rolled back. Browsers still require a genuine external clipboard action; Tauri
uses its native backend. No automatic reads or application clipboard cache.

### Search and presentation

F7/Ctrl+F opens Find; F8/Shift+F8 finds the next/previous match, wrapping once.
Search defaults to Unicode case-insensitive literal matching; Match case and
Whole word are Search-menu checkboxes. Word constituents are Unicode letters,
digits and underscore; hyphens and other nonconstituents form boundaries.
No regex, reader/eval or text normalization occurs.

F9/Ctrl+H stages Find text, replacement text (empty deletes), then Replace next
or Replace all. Replace next uses a currently selected eligible match, otherwise
locates the next one. Replace all handles non-overlapping matches in one undo.
Cancel, no match, capacity refusal and stale dialog targets preserve document
text/selection/history. Cancel also retains previous query/replacement settings.
New/Open starts fresh document-owned search state; switching preserves it.
Dialog fields are single-line and bounded512 scalars; the private model supports
bounded literal multiline queries/replacements as well.

View toggles cached Lisp syntax colors and tab marks (CP437 right arrows).
Tab widths remain four-cell stops; markers never change saved data, history,
selection or scalar offsets. Syntax propagation repairs downstream lexical
state without evaluating source.

To inspect unsaved text after Abort, retain an application explicitly:

```lisp
(load "/home/util/edit/init.lisp")
(define my-edit (edit-application))
(ui-run! my-edit)
```

After Quit/Abort, `(edit-application-text my-edit)` returns a copied document.
`(edit-workspace-result my-edit)` returns copied results for **all** open documents
in creation order, including unsaved data after Abort.
`edit-application-result` returns copied
`#(text dirty? status syntax? path format-info)`. Format-info is
`#(ending bom? mixed? last-backup backup-state io-ready?)`.
`edit-run!` returns that result on normal completion; Abort exits its computation.

## Testing workflow

There are503 finite checks per evaluator/compiled CLI:45 shell,85 file/lifecycle,
79 editing,79 search/presentation,124 workspace,61 scale/resilience and30 syntax-scale.
Fifteen compiled-host groups cover the production application.
Reference scale fixtures use2048 scalars/40 history edits, while compiled uses
65536 scalars/140 edits; maximum-scale evidence is explicitly compiled-only.
Syntax fixtures likewise use64 lines/2048-scalar long lines in reference versus
4096 lines/65536 scalars in compiled.
The host tests reproduce the old workbench's incomplete Continue repaint and
verify EDIT's full document/modal repair using completed-render observations.
They also cover native text/pointer/wheel,79-cell line repair at80x25, small-window
refusal, repeated launch, nested-screen refusal and restored caller cells/colors.
These are automated evidence, not physical Tauri qualification.

### File safety

Open stages strict UTF-8 decoding, allocation and scalar/line validation before
publishing a new document. BOM, LF/CRLF/CR and missing final newlines are preserved.
Saving mixed endings requires an explicit default-Cancel normalization prompt.
Raw snapshots detect external modifications and newly appearing destinations.
Existing data is copied into fresh verified `.wdos-editor-backup-1..32`
directories; known backups are never overwritten or pruned. Full backup paths
remain available in `edit-application-result`, even if the status row clips them.

These are non-atomic saves, not locks/CAS/crash recovery. Write failure can leave
a partial target. A refused close blocks further file-service I/O until a fresh
Host/reboot, while editing and native text remain available. Preserve document
data before rebooting; do not retry descriptors or pretend a close succeeded.
Generation/revision guards reject stale dialog/read results and prevent late
saves from changing a newer document or marking later edits clean.

Menu chrome is staged by the shared wdos painter so blank rows/frame prefixes
never reach the terminal. First unobscured full paint uses direct final row
writes and avoids a redundant full-grid fill/stage; modal/uncover/partial damage
still uses final-cell staging. Cold source compilation remains noticeable.
After the first launch, `(edit-run!)` reuses the loaded definitions; see the
recorded Node-only timing scope in [acceptance](docs/acceptance.md).

From the **lisp-wdos repository root**:

```sh
node ../wdos/bin/wdos.mjs util/edit/tests.lisp
```

This is the compiled finite-model entry, not an interactive launch.
Default CLI home is read-only; models use staged/injected drawing, no OS devices.

```sh
node util/edit/dev/run-tests.mjs
node util/edit/dev/run-tests.mjs --vm reference --suite model
node util/edit/dev/run-tests.mjs --vm compiled --suite files
node util/edit/dev/run-tests.mjs --suite editing
node util/edit/dev/run-tests.mjs --suite search
node util/edit/dev/run-tests.mjs --suite workspace
node util/edit/dev/run-tests.mjs --suite scale
node util/edit/dev/run-tests.mjs --suite syntax-scale
node util/edit/dev/run-tests.mjs --suite host --check "maximum aggregate"
node util/edit/dev/run-tests.mjs --suite host --check "maximum syntax"
node util/edit/dev/run-tests.mjs --suite host --check workspace
node util/edit/dev/run-tests.mjs --vm compiled --suite host
```

The runner drives both actual evaluators and the real compiled worker/console.
The files suite additionally covers partial writes, close refusal, newly
appearing destinations, stale completions and unissued mixed-save Abort.
Editing tests use restored Lisp service mocks; host clipboard tests inject a
memory-only backend. Full-size host tests verify750-scalar windows,64K selection,
overflow refusal and unsupported-glyph scalar retention. No OS clipboard access
or physical performance acceptance is inferred.
Search fixtures cover direction/wrap/overlaps, Unicode word boundaries,
single-operation replacement undo/refusal, staged cancellation/stale dialogs,
linear dense-query gap reads and lexical cache parity. The compiled host drives
native search fields, options, replacement, Continue and source-preserving
tab/syntax repair, with zero console clears.
Workspace fixtures cover nine-document/four-pane limits, shared history and
independent views, pane-target invalidation, staged Close All/Save All,
inactive saves, native document selection, outside pointer release, shrinking,
full Continue repair and inspectable multi-document Abort.
Scale fixtures forbid ordinary full-text materialization, bound native reads,
exercise scalar/line/history refusal and inject allocation/painter failures.
The aggregate host holds589824 scalars/nine distinct buffers/four panes, with
4096-line and65536-tab documents. A64K equal-length edit repairs79 document cells
and zero unrelated-pane cells. The runner reports preparation, first-paint and
edit wall times in the compiled Node host—not physical Tauri latency/RSS claims.
Syntax timing now covers whole-document state changes, Undo and local rejoin.
4096 changed lexical rows repaint only the22 visible rows; a rejoined local edit
repairs79 cells. Cached physical rows are copied explicitly (up to64K for a single
long line), with<=4098-scalar lexical chunks; stable frames do not reparse. No
general full-text materializer is invoked by syntax repair. These cache costs
must not be described as zero-copy syntax. Physical acceptance remains open.
Its CLI is described in [tests/README.md](tests/README.md). Integration with the
root project file remains a later explicit decision.

When shared wdos code changes, run its focused checks from the wdos checkout:

```sh
npm run paces -- --module console-ui
npm run paces -- --module examples --check editor
npm run typecheck
```

Physical Tauri testing uses a fresh scratch folder, user-operated input and
separately recorded consent for clipboard operations. Never launch the personal
Tauri instance automatically. Record the actual build/profile, not just a nearby
checkout's revision.
Follow [the Phase 6 card](docs/phase6-acceptance.md). Its optional quiet context
constructors are loaded with `(load "/home/util/edit/dev/physical-context.lisp")`;
they do not run UI, touch files or access the clipboard on loading. Retain the
application and run `ui-run!` explicitly, then inspect `edit-workspace-result`
after Abort. All physical result fields remain **Not run** until the user tests.

## Migration

Phase 7 will select packaging/launcher paths, inventories and integration tests.
No `/usr/util/edit` deployment, `/bin` command, package publication or home
launcher is authorized by Phase 0.
