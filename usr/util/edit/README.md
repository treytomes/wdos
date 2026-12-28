# EDIT

EDIT is an optional Lisp console editor, inspired by MS-DOS Editor 2.0.
It shares wdos's `console-ui`, editor, file and clipboard libraries.

At the standard compiled prompt, run:

```lisp
(edit)
```

`load` or `require` of `/usr/util/edit/init.lisp` only installs definitions.
System startup defines `edit` before home initialization without loading EDIT.
With no arguments it delegates to `(run-file "/usr/util/edit")`, returning `"/usr/util/edit"` on Quit.
`(edit "README.md")` opens one existing readable file relative to the current
folder. Absolute paths, `~/` and spaces are supported. Invalid paths, devices,
invalid text and size violations raise a condition before the UI opens. Neither
form automatically saves or creates files. Both return the utility path on Quit.
A home override wins and survives a live home switch unless replaced. Reboot with
an unrelated home to restore the default, or use the explicit `run-file` form.
No `/bin/edit` or home file is installed. See [#61](https://github.com/treytomes/wdos/issues/61).
Interactive use is compiled-only; the reference evaluator supports finite
models with smaller scale workloads. Missing host capabilities refuse visibly.
The utility is distributed as Lisp source, not a precompiled application.

The editor supports nine documents and four shared-buffer panes, Find/Replace,
Open/Save/Save As, verified non-atomic backups and explicit clipboard actions.
Save under `/home` or another permitted writable mount, not read-only `/usr`.
Copy/Cut/Paste require the existing host clipboard capability; loading never
accesses the OS clipboard. File/backup safety and editor limits are unchanged.

Press Alt+F, then N (New), O (Open), C (Close), S (Save), A (Save As) or X
(Exit). Only the active File menu takes these unmodified, non-repeating keys.
F2 and Ctrl+O still open the picker.

Open and Save As choose source colors by suffix, ignoring case: `.md` and
`.markdown` select Markdown, `.lisp` and `.scm` select Lisp, others plain text.
View / Syntax colors toggles the current document until its next successful
Open or Save As. Enabling colors on an unknown suffix selects Lisp.
Markdown highlights headings (yellow), fenced and inline code (light green),
links (light cyan), and emphasis (light magenta). Selection and caret win.
The literal text is never rendered, executed, fetched or reformatted.

Migration is tracked in [#25](https://github.com/treytomes/wdos/issues/25).
The original `lisp-wdos/util/edit` copy and personal `(edit)` launcher are
preserved; that launcher is not automatically switched to this utility.
**Physical EDIT/Tauri/IME/clipboard acceptance remains pending.**
The existing syntax-host assertion failure remains a verification blocker.

Development material is separate from the shipped runtime:
- [Architecture](../../../docs/edit/architecture.md)
- [Scope](../../../docs/edit/scope.md)
- [Historical acceptance evidence](../../../docs/edit/acceptance.md)
- [Physical acceptance card](../../../docs/edit/phase6-acceptance.md)
- [Tests](../../../tests/edit/README.md)
- [Source provenance](../../../docs/edit/migration.md)
