# Editor physical acceptance — pending

Use a fresh, isolated Ubuntu/Tauri instance or a standalone browser profile.
Do not launch the personal app automatically or mount personal documents.
Record app/build, OS, browser/WebKit, keyboard, pointing device and results.
Automated injected-backend fixtures do not certify these checks.

```lisp
(load "/usr/examples/console-ui.lisp")
(ui-run! (ui-editor-text-application "/tmp"))
```

`/tmp` is ephemeral. For filesystem checks, explicitly mount only a fresh
scratch directory; never use existing personal files.

- [ ] Type multiline text; navigate/select with arrows, Shift and Ctrl+Home/End.
      Check tab indentation, undo/redo, line/column status and focus traversal.
- [ ] Use vertical/horizontal arrow, track and thumb gestures on a long/wide
      document. Release outside, resize and blur/return: no stuck capture,
      selection loss or accidental activation.
- [ ] F7 Find, F8 Next/wrap, F9 Replace next/all; toggle Match case. Cancel each
      dialog. Undo Replace All once and verify original content/selection.
- [ ] Open scratch `.lisp` source: token colors appear without running it.
      Edit a multiline string delimiter; downstream colors repair. Toggle
      View/Lisp syntax colors; selection/caret remain readable.
- [ ] New/Open/Quit dirty confirmation defaults to Cancel. Save/Save As preserve
      UTF-8/BOM/endings; inspect a fresh backup. External changes refuse rather
      than overwrite. No atomic/crash-safety claim.
- [ ] Host+C Continue/Abort and blur/return preserve data and restore input.

## Clipboard and native text — explicit consent required

Ask before any real clipboard read/write. Use harmless disposable text only;
copying replaces the user's clipboard and reading can expose private content.

- [ ] With consent, Copy/Cut/Paste and native Ctrl+V edit exactly once;
      cancellation/refusal preserves text. Restore clipboard manually if wanted.
- [ ] If relevant, test physical IME/dead keys/composition, modal-field typing,
      wide selections and resize/zoom caret placement; record exact profile.

Untested IME, hardware, monitor/DPR, filesystem and platform variants remain
unqualified. Leave unchecked items pending; do not infer universal acceptance.

## Agent-run Chromium observation — 2026-12-18

Observed with OpenCode's connected Chromium152.0.7977.167 on Linux, checkout
`7740361` plus working-tree editor changes. This was **browser-tool evidence**,
not a physical keyboard/mouse or Ubuntu/Tauri sign-off.

Fixture: `editor-acceptance.html`/`editor-acceptance.js`, served on a fresh
random loopback origin with isolation headers. It uses the actual compiled
worker and native canvas/input adapter, fresh MemoryProvider files, and no
personal home/init/config, persistence, native bridge or clipboard backend.
The fixture expires after15minutes. Start it with an isolated repository
dev server (the existing `serve-host-save.mjs` prints a suitable origin; replace
the final path with `/tools/browser/editor-acceptance.html`).

Passed through browser key actions, with accepted native contexts inspected:

- Open scratch `source.lisp` through the production file list; actual canvas
  screenshot showed Lisp token colors, editor chrome and scrollbars.
- F7 literal Find selected7..10; repeated F8 selected17..20,28..31, then wrapped
  to7..10. Search cancellation retained the document.
- F9 Replace All changed all three `one` matches to `two`. One Ctrl+Z restored
  the original text and7..10 selection.
- Ctrl+Home and Shift+Right selection; Tab indentation and one-step undo;
  one-based line/column status matched the caret.
- Native character insertion and F3 named Save succeeded, cleared dirty state
  and reported a fresh verified backup.
- Dirty Ctrl+N opened confirmation with Cancel focused; Escape retained text.
- Open BOM/CRLF scratch text, insert one character, Save, Quit: the saved raw
  bytes matched `editor-document-bytes` for UTF-8+BOM/CRLF; the backup `original`
  matched the pre-edit bytes. Quit restored the REPL presentation/input.

Tooling observations: generic `fill` does not commit this native proxy's text.
Burst key actions before context refresh produced visible stale/refused edits;
these were not treated as accepted typing. Subsequent actions were paced and
their accepted contexts checked. No uncaught browser console errors were seen.
This does not establish physical typing latency or hardware behavior.

Still pending: precise pointer/scrollbar drag/outside-release, resize/zoom,
blur/recovery and Host+C Continue/Abort, View toggle/downstream syntax repair,
Replace next/Match case, Save As/external-writer refusal in a live browser,
real mounted-filesystem behavior, real OS clipboard, physical IME/dead keys,
and Tauri. Existing automated fixtures cover many of these model/host paths,
but do not replace the pending physical checks above.
