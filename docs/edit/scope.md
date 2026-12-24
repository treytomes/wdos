# Phase 0 — EDIT scope

## Reference and fidelity

Design baseline: **Microsoft MS-DOS Editor EDIT 2.0**, rather than the earlier
QBASIC-hosted EDIT generation or the modern Microsoft Edit project.
Use its recognizable text-mode application model: top menu bar, blue document
surface, selection/caret, scrollbars, bottom status, file dialogs and bounded
multiple-document/window management.

This is a design reference, not a claim that historical binaries/screenshots
have been executed or every original key/menu has been verified. The Phase 1
visual checklist must record any reference materials used. Do not copy
proprietary code, help text or bundled assets; implement original Lisp code.

The contract below is the application specification. Differences from DOS EDIT
must remain visible in the help and acceptance documentation.

## Required release behavior

1. Full available console viewport, not the demo's fixed small field/buttons.
   Default design target80x25 cells; resize responsively. Menu row0, status last
   row, remaining space for document panes and their owned scrollbars.
2. File/New/Open/Close/Save/Save As/Save All/Exit, explicit dirty confirmations
   defaulting to Cancel, safe file-service snapshots/backups and visible failures.
3. Selection, insertion/deletion, block indentation, insert/overwrite modes,
   grouped undo/redo, clipboard Copy/Cut/Paste and native text ingress.
4. Navigation, Go To Line, scrollbars/drag selection, synchronized line/column,
   document path, dirty and insert/overwrite status.
5. Literal Find/Next/Previous/wrap and Replace next/all, Match case and Whole word;
   no-match/cancel/refusal preserves the document; Replace All is one undo step.
6. Optional-in-use Lisp syntax colors, never reader/eval; plain text remains
   available. This is required functionality but a user-controlled view option.
7. Up to **nine documents and four non-overlapping panes**, staged in Phase 5.
   Phase 1 starts with one document/pane. Panes may show the same or different
   documents; split/close/next/previous and document selection are explicit.
8. Controls/help/About, coherent disabled menu states, no competing input loops.
9. Full recovery after resize/focus/Continue, data-preserving Abort and restoring
   caller presentation/input. The workbench's incomplete Continue repaint blocks
   EDIT release.

Minimum usable surface:40x12 cells. Below that size, show a bounded too-small
notice and keep documents intact; permit recovery and explicit exit, not
clipped/destructive editing. Each split pane requires at least three document
rows plus its chrome; refuse splits that cannot fit.

### Initial appearance

Use the CP437 atlas and CGA colors: blue document background, light-gray text,
light-gray menu chrome with black text/red mnemonics, clearly contrasting
selection/caret, shared EDIT-style dialogs and shaded scrollbars. Focus and
disabled states must remain readable. Palette refinements require actual canvas
checks, not source-only assertions about historical visual fidelity.

## Menus and shortcut contract

| Menu | Required commands |
| --- | --- |
| File | New, Open, Close, Save, Save As, Save All, Close All, Exit |
| Edit | Undo, Redo, Cut, Copy, Paste, Select All |
| Search | Find, Find Next, Find Previous, Replace, Go To Line, Match case, Whole word |
| View | Split, Close Pane, Next/Previous Pane, Documents, Next/Previous Document, Lisp syntax colors, Tab display |
| Help | Controls, About |

Retain tested wdos workbench shortcuts where possible; these are deliberate
compatibility choices, not an exact transcription of DOS EDIT's keys:

| Action | Shortcut |
| --- | --- |
| Help / menu access | F1; F10; Alt+menu mnemonic |
| New / Open | Ctrl+N; F2 or Ctrl+O |
| Save / Save As | F3 or Ctrl+S; Shift+F3 or Ctrl+Shift+S |
| Copy / Cut | Ctrl+C or F4; Ctrl+X or F5 |
| Paste | Native Ctrl+V; explicit OS clipboard read with F6 |
| Undo / Redo | Ctrl+Z; Ctrl+Y or Ctrl+Shift+Z |
| Find / Next / Previous | F7 or Ctrl+F; F8; Shift+F8 |
| Replace / Go To Line | F9 or Ctrl+H; Ctrl+G |
| Select / navigate | Shift+navigation; Ctrl+A; Ctrl+Home/End |
| Indent / unindent / overwrite | Tab; Shift+Tab; Insert |
| Traverse focus | Ctrl+Tab / Ctrl+Shift+Tab |
| Next/previous document | Ctrl+F6 / Ctrl+Shift+F6 |
| Exit | File/Exit, Alt+X or Ctrl+Q |

Escape closes menus/dialogs or cancels gestures; **it does not silently exit the
full editor**. OS-owned shortcuts such as Alt+F4 remain OS-owned. Host+C stays
wdos interruption; ordinary Ctrl+C stays application Copy.
Help must display actual implemented shortcuts, not advertise future commands.

## Document, encoding and resource policy

| Resource | Release limit/policy |
| --- | --- |
| Open documents | 9; no silent eviction |
| Visible panes | 4; one focused native input target |
| Each document | 65536 Unicode scalars,4096 logical lines |
| Total document text | At most589824 scalars across9 documents |
| Undo per document | Existing128 patches/262144 retained patch scalars |
| Typing/deletion groups | Existing256-scalar cap |
| Literal search pattern | 1..512 scalars |
| Dialog replacement field | 0..512 scalars; lower-level model API may accept65536 |
| Native input context | Existing750-scalar window/revision protocol |
| Format | Strict UTF-8, optional initial BOM, LF/CRLF/CR |

These are application policy limits, not measured memory/latency guarantees.
Multiple-pane models must share document text/history, not clone a64K buffer
per pane. Release tests must exercise aggregate limits; no VM/journal-limit
increase is implied.

Malformed UTF-8, unsupported controls, overflow and exhausted resources refuse
without truncation or document replacement. Tabs/LF are permitted; unsupported
display glyphs preserve original scalar data. New files default to LF/no BOM.
Preserve missing final newlines. Mixed-ending edits require explicit
normalization confirmation, default Cancel.

Insert/overwrite policy: selected ranges always replace normally. In overwrite
mode, a single-line text commit replaces up to its scalar length within the
current physical line, never consuming a line separator. Enter and multiline
paste remain insertion operations. Tabs count as one stored scalar, not four
replacement characters. The same rule applies to native and key-only paths.

Whole word uses Unicode letters/digits plus underscore as word constituents;
document-edge or nonconstituent neighbors form boundaries. Hyphens are separators.
Matching is literal, with Unicode case-insensitive comparison when Match case is
off. It never invokes the Lisp reader or changes source data.

## Intentional differences and deferred enhancements

- UTF-8/scalar editing instead of automatic DOS OEM/CP437 byte decoding.
- Modern explicit clipboard/native-text integration and wdos Host interruption.
- Verified fresh backup directories and external-change refusal instead of
  pretending that Save is atomic or always safe.
- Bounded history/document sizes and no silent truncation.
- Responsive console geometry; no fixed historical80x25 requirement.
- Original help text, native wdos file browser and standard dialog controls.

Not required for initial release: arbitrary encodings/OEM import, binary editing,
regex search, soft wrapping, plugins, LSP, terminal commands, project management,
network editing, autosave/crash recovery, automatic session restoration,
printing, persistent preferences, arbitrary floating windows and Unicode font
replacement. Add these only through a separately approved scope change.
