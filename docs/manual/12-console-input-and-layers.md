# 12. Console, input and program layers

**VM zoom:** toolbar zoom1x..16x relays out the drawable surface in logical
pixels; at1x these are the CSS pixels used throughout this chapter. At higher
zoom, native mouse positions/pixel wheel deltas divide by the VM scale, while
text-cell hit testing stays in logical cells and native candidate carets scale
back to viewport CSS. `display-size` and installed display sizes report logical
dimensions, not enlarged canvas backing or physical monitor pixels. Browser
zoom/DPR are separate. See [Zoom and fullscreen](01-getting-started.md#zoom-and-fullscreen).

This chapter is the complete reference for the **implemented** console API in
both evaluators. Start with [the prompt tutorials](02-the-prompt.md#console-position-and-colors)
if you have not drawn on the screen before. These are low-level procedures,
not an ANSI terminal or widget toolkit. General keyboard, committed Unicode text,
composition previews, native editing intentions, mouse pointer and wheel input
are implemented. Bounded surrounding context and revision-tagged
replacement/autocorrect are implemented, not guessed document offsets.

Complete runnable Lisp files are shipped under `/usr/examples`; use `run-file`
to start their guarded demos. `load` only installs their definitions:
[console drawing](../examples/console-drawing.lisp),
[finite frames](../examples/finite-frames.lisp),
[program text](../examples/program-text.lisp),
[pixel shapes](../examples/pixel-shapes.lisp),
[pixel points](../examples/pixel-points.lisp),
[keyboard inspectors](../examples/keyboard-inspectors.lisp),
[Unicode buffer](../examples/unicode-buffer.lisp),
[mixed devices](../examples/input-mixed-devices.lisp) and
[temporary prompt settings](../examples/prompt-settings.lisp).
Drawing examples change visible cells, not just print a transcript. Interactive
examples stop on Escape, event budget or inactivity; each file states its limits.

These contracts describe the integrated working source. A published site or
older runtime can lag it: consult `(documentation 'name)` in that machine.

## Finding an operation

- [Console state](#console-state): dimensions, caret, colors, cursor and scopes.
- [Drawing](#drawing): positioned strings, raw CP437 cells, clearing and scrolling.
- [Colors and transparency](#colors-and-transparency): RGBA records and palette.
- [Delivery, frames and page size](#delivery-frames-and-page-size): flushing and timing.
- [Raw input](#raw-input): modes, events, held keys and finite key-inspector examples.
- [General keyboard events](#general-keyboard-events): shared subscriptions,
  exact shortcuts and recovery snapshots.
- [Text, IME and native editing](#text-ime-and-native-editing): opt-in commits,
  previews, editing intentions and candidate-caret placement.
- [Mixed-device loop](#mixed-device-loop): one reader, finite bounds and recovery.
- [Live terminal ports](#live-terminal-ports): shared line input and explicit controls.
- [Mouse and wheel input](#mouse-and-wheel-input): CSS coordinates, capture,
  native wheel units and explicit console-cell conversion.
- [Program layers](#program-layers): handles, text/pixel methods and presentation.
- [Startup and prompts](#startup-and-prompts): a persistent shell-style setup.

## System reports and editable Lisp

The default console's presentation procedures are
`(set-console-presentation! settings)`, `(reset-console-presentation!)` and
`(console-presentation-settings)`. Their bounded data-only options, palette,
copying/image rules and plain fallback are specified in
[Chapter 2](02-the-prompt.md#input-colors-and-console-presentation).
They do not change generic `display`, program text layers or explicit
`console-control` operations.

Only source-classified system reports receive diagnostic spans. Their styling
flushes earlier drawing in order, saves/restores colors and inverse only, and
never restores the report caret. Failed styling is not another condition or
a reason to repeat a prefix. Deferred refusals remain one-shot. Runtime read
errors, unhandled conditions, interrupt warnings, native traps and worker
faults keep distinct reporting paths; handled conditions and application
restarts are not automatically debugger events. The compiled debugger's
numeric context, suspended scopes and restart selection are unchanged.

Trusted Lisp line metadata is copied before input begins, separately from
completion names; no per-key VM calls, macros or user callbacks are involved.
Syntax spans map scalar input through existing tab/wrap cells without selecting
new stream colors. Application/masked input and raw/general G4 captures are
excluded, including uncommitted composition previews. This is neither a full
editor nor Unicode console/font support.

## Common contracts

Console procedures, colors, events, prompts, time queries and program-layer
methods are loaded at boot and need no `require`. Examples may include
`(require 'display)` to make their library dependency explicit; it is already
loaded at the standard prompt.
`console-*` targets the default terminal even when output is redirected.
Standard `display`, `write`, `write-string`, `write-char`, `newline`, ports and
`format` retain their meanings; `(display 7)` prints 7, not a layer selection.
No printable text is interpreted as a terminal command.

Square brackets in signatures mean optional arguments; do not type them.
All mutators below return the **unspecified value**, not a boolean, and do not
replace the REPL's `_`. Scopes return their thunk's value. A thunk is a
procedure called with no arguments. Queries return the stated Lisp values.
Wrong argument counts/types, out-of-range values and unavailable host
capabilities raise conditions, not silent substitutions. Validation applies
even to off-screen or empty drawing. Host delivery failures can be deferred
until a [barrier](#delivery-frames-and-page-size).

Cell coordinates are zero-based, **column first, row second**, from top-left.
Coordinates and scroll amounts must be exact integers in
**-2147483648 through 2147483647**. Rectangle widths/heights must be exact integers
in **0 through 2147483647**. Colors must be standard color records, not CSS
strings. Boolean setters require exactly `#t` or `#f`.

## Console state

| Call | Result or effect |
| --- | --- |
| `(console-size)` | List `(columns rows)` of exact integers: visible text cells. |
| `(console-position)` | List `(column row)` for the next stream write. |
| `(set-console-position! column row)` | Clamp signed coordinates to the visible grid; move only the caret. |
| `(console-colors)` | List `(foreground background)` of selected color records. |
| `(set-console-colors! foreground background)` | Select both colors atomically for future output; no existing cell is recolored. |
| `(console-inverse?)` | Boolean: future text swaps selected foreground/background. |
| `(set-console-inverse! boolean)` | Select inverse output, without recoloring existing cells. |
| `(console-cursor-visible?)` | Boolean: selected cursor visibility. |
| `(set-console-cursor-visible! boolean)` | Show/hide the cursor. |
| `(console-cursor-blink?)` | Boolean: selected cursor blinking. |
| `(set-console-cursor-blink! boolean)` | Enable/disable blinking at the host's period. |
| `(console-tab-width)` | Positive exact integer: effective absolute tab interval, default 8. |
| `(with-console-state thunk)` | Return the thunk's value, restoring caret, colors, inverse, cursor visibility and blinking when the scope is left. |

A fresh text terminal selects light-gray foreground, transparent background,
inverse off and blinking on. Cursor visibility also follows editor/host
ownership; query it rather than assuming it during a program. Startup scripts
can change these selections.

The tab interval is the symbol `'tab-width` in `*env*`, not a separate console
setting. Positive exact settings up to 9007199254740991 are supported; absent
or invalid values fall back to 8 without rewriting the table. The persistent
JSON spelling is `"tab-width"`; see [user settings](02-the-prompt.md#user-settings-homewdosjson).

In the reference evaluator, pending-datum replay checkpoints the `*env*` binding
and its builtin `tab-width`, `prompt` and `presentation` entries. Before a retry,
those entries return to their datum-entry values, so standard copied settings
snapshots can restore the original state after a frame/I/O wait. The logical
tab-width tracker replays alongside journaled environment delivery, without
repeating earlier host changes or output prefixes. Accepted host effects are
not rolled back, and successful final changes persist. This is a
shallow builtin-settings checkpoint: arbitrary custom keys and mutable values
are **not** environment transactions. The compiled evaluator resumes its stack
directly and does not need this replay checkpoint.
Stops are absolute columns 8, 16, … by default, not measured from the start of
a positioned string.

A position query can report column equal to the width: a stream write has
filled the row and the **next** character will wrap. Explicit movement clamps
to a visible cell and removes that pending wrap. Scoped restoration preserves
pending wrap when the width is unchanged; after resize it clamps to the new
grid. Shrinking clips backing cells, not reflows text; growing can reveal them
again. It does not replay your program.

Scopes nest and restore on normal return or unwinding after error/interrupt.
A resumable debugger break stays inside the scope until continue or abort.
Restoration does **not** undo text, history, definitions, files, `*env*`, input
mode, held keys or queued events. Input mode has its own scope.

```lisp
(with-console-state
  (lambda ()
    (set-console-position! 0 0)
    (set-console-colors! color:yellow color:blue)
    (set-console-inverse! #f)
    (set-console-cursor-visible! #f)
    (set-console-cursor-blink! #f)
    (display "temporary style")
    (list (console-size) (console-position)
          (console-inverse?) (console-cursor-visible?)
          (console-cursor-blink?) (console-tab-width))))
```

## Drawing

### Scoped top console headers

An application can reserve a header on the **console's own text plane**. Unlike
program-layer overlays, positioned text in this header remains visible while
the ordinary line editor reads. This does not relax layer suppression or create
another keyboard owner.

| Call | Result or effect |
| --- | --- |
| `(console-reserved-top)` | Effective reserved row count, or zero. |
| `(console-reserve-top! rows)` | Reserve top rows and return an exact release receipt. |
| `(console-release-top! receipt)` | Release the most recent reservation and restore its covered header cells; unspecified. |
| `(with-console-reserved-top rows thunk)` | Scoped reservation; return the thunk's value and release on return/unwind. |

The requested count is an exact integer from 1 to 64 and must initially leave
at least one stream/input row. At most eight reservations may nest, each saving
at most 65536 backing cells. A nested scope cannot request fewer rows than its
parent. Acquisition/release while a line is active, invalid receipts and
out-of-order release are refused before effects.

Stream writes, automatic and explicit scrolling, `console-clear!`, caret
movement and the normal editor stay below the effective header. Positioned
drawing retains full-grid coordinates and may intentionally draw inside it.
Use `with-console-state` for temporary colors/inverse; release does not rewind
the transcript caret or restore style. Default behavior is unchanged without
a reservation.

```lisp
(with-console-reserved-top 5
  (lambda ()
    (with-console-state
      (lambda ()
        (set-console-inverse! #f)
        (console-write-at! (- (car (console-size)) 29) 1
                           "Mean compound: n/a" color:white color:blue)))
    (console-flush)
    (read-line)))
```

On shrink, the effective header is clipped to leave one stream/input row;
applications should hide their panel if it no longer fits and reanchor at a
safe boundary. The normal grid resize still cancels an active line, rather
than replaying it at stale geometry. At extremely small sizes the one remaining
stream row can lie within the originally saved header: releasing restores the
original header there too. Newly allocated header columns restore as blank.
The Host restores clipped backing cells as well, so an old panel cannot
reappear on later growth. Halt releases reservations after cancelling input.

These receipts/scopes are transient UI ownership, not session-image resources.
Release them before saving/restoring images; UI reattachment is unsupported.
Unsupported/headless terminals raise a condition. Controls 34 (eight-byte
row/receipt packet), 35 (four-byte release receipt) and 36 (four-byte effective
count) use the existing terminal-handle control syscall. Reservation requires a
writable handle even though it returns a receipt; no new syscall is introduced.

### Positioned drawing and scrolling

| Call | Result or effect |
| --- | --- |
| `(console-clear!)` | Fill the visible console with spaces using effective colors after inverse; move caret to `(0 0)`. |
| `(clear)` | Alias for `console-clear!`, not a session reset. |
| `(console-clear-region! column row width height)` | Clear a clipped rectangle with effective colors; leave caret/style alone. |
| `(console-scroll! lines)` | Positive moves text up, negative down; fill exposed rows with effective-color spaces. Move/clamp caret row with the text, preserving its column. |
| `(console-write-at! column row text [foreground [background]])` | Draw a clipped single-row string, without wrapping, scrolling or moving the caret or selected style. |
| `(console-cell column row)` | Literal `(glyph foreground background)`, or `#f` outside the visible grid. |
| `(set-console-cell! column row glyph [foreground [background]])` | Write one literal raw cell, without moving caret/style. |

Drawing clips negative origins and right/bottom edges. A wholly off-screen
cell write or empty rectangle does nothing; zero scroll does nothing. Scrolling
by an absolute amount at least the height blanks the visible grid. Clear does
not change definitions, files, history, environment or other layers.

Positioned text requires a string. `\n` and `\r` anywhere in the string,
including a clipped-away suffix, raise a condition before drawing.
Tabs expand into spaces at absolute stops. Omitted foreground/background use
the selected colors; a foreground-only argument leaves the selected background.
Inverse applies after those overrides. Clear and scroll also honor inverse.

The screen is a CP437 glyph grid, **not a Unicode font**: ordinary text keeps
codes 0–255 as glyph indices and replaces characters above 255 with `?`.
Stream newline/carriage return/tab retain their control meanings.
A raw cell instead requires an exact **glyph number 0–255**, including every
CP437 control glyph: raw 9 is a glyph, never tab expansion. Raw writes ignore
inverse and store colors literally. Queries report stored colors, including
transparent RGB channels, not pre-inverse selections.

```lisp
(with-console-state
  (lambda ()
    (set-console-colors! color:white color:blue)
    (set-console-inverse! #f)
    (console-clear!)
    (console-write-at! -2 0 "ABCD") ; CD at columns 0 and 1
    (console-write-at! 2 1 "a\tb" color:yellow)
    (set-console-cell! 0 2 9 color:white color:transparent)
    (console-clear-region! 10 0 3 1)
    (console-scroll! 1)
    (console-scroll! -1)
    (list (car (console-cell 0 2)) (console-cell -1 0))))
; (9 #f), on a grid with at least three rows
```

### Restoring application screens

For a dedicated console application, use `(with-console-screen thunk)`.
It preserves the previous console text and caret/style, lets the thunk redraw
the console, then restores that prior screen on return or unwind. It also hides
other program layers **for presentation only** while active; their content,
alpha and modes are not reset. No keyboard owner is selected implicitly.

The lower-level `(console-save-screen!)` returns a receipt, and
`(console-restore-screen! receipt)` restores that exact active scope. Both use
the existing terminal control syscall (four-byte controls 37 and 38); acquisition
requires a writable terminal even though it returns a receipt. The initial
snapshot is at most 65536 backing cells. An existing screen/header reservation,
an active line editor or stale receipt is refused before effects.

```lisp
(with-console-screen
  (lambda ()
    (console-clear!)
    (console-write-at! 2 1 "Temporary application")
    (console-flush)
    (with-input-events '(key resize)
      (lambda () (input-read-event)))))
```

Choose exactly one input interface for the application. General events permit
a program-owned composer and resize handling without a competing line editor.
Halt cancels input and restores the snapshot. Restoration includes hidden backing
after shrink/grow; newly allocated cells are blank, and caret state clamps to
current geometry. It does not restore files, history, environment settings or
input subscription state; input scopes restore their own ownership.

Application screen receipts are transient Host authority, not saved-image UI.
Close the scope before image operations. A reference evaluator may support finite
scopes without certifying an indefinitely suspended/replayed application loop.

## Console UI applications

Explicitly `(require 'console-ui)` loads the optional `/lib/console-ui.lisp`
entry point and `/lib/console-ui/` components. It is a **cell-based console UI**,
not a pixel/tile toolkit. The existing `ui-*` names are console-specific; import
does not draw, start an event loop, or take input ownership.

```lisp
(require 'console-ui)
(run-file "/usr/examples/console-ui.lisp")
```

The guarded counter demo is quiet on `load`/`require`. `run-file` starts it:
Tab/Shift+Tab focus buttons, Enter/Space activate, primary clicks select, and
Q exits. The prior screen/style/input are restored. It needs a real console;
batch CLI can use data helpers/injected drivers but cannot provide a screen.

The counter also includes Alert/Confirm/Prompt and a disabled button. Its raised
buttons use two rows for face/shadow. Hover, focus and press are distinct:
focus shows inward-facing CP43716/17 triangles (►Label◄); holding mouse/Enter/Space inverts the
stationary face, and release activates once. Drag-out/recovery cancels presses.
The right shadow uses lower-half220 and the bottom uses upper-half223; the
shadow does not move or disappear on press. Quarter blocks are not in the atlas.
For reusable buttons, explicitly `(ui-enable-button-states! app #t)` and paint
with `(ui-draw-raised-button! rectangle label (ui-button-state app id) theme)`.
An optional final color overrides the default black shadow. Existing compact
button applications retain their original activation semantics unless opted in.

`ui-application` takes a model plus layout, event, update, render and cleanup
callbacks. `ui-run!` owns one `with-console-screen` and one key/pointer/wheel/
resize subscription. Each frame flushes before waiting, processes at most64
events, clamps elapsed time to0–250ms, and renders only invalidated cells.
`ui-model`/`ui-set-model!` access data; `ui-invalidate!` requests damage;
`ui-quit!` ends the loop. Cleanup precedes input/screen restoration.

Views are absolute cell rectangles clipped to their ancestors. Stable data IDs
support keyboard focus and captured slider/scrollbar drags; recovery, resize
and removal cancel captures. `ui-draw-window!`, button/checkbox/slider painters
use console colors and raw CP437 cells, not another program display layer.
Dirty regions are bounded; more than32 disjoint regions request a full repaint.

For reusable **Markdown text**, `(require 'console-ui/markdown)` loads only
the parser/painter and its quiet dependencies; full `console-ui` includes it too.
Parser-only consumers can `(require 'console-ui/markdown-rows)` instead: it
loads `pretty` but no geometry, controls, painter or input-owner plumbing.

| API | Behavior |
| --- | --- |
| `(ui-markdown-rows text width)` | Fresh `(body/heading/code text [spans])` rows; no drawing |
| `(ui-write-markdown-row! rectangle row [foreground [background]])` | Paint one prepared row, preserving cell clipping and UI staging |
| `(ui-draw-markdown! rectangle text [offset])` | Parse/paint a row window, repair unused cells, return total visual rows |

Source is at most8192 scalars, width1..512; drawing rectangles are at most65536
cells. Supported headings, paragraph breaks, flat lists, emphasis, inline code
and fences are a small console subset, not HTML/CommonMark or active links.
Lisp fences use `pretty-syntax`/`pretty-text-rows` from `(require 'pretty)`;
syntax colors persist across wraps and multi-line strings, without evaluation.
The caller owns screen/input, damage and scroll state. These methods never
start another application or reader. The same staging seam works with
`ui-draw-to-display!` on text displays. The library's procedure documentation
gives exact parser limits and color behavior.

`ui-file-dialog`/`ui-open-dialog!` provide a framed filename modal in the **same
loop**, not `read-line` or a nested reader. It supports512 scalar characters,
key editing and focus/accept/cancel buttons. Pass damage to
`ui-draw-file-dialog!` so ignored mouse moves draw nothing and edits repaint
only affected controls. This is key-driven CP437 presentation, not native
clipboard/IME/G4 text integration.

Dialog windows use EDIT-style flat panels and centered first-row titles on a
header strip matching normal buttons, with no separator or double-line border.
`ui-dialog-theme [backdrop]` supplies black text, gray content, white headers/
buttons, red mnemonics, gray textboxes and
black half-cell shadows. The counter and Bfxr use this preset; custom `ui-theme`
palettes remain supported. `ui-draw-dialog-window! rectangle title theme` is the
shared chrome painter. Its rectangle includes the right/bottom shadow, so no
extra cells outside the owned/uncover area are touched. Ordinary window/menu
painters remain framed.

`ui-button-view id label mnemonic rectangle enabled?` adds reusable labeled
button mnemonics to managed applications. Alt+letter activates from any owned
view; a plain letter activates outside text/group focus. Use the painter's
optional mnemonic/color/focus arguments to highlight the letter and retain
triangles independently of hover. Matching release activates once.

`ui-set-dialog-help! dialog message` adds a Help button with a red H and bounded
read-only text in the same standard modal. H works outside a prompt field;
Alt+H works inside it without inserting text. Back/B or Escape returns to the
parent, preserving text and selections and not invoking completion. Standard
buttons also provide O/C mnemonics; plain letters remain text in editable fields.
Use `#f` to remove Help. The counter and dialog workbench demonstrate these
bindings; legacy filename controls are unchanged.

`ui-alert-dialog title message completion`, `ui-confirm-dialog title message
completion`, and `ui-prompt-dialog title message initial completion` provide
standard informational, OK/Cancel and single-line input dialogs. Open one with
`ui-open-dialog!`; paint it last with `ui-draw-dialog!`, passing damage.
Completion receives `(app result)`: alert acknowledges with `#t`, confirm
returns a boolean, and prompt returns a string (including empty) or `#f` for
Cancel. Escape acknowledges alert or cancels confirm/prompt. Focus loss/recovery
clears gestures but preserves all modals and values, without invoking completion.
Fresh input after focus return is not discarded. Tab/Shift+Tab and clicks navigate controls; Enter activates and Space
activates buttons or inserts into a prompt field. Messages wrap/clamp to the
surface. Bounds are64 title,2048 message and512 prompt scalars. These are
in-loop console dialogs, not blocking JavaScript popups or clipboard/IME fields.
The console-ui example also defines `(ui-dialogs-application)` for a workbench.

Standard dialogs' OK/Cancel buttons now use the raised two-row style too:
separate hover/focus, a shallow half-block shadow, and stationary inverted colors while held. Matching
mouse/Enter/Space release activates once; drag-out release cancels the click,
and shadow cells are not click targets. Resizing cancels a pending press without
discarding prompt text. Enter in the prompt field still accepts immediately;
legacy filename-dialog buttons are unchanged.

`ui-choice-dialog title message choices initial completion` adds a single-choice
radio dialog. Choices are1–32 names (symbols/strings/integers) or `(value . label)`
pairs with unique non-`#f` values and1–64-scalar labels. Initial is a supplied
value or `#f` for no selection. Arrows select/scroll; Space/Enter/click release
selects a radio without closing. Tab moves through the group, OK and Cancel.
OK returns the selected value; no selection or Cancel/Escape returns
`#f`, the null sentinel. The counter example includes a Choices button.

Radio and textbox controls are reusable outside dialogs: `ui-radio-group`,
`ui-radio-value`, `ui-radio-dispatch!`, `ui-radio-state`, `ui-radio-damage`,
`ui-radio-cancel!` and `ui-draw-radio-group!`; `ui-textbox`, `ui-textbox-value`,
`ui-set-textbox!`, `ui-textbox-state`, `ui-textbox-dispatch!` and
`ui-draw-textbox!`. Use one `'radio` view for a group and one `'field` view for
the textbox. Pass normalized events, effective cell rectangles and explicit
outer focus within the same application loop; compare state to invalidate.
The owner handles focus/ownership changes and radio cancellation. Neither
control opens a reader or modal, or supplies clipboard/IME integration.
After loading the console-ui example, `(ui-run! (ui-controls-application))`
demonstrates both controls in a non-modal form. Prompt uses the shared textbox;
Choice uses the shared radio group.

`ui-checkbox-dialog title message choices initial completion` is the
multi-selection counterpart. Initial is a list of supplied values or `#f`/`()`
for none. Arrows navigate without checking; Space/Enter or click release toggles
individual items. Tab moves between the group, raised OK and Cancel. OK returns
a list in option order, **including `()` for zero checks**; Cancel/Escape
returns `#f`. The counter's Checks button demonstrates the distinction.

The control is reusable without a modal through `ui-checkbox-group`,
`ui-checkbox-values`, `ui-checkbox-state`, `ui-checkbox-damage`,
`ui-checkbox-dispatch!`, `ui-checkbox-cancel!` and `ui-draw-checkbox-group!`.
Use one `'checklist` view as one Tab stop and pass normalized events, effective
geometry and outer focus in the application's existing loop. Bounds and value/
label validation match radio groups; duplicate/unknown initial checks refuse.
`(ui-run! (ui-checkbox-application))` in the loaded console-ui example is a
non-modal checkbox group.

`ui-file-selection-dialog title mode directory initial completion` adds an
EDIT-style VFS browser for `'open` or `'save`. It has a filename/filter field,
separate Files and Folders/mounts panes, parent/root shortcuts and scrollbars.
Tab changes focus; arrows/Page keys select; Enter or double-click on a folder navigates, and
Enter or double-click on a file activates it, preserving Save overwrite
confirmation. Left/Right, scrollbars and wheel scroll
names; F5 refreshes. `*`/`?` basename filters are case-sensitive; `*.*` means all.
Relative paths resolve in the dialog, leading `~` means `/home`, and the global
cwd is never changed. There are no DOS drives or native picker permission grants.
Double-click requires two completed primary clicks on the same pane/path/row
within500 UI-observed milliseconds. A single click only selects; drag-out,
intervening keys/scrolling, resize or recovery clears the chain. Navigation
refreshes both panes together. Blur/recovery preserves filename/filter, directory,
scroll position, Help and any overwrite question, while cancelling held actions.

Completion receives a canonical absolute path or `#f` for Cancel. Open requires
an existing entry; Save allows a new name and confirms existing targets, with
Cancel/Escape on confirmation returning to browsing. **No file is read, created
or truncated by selection.** The caller performs actual I/O and handles VFS/
provider permissions and races; confirmation is not a snapshot or write receipt.
Directory catalogs limit256 entries, filters128 scalars and input512; invalid/
oversized listings show status rather than silently truncate.
After loading the console-ui example, `(ui-run! (ui-file-selection-application))`
demonstrates Open/Save path selection without writing a file. The older
`ui-file-dialog` remains the lightweight filename-only control.

The same example also defines a small multi-line editor workbench:

```lisp
(load "/usr/examples/console-ui.lisp")
(ui-run! (ui-editor-application "/tmp"))
```

`/tmp` already exists and is ephemeral; use `/home` for persistent text.
Type into the editor; **Ctrl+N/New**, **F2/Ctrl+O/Open**, **F3/Ctrl+S/Save**,
**Shift+F3/Ctrl+Shift+S/Save As**, and **Escape/Quit** use that same loop.
F10/Alt+F/Alt+E open shared File/Edit menus. New/Open/Quit confirm unsaved edits,
explicitly defaulting to Cancel. Failed/cancelled Open preserves text/caret.
Named Save is direct; unnamed Save and Save As use the existing picker, with
existing-target confirmation. The legacy path-only workbench above never writes.

The right/bottom scrollbars step with arrows, jump on track clicks and drag the
thumb; scrolling preserves caret/selection. The bottom status reports one-based
line and visual column (four-cell tab stops).
**Ctrl+F/F7** opens Find, **F8** finds the next match and wraps once, and
**Ctrl+H/F9** opens Replace. Enter literal text, then replacement text (empty
deletes), then choose Replace next or Replace all. Edit/Match case toggles
case-sensitive matching; no regular expressions are interpreted.
Replacement is undoable, with Replace all recorded as one operation.
Cancel, missing matches, stale document targets and limit refusal retain text.

View/Lisp syntax colors toggles lexical coloring, enabled automatically for
opened `.lisp`/`.scm` files. It never reads or evaluates the source.
Cached row checkpoints carry strings/comments/quoted symbols across bounded
chunks and repair downstream rows only until their lexical state rejoins.
Overlong words use symbol/literal coloring; this is not syntax validation.
Selection/caret colors take precedence. Physical acceptance is tracked separately
in `tools/browser/editor-acceptance.md`.

The optional `(require 'editor-file)` service owns explicit binary file I/O.
It strictly decodes UTF-8, retains the initial BOM and LF/CRLF/CR convention,
and preserves missing final newlines. Malformed UTF-8, unsupported controls or
overflow refuse before buffer replacement. Mixed endings may be opened, but
saving edits requires a default-Cancel confirmation to normalize to the first
detected convention. New resets to LF/no BOM.

Before writing, saves compare raw opened/last-saved bytes. External changes or a
new destination appearing refuse without truncation; use Save As to a different
path. Existing bytes and a target manifest are copied/verified in a fresh sibling
`.wdos-editor-backup-1..32` directory, then the target is rechecked, written,
closed and readback-verified. Known backups are never overwritten or pruned.
Callers must not run competing backup writers: these are ordinary checks, not
exclusive creation, a filesystem lock or CAS. A failed write can leave a partial
file; there is no automatic rollback, atomic replace or crash guarantee.
The model's fifth slot contains `(ending bom? mixed? last-backup backup-state)`
as a vector, retaining the last backup for the run across New/Open.

Saved-state checkpoints mark the captured revision, not edits made during
asynchronous saving; a late save cannot replace a newer New/Open document.
A refused binary close blocks further file-service I/O until a fresh Host/reboot,
without pretending a descriptor closed. Preserve the buffer before rebooting.
Editing and clipboard remain available. No init/settings file is written
automatically; physical filesystem qualification is separate from mock tests.

Reusable APIs are `ui-text-editor`, `ui-text-editor-value`,
`ui-set-text-editor!`, `ui-text-editor-state`, `ui-text-editor-dispatch!`, and
`ui-draw-text-editor!`. Embed an `'editor` view and compare snapshots
to invalidate its viewport. The control keeps copied text, scalar caret and
horizontal/vertical scrolling. Standalone controls default to8192 scalars/256
lines; explicit limits and the workbench permit65536 scalars/4096 lines, including
Open, with visible overflow refusal and no truncation. Enter inserts LF and
typing/deletion replace selected text. Arrows/Home/End/PageUp/PageDown navigate;
Shift extends selection, Ctrl+A selects all and Ctrl+Home/End move document-wide.
In a multiline editor, **Ctrl+Left/Right** jumps to the previous or next word
start across whitespace, punctuation and line breaks. Hold Shift to select.
Without Shift, movement starts at the active end and clears selection. Letters,
digits and underscores form words; an internal hyphen joins them, so `set-prompt!`
and `ready?` each have a single stop. Search keeps its own whole-word rules.

With Lisp syntax enabled, matching parentheses share a color. Each deeper level
cycles through yellow, light cyan, light magenta and light green. A stray closing
parenthesis is light red. Parentheses inside strings, quoted symbols, comments
or character literals do not count. Selection and caret colors take precedence.

Tab/Shift+Tab indent/unindent; Ctrl+Tab/Ctrl+Shift+Tab traverse focus. Legacy
`'field` views retain ordinary Tab traversal. Click/drag select with capture and
edge autoscroll; wheel scrolls. Tabs use four-cell stops. Unsupported glyphs
paint `?` without changing text.

`ui-text-editor-selection`, `ui-text-editor-selected-text` and
`ui-text-editor-select!` expose scalar selection data without clipboard access.
`ui-text-editor-replace-selection!` validates a single undoable replacement.
Ctrl+Z/Ctrl+Y/Ctrl+Shift+Z undo/redo; history is bounded to128 patch entries and
262144 retained patch scalars, with contiguous typing/deletion grouping.
`ui-text-editor-mark-saved!` and `ui-text-editor-dirty?` track a saved revision:
undo/redo back to it becomes clean. Recovery retains text/selection but cancels
drag/grouping. The model uses a fixed-capacity gap buffer and incrementally
spliced line/tab vectors; local editing does not concatenate full text.
`ui-text-editor-length` queries length without copying; use
`ui-text-editor-presentation-state` and `ui-text-editor-damage` for lightweight
line-level invalidation. The full-text state/value APIs remain explicit copies.
The painter skips unrelated shared staging damage and renders visible line
slices only. Scroll/layout/focus, replacement or untracked edits can require
a viewport repaint.

Reusable navigation/search APIs are `ui-text-editor-position`,
`ui-text-editor-scroll-range`, `ui-text-editor-scroll!`,
`ui-text-editor-scrollbar-dispatch!`, `ui-draw-text-editor-scrollbars!`,
`ui-text-editor-find!`, `ui-text-editor-replace-match!` and
`ui-text-editor-replace-all!`. Owners retain capture, callbacks and input routing.
The optional final boolean on `ui-draw-text-editor!` enables syntax colors;
`ui-text-editor-syntax-damage` extends line damage through changed lexical state.

The live example model holds the document in slot0; use
`(ui-editor-application-text app)` for a copied live/final query. Cleanup
materializes the same final text/path/dirty/status/format-info return vector.

The pure control has no file I/O or input reader. An opt-in text workbench adds
revision-tagged native text and explicit clipboard operations:

```lisp
(ui-run! (ui-editor-text-application "/tmp"))
```

`ui-text-input` and `ui-set-text-input!` attach callbacks for the current editable
target, applying a replacement/history operation, and displaying status.
`ui-run!` then uses **one** general scope with TEXT/composition/replacement.
Editor and modal filename/prompt fields have distinct targets; Help, overwrite
confirmation and buttons do not accept document text. Existing applications and
`ui-editor-application` retain key-only input.

`ui-text-editor-native-target` supplies an already bounded window with origin
and document length, rather than copying full text. Both nine-slot windowed and
legacy seven-slot targets work; apply callbacks receive global document offsets.
The adapter publishes bounded750-scalar native windows and a monotonic context
revision, assembles at most64KiB UTF8 transaction data, and applies only complete
matching id/epoch/source/revision/range/part sequences. Wide selections use a
range-only context; native out-of-window edits refuse, never guess.
Stale/partial text cannot move into a new document or modal. Preedit is available
via `ui-text-input-preedit` but never inserts. Native Enter/deletion key edges
do not also perform the corresponding replacement. Undo/Redo remains key-owned,
with native history intentions unselected; injected adapters may consume edit
intentions instead.
Candidate caret geometry uses the host's actual measured console cells.

Both workbenches offer **F4 Copy**, **F5/Ctrl+X Cut** and **F6 Clipboard Paste**
through `ui-text-editor-clipboard!`; Ctrl+C and Ctrl+Shift+C also copy.
**Host+C interrupts.** Copy/Cut without selection and Paste with an
empty clipboard do nothing. Cut deletes only after accepted copying and a
matching document/selection snapshot; refusal preserves edits. Browser APIs keep
their genuine external-action/permission requirements; Tauri uses its native
policy. No background clipboard access.

**Ctrl+V in the native TEXT workbench is native paste**, never an extra clipboard
API read; the key-only workbench uses it as an explicit clipboard operation.
Clipboard/native ingress remains text-only and never executes source.
Cleanup restores input/proxy/screen ownership; compiled Continue rejoins the
scope and Abort unwinds it. Physical IME/chord/clipboard qualification is separate
from the VM and injected-backend checks.

`ui-menu-item` keeps its five fields unless given an optional sixth argument,
a single ASCII letter symbol. For example, `(ui-menu-item 'open "Open (F2)"
'button #f #t 'o)` marks O. Choose distinct letters within each menu. The mark
prefers a word start before the shortcut hint. A visible mark on an enabled item
accepts an unmodified letter press only while its pull-down is open. A held
key does not repeat the command. Standalone menus do not gain letter shortcuts.

`ui-menu-heading` and `ui-menu-bar` provide EDIT-inspired pull-downs attached
with `ui-set-menu-bar!`, inside that same loop. The themed bar owns row0.
F10 or Alt+heading mnemonic opens it; arrows navigate enabled actions,
Enter/Space or primary clicks select, and Escape/F10 closes. Unchanged hover
draws nothing; changed hover repaints only affected rows. Applications handle
`command`, `menu-open` and `menu-close` events and refresh descriptors with
`ui-menu-bar-update!`. While `ui-menu-bar-active?` is true, games freeze their
simulation and stop owned sounds without changing their underlying pause state.
`ui-menu-bar-help!` opens bounded read-only help, dismissed with Enter/Escape/F10
or Close. Tetris and Pong use Game/Options/Help and F2 Controls; resize/recovery
closes foreground menus, and filename dialogs retain priority.

The library's data-driver seam is `ui-driver`/`ui-drive!`; it does not grant
native capabilities. Keep models separate from transient applications,
callbacks, input/screen ownership and live resources. Close the application
before image operations; UI image reattachment is not supported.

## Colors and transparency

| Call | Result |
| --- | --- |
| `(color red green blue [alpha])` | Immutable standard RGBA record; exact channels 0–255, alpha defaults to 255. |
| `(color? value)` | Boolean; accepts any value. |
| `(color-red color)` | Exact red channel 0–255. |
| `(color-green color)` | Exact green channel 0–255. |
| `(color-blue color)` | Exact blue channel 0–255. |
| `(color-alpha color)` | Exact alpha channel: 0 transparent, 255 opaque. |
| `(color=? first second)` | Boolean equality of all four channels; both arguments must be colors. |

Accessors reject non-colors. There are no field setters. Colors print
`#<color>` and survive images with their standard type identity.
Ordinary record equality remains identity-based; use `color=?` for channels.

The opaque CGA constants are `color:black`, `color:blue`, `color:green`,
`color:cyan`, `color:red`, `color:magenta`, `color:brown`, `color:light-gray`,
`color:dark-gray`, `color:light-blue`, `color:light-green`, `color:light-cyan`,
`color:light-red`, `color:light-magenta`, `color:yellow`, `color:white`.
`color:transparent` is `(color 0 0 0 0)`.

```lisp
(let ((c (color 24 36 56 128)))
  (list (color? c) (color-red c) (color-green c)
        (color-blue c) (color-alpha c) (color=? c (color 24 36 56 128))))
; (#t 24 36 56 128 #t)
```

A transparent console-cell background exposes the independent **solid layer 7
backdrop**. Changing the backdrop neither selects console colors nor clears
or recolors existing cells; opaque backgrounds still cover it. To repaint all
backgrounds, explicitly select transparency then clear, losing their text.
Color alpha and whole-layer alpha are independent. Inverse swaps effective
colors, but an alpha-zero inverse background becomes black foreground ink
rather than invisible text. Raw cells do not perform this conversion.

## Delivery, frames and page size

| Call/value | Result or effect |
| --- | --- |
| `(console-flush)` | Deliver pending output and batched console/graphics mutations; raise the first refused batch's condition once; unspecified result. |
| `(wait-frame)` | Flush drawing/errors, then wait for a machine/page frame after the request; unspecified result. |
| `(get-internal-real-time)` | Monotonic elapsed milliseconds within this VM, an exact non-wrapping integer; not CPU time or a delivery barrier. |
| `internal-time-units-per-second` | Exact integer 1000. |
| `(display-size)` | List `(width height)` in whole CSS pixels of the committed drawable page, excluding toolbar inset. |

Default mutations batch in order with non-empty text output and environment
changes. Queries, input waits, batch exhaustion, datum completion and exit/reboot
are delivery/error barriers. Held-key queries and clock reads are exceptions.
Explicit terminal controls are synchronous. A refused batch applies no valid
prefix; the first refusal is reported once at a barrier. A failed datum's
delivery does not print its result or replace `_`.

Call `console-flush` **before a non-yielding computation** if earlier drawing
must already be visible; selecting a style alone does not guarantee delivery.
`wait-frame` is useful for animation, not a fixed-duration sleep or a repeated
poll. Host+C interrupts it. Compiled continue waits for a fresh frame; the
reference evaluator unwinds and has a bounded datum-replay budget, so use the
compiled prompt for continuous animation. Hosts without a frame loop refuse
the wait rather than spin.

```lisp
(with-console-state
  (lambda ()
    (let ((start (get-internal-real-time)))
      (let loop ((n 0))
        (if (< n 5)
            (begin
              (console-write-at! 0 0 (number->string n))
              (console-flush)
              (wait-frame)
              (loop (+ n 1)))))
      (/ (- (get-internal-real-time) start)
         internal-time-units-per-second))))
```

This finite example returns elapsed seconds. Clock resolution follows page
sampling in the compiled worker, despite millisecond units; a fresh VM starts
a fresh clock. Do not compare times across reboots.

`display-size` includes partial-cell margins and is neither `console-size`
nor `display-dimensions`, which count cells. Do not multiply CSS coordinates by
DPR or use canvas backing pixels. Zero-sized hidden pages return zero dimensions
even though text grids retain at least 1×1 internal cells. A headless host with
no page/layout raises a condition rather than guessing. The query delivers
drawing but does not move caret/style or poll browser layout.
CSS-only resizes issue raw resize events even if the cell grid is unchanged;
query `display-size` for pixels. DPR-only changes issue no such event.

## Raw input

| Call | Result or effect |
| --- | --- |
| `(console-input-mode)` | Symbol `line` or `raw`, initially `line`. |
| `(with-console-input-mode mode thunk)` | Select symbol `'line`/`'raw`, return thunk value and restore enclosing mode on return/unwinding. |
| `(console-read-event [timeout-ms])` | Consume one event in raw mode; return a console-event record or `#f` on timeout. No argument waits indefinitely, 0 polls, positive exact 1–2147483647 bounds milliseconds. |
| `(console-key-down? key)` | Boolean held-key state for a known key symbol; consume nothing and do not flush drawing. |

Negative/inexact timeouts, unknown/non-symbol keys and event reads outside raw
mode raise conditions. Modes share **one input owner**, not two listeners:
raw events do not enter or echo in the line editor. Actual mode changes discard
queued events while retaining current held-key state. The queue has **256**
events and drops the oldest on overflow. Blur clears the queue and held keys.
Either physical Shift contributes to logical `'shift` until both are released.

For a line within a raw program, use
`(with-console-input-mode 'line read-line)`. It restores raw afterwards.
Direct terminal line reads in raw mode raise a condition; file/string input is
unaffected. Host chords remain reserved system controls, never
application events. A compiled debugger acquires line mode temporarily;
continue restores raw, abort/native engine-trap recovery restores line.
The reference evaluator instead unwinds a pending raw scope on interruption,
without invoking Lisp condition handlers or offering resumable compiled input.

### Event records and key names

| Call | Result |
| --- | --- |
| `(console-event? value)` | Boolean; accepts any value. |
| `(console-event-kind event)` | Symbol `key` or `resize`. |
| `(console-event-key event)` | Stable key symbol for key events; `#f` for resize. |
| `(console-event-action event)` | `down`, `up` or `repeat`; `#f` for resize. |
| `(console-event-char event)` | Resulting Unicode character, or `#f` for non-printing key/resize. |
| `(console-event-modifiers event)` | Fresh list of active `shift`, `ctrl`, `alt`, `meta`, in that order; empty for resize. |
| `(console-event-size event)` | Fresh `(columns rows)` for resize; `#f` for key. |

Accessors reject non-events, so test a timeout result first. Records print
`#<console-event>`, have no setters and use ordinary record identity equality.
Mutating accessor lists cannot change the event. Images can save these record
values, not queued events, held keys or active input mode.

**Key and character are different.** Shift+A is key `'a`, character `#\A`,
with `'shift` in modifiers. Characters stay Unicode even if displaying them
produces `?`. Use `down` for a single press, `repeat` for host auto-repeat and
`up` for release. The first event can be the release of the Enter used to
submit your form.

Named keys are `backspace`, `tab`, `enter`, `escape`, `space`, `left`, `right`,
`up`, `down`, `home`, `end`, `delete`, `insert`, `page-up`, `page-down`,
`shift`, `ctrl`, `alt`, `meta`, `caps-lock`, `num-lock`, `scroll-lock`,
`print-screen`, `pause`, `menu`, `unknown` and `f1` through `f12`.
Printable key symbols use lowercase letters and ASCII digits/punctuation.
For names awkward to quote, use `(string->symbol "1")`.
`(console-key-down? 'left)` is a current-state query, useful for held-arrow
movement; reading a queued `down` event instead tells you about a past press.

### A finite key inspector and Ctrl+Enter

Load this definition from a source file. `(inspect-console-keys)` stops on
Escape, after 20 events or after five seconds without an event. It never waits
forever unattended. Ctrl+Enter here reports a neutral application command.

```lisp
(define (inspect-console-keys)
  (with-console-input-mode 'raw
    (lambda ()
      (let loop ((remaining 20))
        (if (> remaining 0)
            (let ((event (console-read-event 5000)))
              (if event
                  (let ((mods (console-event-modifiers event)))
                    (write (list (console-event-kind event)
                                 (console-event-key event)
                                 (console-event-action event)
                                 (console-event-char event)
                                 mods (console-event-size event)))
                    (newline)
                    (if (and (eq? (console-event-kind event) 'key)
                             (eq? (console-event-key event) 'enter)
                             (eq? (console-event-action event) 'down)
                             (memq 'ctrl mods)
                             (not (memq 'shift mods))
                             (not (memq 'alt mods))
                             (not (memq 'meta mods)))
                        (begin (display "Ctrl+Enter command matched") (newline)))
                    (if (not (eq? (console-event-key event) 'escape))
                        (loop (- remaining 1)))))))))))
```

Use ordinary list checks for combinations: replace the modifier tests with
`(and (memq 'ctrl mods) (memq 'alt mods) (memq 'shift mods)
(not (memq 'meta mods)))` to require Ctrl+Alt+Shift without Meta.
The [general event interface](#general-keyboard-events) also provides exact
shortcut matching and observable recovery. Legacy raw has no mouse input; gamepads remain unavailable;
paste/text are available only through explicit general text subscriptions.
To poll without waiting:

```lisp
(with-console-input-mode 'raw
  (lambda ()
    (let ((event (console-read-event 0)))
      (list (if event (console-event-kind event) #f)
            (console-key-down? 'left)))))
```

## General keyboard events

The general input interface is built in, alongside the unchanged legacy
`console-*` interface. It uses the **same owner and queue**, not a second
keyboard listener. Its kinds are `key`, `pointer`, `wheel`, `resize`, `recovery`,
`text`, `composition`, `edit` and `replacement`. Touch, pen and gamepads are deferred.

### Scopes, reads and shortcuts

| Call | Result or effect |
| --- | --- |
| `(with-input-events thunk)` | Select general raw input for the thunk, admitting key/pointer/wheel/resize plus mandatory recovery; return the thunk's value and restore prior ownership. Text is never selected implicitly. |
| `(with-input-events kinds thunk)` | Select a proper list of unique kinds from `key`, `pointer`, `wheel`, `resize`, `recovery`, `text`, `composition`, `edit`, `replacement`; recovery is always included. Composition/edit/replacement require text. An empty list admits only recovery. |
| `(input-read-event [timeout-ms])` | Consume one general event, or return `#f` on timeout. Omitted timeout waits indefinitely; exact 0 polls; exact 1–2147483647 bounds milliseconds. |
| `(input-key-down? key)` | Boolean current held state for a known key symbol, without consuming an event or flushing drawing. |
| `(input-event-matches? event key modifiers action)` | Boolean exact key, modifier-set and action match; a valid non-key event returns `#f`. |

Unknown/unsupported kinds, duplicate kinds, non-procedure thunks, negative or
inexact timeouts and extra arguments raise conditions. Shortcut keys use the
[existing key names](#event-records-and-key-names). Modifiers must be a proper
unique list drawn from `shift`, `ctrl`, `alt`, `meta`; order does not matter.
Actions are explicitly `down`, `up`, `repeat`. These arguments are validated
even when the event is not a key.

For example, `(input-event-matches? event 'enter '(ctrl) 'down)` matches Ctrl+Enter
but **not** Ctrl+Shift+Enter or auto-repeat. Use `'(ctrl shift)` and `'repeat`
explicitly if those are wanted. A malformed/non-event value raises a condition.
Key identity still differs from character: Shift+A is key `'a`, character
`#\A` and modifier `shift` unless text is selected, when character is `#f`.
Separate physical left/right or numpad identities
are not exposed.

`console-input-mode` reports `raw` for either raw subscription. Only
`input-read-event` may read in general scopes; only `console-read-event` may
read in legacy raw scopes. Calling the other reader raises an ownership
condition **without consuming an event**. To call old code, explicitly nest
`with-console-input-mode 'raw`; to ask for a line, nest a line scope.
All terminal aliases share one pending reader.

Same-kind-mask nesting shares the current queue. Changing mode or subscription
discards queued events and cancels a pending read. Returning to general input
produces a `scope-return` recovery snapshot; a later fresh general scope may
also start with that snapshot. First acquisition can start with no event.
Excluded key/resize events do not fill the queue or restart a timeout, but
held-key state stays current.

### General event values

| Call | Result |
| --- | --- |
| `(input-event? value)` | Boolean canonical general-wrapper predicate; a bare legacy console event is not a general event. |
| `(input-event-kind event)` | `key`, `pointer`, `wheel`, `resize`, `recovery`, `text`, `composition`, `edit` or `replacement`. |
| `(input-event-epoch event)` | Exact nonnegative ownership/loss epoch. |
| `(input-event-sequence event)` | Exact nonnegative admission ordinal, not a time. |
| `(input-event-console-event event)` | Contained canonical console record for key/resize, by identity; `#f` for every other kind. |
| `(input-event-key event)` | Stable key symbol for key events, otherwise `#f`. |
| `(input-event-key-action event)` | `down`, `up`, `repeat` for key events, otherwise `#f`. |
| `(input-event-key-char event)` | Unicode character or `#f`; always `#f` on non-key events and keys admitted with text selected. |
| `(input-event-modifiers event)` | Fresh modifier list for key/pointer/wheel events; `#f` on other kinds. |
| `(input-event-page-size event)` | Fresh `(width height)` in drawable CSS pixels for resize/recovery; `#f` on other kinds. |
| `(input-event-console-size event)` | Fresh `(columns rows)` for resize/recovery; `#f` on other kinds. |
| `(input-event-recovery-reason event)` | `overflow`, `blur`, `focus-return`, `scope-return`, `payload-limit`; `#f` on other kinds. |
| `(input-event-recovery-dropped event)` | Exact discarded ordinary-event count for recovery; `#f` on other kinds. |
| `(input-event-recovery-keys event)` | Fresh list of held logical keys at the recovery boundary; `#f` on other kinds. |
| `(input-event-recovery-buttons event)` | Fresh list of mouse buttons held at the recovery boundary; `#f` on other kinds. |
| `(input-event-recovery-position event)` | Fresh last-known mouse `(x y)` at recovery, or `#f` if unknown/wrong kind. |

Accessors reject non-events; valid wrong-kind events return `#f`.
Values are immutable ordinary records with identity equality, not device
handles. Returned lists are fresh. A projected key/resize record can be passed
to the existing `console-event-*` accessors without another read.
Same-runtime images retain wrappers and shared record identity, not live
subscriptions, queues, counters, held keys or pending reads.
Image save/restore is supported by the compiled prompt, not the reference
evaluator; the event procedures themselves work in both.

Epochs and sequences are unsigned 64-bit exact integers; exhausted counters
fail rather than wrap. Sequence gaps are not a reliable loss detector.
Use recovery events to reset edge-derived state; the counters are not clock
timestamps and cannot identify the same input stream across boots/restores.

### Recovery, focus and interruption

General input reserves **255 ordinary events plus one priority recovery**.
Overflow discards the queued ordinary events and triggering event, advances the
epoch and records held keys, mouse buttons, last mouse position and geometry **at that boundary**. The recovery
cannot be displaced by ordinary input. Repeated loss replaces it with a newer
snapshot and accumulates discarded counts; subsequent events follow it.
Legacy console raw input retains its existing 256-event/drop-oldest behavior.

On recovery, discard gesture/edge-derived state and resynchronize from the
snapshot before applying later events. Current `input-key-down?` queries are
not historical snapshots and can differ from a queued recovery.
Focus loss clears held state and stale queues; general readers receive a
`blur` recovery. Focus return produces `focus-return`, without invented key
presses. Toolbar, dialog and editable-control keys do not enter application
input; click the drawable page to return keyboard ownership.

Reads, including polls, and ownership changes deliver earlier drawing/errors.
Held-key queries remain non-barriers. Errors/unwinding restore scopes; a
cancelled read is an error, not a timeout. Compiled debugger continue restores
the saved general subscription with recovery; abort/native traps restore line
ownership. Reference interruption unwinds its scope. Host chords
remain reserved; browser/OS shortcuts may never reach the VM.

This finite inspector distinguishes Ctrl+Enter from Ctrl+Shift+Enter and exits on
Escape, timeout or twenty events:

```lisp
(define (inspect-input)
  (with-input-events
    (lambda ()
      (let loop ((remaining 20))
        (if (> remaining 0)
            (let ((event (input-read-event 5000)))
              (if event
                  (begin
                    (write (list (input-event-kind event)
                                 (input-event-key event)
                                 (input-event-key-action event)
                                 (input-event-modifiers event)
                                 (input-event-recovery-reason event)))
                    (newline)
                    (cond
                      ((eq? (input-event-kind event) 'recovery)
                       (write (list 'resync
                                    (input-event-recovery-keys event)
                                    (input-event-recovery-dropped event)
                                    (input-event-page-size event)
                                    (input-event-console-size event)))
                       (newline))
                      ((input-event-matches? event 'enter '(ctrl) 'down)
                       (display "Ctrl+Enter command matched") (newline))
                      ((input-event-matches? event 'enter '(ctrl shift) 'down)
                       (display "Ctrl+Shift+Enter command matched") (newline)))
                    (if (not (input-event-matches? event 'escape '() 'down))
                        (loop (- remaining 1)))))))))))
```

Like the legacy inspector, this reports matches; it does not save files.
**Host+S** is the system **save image** action at an empty compiled top-level
prompt, not editor-document Save. Host defaults to Right Ctrl and is configurable;
Host+O chooses/reconnects home and Host+C interrupts. Every Host chord is captured
before input ownership, including its repeat/release, and never reaches program
key/text queues. Save reports busy in programs, raw/text scopes, application reads,
debugger/continuation prompts and half-typed input without clearing resources or
injecting keys. The generic matcher still accepts ordinary application key data
(including Ctrl+S); it does not implement system Save.
Use the [isolated Host Save check](05-images.md#isolated-host-save-check) to
verify this distinction with a harmless custom prompt and memory home.
Physical reserved chords and download behavior remain platform-specific;
headless input parity does not certify them.
Handle recovery explicitly in applications that maintain their own key-edge
state. Use held-key queries for continuous movement and `wait-frame` for
frame-driven updates.

This five-frame held-arrow example keeps no edge-derived state: each update
uses current held keys, so it cannot retain a missed release. It returns the
final column, leaves the console caret/style unchanged and does not wait for
a key. Use the compiled prompt for a continuous version.

```lisp
(with-input-events '(key)
  (lambda ()
    (let loop ((remaining 5) (column 0))
      (if (= remaining 0)
          column
          (let ((next (max 0 (min (- (car (console-size)) 1)
                                 (+ column
                                    (if (input-key-down? 'right) 1 0)
                                    (if (input-key-down? 'left) -1 0))))))
            (console-write-at! column 0 " ")
            (console-write-at! next 0 "*")
            (wait-frame)
            (loop (- remaining 1) next))))))
```

## Mouse and wheel input

The single general input owner supports **one mouse**, id `1` within each
epoch. Touch, pen, pressure and simultaneous pointers are deferred. Mouse
buttons are not keyboard keys. Listeners bind only the actual drawable canvas,
never individual program layers, the toolbar or arbitrary page targets.

Secondary/right-button down/up are normal mouse events. While an active general
scope admits pointer input, the drawable canvas also suppresses the separate
native context menu for that secondary gesture, including bounded after-up
delivery on the captured surface. Pointerdown prevention alone is insufficient.
Keyboard Menu/Shift+F10, toolbar/dialog/external editable menus, line input,
legacy raw and pointer-omitting scopes keep normal menu behavior. Blur, capture
cancel, scope changes and detached surfaces clear gesture ownership; right-click
does not invent keyboard events. A container that intercepts before DOM delivery
is a native limitation, not something a Lisp handler can override.

The guarded [secondary-click example](../examples/input-secondary-click.lisp)
prints changed/held buttons and CSS/cell position, draws `D`/`U` with console
text, and stops on Escape, twenty events or 500ms inactivity:

```lisp
(load "/usr/examples/input-secondary-click.lisp") ; quiet definitions
(demo-secondary-click 0 0)
(run-file "/usr/examples/input-secondary-click.lisp")
```

| Call | Correct-kind result |
| --- | --- |
| `(input-event-pointer-id event)` | Exact mouse id `1` for pointer events. |
| `(input-event-pointer-type event)` | Symbol `mouse`. |
| `(input-event-pointer-action event)` | `move`, `down`, `up` or `cancel`. |
| `(input-event-pointer-button event)` | Changed `primary`, `middle`, `secondary`, `back`, `forward` button for down/up; `#f` for move/cancel. |
| `(input-event-pointer-buttons event)` | Fresh list of buttons held **after** the event, in the above order. |
| `(input-event-position event)` | Fresh `(x y)` for pointer/wheel, in drawable-page CSS pixels. |
| `(input-event-wheel-delta event)` | Fresh native `(dx dy)` for wheel, positive right/down. |
| `(input-event-wheel-unit event)` | Native `pixel`, `line` or `page` unit for wheel. |
| `(input-position->console-cell x y)` | Fresh exact `(column row)` using current measured cell geometry; `#f` for outside, partial-cell margins or zero pages. |

Accessors reject non-events and return `#f` for wrong kinds.
`input-event-modifiers` also returns fresh `shift ctrl alt meta` snapshots on
pointer/wheel events. No public held-button query was added: use event/recovery
snapshots, not private native capture handles.

Coordinates are finite CSS numbers, fractions allowed, from the drawable
page's top-left origin. The reserved toolbar inset is excluded. Do **not**
multiply by DPR, use canvas backing pixels, or guess cells from an 8×12 font.
Conversion is an explicit drawing/error barrier against **current** page/cell
measurements, not the event's earlier geometry. Nonreal/nonfinite inputs and
hosts without measured cell geometry raise conditions. A partial-cell margin
is valid pointer space but has no complete cell to draw into.

Default `with-input-events` now selects key/pointer/wheel/resize/recovery
(mask **31**), rather than the former key/resize/recovery mask19. Use explicit
`'(key resize)` to retain that delivery set. Supported mask is **511**, protocol
version1, ABI26; text remains explicit opt-in and never silently appears in the
default scope. Legacy line/raw input never queues mouse/wheel or captures it.

Only an accepted mouse down starts program capture. During capture, motion/up
may be negative or outside the page and are not clamped; an outside first down
never starts capture. Capture lasts through all held buttons. Native cancel or
capture loss clears buttons and emits pointer `cancel` with the last known
position, not fake button ups. Blur clears keys/buttons and emits whole-owner
recovery instead. Scope changes release capture and clear buttons; identical
nested masks are no-ops. Zero-sized pages admit nothing new and cancel capture.
A text scope's hidden native proxy is not a pointer surface; the actual canvas
remains the mouse source while that proxy owns keyboard focus.
General scopes track buttons even when pointer delivery is excluded: accepted
canvas downs still capture so outside releases cannot leave state stuck, but
excluded events neither queue nor suppress native defaults.

Only adjacent queued moves with identical id/type/buttons/modifiers/epoch may
coalesce, keeping the latest position/sequence. Keys, buttons, wheel, resize,
text and recovery are barriers. Wheel is never coalesced and never starts
capture. Native wheel units are preserved without guessed line/page-to-pixel
multiplication. Only accepted subscribed cancelable interactions suppress
native defaults; toolbar/editable interaction remains browser-owned.

On every recovery or cancel, discard separately latched gesture state.
Recovery contains boundary-held buttons and last-known position, frozen at
loss time; overflow retains held state, blur/scope change clears it.
Images preserve historical canonical events, not capture, mouse held state,
subscriptions, queues or counters.

Finite runnable examples (definitions install silently on `load`/`require`):

```lisp
(run-file "/usr/examples/pointer-inspector.lisp")
(run-file "/usr/examples/pointer-console-draw.lisp")
(run-file "/usr/examples/pointer-wheel-units.lisp")
```

Each uses at most twenty 100ms polls and stops early on unmodified Escape.
[Inspector](../examples/pointer-inspector.lisp) reports mixed snapshots;
[console drawing](../examples/pointer-console-draw.lisp) marks complete cells
while primary is held using positioned text rather than pixel primitives;
[wheel units](../examples/pointer-wheel-units.lisp) reports horizontal/vertical
deltas without pretending every unit means pixels. Synthetic owner/VM checks
cover transport/state; actual capture, wheel hardware, browser zoom and
WebKit/Tauri behavior still require native validation.

## Text, IME and native editing

Explicitly select `'(key text resize)` for committed text, or
`'(key text composition edit replacement resize)` for previews, editing intentions
and revision-tagged native replacements.
The default scope still excludes all text-related kinds. Legacy raw and
the existing line editor do not receive these events. All use the same ordered
queue and reader, with no input listeners on program text layers.

| Call | Correct-kind result |
| --- | --- |
| `(input-event-text event)` | Fresh copied committed Unicode string chunk for text. |
| `(input-event-text-source event)` | `typing`, `composition` or `paste` for text. |
| `(input-event-text-commit event)` | Exact unsigned 64-bit owner-local commit identity for text. |
| `(input-event-text-part event)` | Zero-based chunk index for text. |
| `(input-event-text-final? event)` | Boolean last-chunk marker for text. |
| `(input-event-composition-id event)` | Exact unsigned 64-bit native composition transaction identity. |
| `(input-event-composition-action event)` | `start`, `update`, `end`, `cancel` for composition. |
| `(input-event-composition-text event)` | Fresh copied Unicode draft for composition. |
| `(input-event-edit-id event)` | Exact unsigned 64-bit native intention identity for edit. |
| `(input-event-edit-action event)` | Native deletion/history action symbol for edit. |
| `(set-input-text-caret! x y height)` | Unspecified; place the native candidate caret, not document/console caret. |
| `(set-input-text-cell-caret! column row)` | Place that candidate caret at a complete console cell using the host's actual measured CSS glyph geometry. Exact nonnegative cell coordinates; unavailable/out-of-range geometry refuses. |
| `(set-input-text-context! revision text start end)` | Unspecified; install a bounded editor-owned window/selection snapshot. |
| `(input-event-replacement-id event)` | Exact unsigned 64-bit replacement transaction identity. |
| `(input-event-replacement-revision event)` | Exact installed context revision snapshot. |
| `(input-event-replacement-start event)` | Inclusive scalar offset relative to the supplied window. |
| `(input-event-replacement-end event)` | Exclusive scalar offset relative to the supplied window. |
| `(input-event-replacement-source event)` | `typing`, `composition` or `paste`. |
| `(input-event-replacement-part event)` | Zero-based replacement chunk index. |
| `(input-event-replacement-final? event)` | Boolean last-chunk marker. |
| `(input-event-replacement-text event)` | Fresh copied Unicode replacement text chunk, possibly empty for deletion. |

Accessors reject non-events; wrong-kind events return `#f`. Immutable event
strings and canonical payload identity survive same-runtime images; proxy
focus, drafts, subscriptions, counters, candidate geometry and pending input do
not. No procedure reconstructs Unicode text from keyboard characters.

**Insertion:** collect adjacent chunks with matching commit identity and epoch,
parts 0, 1, …, and insert only after the final marker. Each envelope is at most
3072 bytes and never splits a Unicode scalar. A complete commit is at most
**65536 UTF-8 bytes (64 KiB)**. Its queue slots are reserved before any part is
admitted; insufficient room produces overflow without a partial commit.
Larger native text produces `payload-limit` with no partial insertion. Discard
incomplete commits and drafts on every recovery. Combining marks, non-BMP text,
multiline paste, CR/LF and BOM are preserved exactly; CP437 drawing still cannot
render all these characters. Files and strings retain their Unicode data.

Text-selected keys have character `#f`, while key names/actions/modifiers and
held-state queries remain available for commands such as Ctrl+Enter.
Composing key edges may be omitted, but text-scoped
physical modifier tracking still preserves both Shift sides and their releases.
Text is the only insertion source. Native composition drafts never insert: a successful
composition produces separate text-source `composition` commits. Native final
input can precede or follow `end`; actual admission order is retained. Composition
ids and text commit ids are separate owner-local identities; ordering associates
the final commit with its preceding native transaction. No preedit coalescing
is performed. Preview strings are at most **3000 UTF-8 bytes**; larger drafts
cancel with `payload-limit`. An end for a larger accepted final commit carries
an empty preview. Recovery cancels a draft even if no explicit cancel event
survives. Escape cancellation reported by native composition end with empty data
is a `cancel`, not an empty insertion.

**Native edits:** actions are `delete-backward`, `delete-forward`,
`delete-word-backward`, `delete-word-forward`, `delete-soft-line-backward`,
`delete-soft-line-forward`, `delete-hard-line-backward`,
`delete-hard-line-forward`, `undo`, `redo`. The browser supplies granularity;
the host does not infer it from keys. In text+edit scopes apply these intentions
in the editor, **not also from Backspace/Delete or undo/redo key events**.
Navigation and ordinary application shortcuts remain key-based. With installed
context, selection/native range deletion produces a replacement instead of edit.
History intentions remain edit events for editor-owned undo/redo. Text-only
scopes can handle keyboard deletion themselves, but unsupported native-only
edit requests produce recovery. Unsupported input types, ambiguous autocorrect,
invalid/out-of-window ranges and unexpected native selection changes are refused
with `scope-return` recovery rather than guessed offsets. For native refusal that
reason means **input invalidation**, not an actual lexical scope return.

**Candidate placement:** `x`/`y` are finite signed real drawable-page CSS pixels;
`height` is a finite positive real. Active text scope is required. Placement
clips the internal native proxy to the current page; resize reclips, zero pages
hide it and cancel composition. No DPR or console-cell conversion occurs, and
the current console caret is never used as the document cursor. This synchronous
operation flushes earlier drawing/errors. The editor owns document layout and
must update candidate geometry when its caret moves.

The owner creates a bounded accessible textarea only during text scopes. Native
typing, composition and supplied clipboard paste enter there; no clipboard
polling or permissions bypass is used. Toolbar/dialog/external editable focus
is never stolen. On the owned TEXT proxy, Ctrl+V, Meta+V and Shift+Insert retain
their native paste default even when key events are selected. Their key records
have character `#f`; the supplied paste event is the sole insertion path, not a
second application key handler. The configured Host gate runs first (even if
Host is Insert). Host+C is reserved for interruption; ordinary Ctrl+C and Ctrl+Z
remain application Copy/Undo keys. This adds no OS
clipboard read/write API or editor clipboard model. Human non-sensitive
multiline/non-BMP/combining paste and actual IME/autocorrect remain native gates.
External editable focus
still belongs to the browser. Blur and changed subscriptions cancel drafts and
remove stale native transactions; a canvas click returns to the internal proxy.
Cleanup restores previous focus only when the proxy still owns it, never after
the user selected a toolbar/dialog. Browser/OS-reserved shortcuts remain outside
the guarantee. Synthetic tests cover state/transport, not actual IME candidate
placement or native Chromium/WebKit/Tauri behavior.
Normalization retains one bounded native trailing-notification token across
microtasks. A new non-composing `beforeinput` is a new intentional transaction,
even with equal text; only explicitly composition-sourced trailing notifications
are suppressed at that boundary. Engines that report a final composition as an
indistinguishable new generic `insertText` after `compositionend` need native
platform validation; the host does not globally suppress equal-string typing.

### Surrounding context, selection and replacements

In a text+replacement scope, `(set-input-text-context! revision text start end)`
installs **at most 3000 UTF-8 bytes** of editor-owned window text. Selection is
Unicode scalars, `0 <= start <= end <= (string-length text)`. Empty windows and
empty selections are valid. Revision is an exact unsigned 64-bit token:
**initial 0 is valid**, changed windows/selections strictly increase, and exactly
identical revision/text/selection reinstallations are no-ops. Lower revisions or
the same revision with different data refuse before native/context effects.
Exhausted revision space requires a fresh input scope, never silent wrap.

The editor maps the window's origin to document coordinates. No global offset is
sent to the host. Native textarea offsets convert to/from Unicode scalars,
refusing surrogate interiors or out-of-window ranges. Browser CRLF/CR
normalization is explicitly mapped back to original window offsets: the known
installed selection remains authoritative even at collapsed CRLF positions;
unknown ambiguous native ranges are refused. Clipboard commit CRLF/BOM data is
not normalized into document text.

With context installed, native typing, selected-range insertion, composition
completion, paste, known deletion and uniquely proven autocorrect produce
`replacement`, **not also text or deletion edit events**. Without context,
even a replacement-selected scope retains the contextless committed-text path.
The bounded proxy holds only that supplied window and one native mutation.
Arrows/Home/End/page navigation do not secretly move its selection; the editor
handles keys and installs a new selection revision. Unsupported unexpected
native selection drift recovers. Native IME selection within composition remains
available and uses the known original selection for its final replacement.

Known installed selection and exact native target ranges prove replacements.
When a browser provides neither, the host may observe one bounded before/after
mutation. It accepts only a **unique minimum contiguous replacement**: independently
maximal equal prefix/suffix must not overlap. Repeated-string ambiguity, such as
`"aaa"` becoming `"aaaa"`, is refused. Native deletion's actual delta and known
caret/direction can prove its range; no key-derived word/grapheme estimate is
used. An edit beyond the supplied window is unsupported: supply adequate context
and handle recovery rather than assume document-wide access.

Every replacement part has the same id, revision, start/end and source.
`start` is inclusive, `end` exclusive; equal offsets insert and empty text deletes.
Text is scalar-safe, at most **65536 UTF-8 bytes**, with envelopes at most3072;
the whole transaction reserves queue slots atomically. Assemble exact parts and
apply once at final. Discard incomplete work on recovery.

Required editor sequence:

1. Supply window/selection revision and native candidate caret geometry.
2. Read and assemble one replacement, checking its id/parts and revision.
3. Reject a stale revision before applying; apply the single window-relative
   range once to your document.
4. Supply updated context/selection under a new revision and update the caret.

Installing a new context cancels/replaces **live native capture**, not queued
historical events or the pending general read. Older queued replacement snapshots
retain exact revision/range/id/chunks for stale rejection. No context, native
selection, revision or proxy state survives ownership changes/reboot/restore.
The editor still owns document storage, grapheme movement, layout and undo.

### Finite text inspector and small buffer example

The runnable [Lisp Unicode buffer](../examples/unicode-buffer.lisp) demonstrates
revision-tagged selected-range replacement through the VM. Its initial `hello`
selection `[1,4)` becomes `hXo` when replaced by `X`. It assembles matching
id/revision/range/source/epoch/part snapshots, rejects stale revisions, discards
partial work on recovery and installs fresh context after applying once. Its
600-scalar document bound fits the native context byte limit even for non-BMP
text. Preedit never inserts; native history intentions are reported, not executed.

A separate developer fixture at `tools/browser/g4-native-text.html` renders
Unicode in the DOM using production owner/codecs but **no Lisp VM**. It is not
shipped as a user example. Basic typing, newline/deletion, selected replacement
`hello` → `hXo` and Escape cleanup have native Chromium evidence. An older
Ctrl+S application-key check was not evidence for the new Host+S Save action.
Actual OS IME/clipboard behavior and WebKit/Tauri remain unverified; synthetic
VM tests cannot prove candidate placement or every platform's native behavior.

This inspector exits on Escape, twenty events or five seconds of inactivity:

```lisp
(define (inspect-text-input)
  (with-input-events '(key text composition edit resize)
    (lambda ()
      (set-input-text-caret! 16 24 16)
      (let loop ((remaining 20))
        (if (> remaining 0)
            (let ((event (input-read-event 5000)))
              (if event
                  (begin
                    (write (list (input-event-kind event)
                                 (input-event-text-source event)
                                 (input-event-text-commit event)
                                 (input-event-text-part event)
                                 (input-event-text-final? event)
                                 (input-event-text event)
                                 (input-event-composition-action event)
                                 (input-event-composition-text event)
                                 (input-event-edit-action event)
                                 (input-event-recovery-reason event)))
                    (newline)
                    (if (not (input-event-matches? event 'escape '() 'down))
                        (loop (- remaining 1)))))))))))
```

For contextless commit assembly, load the same
[Unicode example](../examples/unicode-buffer.lisp) and call
`(demo-text-commits 40 1000)`. It appends complete matching
commit/epoch/source/part sequences, discards partial work on recovery, never
inserts composition previews and reports unsupported edit intentions. Partial
storage is conservatively capped at 16384 scalars (at most 64 KiB UTF-8), and
the append-only buffer at 6000 scalars. It rejects over-limit transactions rather
than inserting a silently truncated prefix. This is not grapheme editing or undo.
The function returns its Unicode buffer; terminal drawing can still show `?`.

## Mixed-device loop

The runnable [mixed-device example](../examples/input-mixed-devices.lisp) uses
one explicit subscription and **one `input-read-event`**, not competing keyboard,
mouse and text readers:

```lisp
(load "/usr/examples/input-mixed-devices.lisp") ; quiet definitions
(demo-mixed-input 0 0)                        ; finite poll-free state query
(run-file "/usr/examples/input-mixed-devices.lisp")
```

The guarded run stops on unmodified Escape, 24 events or 500ms inactivity.
It returns `(buffer shortcut-count repeat-count buttons left-held?)`. Ctrl+Enter
matches exactly `'(ctrl)`/`'down`, reports a neutral command, and repeats are counted
separately. Mouse events report CSS position and current complete console cell;
primary-held motion draws `*` using existing text operations. Wheel reports
native `(dx dy)` with its unit, without converting line/page to pixels. Resize
reports both pixel and cell geometry and refreshes native candidate placement.
It needs a browser/PWA or desktop console; CLI/native-input-unavailable hosts
raise a capability condition. Loading definitions never acquires input.

This is a **contextless** text-commit model: no surrounding window is installed.
Only final, ordered commit/epoch/source/part assemblies append to the buffer,
once. Partial storage is capped conservatively at 16384 scalars (at most64KiB
UTF-8); the buffer is at most6000 scalars. An over-limit assembly is discarded,
not truncated. Composition drafts and native edit intentions are reported
separately and never inserted or also applied from key events. For actual
revision-tagged replacement, use the [Unicode buffer](#finite-text-inspector-and-small-buffer-example):
validate the installed revision and all range/id/source/epoch/parts, apply the
range once on final, then publish a newer context. Do not combine contextless
append with a context-selected replacement for the same native transaction.

Recovery clears partial text and preview/gesture state, resynchronizing buttons
from its historical boundary snapshot. The final held-arrow query instead reads
**current** state without dequeuing history. Same-mask nesting shares ownership;
changed subscriptions, line/raw calls and debugger scopes invalidate native
transactions as described above. No layer listeners, opaque device handles,
per-keystroke VM queries, file changes or prompt-setting changes are introduced.
The sample is not a full editor, grapheme navigator, layout engine or undo model;
Unicode strings remain independent of CP437 rendering. Syntax coloring and
symbol completion remain trusted Lisp-line features, not generic text capture.

Headless mixed-device checks prove one-owner ordering, immutable transport,
atomic transaction reservation and recovery in both evaluators. They do **not**
prove physical capture, native IME/clipboard, browser zoom or another engine's
input behavior. Existing native Chromium evidence covers basic keys, selected
replacement and outside mouse release/pixel wheel; OS IME, clipboard, hardware
line/page wheels, zoom and WebKit/Tauri remain explicit native acceptance work.

## Native acceptance, not automatic certification

The finite [native inspector](../examples/input-native-acceptance.lisp) adds
all nine kinds to one actual VM reader. It observes transactions, not an editor:

```lisp
(load "/usr/examples/input-native-acceptance.lisp") ; quiet
(demo-native-input #f 0 0)                        ; (completed 0)
(demo-native-input #f 120 250)                    ; contextless, about30s
(run-file "/usr/examples/input-native-acceptance.lisp")
```

The guarded run installs revision1, `"hello"` scalar selection `[1,4)`, then
ends on its first complete valid replacement, Escape or120 polls of250ms.
Timeouts count against that budget. Shift+X should report one replacement
with payload scalar88, not both text and replacement. Each event reports its
sequence/epoch and kind; pointer/wheel report CSS position/current complete
cell, text/replacement report full assembled Unicode scalar numbers, and
composition reports **preview only**. Sequence gaps/coalescing are allowed;
an epoch is an ownership boundary, not a timestamp. The inspector does not
apply an editor document; use the Unicode buffer above for that.

Part assembly is bounded to16384 scalars (at most64KiB UTF8), and validates
id/source/epoch/part and, for replacement, revision and selected range.
An initial scope-return notice predates the newly installed context; later
loss removes its authority and discards partials. A stale replacement is not
applied. Scope exit restores line ownership and removes the transient proxy,
context and capture. Key characters are absent in TEXT scopes; never also
insert from key edges, previews or edit intentions. Native CRLF/UTF16 handling
does not change the public **Unicode scalar** selection/revision contract.

Developers use `tools/browser/g5-acceptance.md` in the source checkout for four
manageable human groups: Host Save; geometry/pointer/secondary; IME/human paste;
mixed ownership and engine review. The isolated random-origin Host Save
fixture also runs this example through the actual compiled worker and exposes
a read-only evidence dashboard. The owner-only mixed fixture is a separate DOM
diagnostic, not VM transport proof. Neither reads/writes the OS clipboard or
offers G6 clipboard APIs. A human supplies non-sensitive paste text; no agent
may scrape shared clipboard contents or alter OS keyboard/IME configuration.

Required initial native targets are Ubuntu Linux Chromium (and installed PWA
chrome when claimed) and independently isolated Ubuntu Tauri/Wry/WebKitGTK.
Record versions, hardware, layout/installed IME, scale, gesture order, exact
observations and limitations. Other OSs/engines are untested.
The current human-tested profile is Ubuntu/Tauri and standalone Brave with a
standard QWERTY layout and Bluetooth trackball. The user reported successful
Save/refusal, resize/Brave zoom, pointer/menu/recovery and Tauri paste/replacement
observations; exact Brave version and numerical measurements were not recorded.
The user also passed native Brave Ctrl+V in the compiled contextless and selected
scopes, reporting one transaction per paste without duplication. G5 practical
sign-off is complete for this tested profile. The source acceptance card distinguishes these
observations from unverified real IME/dead keys/autocorrect, physical monitor/DPR,
unobserved hardware/download variants, installed-PWA chrome and other engines.
Historical Chromium DOM checks and headless tests do not certify those untested
variants or every WebKit/Tauri configuration. Style/emulated scale proves DOM math
only; browser-tool page keys do not prove OS/Host shortcuts. Never open the
personal Tauri session automatically: distinct identity/data/single-instance
isolation must be proved before a separate automated native launch. Human runs
of the finite Lisp inspector are separate from launching or restoring a session.

## System toasts

```lisp
(require 'toast)
(toast! "File saved." 'info 2000)
```

`toast! text [level [milliseconds]]` posts a small **wdos canvas notification**,
not an OS popup or an HTML banner. Level is `info` (default), `warning` or `error`.
Duration is an exact250..10000ms, default2000; text is1..256 Unicode scalars.
Newlines/tabs are allowed, not NUL, invalid Unicode or other controls.
It returns unspecified, leaving `_` unchanged. Headless/no-service hosts refuse.

The system plane is above the eight application layers, even during REPL/
debugger input or an application screen scope. It takes no layer from your app,
does not change console cells/caret/colors, and never takes focus or input.
Eight queued messages/three visible are bounded; identical text+level from your
Host coalesces, pending duration starts when promoted, and a full queue refuses.
Panels hard-wrap/clip to three body rows; unavailable font glyphs display as `?`.
Too-small windows hide the panels instead of acquiring a screen or input reader.

The queue and painter are Lisp in an isolated trusted service, not calls into
your suspended REPL or application. Timers run with the display loop, with no
application polling. Notifications disappear on timeout, Host teardown or
accepted restore; they are not saved in images. The REPL's native Paste/Copy
feedback uses this same service. There are no buttons, dismissal keys, sounds,
HTML, OS notifications or callback hooks.

For a finite example, explicitly run:

```lisp
(run-file "/usr/examples/system-toasts.lisp")
```

Loading that file is quiet. The maintainer design note is `docs/notifications.md`
in the source checkout.

## OS clipboard text

For native **REPL** Copy/Paste, including multiline staging before Enter, see
[Copying and pasting at the REPL](02-the-prompt.md#copying-and-pasting-at-the-repl).
That uses supplied native clipboard events and is separate from the explicit
application clipboard APIs below. Application TEXT-proxy paste remains unchanged.

`(require 'clipboard)` loads this optional library quietly. Loading a library or
example never reads or modifies the clipboard. These are explicit accesses to
**persistent shared OS state**, not native paste events:

| Call | Result |
| --- | --- |
| `(clipboard-available?)` | Backend capability only; no permission prompt or content read. |
| `(clipboard-has-text?)` | One authorized snapshot: `#t` for nonempty text, `#f` for empty/no text. |
| `(clipboard-read-text)` | A copied Unicode string, including `""`; does not consume or clear. |
| `(clipboard-write-text! text)` | Replace OS plain text; unspecified result, `_` unchanged. `""` explicitly clears. |

**Tauri just works:** the native backend is available automatically and explicit
application calls use the app's native permissions. There is no Enable button,
session opt-in, fake activation requirement or per-call app confirmation. OS
permission, service or resource failures are errors, never empty content or
successful writes. Trust applications you run: they can explicitly read and replace
shared text. No automatic polling, startup read, clipboard cache or restoration
of previous content occurs.

**Browsers/PWAs:** a secure context and `navigator.clipboard.readText/writeText`
are required for capability. Each explicit content operation publishes an
external **Read/Write OS clipboard for application** button and Cancel button.
Clicking the action calls the browser API directly in that genuine user gesture,
before awaiting or posting to the worker. The engine still decides permission and
transient activation; the VM cannot manufacture them. The buttons are not an
Enable/session grant and do not inject keys or Lisp lines. External focus may
recover input gestures; existing editor/modal values are preserved. The backend
does not intercept Ctrl+C/Ctrl+V/Meta+V/Shift+Insert. Host+C interrupts; ordinary
Ctrl+C is application-owned Copy. Supplied TEXT-proxy paste is
still its separate, unchanged insertion path.

Headless Node/CLI, editor runtime, and the initial standalone-application host
have **no OS backend**: capability returns `#f`; content calls raise unavailable.
Trusted tests can inject an in-memory backend, but that is not OS acceptance.

Checks and reads are **separate raced snapshots**. When a stable value matters,
read once and inspect that string instead of checking and then reading.
Permission/refusal is never reported as `#f` by `clipboard-has-text?`.
Only plain text is supported, not images, HTML/rich formats, files or microphones.
The maximum is **65536 UTF-8 bytes**, at most 65536 Unicode scalars. Complete type,
scalar and UTF-8 validation precedes any write effect. NUL and unpaired surrogates
are refused, because native text formats cannot preserve them reliably. Multiline,
CR/LF/CRLF, non-BMP, combining characters and BOM from a backend are copied without
CP437 folding or Unicode normalization. The OS/browser's own format conversion
may normalize line endings or omit other formats; exact foreign-format conversion
is not promised. CP437 drawing still cannot display every returned character.

Ordinary errors carry a status symbol in `error-object-irritants`:
`unavailable`, `permission-required`, `refused`, `busy`, `limit`, `invalid`,
or `cancelled`. Native services that do not distinguish permission from another
failure report `refused`. These use the normal error/debugger/guard behavior,
without silent stale-data fallback.

Pending native content calls are interruptible: compiled **continue** joins the
original operation/snapshot, never starts another access. Abort, halt, reboot and
accepted image restoration cancel unissued browser actions and discard authority.
The reference evaluator unwinds on interruption, not resumable continuation.
An **already-issued native/browser write may finish after cancellation**; it
cannot be rolled back without reading previous shared content, which wdos never
does automatically. Late jobs stay quota-counted and cannot target a new Host.
Eight private descriptors, one pending job per Host and four unfinished jobs per
page realm bound staging; native commands admit one job before scheduling it.
Reference operations reserve their finite plan under the unchanged 256-call/
1-MiB journal and refuse before irreversible effects when replay cannot fit.

There are no public clipboard ports/session tokens. Internal descriptors, pending
actions, snapshots and native handles are not image state. Explicitly returned
strings are ordinary user data and **can** travel in a session image; restoring
them does not read or restore the OS clipboard. Do not execute/load clipboard text.
Ordinary ports are not a raw clipboard interface; close does not commit a write.

The finite examples [clipboard-copy.lisp](../examples/clipboard-copy.lisp) and
[clipboard-read.lisp](../examples/clipboard-read.lisp) load quietly. **Only after
consenting** to the shared-state effects, explicitly run one:

```lisp
(run-file "/usr/examples/clipboard-copy.lisp") ; overwrites shared text
(run-file "/usr/examples/clipboard-read.lisp") ; copies text, prints only length
```

Real OS read/write/paste tests have not been consented or performed. The developer
fake-gesture fixture and human consent card are in `tools/browser/g6-clipboard.html`
and `tools/browser/g6-clipboard-acceptance.md`.

## Live terminal ports

`/dev/console` and `/dev/tty` alias the same live terminal. They share UTF-8
output, line editor, remaining accepted input and controls; they cannot create
competing editors. An accepted line supplies its newline too; partial reads
leave remaining bytes for any alias. `read-line` returns the line string without
the newline, while `read-char`/`peek-char` can see it.

| Call | Terminal behavior |
| --- | --- |
| `(open-input-file path)` | Live read-only terminal port for either device name. |
| `(open-output-file path)` | Live writable terminal port, not a delayed string buffer. |
| `(open-input-output-file path)` | One live duplex terminal port; device must exist. |
| `(call-with-input-file path procedure)` | Pass input port to procedure and close on scope exit. |
| `(call-with-output-file path procedure)` | Pass output port to procedure and close on scope exit. |
| `(call-with-input-output-file path procedure)` | Pass duplex port to procedure and close on scope exit. |
| `(with-input-from-file path thunk)` / `(with-output-to-file path thunk)` | Scoped current-port redirection with cleanup. |
| `(console-control terminal-port operation . arguments)` | Explicit synchronous control; results/arguments below. |

Ordinary port read/write/close rules remain in force; opening these devices
does not truncate/create them. Queries accept any open terminal port;
mutations require write access. Unknown operations, wrong arguments,
ordinary file/string ports and closed ports raise conditions before effects.
Terminal capability failures do not grant filesystem permissions, and are not
a reason to write command strings into a file.

| Operation symbol | Arguments after operation | Result/equivalent |
| --- | --- | --- |
| `'get-size` | none | `console-size` |
| `'get-position` | none | `console-position` |
| `'set-position` | `column row` | `set-console-position!` |
| `'get-colors` | none | `console-colors` |
| `'set-colors` | `foreground background` | `set-console-colors!` |
| `'get-inverse` / `'set-inverse` | none / `boolean` | `console-inverse?` / `set-console-inverse!` |
| `'get-cursor-visible` / `'set-cursor-visible` | none / `boolean` | visibility query/setter |
| `'get-cursor-blink` / `'set-cursor-blink` | none / `boolean` | blinking query/setter |
| `'clear` | none | `console-clear!` |
| `'clear-region` | `column row width height` | `console-clear-region!` |
| `'scroll` | `lines` | `console-scroll!` |
| `'write-at` | `column row text [foreground [background]]` | `console-write-at!` |
| `'get-cell` | `column row` | `console-cell` |
| `'set-cell` | `column row glyph [foreground [background]]` | `set-console-cell!` |

Input mode and state scopes are not unscoped `console-control` operations.

```lisp
(with-console-state
  (lambda ()
    (call-with-output-file "/dev/tty"
      (lambda (terminal)
        (console-control terminal 'set-position 0 0)
        (write-string "live output" terminal)
        (console-control terminal 'get-position)))))
```

Closing a user port does not close the default terminal. Cleanup occurs on
return or unwinding, not while a resumable break is active. Compiled continue
resumes a suspended terminal read; abort closes enclosing scopes.
Images refuse **reachable live terminal ports**; close them first. Closed
ports restore inertly and cannot read/write/control. A restored VM starts in
line mode with a visible cursor; screen/history/input state is not image data.

## Program layers

The built-in display library exposes program-owned layers 0–7; **3 is protected
console text**. Layers 0–2 are in front of it, 4–7 behind it. Use console operations for
3. `off`, `solid-color`, `text`, `pixel`, `tile` and `sprite` can be selected from Lisp.
Bitmap images, sprites, tile maps and owned off-screen displays are documented below.

### Handles, modes and solid colors

| Call | Result or effect |
| --- | --- |
| `(display-layer n)` | Borrowed opaque `#<display>` handle; exact slot 0–7 except 3. |
| `(display-mode n)` | Selected mode symbol; querying 3 may return `text`. |
| `(set-display-mode! n mode)` | Select `'off`, `'solid-color`, `'text`, `'pixel`, `'tile` or `'sprite`, except on 3; synchronous. |
| `(display? value)` | Boolean wrapper predicate, true even for a stale handle; no host query. |
| `(display-alpha d)` | Selected whole-layer real alpha 0–1. |
| `(set-display-alpha! d alpha)` | Require real 0–1; change alpha, not contents. |
| `(display-color d)` | Standard RGBA color of an attached solid-color layer. |
| `(set-display-color! d color)` | Set solid color without changing whole-layer alpha. |

A changed mode detaches the old attachment and makes its handles **stale**,
even after switching back. Same-mode selection preserves them. Reacquire with
`display-layer` after a change. Repeated queries refer to the same attachment
but need not return `eq?` wrappers. Ordinary mode swaps retain reserved content,
color and alpha. Wrong/stale handles and wrong modes raise conditions;
`display?` alone cannot establish usability.
Handle use also validates its private ID as an exact positive unsigned32 integer;
malformed canonical wrappers cannot wrap or coerce an ID into another attachment.
Fresh layers have whole-layer alpha 1; fresh solid layers are black and fresh
text layers select light-gray/transparent with inverse off.

Opaque graphics handles, live **or stale**, cannot be reachable from an image
save, including through globals or `_`. Use a local ephemeral handle for setup
and do not return it as an interactive result. Successful restore invalidates
handles and discards program-layer reserves, preserving the **current** solid
layer-7 color/alpha, not an image's backdrop. Non-solid 7 resets to solid black
with alpha 1. Refused restore changes none of this. Reboot/shutdown reset layers;
user init can configure them again. Restore does not rerun init.

### All program-text methods

These eleven methods require an attached **program text** handle `d`; off,
solid-color, stale and protected resources are refused. They do not redirect
ports, acquire keyboard ownership or change console caret, style or history.

| Call | Result or effect |
| --- | --- |
| `(display-dimensions d)` | Exact `(columns rows)` in visible text cells, updated on resize; not CSS `display-size`. |
| `(display-write-at! d column row text [foreground [background]])` | Clipped single-row string; absolute tabs, no wrapping/scrolling/caret change. |
| `(display-cell d column row)` | Literal `(glyph foreground background)` or off-screen `#f`. |
| `(set-display-cell! d column row glyph [foreground [background]])` | Literal CP437 0–255 and colors, ignoring inverse. |
| `(display-colors d)` | Selected `(foreground background)` color records. |
| `(set-display-colors! d foreground background)` | Select future drawing/clear colors, without recoloring cells. |
| `(display-inverse? d)` | Boolean selected inverse for positioned text and clear/scroll. |
| `(set-display-inverse! d boolean)` | Require `#t`/`#f`; select inverse. |
| `(display-clear! d)` | Clear visible grid with effective-color spaces, reset only the layer's internal caret. |
| `(display-clear-region! d column row width height)` | Clipped clear, preserving carets. |
| `(display-scroll! d lines)` | Signed rows, positive up/negative down; fill exposed cells or blank grid if shift reaches height. |

The [common coordinate ranges](#common-contracts), [drawing contracts](#drawing)
and [inverse/transparency rules](#colors-and-transparency) apply unchanged.
Full CR/LF validation includes invisible suffixes, text codes above 255 become
`?`, omitted colors use this layer's selections, and tabs use the VM interval
(default 8). Clear/scroll affect visible cells, not hidden backing cells.
Resize clips without reflow and retains at least 1×1 internal cells.
There are no public generic text stream, print, cursor or keyboard-owner methods.

Text/style/alpha/color mutations batch; queries, `console-flush`, frame waits,
input and datum completion deliver them and report the first refused batch.
Stale mutations may fail at the next barrier, not at the setter call.

While the REPL/debugger line editor owns input, presentation **suppresses**
layers 0–2 and 4–6. Solid-color 7 stays visible; non-solid 7 is suppressed over
fresh black. No content or selected alpha is erased. Normal program/raw
execution restores presentation. To see an overlay before returning to the
prompt, flush and wait for a frame during program/raw execution:

```lisp
(require 'display)
(set-display-mode! 0 'text)
(let ((d (display-layer 0)))
  (set-display-alpha! d 1)
  (set-display-colors! d color:yellow color:transparent)
  (set-display-inverse! d #f)
  (display-clear! d)
  (display-write-at! d 2 1 "Program layer")
  (set-display-cell! d 2 2 219 color:green)
  (display-clear-region! d 20 0 3 1)
  (display-scroll! d 1)
  (display-scroll! d -1)
  (console-flush)
  (wait-frame)
  (list (display-dimensions d) (car (display-cell d 2 2))
        (display-inverse? d) (color? (car (display-colors d)))))
; ((columns rows) 219 #f #t), on a grid at least 3 columns by 3 rows
```

The result contains no handle; it will not block a later save. When line input
resumes, the overlay disappears from presentation but its content remains.

### Pixel drawing

These boot-loaded methods require an attached **pixel** handle `d`, not a text,
solid, off, stale or protected handle. They never acquire terminal/input ownership
or change the console's style, caret, history, streams or last result.
Standard `display`/`write` remain printing; `(clear)`/`console-clear!` remain console
operations. Pixel `clear!` is a separate, handle-first procedure.

| Call | Result or effect |
| --- | --- |
| `(pixel-dimensions d)` | Fresh exact `(width height)` in logical buffer pixels. |
| `(pen-color d)` | Fresh canonical immutable color; initially opaque white. |
| `(set-pen-color! d color)` | Select the pen for future pixel drawing. |
| `(pixel d x y)` | Fresh canonical RGBA snapshot, or `#f` outside the buffer. |
| `(set-pixel! d x y [color])` | Source-over one pixel. |
| `(draw-line d x0 y0 x1 y1 [color])` | Inclusive native Bresenham segment. |
| `(draw-rect d x0 y0 x1 y1 [color])` | Outline between opposite inclusive corners. |
| `(fill-rect d x0 y0 x1 y1 [color])` | Filled opposite-corner rectangle. |
| `(draw-poly d vertices [color])` | Closed native polygon outline. |
| `(fill-poly d vertices [color])` | Native even-odd polygon fill. |
| `(draw-ellipse d x0 y0 x1 y1 [color])` | Native outline in opposite-corner bounds. |
| `(fill-ellipse d x0 y0 x1 y1 [color])` | Filled ellipse in opposite-corner bounds. |
| `(clear! d [color])` | **Replace**, not blend, all pixels; default transparent RGBA zero. |
| `(scroll-x! d amount)` | Positive right, negative left; exposed pixels become RGBA zero. |
| `(scroll-y! d amount)` | Positive down, negative up; exposed pixels become RGBA zero. |

**Units and limits.** Coordinates/scroll amounts are signed 32-bit **exact**
integers, x then y, top-left origin. Corners may be reversed; they are **not
width/height arguments**. One logical buffer pixel corresponds to one whole
drawable-page CSS pixel, independent of the text grid and DPR. Native layout rounds
page dimensions, retaining a minimum 1×1 buffer on zero surfaces; do not infer it
from `display-size`, canvas backing pixels or font metrics. Query `pixel-dimensions`.
Resize retains the overlapping top-left image; cropped pixels are lost, new pixels
transparent. At most **4096 per axis and 4194304 pixels** (16 MiB RGBA) per reserved
pixel layer; excessive layout/selection refuses before replacing its buffer or
attachment. Ordinary mode swaps retain that slot's pixel reserve/pen/alpha.
`draw-line` additionally refuses a maximum axis span above **65536** pixels rather
than restarting Bresenham at a clipped endpoint. Polygon input is a proper list or
vector of at most **128 vertices**, each an exact two-item list/vector `(x y)`.
Empty polygons do nothing; one vertex plots; two outline both directions. Filling
fewer than three vertices falls back to the outline.

**Native raster, not geometric shape clipping.** Pixel writes and line visits
outside the buffer are skipped. Rectangles and ellipses first clip their corner
bounds, then rasterize the resulting rectangle/ellipse; an edge-crossing outline
can acquire a border on the clipping edge. Fully disjoint bounds do nothing.
Polygons clamp **each vertex** to the buffer before outlining or filling; an
offscreen polygon may therefore draw on its border. Fill uses even-odd crossings
sampled at pixel centres. Ellipse radii below half a pixel plot the rounded centre.
Native outlines revisit corners/vertices/symmetric pixels; translucent ink blends
on **every visit**, without deduplication. These are `PixelDisplay` semantics, not
a separately implemented Lisp rasterizer.

Omitted drawing colors use the layer's pen; exactly one optional canonical color
overrides that call without changing the pen. Clear is different: its omitted
color is transparent, not the pen. Source-over preserves stored pixel alpha;
whole-layer `display-alpha` affects presentation only, never pixel queries.
Scrolling copies stored bytes, clearing exposed gaps; shifts at least the
corresponding dimension clear everything. Pen, clear color, layer alpha and
console/text selections are independent.

**Delivery and errors.** All source coordinates, vertices, arities and colors,
including invisible suffixes, validate before that operation has effects. No
rounding, truncation, integer wrap or unbounded offscreen materialization.
Mutations use owned copies in the same bounded **3000-byte** graphics envelope as
program text. One real 100-point loop takes one **2800-byte** worker post after
setup, not 100 blocking controls. An entire envelope is preflighted before effects,
including stale/wrong-kind suffixes; no valid prefix from a refused envelope
draws. Exhaustion submits the previous bounded envelope, so this is not rollback
across already delivered envelopes. First deferred refusal is reported once at
`console-flush`, queries, output/environment barriers, waits or datum completion.
Empty stream writes do not split drawing. Queries drain earlier work and return
owned pure snapshots; errors/unspecified mutators preserve `_`. Flush explicitly
before a long non-yielding loop, or use `wait-frame` to make a frame visible.

Line/REPL/debugger ownership suppresses program pixels without erasing them;
general/raw execution shows them normally. A restoring `with-console-screen`
scope intentionally hides pixels even in raw mode; do **not** use it as a pixel
demo overlay hack. Header reservations do not change that policy. Interruption,
continue/abort and native-trap recovery retain the established input lifecycle;
program `dynamic-wind` cleanup runs on unwind, not while suspended in a debugger.
Halt/reboot or successful image restoration discards pixel reserves and invalidates
all handles; refused restoration leaves them intact. The solid-backdrop-7 exception
above is unchanged. Handles anywhere in globals/`_`/containers/closures, even stale,
refuse images; color snapshots and pure vertex data are image-compatible.

Use a **fresh demo session**: these finite examples require layer 0 unused,
including any off-mode reserve, and refuse a currently active slot. They keep
handles local, change only layer 0 and detach it in cleanup:

```lisp
(load "/usr/examples/pixel-shapes.lisp") ; quiet definitions
(run-file "/usr/examples/pixel-shapes.lisp") ; five finite frames
(run-file "/usr/examples/pixel-points.lisp") ; two frames, 100 calls each
```

The points example's small frame count respects reference datum replay limits;
continuous animation belongs in the compiled worker. Headless actual-VM/native
buffer checks prove ordering and raster bytes, **not physical GPU/browser/Tauri
presentation or native certification**.

### Circles, arcs, curves and thick lines

Five more boot-loaded procedures draw what the native operations above do not.
They take the same handle, exact signed 32-bit coordinates and optional color as
`draw-line`, and return no value:

| Call | Result or effect |
| --- | --- |
| `(draw-circle d cx cy r [color])` | Midpoint circle outline of radius `r` around `(cx, cy)`. |
| `(fill-circle d cx cy r [color])` | The same circle with its inside. |
| `(draw-arc d cx cy r start end [color])` | Part of that circle, clockwise from `start` to `end` degrees. |
| `(draw-bezier d x0 y0 x1 y1 x2 y2 [x3 y3] [color])` | Quadratic Bézier curve through three control points, or cubic through four. |
| `(draw-thick-line d x0 y0 x1 y1 width [color])` | A line `width` pixels wide with square ends. |

Unlike the native shapes, these are **rasterized in Lisp**. Each works out its
own pixels, clips them to the buffer and sends each pixel **once**: outlines and
curves as `set-pixel!` calls, filled rows as one `draw-line` span a row. So a
translucent color blends exactly once everywhere, and a circle crossing an edge
keeps its shape, where `draw-ellipse` would redraw it inside its clipped bounds:

```lisp
(let ((d (display-layer 0)) (ink (color 255 255 0 160)))
  (draw-circle d 0 100 30 ink)                ; half off the left edge, still round
  (draw-arc d 100 100 40 180 360 ink)         ; the top half
  (draw-bezier d 20 200 120 100 220 200 ink)  ; quadratic
  (draw-thick-line d 240 40 340 120 7 ink)
  (console-flush))
```

- **Radius** is an exact integer from 0 to 65536; radius 0 is one pixel.
  `fill-circle` covers exactly the pixels `draw-circle` outlines, and what they
  enclose, one row at a time.
- **Angles** are finite real degrees measured from +x, clockwise on the screen
  because y grows down (sprite rotation turns the same way): 0 to 90 runs from
  the right-hand point down to the bottom one. An end before the start wraps
  once (350 to 10 is a 20-degree arc); a sweep of 360 or more is the whole
  circle.
- **Curves** are evaluated exactly from their control points, rounded to whole
  pixels with halves up, and joined by straight runs that stay within half a
  pixel of the true curve: at most 1024 runs a curve. A cubic needs both `x3`
  and `y3`; with three points the next argument, if any, is the color.
- **Thick lines** take an exact width from 1 to 65536. A pixel is drawn when its
  centre lies inside a rectangle around the line, whose square ends reach half
  a pixel past each endpoint's centre, so the endpoint pixels draw as
  `draw-line`'s do. Width 1 *is* `draw-line`; a zero-length line is a square
  `width` pixels on a side.
- **Bounds:** a radius, or a curve's control points or line's endpoints on each
  axis, span at most 65536 pixels, as `draw-line`'s span does. A shape wholly
  off the buffer costs no drawing calls.

Every argument is checked before anything is drawn. Delivery is the batching
above: in the compiled worker, about a hundred calls to a post, never one
blocking call a pixel. The reference evaluator logs each pixel call for replay,
and a datum that waits for a frame may make at most 256 calls, so a large
shape followed by `wait-frame` is refused there; draw it in the compiled
prompt.
Shapes compute their pixels in exact arithmetic except arcs, which use `sin` and
`cos`.

```lisp
(run-file "/usr/examples/pixel-curves.lisp") ; five frames, fresh compiled session
```

## Bitmap images

Bitmap images here are **graphics resources**, not the saved Wasm sessions in
[chapter 5](05-images.md). They are immutable, owned CPU snapshots; no canvas or
GPU authority enters Lisp. The boot-loaded display library supplies:

| Call | Result or effect |
| --- | --- |
| `(make-image width height [color])` | Owned bitmap, transparent RGBA zero by default, or filled with a standard color. |
| `(rgba->image width height bytes)` | Owned bitmap made from a bytevector of `width`×`height`×4 straight RGBA bytes; see [building an image from pixels](#building-an-image-from-pixels). |
| `(image? value)` | Canonical bitmap-wrapper predicate, including stale/released values; not a liveness test. |
| `(image-width image)` / `(image-height image)` | Dimensions in bitmap pixels. |
| `(image-pixel image x y)` | Fresh standard color, or `#f` outside the bitmap. |
| `(image-region source x y width height)` | New independently owned bitmap snapshot of another bitmap or a current pixel display. Outside-source pixels are transparent zero. |
| `(draw-image pixel-handle image x y)` | Draw the whole source at its natural size. |
| `(draw-image pixel-handle image x y width height)` | Scale the whole source to that destination size. |
| `(draw-image pixel-handle image x y width height sx sy sw sh)` | Explicit destination and source rectangles. |
| `(release-image! image)` | Deliver earlier drawing/errors, then release ownership; all aliases become stale. No value. |

Rectangles are **origin plus size**, not F3's opposite inclusive corners.
Coordinates are exact signed32 integers; source draw origins must be nonnegative.
All sizes are positive exact integers, at most4096 per axis and4194304 pixels.
Zero sizes refuse, rather than silently becoming one pixel. Regions use signed
origins and transparent padding without modifying or aliasing the source.
Pixel-display snapshots contain only that display's buffer, not other layers,
the console or a composited page; whole-layer alpha and focus suppression are not
applied to readback. Bitmap `image-region`/pixel readback need no canvas.
Each session initially allows 64 images, subject to the Host maximum. Use
`(hash-table-set! *env* 'bitmap-limit 256)` to request up to 256 and
`(bitmap-limit)` to query the enforced count (see [Chapter 2](02-the-prompt.md)).
Live, retained and reserved backing counts once per plane, even after dropping
Lisp aliases. The separate 32 MiB ceiling still applies. Lowering the count does
not evict images or revoke a pending reservation. Existing images can be drawn
and released, but new allocations (including temporary captures) must wait until
the charged count falls below the effective limit. Quota/validation refusal allocates no image.
Creation, bitmap crops and queries need no drawing surface; display snapshots
and drawing need a real pixel display, not estimated console geometry.

Drawing uses native `PixelDisplay.drawImage` nearest-neighbor sampling:
`sx + floor(column * sw / width)` (and similarly for rows). Destination clipping
does not rescale; samples outside the source are skipped, including transparent
samples. Nontransparent samples blend source-over with the existing pixel
buffer's integer rounding. Image snapshots keep straight RGBA bytes, including
RGB hidden under alpha zero. Pen and layer alpha are unchanged. These statements
describe CPU buffers, not bit-exact GPU/compositor results.

The full-rectangle form is one44-byte command in the existing3000-byte graphics
envelope, not per-pixel transport. Short forms query missing dimensions; use
explicit rectangles when batching many draws. Whole envelopes validate handles,
source IDs and rectangles before any prefix draws. Queries and release are
ordered delivery/error barriers. A draw followed by release finishes drawing
first; releasing an image cannot erase already drawn pixels or its independent
regions. A second release or a stale/wrong-kind/foreign handle refuses.
There are no automatic finalizers: use `dynamic-wind` to release your own images.

Every bitmap wrapper reachable from a **session image**, even released/stale
through `_`, containers or closures, refuses save. The incoming session reader
also refuses canonical bitmap wrappers before file effects. Successful session
restore/halt/reboot clears image backing; refused restore retains valid resources.
An image path is not automatic resource reconstruction.

```lisp
(load "/usr/examples/bitmap-images.lisp") ; quiet definitions, no resources
(run-file "/usr/examples/bitmap-images.lisp") ; finite, fresh unused layer 0
```

The example creates/fills, snapshots, scales and releases only its own images.
It does not touch files, sound, personal settings or other layers. Headless tests
exercise actual reference/compiled evaluators and worker/Host CPU buffers, not
physical browser/Tauri rendering.

### Building an image from pixels

`rgba->image` turns pixels your program computed into an image. Give it the
size and a **bytevector** of red, green, blue and alpha bytes, four per pixel,
row by row from the top left. Alpha is straight, not premultiplied: `(255 0 0
128)` is half-transparent red.

```lisp
(define (checker size)
  (let ((bytes (make-bytevector (* size size 4) 0)))
    (do ((y 0 (+ y 1))) ((= y size) bytes)
      (do ((x 0 (+ x 1))) ((= x size))
        (let ((at (* 4 (+ x (* y size))))
              (light (even? (+ (quotient x 4) (quotient y 4)))))
          (bytevector-u8-set! bytes at (if light 220 60))
          (bytevector-u8-set! bytes (+ at 1) (if light 200 90))
          (bytevector-u8-set! bytes (+ at 2) 40)
          (bytevector-u8-set! bytes (+ at 3) 255))))))

(define tile (rgba->image 16 16 (checker 16)))
(draw-image (display-layer 0) tile 0 0 64 64)   ; scaled four times
(release-image! tile)
```

The result is an ordinary image: it draws, crops, makes sprites and tile sets,
saves as PNG and must be released, as `make-image`'s does, and it counts
against the same session image count and 32 MiB quota. The bytes are copied, so changing
the bytevector afterwards does not change the image.

- The bytevector must hold exactly `width`×`height`×4 bytes; a vector of
  numbers, or the wrong length, is an error before anything is sent.
- The pixels travel in pieces of about 3 KB, but the image appears only when
  the last piece has arrived. An error or Host+C part way through leaves no
  image and frees its place in the quota.
- **In the reference evaluator,** one typed line can upload about 240 KB of
  pixels, a 240×240 image, because the evaluator records each call to
  replay the line. A larger upload is refused before it starts with
  `rgba->image: reference replay capacity exhausted`. The compiled prompt has
  no such limit; for large images, use it.

```lisp
(load "/usr/examples/rgba-image.lisp")     ; quiet definitions
(run-file "/usr/examples/rgba-image.lisp") ; a procedural tile, two frames
```

### PNG files

| Call | Result or effect |
| --- | --- |
| `(load-image path)` | Read a PNG through the **restricted VM tree**, returning an owned immutable bitmap. |
| `(save-image image path)` | Encode and validate a bitmap completely, then write PNG through that same tree; return the encoded byte count. |

Paths are case-sensitive. Leading `~`/`~/` means `/home`; embedded `~` does not
expand. Relative paths follow the active source file, then the current directory,
just like ordinary file operations. The resolved path is at most1000 UTF-8 bytes.
Loading works from readable `/home`, `/tmp`, `/mnt/<name>`, `/mnt/host`, `/app`
and `/usr` files. Saving obeys the existing permissions: normally `/home`, `/tmp`
and mounted `/mnt/host` are writable; readonly application/system paths and other
mounted folders remain readonly. Device paths are not bitmap files. No browser
fetch of a VM filename, private native filesystem access or download is used.
Bad signatures, corrupt/truncated/unsupported PNGs and file refusals raise
conditions naming the path; no bitmap ID is returned on failure.

The supported PNG subset is **8-bit, noninterlaced** grayscale, RGB, indexed,
grayscale-alpha and RGBA. Indexed palettes and `tRNS` transparency for gray/RGB/
indexed images are validated. At most8MiB encoded,256 chunks,4096 per axis and
1048576 pixels are accepted. The PNG file pixel limit is deliberately smaller
than `make-image`'s limit; crop a larger pixel snapshot before exporting it.
Signature, IHDR, chunk order/length/CRC, exact inflated plane length, DEFLATE
codes/distances, Adler checksum and a4096-block limit are checked before native
decoding. Unsupported bit depths/interlace, APNG, compressed text/profiles and
unrecognized ancillary chunks refuse. Only bounded `gAMA`, `cHRM`, `sRGB`,
`pHYs` and small `tEXt` metadata are accepted besides palette/transparency.

The portable decoder and deterministic RGBA8/filter0/stored-DEFLATE encoder use
bounded pure code; Node tests also compare injected bounded Node inflation and
the existing glyph PNG reader on real fixtures. The portable decoder ignores
color-space metadata and preserves straight8-bit RGBA, including hidden RGB.
In a browser, an injected/native `createImageBitmap` follows the complete
portable preflight; its bitmap is copied through a bounded canvas readback,
closed on success/failure, and the canvas is reset. Premultiplication and
color-space conversion are requested as `none`, but canvas/engine readback may
round translucent colors, discard alpha0 RGB or interpret metadata differently.
There is **no bit-exact native/portable decoder promise**, especially at low
alpha. The stored bitmap is the immutable readback actually returned; pure
`make-image`/crop and F3 pixel bytes are not silently normalized.

One private file/codec transaction per Host is allowed; another refuses as busy.
At most four unfinished transactions share a JS module realm, including cancelled
jobs awaiting native completion: replacement Hosts cannot accumulate an unlimited
number of abandoned native decodes. Native `createImageBitmap` has no cancel API;
its late bitmap is closed, never published, and its slot is retained until then.
Decoded backing reserves the session image-count and 32 MiB quota before decode.
Encoded/raw/native readback/staging costs are separately bounded by the format
limits and a conservative64MiB per-transaction staging envelope, not sent into
Wasm. Private provider I/O uses at most64KiB chunks; the reference reply journal
contains only a small accepted ID/count snapshot, so even PNGs larger than1MiB
do not enlarge its256-call/1MiB budgets or reopen/decode/encode on replay.
IDs are reserved monotonically but remain inaccessible until accepted reply
delivery; failed/cancelled reservations are not reused.

Saving captures an owned source snapshot once. All encoding and complete output
validation finish **before opening/creating/truncating the output**: a stale/bad
image, unsupported size or failed encoder cannot erase an existing file.
Successful save does not mutate/release the source. This is not an atomic
filesystem replace: an ordinary provider's later open/write/close failure or
cancellation may truncate a file or leave an accepted prefix. An asynchronous
open may finish its provider effect after cancellation, but its private handle
is closed and no later writes are issued. A refused close quarantines that one
private handle and refuses new PNG work until reset/recovery retries it; an
irrecoverably broken provider cannot be made to release native resources by an
invented VM API. Successful/refused session restore retain their existing
cleanup/preservation rules.

```lisp
(load "/usr/examples/bitmap-png.lisp") ; quiet definitions
(run-file "/usr/examples/bitmap-png.lisp") ; load/crop/save, finite and headless
(run-file "/usr/examples/bitmap-png-draw.lisp") ; fresh graphical session only
```

These examples create their own tiny PNG in a **fresh** `/tmp` output directory
and refuse a repeated run instead of overwriting unknown files. The graphical
example scales/draws, saves a pixel-display `image-region` snapshot, waits two
frames and releases only its own local images/layer0. Neither performs network,
sound, personal-home or configuration operations. PNG files are ordinary
filesystem data; they are not saved sessions and restoring a session does not
automatically reconstruct image handles. Browser/Tauri physical decode/render
acceptance remains separate from the actual-VM/headless and injected-codec tests.

## Sprites

Sprites use the boot-loaded display library in both actual evaluators. They
require a renderer-bound Host (page/PWA/Tauri or a graphical standalone app);
bitmap-only headless Hosts and the CLI gain no fake sprite geometry/canvas.
The following signatures are complete, with strict arity:

| Call | Result or effect |
| --- | --- |
| `(make-sprite image)` | Detached owned sprite retaining a **live same-Host bitmap**. |
| `(sprite? value)` | Canonical wrapper predicate, including stale values; not liveness. |
| `(sprite-x sprite)` / `(sprite-y sprite)` | Centre CSS coordinates. |
| `(sprite-scale sprite)` / `(sprite-rotation sprite)` | Uniform scale / clockwise degrees. |
| `(sprite-tint sprite)` | Fresh standard color or `#f` for no tint. |
| `(sprite-visible? sprite)` | Drawing visibility boolean. |
| `(sprite-image sprite)` | Alias wrapper for the exact source image ID; not another ownership reference. |
| `(set-sprite-x! sprite x)` / `(set-sprite-y! sprite y)` | Set one centre coordinate; no value. |
| `(set-sprite-position! sprite x y)` | Set both coordinates atomically; no value. |
| `(set-sprite-scale! sprite scale)` | Set positive uniform scale; no value. |
| `(set-sprite-rotation! sprite degrees)` | Set clockwise angle; no value. |
| `(set-sprite-tint! sprite color-or-false)` | Set standard RGBA tint or `#f`; no value. |
| `(set-sprite-visible! sprite boolean)` | Set strict boolean visibility; no value. |
| `(set-sprite-image! sprite image)` | Retain validated live new bitmap before dropping old dependency; no value. |
| `(sprite-bounds sprite)` | Fresh `(left top right bottom)` native conservative box. |
| `(sprite-overlap? sprite other)` | Native box intersection, including touching edges. |
| `(display-add-sprite! handle sprite)` | Append to a current sprite-mode layer; no value. |
| `(display-remove-sprite! handle sprite)` | Detach live sprite; `#t` if present, `#f` if already detached. |
| `(display-sort-by-y? handle)` | Selected sort flag, initially `#f`. |
| `(set-display-sort-by-y! handle boolean)` | Select stable y sorting; no value. |
| `(display-clear-sprites! handle)` | Detach all sprites, collect released attachments, clear conversion surfaces; no value. |
| `(release-sprite! sprite)` | Invalidate all aliases once; no value. |

Select `(set-display-mode! 0 'sprite)` only on an unused program layer. Layer3
stays protected. A changed mode invalidates borrowed layer handles, not owned
sprites or their existing native reserve attachments; mode-back reuses that
bounded reserve. Duplicate add is idempotent, without changing draw order.
Cross-display add/remove refuses before effects, even when the other layer is a
mode reserve. Remove/re-add appends at the end. Detached owned sprites still have
fields/bounds and retain their source; removing is not releasing.

Defaults: centre `(0,0)`, scale1, rotation0, tint `#f`, visible `#t`.
Coordinates/rotation are finite real numbers in `[-1048576,1048576]`; scale is
finite and `0 < scale <= 1024`. Fractions convert to binary64, with no rounding
to cells or DPR pixels; extreme underflow to zero scale refuses at Host preflight.
Zero/negative/nonfinite scale, malformed IDs/types and non-booleans refuse.
Angles are not normalized. Native canvas drawing translates to the centre,
rotates clockwise in degrees, uniformly scales, then draws the image centred.
Smoothing is disabled. Tint multiplies **every** straight RGBA channel, including
alpha: `Math.round(sourceChannel * tintChannel / 255)`. Alpha0 is a real tint,
not `#f`. Canvas premultiply/color-space/compositing may differ by engine; this
is not a bit-exact GPU claim.

Bounds match `Sprite.bounds` exactly: radius is
`hypot(imageWidth * scale, imageHeight * scale) / 2`, giving
`(x-radius y-radius x+radius y+radius)`. This rotation-independent conservative
square contains every rotated image; it is **not a tight rotated AABB or
pixel-perfect collision**. Overlap uses inclusive AABB intersection. Visibility,
transparent pixels, tint, clipping and attachment do not affect bounds/overlap.
Rendering skips invisible sprites and culls only boxes wholly outside the
drawable CSS page. Ascending y sorting draws further-down sprites last; ties
keep insertion order, and sorting never mutates the owned list.

Each Host permits256 sprite entries, including released sprites still attached.
Sprites share immutable bitmap planes rather than duplicating them. Released
image authority is stale immediately (including `sprite-image` aliases), but
existing sprites retain the plane until their dependency is replaced/disposed.
That retained plane still counts against the **same session count and 32 MiB** bitmap
quota. Getter wrappers are aliases, not guaranteed `eq?` to the original.
Replacement validates/retains the new source before dropping the old one.
`release-sprite!` disposes a detached sprite immediately; an attached released
sprite remains renderable, but every alias is stale. Use
`display-clear-sprites!` to remove released attachments, or clear/remove live
sprites **before** release. There are no GC finalizers or implicit unbounded
planes. Dropped aliases alone retain ownership until explicit release/teardown.

Native conversion caches are bounded per layer to32 surfaces/4194304 pixels
(16MiB RGBA backing); seven program slots bound Host reserves to224 surfaces/
112MiB backing. Immutable frame and tint changes retain conversions instead of
flushing the whole layer, including changes to off-screen sprites. A per-surface
LRU evicts only enough old conversions to stay within the same limits; hot base
images survive cold image/tint churn. Eviction/removal/clear zeroes discarded
canvas dimensions and drops references. Conversion happens only at rendering, not in
per-property page calls. CPU bitmap objects are copied into actual native
`ImageData` before `putImageData`; no plain-object native upload is assumed.

Setters defer owned packets in the existing3000-byte graphics31 envelope.
One `set-sprite-position!` is24 command bytes plus4 length bytes: **100 real
calls produce one2800-byte post**, not100 blocking calls. Whole envelopes
preflight every ID, kind, source, scalar and suffix before any prefix effect.
Queries/add/remove/release/clear, frame/input/output/mode/restore barriers drain
earlier mutations and report the first refusal once. No input owner is acquired.
Reference execution keeps its256-call/1MiB replay budget;100 moves fit, but
large batches of synchronous allocation/add/release may require separate
top-level datums. Continuous animation uses the compiled worker.

Ordinary handled errors/refused restore preserve committed resources. Dynamic
unwind cleanup runs on abort/reference interruption; compiled continue retains
suspended resources. Halt/reboot/accepted restore/native VM loss clean the graph.
All reachable sprite wrappers, live or stale, through `_`, closures or containers
refuse the compiled session writer; canonical incoming graphs are refused before
file effects. No sprite/image backing or IDs become session authority.

```lisp
(load "/usr/examples/sprite-bounds.lisp") ; quiet, no allocation
(run-file "/usr/examples/sprite-bounds.lisp") ; finite, renderer-bound
(run-file "/usr/examples/sprite-animation.lisp") ; fresh compiled layer0,30 frames
```

These quiet `main-module?`-guarded examples use local resources, explicit cleanup,
no input/audio/network/personal writes. The animation refuses a busy layer0.
Actual evaluator/worker and native CPU/canvas recorder checks are not physical
browser/Tauri acceptance; no new hardware, tiles or off-screen APIs are claimed.

## Tile sets and maps

Tile sets are immutable **owned CPU resources** made from a live bitmap and
an exact tile width/height. A tile-mode layer retains one set. Bitmap and set
aliases may be released independently without erasing an existing attachment.
The boot-loaded procedures are:

| Call | Result or effect |
| --- | --- |
| `(make-tile-set image width height)` | Owned set retaining the image; exact positive source-pixel dimensions. |
| `(tile-set? value)` | Canonical wrapper predicate, including stale values; not liveness. |
| `(tile-set-image tiles)` | Image authority alias, possibly stale; no new ownership. |
| `(tile-size tiles)` | Fresh `(width height)` in source pixels. |
| `(tile-set-dimensions tiles)` | Fresh `(columns rows)` of whole source tiles, each at least one. |
| `(release-tile-set! tiles)` | Ordered release, invalidating every alias; no value. |
| `(display-tile-set d)` | Attached set alias, possibly released, or `#f`. |
| `(set-display-tile-set! d tiles-or-false)` | Attach a live set or detach with `#f`; preserve cells and cell size. |
| `(cell-size d)` | Fresh `(width height)` in drawable CSS pixels, initially `(16 16)`. |
| `(set-cell-size! d width height)` | Exact positive CSS cell dimensions; synchronous. |
| `(tile-dimensions d)` | Visible `(columns rows)`, not stored map extents. |
| `(tile-origin d)` | Global drawing translation `(x y)` in drawable CSS pixels, initially `(0 0)`; ordered query. |
| `(set-tile-origin! d x y)` | Translate all drawing by finite real CSS pixels in `[-1048576,1048576]`, including fractions and negative origins. Deferred; stored cells and cell geometry are unchanged. |
| `(tile d column row)` | Stored nonnegative index or `#f` for an empty cell, including off-page queries. |
| `(set-tile! d column row index-or-false)` | Set a visible cell to a nonnegative signed32 index or unset with `#f`. |
| `(set-tile-map! d rows)` | Replace the complete map from rectangular proper list/vector rows. |
| `(set-tile-cells! d updates)` | Atomically patch up to 240 `(column row index-or-#f)` triples inside the last full map's rectangle, including off-screen cells. |
| `(clear! d)` | Empty the map; no color argument. |
| `(scroll-x! d amount)` / `(scroll-y! d amount)` | Move cells right/down for positive shifts, left/up for negative shifts. |
| `(odd-row-offset d)` / `(odd-column-offset d)` | Horizontal/vertical shift as a fraction of cell size. |
| `(set-odd-row-offset! d fraction)` / `(set-odd-column-offset! d fraction)` | Set finite binary64 shifts in `[-1024,1024]`, initially zero. |
| `(tile-overlap? d)` / `(set-tile-overlap! d boolean)` | Query/select strict overlap flag, initially `#f`. |

All mutations above return **no value**. Display operations require a current
tile-mode borrowed handle; layer3 stays protected. CPU set construction/queries
and composition need no renderer. The headless CLI does **not** acquire tile
layers, fake page dimensions or graphics capabilities.

### Geometry and storage

`tile-origin` is drawing translation only: clearing/replacing the map and scrolling
stored cells do not reset it. Negative and fractional origins apply before native
placement/culling and portable capture. Queries flush earlier drawing, and a
batch of100 origin updates uses one2800-byte worker post. It does not change the
visible-grid contract of `tile-dimensions` or `set-tile!`.

The native tile renderer caches numeric coordinates and selects spatially
visible records for ordinary layouts. Value-only patches reuse that index;
insert/delete/full replacement rebuild it as needed. Insertion order remains
unchanged for nonoverlapping tiles, while overlapping tiles retain row-major
covering order. Odd-row/column-offset layouts use the general culling path.

`set-tile-cells!` updates cells within the **declared rectangle of the last
`set-tile-map!`**, not the viewport grid. It accepts proper lists/vectors of
triples, exact coordinates 0..4095, and the same indices as `set-tile!`.
At most 240 updates fit in one synchronous packet. Duplicate/out-of-extent
coordinates, malformed entries, invalid handles and poisoned suffixes fail
before any cell changes. `#f` deletes a cell without shrinking the rectangle;
`clear!` removes the rectangle. Legacy scroll/set-cell operations do not expand
that declared rectangle. This allows small water-animation patches without
resubmitting a whole world; larger updates must be chunked by the caller or use
a full-map transaction. Atomicity is per patch, not across multiple patches.

Cell coordinates and scroll amounts are exact signed32 integers, column then
row, top-left origin. A single `set-tile!` must be inside the current visible
grid: negative and off-grid writes refuse. Queries accept any signed coordinate.
Whole maps start at `(0,0)` and may extend beyond the visible page. Tile indices
are **zero-based** in source row-major order; indices beyond the set remain stored
but are not rendered. `#f`, not `-1`, means empty on the public surface.
Source tile dimensions and CSS cell dimensions are independent. Both use positive
exact dimensions, at most4096/axis and4194304 area. Attachment does not silently
change the cell size. Set dimensions are
`max(1,floor(imageWidth/tileWidth))` and similarly for height; trailing partial
tiles are omitted, except a larger-than-source tile still has index0. Visible
dimensions are `max(1,floor(pageWidth/cellWidth))` and similarly for height.
No text-grid or DPR conversion occurs.

Native `TileDisplay` stretches each tile to its cell when overlap is false.
With overlap true, it draws at the tile's natural size in ascending row/column
order so lower/right cells cover earlier cells. Non-overlapping cells retain map
insertion order. Odd rows shift right by `fraction*cellWidth`; odd columns shift
down by `fraction*cellHeight`. Offsets may be negative. Smoothing is disabled;
alpha/transparent samples use canvas compositing, not a bit-exact GPU promise.
Cells whose drawn rectangles miss the page are culled. Resize changes visible
grid dimensions without erasing stored cells. Scrolling moves stored coordinates,
including beyond the right/bottom edge, but **discards cells crossing the negative
left/top edge**. It never wraps or fills an exposed gap. Signed32 positive
coordinate overflow refuses before any scroll effect.

### Maps, delivery and lifetime

Each reserve holds at most16384 stored cells. A whole map admits at most4096
columns/rows and16384 matrix cells **including empty cells**. Empty outer rows or
zero-width rectangular rows clear the map. Mixed lists/vectors are accepted;
ragged rows, improper rows, wrong types and invalid invisible tails refuse.
The caller's entire matrix is copied/validated before private staging starts.
One per-Host transaction stages at most700 indices per bounded packet and then
atomically replaces the map. No prefix map is visible, including on a failed
chunk/commit. Unwinding cancels staging. This is not rollback of unrelated earlier
delivered drawing envelopes. A16384-cell map uses one begin,24 chunks and one
commit, not16384 blocking cell calls.

`set-tile!`, offsets, overlap, clear and scroll defer owned copies through the
existing3000-byte graphics envelope;100 actual tile writes use **one2400-byte
worker post**. Whole-envelope preflight includes growth and sequential scroll
bounds, so a poisoned suffix draws no prefix. Queries, attachment/cell-size,
release, map commits, frame/input/output/mode and restore barriers drain earlier
work and consume the first deferred error once. The unchanged reference journal
is256 calls/1MiB; whole maps reserve their call/byte budget before staging.

A Host permits64 sets, including released attached sets. Image planes share the
session image-count and 32MiB quota, including released retained planes; no plane is
duplicated for a set. Replacement retains the new dependency before dropping
the old. Released set aliases cannot query/re-attach/release, but existing layer
reserves stay renderable until `set-display-tile-set! d #f`, replacement or reset.
`clear!` empties cells, **not** the set attachment. Mode-away/back preserves the
reserve and invalidates borrowed handles. Native conversion owns at most one
canvas/4194304 pixels per tile reserve; replacement/reset zeros old backing.
No GC finalizer grants authority or frees quota.

Handled errors and refused session restore preserve committed sets/maps.
Continue retains suspended scopes; abort/reference interruption runs user cleanup.
Halt/reboot/accepted restore drops dependencies before resetting bitmap backing.
All set/display wrappers, live or stale, through `_`, globals, containers and
closures refuse session save; the incoming reader rejects canonical set wrappers
before file effects. Pure matrix data and paths are image-compatible but do not
reconstruct graphics automatically.

### Narrow CPU composition helper

`(compose-image width height parts)` returns a fresh independently owned bitmap.
It uses a narrow bounded **CPU off-screen PixelDisplay**, not a public
`make-display`/`install-display!` handle. Those owned APIs are described below;
the narrow helper remains available without a renderer binding.
Each of at most64 parts is an exact list/vector:

```lisp
(image x y width height sx sy source-width source-height)
```

Units, source-over/nearest-neighbor sampling, clipping and source skip behavior
are the same as the full `draw-image` rectangle form. Destination origins are
signed32; source origins nonnegative signed32; positive rectangle sizes use
the bitmap limits above. Every part/source validates before allocation or any
drawing. Source images are unchanged; the final plane owns fresh bytes and has
the ordinary bitmap quota/release/PNG rules. No canvas, input, network or personal
file access is required. The CPU buffer becomes the final image plane directly,
without a second full snapshot allocation or unbounded staging.

Use a fresh session with **unused layer0, including hidden reserves**:

```lisp
(load "/usr/examples/tile-map.lisp") ; quiet, no allocation
(run-file "/usr/examples/tile-map.lisp") ; bulk map, offsets, scroll, two frames
(run-file "/usr/examples/tile-composition.lisp") ; compose, PNG, one frame
```

Both examples track partial allocations immediately and unwind in dependency
order, changing only layer0. Composition writes only `/tmp/f6-composed.png`,
refuses an existing output, and leaves the PNG for inspection; repeat only after
explicitly removing that test file or using a fresh session. F4 `load-image` also
allows a program to compose parts loaded from readable local/packaged PNG files.
Headless actual-VM/worker/CPU/native-recorder evidence is **not physical
browser/Tauri renderer or hardware certification**.

## Owned off-screen displays

The boot-loaded library supplies these **owned** handles, distinct from borrowed
`display-layer` attachment handles. Standard `display` still prints.

| Call | Result or effect |
| --- | --- |
| `(make-display mode)` | New owned display in **no slot**, for `off`, `solid-color`, `text`, `pixel`, `tile` or `sprite`. |
| `(owned-display? value)` | Canonical wrapper predicate including stale aliases; not liveness. |
| `(display-slot-unused? n)` | Read-only check for an off non-console slot with no hidden non-off or owned reserve. |
| `(display-pixel-size d)` | Owned surface's explicit logical-pixel `(width height)`, initially **`(0 0)`**. |
| `(resize-display! d width height)` | Independent positive exact size, at most4096/axis and4194304 pixels. |
| `(install-display! d n)` | Adopt a live same-Host display into slot0–7 **except3**, replacing that mode's reserve and following actual page layout. |
| `(uninstall-display! d)` | Remove active/hidden reserve references; active slot becomes off. Keep ownership, last size and content. |
| `(release-display! d)` | Ordered one-time ownership release; invalidate every alias. |

All mutators return no value. Same handle-first text, pixel, tile and sprite
drawing methods apply, including their mode-specific queries and clipping.
`display?` recognizes both wrapper types. No stream, terminal, font-setting,
prompt, line/raw/general reader or console-screen/header privilege is added.
Program text has no attached keyboard listeners; the console remains layer3.

### Geometry and installation

Creation is **not page measurement**. Native text initially has an80×25 internal
cell grid; pixel storage is0×0; native tile queries retain their minimum1×1 grid.
These defaults do not confer a capture surface: explicitly resize or install
before capture. Unlaid-out owned pixel drawing/clear/scroll refuses before
effects (pen and zero-size/readback queries remain available); it never guesses
a1×1 drawing surface. The native default text grid remains data-only.
`display-pixel-size` is the deliberate surface size, whereas
`display-dimensions` remains text **cells**, `pixel-dimensions` remains the actual
pixel buffer and `display-size` remains **page CSS geometry**. No DOM polling,
DPR multiplication or fake text-derived page is used.

Independent displays retain their explicit size through page resizes. Installed
and hidden-reserved owned displays follow actual page layout. Zero page geometry
is recorded as0×0 and refuses source capture; native pixel/text backing retains
its existing minimum-size behavior. Installation without a laid-out page does
not invent page geometry. Uninstall before resizing independently or moving to
another slot; installing an already installed **or reserved** object refuses.
There is never one object in two slots. Mode-away preserves owned authority and
the reserve; it invalidates borrowed attachment handles. Reinstallation replaces
the old mode reserve, not every other mode's content.
Replacing a borrowed reserve drops its orphaned sprite/tile dependencies,
unfinished map staging and native caches. Displaced **live owned** displays keep
their independent models and last size; they remain usable off-screen. A foreign
Host's owned destination/reserve refuses before installation effects.

Pixel resizing retains the overlapping top-left plane and loses cropped pixels.
Text keeps bounded hidden cells (at most65536); clear/scroll still affect visible
cells only. Tile maps and sprite model data survive layout. Installation/layout
quota refusal preserves the old slot, generation and reserve. Ownership handles
remain valid across install/uninstall/mode changes; `display-layer` still borrows
only the current generation. Explicit release of a borrowed wrapper refuses.

Released installed/reserved displays remain quota-counted and renderable until
replacement or reset. Live detached displays remain owned until release.
An independent release drops sprite/tile dependencies and CPU/native backing;
existing immutable consumer snapshots are separate. Successful restore, halt,
reboot and VM binding loss clear the graph; refused restore and handled errors
retain committed resources. Debugger continue retains suspended local resources;
abort/reference interruption executes `dynamic-wind` cleanup.
Release also cancels that display's unfinished private map transaction, including
when its committed installed backing remains retained. Cleanup should uninstall
before releasing to avoid retaining quota through hidden reserves.

### Portable source snapshots

An owned display is accepted by **`draw-image`**, **`make-sprite`**,
**`set-sprite-image!`**, **`make-tile-set`**, **`image-region`**, **`image-pixel`**,
**`image-width`/`image-height`** and **`save-image`**. It is not a bitmap wrapper:
`image?` remains bitmap-only. Dimensions query the deliberate surface; other
source routes capture only this display, never other layers or console contents.

Consumers use **immutable snapshots**, not retained-live mutable display
dependencies. Later source drawing/resizing/release cannot change a sprite,
tile set or delivered draw. Self-drawing samples an isolated snapshot, so no
raster feedback or mutable source cycle is retained. For repeated reuse, call
`image-region` once and pass that bitmap to consumers. Existing bitmap inputs
keep F4/F5/F6 shared retained-plane behavior without new copies.

Implicit display-source consumers synchronously capture a temporary owned
bitmap and release it on unwind after the consumer accepts its own dependency.
That release drains pending draws/setters. It costs one bitmap quota entry while
live; sprites/sets keep the released retained plane under the session image-count and
32 MiB quota. Their source-image getters return **stale bitmap aliases** for this
implicit snapshot, not authority over the mutable display. Explicit snapshots
let the caller keep a live queryable bitmap. Failed consumer/source/PNG operations
release temporary ownership; existing dependencies remain unchanged.
Image-region returns an independently owned crop with transparent padding.
Constructors track newly accepted sprites/sets before the temporary source's
yielding release barrier, and dispose them if cleanup prevents ownership transfer.
Missing CPU font/image/raster capability is reported by a bounded preflight
status query before bitmap allocation.
PNG paths/limits/provider-failure semantics are unchanged. No source or encode
refusal opens/truncates a PNG output.

Captures are **portable CPU** operations, not native canvas readbacks:

- Pixel: actual straight RGBA bytes, including hidden RGB; no layer alpha.
- Off: transparent zero. Solid: selected RGBA color over transparent.
- Text: actual CP4378×12 atlas alpha, stored foreground/background and visible
  grid. Spaces draw backgrounds but no ink. Glyph alpha times foreground alpha
  rounds to a byte, then F3 source-over blends. Stored inverse/tab/fallback
  decisions are already cell data. Caret/blink/input/presentation suppression and
  whole-layer alpha are excluded.
- Tile: stored map, native order (row-major for overlap), odd offsets, source
  tile rectangles and cell-size/overlap rules. Out-of-source indices do not draw.
  Fractional destination rectangles sample at pixel centers, nearest-neighbor.
- Sprite: visibility, stable ascending-y order when selected, native conservative
  radius-square culling, center/scale/clockwise rotation and channel-multiplying
  tint. Destination `(x+0.5,y+0.5)` is inverse-transformed; flooring the source
  coordinate selects a sample, and samples outside the source are skipped.
  Exact quarter turns snap sine/cosine within1e-12 of0/±1; fractional boundary
  pixels follow this half-open sample rule, not antialiased coverage.

Portable blending uses `PixelDisplay`'s integer source-over rounding. Native
on-screen renderers are unchanged; Canvas edge antialiasing, low-alpha rounding
and color-space behavior can differ. No bit-exact GPU/Canvas or physical native
certification is claimed.

Text capture requires an authorized exact CPU CP437 atlas. Normal font loading
additively decodes the actual generated RGBA8 PNG through the existing bounded
portable PNG codec; custom native-only fonts may still boot but capture refuses.
Headless tests can inject real atlas bytes. No guessed glyphs, external font
downloads, native framebuffer collection or arbitrary canvas-only source promise.
Tile/sprite sources must have the authorized exact CPU planes already retained by
their standard image APIs; arbitrary JavaScript canvas-only images refuse.

### Bounds, delivery and hosts

Each Host has at most16 owned entries including released reserves, a conservative
32MiB CPU model/plane budget and128MiB CPU-plus-native backing reservations.
Pixel backing reserves three RGBA planes; text reserves64 bytes per hidden cell
plus16MiB native tint backing; tile reserves16384×64 model bytes plus16MiB
conversion; sprite reserves256×256 model bytes plus16MiB conversion. These are
conservative capacity accounting, **not measured engine RSS**. Native tint caches
are bounded to32 surfaces/4194304 pixels and discarded canvases are zero-sized.
CPU font sheets are at most65536 pixels. A capture is at most4194304 output pixels,
and at most16777216 raster visits across tile/sprite rectangles; excessive overlap
refuses before output allocation. Capture-plus-crop temporarily holds at most two
16MiB planes, separate from retained bitmap quotas.
Resize provisionally holds old/new pixel backing; a refused native layout keeps
the committed CPU plane and discards, rather than resurrects, an already-zeroed
presentation cache. The next render may recreate that transient cache.

Drawing destinations retain the graphics31 ABI26 requests12/13/14 and3000-byte
owned envelopes. New synchronous lifecycle operations500–505 do not collide with
F2–F6. Owned100-point loops retain one2800-byte worker post; bitmap60 draws,
sprite100 moves, tile100 writes and program-text batching are unchanged.
Private506 reports source readiness/size/font/image-or-raster refusal without
capturing a plane;507 reads unused-slot state, including hidden reserves.
Queries/install/resize/capture/release/output/input/frame/completion are ordered
error barriers; poisoned drawing envelopes have no valid prefix effects.
Reference accepted IDs/effects are journaled once across pending I/O/frame replay
within the unchanged256-call/1MiB limits. Flush before non-yielding computation.

Creation requires a real renderer manager binding, but explicitly sized CPU
captures do **not** require a page, canvas or input device. The normal CLI does
not gain a manager/page/input capability; bitmap/compose-image CLI APIs remain.
Standalone graphical apps can allocate/draw/install/capture using readonly `/app`
inputs and memory `/tmp`, without a REPL, home, network or audio change.

Finite quiet guarded examples:

```lisp
(run-file "/usr/examples/offscreen-reuse.lisp") ; fresh unused layer0 + reserves
(run-file "/usr/examples/offscreen-capture.lisp") ; actual CPU font required
```

The first renders once and reuses via draw/sprite/tile-set, shows installation
and independent resize, then releases only its own resources.
It checks `display-slot-unused?`, refusing hidden reserves rather than destroying
the caller's off-mode content.
The second captures real text/tile/sprite data without installation; missing font unwinds partial
allocations. Neither writes files, starts audio/network or touches personal home.

## The six-scene Lisp display tour

For a scene that stays up with controls, use the **compiled** interactive tour:

```lisp
(run-file "/usr/examples/display-demo-ui.lisp")
```

Its console-UI panel runs until Quit/Escape, rather than counting60 frames.
Buttons, Tab/Enter/Space, mouse release or T/X/S/L/C/A select
Text/Pixels/Sprites/Tiles/Color/All; P toggles Pause/Play and Q exits.
Recovery pauses. Resize relays out the panel and refreshes the selected scene
when the window is large enough; very small windows still accept Quit/Escape.
The panel owns foreground text0 over scene sprites1/pixels2/text4/tiles5/solid6.
Console3/backdrop7 are untouched; these program slots/reserves must be unused.
There is one input/driver loop and no restoring console-screen lease hiding
the graphics. Cleanup releases all owned resources and restores input.
This ongoing UI targets the compiled evaluator; the finite/staged reference
tour remains available below.

The shared `(ui-draw-to-display! target rectangle paint)` painter renders
console-UI controls into a program-text display with at most65536 staged cells.
It acquires no input or screen scope; direct `console-*` calls are not redirected.
Normal `ui-run!` still uses its restoring console screen.

[display-demo.lisp](../examples/display-demo.lisp) is an optional quiet example,
not a standard library or boot command. On a fresh graphical session:

```lisp
(load "/usr/examples/display-demo.lisp")
(demo-display 'text 1)
(demo-display 'pixel 1)
(demo-display 'sprite 1)
(demo-display 'tile 2)
(demo-display 'solid-color 2)
(demo-display 'all 2) ; compiled only in one datum
```

`run-file` starts text for one frame. Mode names are exact symbols; frame counts
are exact integers1..60, default1. Single scenes own only slot0. Combined mode owns
sprite0/pixel1/text2/tile4/solid6, leaving console3 and managed backdrop7 untouched.
Every chosen slot/reserve must pass `display-slot-unused?` before modification.
Existing opaque console cells may cover the floor; no console clear/style/input
override is used to hide that. `with-console-screen` would suppress the graphics.

The reference evaluator retains its256-call/1MiB journal. Its combined tour uses
**separate top-level datums**, not a surrounding `begin`:

```lisp
(demo-display-begin!)
(demo-display-assets!)
(demo-display-layer! 'solid-color)
(demo-display-layer! 'tile)
(demo-display-layer! 'text)
(demo-display-layer! 'pixel)
(demo-display-layer! 'sprite)
(demo-display-step!)
(demo-display-step!)
(demo-display-finish!)
```

The same stages work compiled. F3/F7 paint the eight-tile sheet and ball/ship/star
once, then reuse immutable snapshots. Night grid/sun/ridge/alpha, text styles,
shoreline/scroll pattern, scaled/rotated/tinted sprites and the five-layer composite
remain distinguishable; sprite count, scanlines, glyph strips and maps are bounded.
Text is positioned/clipped, not JS's stream/wrap/cursor interface.

After the staged pixel layer, `(demo-display-png!)` explicitly writes/loads its
tiny PNG fixture through restricted VFS. It refuses existing `/tmp/f8-display.png`;
ordinary loads/runs never access PNG files automatically. No remote forms, audio,
home writes or new reader loop are used.

Initial CSS pages must be at least64×48, within4096 per axis and4194304 total pixels.
There is no1024×768 demo-only ceiling. Smaller/zero/excessive initial pages
refuse before allocating. Reference pacing includes large desktop pages and one frame per individual
scene. Installed displays follow resize; pixel crops are lost, text clips, staged
steps clamp sprite centers to the current page. DPR is not a coordinate multiplier.
CPU source captures require real atlas/image backing; Canvas edges/colors may differ.

Single calls release local ownership on exit/unwind. Stages retain a private
transient cleanup stack until finish; finish clears its root and
uninstalls/detaches/releases in dependency order. Errors/reference interruption
clean active stages. Compiled Host+C uses the existing
[debugger](06-errors-and-the-break-loop.md): continue retains, abort unwinds.
Between stages call finish explicitly, especially before
[saving a session](05-images.md#what-cannot-be-saved).

The [From Lisp](../display.md#from-lisp) section records scene mapping and
validation. `tools/browser/f8-display.html` is a reusable isolated compiled
worker/native-canvas fixture. The user-approved connected Chromium protocol passed
PNG/font rendering, motion, real viewport resize, semantic VM interruption,
continue/abort and resource cleanup. That run did not inject a Ctrl+C keyboard
chord. Exact Edge and physical native GPU/input/cross-platform acceptance remain
unverified; the accepted Chromium software gate is complete.

## Startup and prompts

The standard boot/reboot enters available `/home` **even without an init file**,
then loads `/home/init.lisp` after system initialization. The file contains
ordinary forms, not a required `(init)` procedure; it may override the current
directory. Missing files are quiet. A warm home mount schedules its init once
input/program execution is safely idle, but does **not** automatically `cd`.
See [session initialization](03-files-and-directories.md#session-initialization).

| Call | Result or effect |
| --- | --- |
| `(prompt-segment content foreground [background])` | Immutable segment record; copied literal string (at most 512 characters) or supported dynamic symbol, color foreground and optional color background. |
| `(set-prompt! segments [marker])` | Install copied data-only template; proper list of at most 16 segments, at most 512 total literal characters; marker defaults to `"$ "`. |
| `(reset-prompt!)` | Return to the built-in colored directory prompt. |
| `(prompt-settings)` | Fresh copied `(segments marker)` inspection list, or `#f` for default/invalid settings. |

Unsupported content/colors, too many segments/literals and malformed markers
raise conditions. Markers require **1–8 printable ASCII characters**.
Dynamic symbols are `'home-source`, `'current-directory` and
`'home-relative-directory` (`/home` → `~`, `/home/work` → `~/work`, not `/home2`).
They resolve each prompt from cached metadata/cwd, never callbacks, file reads
or waits. A desktop source can be a genuine native path; a browser normally
knows only the chosen folder name. Memory/origin storage has an honest backend
label; no username, hostname or physical path is invented.

Omitted segment background inherits selected background. The marker inherits
both selected colors; console colors/inverse restore before editing, while the
caret stays after the prompt. Default accent chooses contrast against the
effective cell background blended over the focused solid backdrop. Explicit
foregrounds remain your choices. Non-printable/non-ASCII label characters become
`?`, without changing actual paths. Rendering is bounded to 80 cells and row
space, abbreviates long tails and reserves marker/typing room; narrow screens
fall back to a short plain marker. Unsupported terminals print only the marker.
Break prompts prefix its numeric level.

Settings live under `'prompt` in `*env*` and survive images with canonical
record identity. Constructors, installation and inspection copy strings/lists;
changing copies does not change installed data. Private source metadata is
transient and follows the current mount after restore. Malformed direct table
edits fall back to the built-in prompt.

This short `/home/init.lisp` setup deliberately uses literal **lisp-wdos**,
not a claimed physical source path:

```lisp
(require 'display)
(hash-table-set! *env* 'tab-width 4)
(set-display-mode! 7 'solid-color)
(set-display-color! (display-layer 7) (color 24 36 56))
(set-console-colors! color:white color:transparent)
(set-console-inverse! #f)
(set-prompt!
  (list
    (prompt-segment "lisp-wdos" color:light-green)
    (prompt-segment ":" color:white)
    (prompt-segment 'home-relative-directory color:light-blue))
  "$ ")
(console-flush)
```

In `/home`, this renders green `lisp-wdos`, white `:`, blue `~`, white `$ `
and white editing text on the dark backdrop. Substitute `'home-source` for
`"lisp-wdos"` to show actual mounted-source metadata. No opaque handle is
retained globally. Existing opaque cells are not cleared automatically.
The tab override is session initialization; use `"tab-width":4` in
`/home/.wdos.json` for the pre-boot persistent setting.

For a non-persistent, synchronous settings round-trip that restores your original
prompt, tab width, colors and solid backdrop, run
[prompt-settings.lisp](../examples/prompt-settings.lisp). It never writes your init
or JSON files. The example keeps arbitrary environment changes outside suspended
reference-evaluator replay; `with-console-state` alone does not restore `*env*`.

## What remains future work

F1–F7 console/layers/pixels/bitmaps/sprites/tile maps/off-screen displays are
available. Wider F8 physical acceptance is separate.
Pointer/wheel and opt-in Unicode text are documented above.
G4 is an input foundation, not a Unicode font or full editor.

Finite sound and synthesis are documented in [chapter14](14-finite-audio.md);
broader native profiles and live/audio-streaming work remain separate.
