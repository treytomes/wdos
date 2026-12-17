# Console UI — first application slice

An optional **cell-based console application runtime**, not just drawing helpers:
`(require 'console-ui)` loads `lib/console-ui.lisp` and `lib/console-ui/` quietly.
It does not depend on a lisp-wdos checkout, launch an application or acquire
input/screen ownership on import. Bfxr is the first consumer; other games keep
their existing loops.

The existing `ui-*` procedure names are retained as the console-specific API.
The library/module name is explicitly `console-ui`, leaving pixel/tile UI as a
separate future API rather than implying these cell operations render pixels.

Use a current wdos build:

```scheme
(require 'console-ui)
(run-file "/usr/examples/console-ui.lisp")
(run-file "/usr/util/bfxr")
```

The counter demo shows raised buttons, independent hover/focus/press styling,
Increment/Quit, Alert/Confirm/Prompt/Choices/Checks, a disabled button and restoring screen
ownership. Dialog results appear below the counter without resetting it.
Bfxr adds sliders, scrolling, wheel input, captured drags, timers/audio and
in-loop Save/Load. Native console apps run in the compiled console, not the
headless script runner. UI tests run in that runner without native devices.

## Design reference: MS-DOS EDIT

Use the original **MS-DOS EDIT** UI as a visual and interaction reference as this
library evolves: keyboard-first menu bars and mnemonic access, consistent framed
dialogs, obvious focus/selection, concise status/help bars, and mouse interaction
that complements rather than replaces the keyboard.

This is a design influence, not an EDIT compatibility promise or a fixed color
scheme. Applications retain their own themes. Menu bars and standard dialogs
are implemented; richer text selection and editor controls remain future work.
Keep those features inside the application's one event loop and damage-aware
renderer; do not bring back nested readers or repaint-on-mouse-motion behavior.

## Application and event loop

```scheme
(ui-application model layout event update render cleanup)
```

All five callbacks are procedures:

| Callback | Signature | Responsibility |
| --- | --- | --- |
| Layout | `(app size)` → root-view list | Lay out against `(columns rows)`; rebuild on resize |
| Event | `(app event target-id)` | Change model, request focus/dialogs/exit; no competing reader |
| Update | `(app now elapsed)` | Timers/animation; elapsed is clamped to 0–250 ms |
| Render | `(app damage)` | Paint full screen for `#t`, or dirty rectangles; may use its own incremental painter |
| Cleanup | `(app)` | Release locally owned resources, on return or Lisp unwind |

`ui-run!` acquires **one restoring console screen** and one
`with-input-events '(key pointer wheel resize)` subscription. It lays out and
paints once, then flushes drawing **before** `wait-frame`, reads at most 64 events,
dispatches in order, updates, and paints only when invalidated. No nested UI loops.
Cleanup runs before input/screen restoration. Acquisition failure before the
driver starts does not call an application that never initialized.
`ui-started?` distinguishes entered applications from refused scope acquisition,
so a caller's explicit exit cleanup need not erase an untouched screen.

`ui-model` / `ui-set-model!` access persistent application data.
`ui-invalidate! app rectangle` requests repaint; `#t` requests full repaint.
Setting the model alone does not mark damage: clients control their drawing cost.
`ui-quit!` stops the loop; `ui-run!` returns the final model.
Rendering clears the current damage first, so invalidation during rendering is
retained for the next frame.

Applications, callbacks, focus/capture, dialogs, screen receipts and live resources
are **transient**, not image authority. Keep saved data separate. Close the UI
before image operations. Native traps can bypass Lisp cleanup. Scoped practical
Ubuntu/Tauri/Brave acceptance is not universal hardware/IME certification;
the migration does not require repeating the completed G5 practical profile.

### Painting UI above program graphics

`(ui-draw-to-display! target rectangle paint)` captures shared UI painters into
bounded final-cell runs on a **program-text** display. Its rectangle uses text
cells, not CSS pixels; staging is at most65536 cells. Target/type/size validation
precedes the callback and a callback error delivers no staged prefix. The target
is clipped to its grid. Direct `console-*` calls inside the callback are **not**
redirected; use shared `ui-*` painters.

This is painting only: it does not acquire input or a restoring screen. A
graphics application can combine `ui-drive!`, its own `with-input-events` scope
and a foreground text display, so other graphics stay visible. Ordinary `ui-run!`
continues to acquire the restoring console screen and deliberately hide program
graphics. The compiled `/usr/examples/display-demo-ui.lisp` is a complete
scene-selection/pause/quit example with one loop and explicit resource cleanup.
Its native Chromium key/painting evidence is recorded in
`tools/browser/f8-ui-evidence.json`; physical hardware and Tauri/WebKit rendering
are not certified by that run.

## View tree, focus and capture

```scheme
(ui-view id kind rectangle enabled? children)
(ui-rectangle x y width height)
```

Kinds: `panel`, `label`, `button`, `checkbox`, `slider`, `scrollbar`, `field`,
`radio`, `checklist`. Radio/checklist views represent a whole group viewport
(one Tab stop); the application supplies the shared group controller and painter.
Coordinates are **absolute console cells**, not CSS/backing pixels. Children
clip to ancestor rectangles; later children are on top. Disabled/fully clipped
views do not participate in focus or hits. Trees are bounded to 512 visited
views and depth 16; stable IDs are ordinary data compared with `equal?`.

`ui-set-views!` refreshes descriptors without discarding still-valid focus.
Tab/Shift+Tab traverse visible interactive views. Primary clicks focus a view.
Enter/Space activate a focused button/checkbox; other keys reach the application.
`ui-focus!` changes focus and invalidates old/new bounds. The painter supplies
the visual focus treatment; Bfxr shows the current target in its footer.

Slider/scrollbar primary-down acquires pointer capture. Moves and the outside
release keep targeting that ID. Release/cancel, missing held primary, resize,
recovery, removal or disabling clear capture. Removing a captured view delivers
a synthetic pointer cancellation to its former target. Opening a modal and
layout/recovery cancellation also notify the former capture owner.
`ui-release-capture! app notify?` supports application-driven gesture cancellation.
Applications remain
responsible for cancelling their own gesture/model state on those events.

`ui-visible-views`, `ui-hit-test` and `ui-focus-next` are pure planning helpers.
The first slice uses absolute layout, not a constraint/flex layout engine.

## Events

Normalized data has this layout:

```scheme
#(kind action key char modifiers position button buttons delta payload)
```

Kinds include `key`, `pointer`, `wheel`, `resize`, `recovery`, `activate`, `other`.
Target IDs are supplied separately to the event callback. Key actions retain
down/up/repeat; pointer positions are complete console cells or `#f`.
The native adapter converts drawable CSS input **once** using
`input-position->console-cell`. Wheel deltas remain native values; the application
decides how to interpret them (there is no cross-unit pixel equivalence claim).
Resize payloads contain cell size; recovery payloads contain their reason
(native recovery also carries the cell-size boundary in slot8). Wheel payloads
retain `pixel`, `line` or `page`; pointer/wheel modifiers are preserved.

`ui-key-event`, `ui-pointer-event`, `ui-resize-event` and `ui-recovery-event` build
data for tests. `ui-step! app events now` processes at most 64 supplied events.
Unlike the native reader, an oversized injected list drops its tail; drivers
should supply bounded batches. Entering/exiting a modal also discards the old
batch tail, preventing a queued click/Enter from acting on a newly exposed UI.
`ui-input-boundary! app` gives applications the same logical batch-tail boundary
when changing screen modes without a modal. It does not purge the native queue
or pretend to change device epochs/held state. Tetris uses it between play and
its menus and separately suppresses held movement/drop until release.

## Drawing and controls

`ui-write! clip x y text foreground background` clips both columns and rows.
`ui-cell!` writes only inside the clip. Give them an effective view/screen clip.
`ui-draw-window! rectangle title theme` fills a panel, draws a raw CP437
double-line border and a contrasting centered title bar with a separator.
`ui-draw-button!`, `ui-draw-checkbox!` and `ui-draw-slider!` are reusable painters,
not independent readers. Use `ui-theme` for foreground, panel, control, selected,
selected-text, accent and disabled colors. Dirty regions merge intersecting
rectangles; exceeding 32 disjoint regions becomes a full repaint.

## Reusable action menus

`ui-menu-item` describes a button, checkbox or marked choice, with application-owned
value/enabled state. `ui-menu` combines uniquely identified items, a title,
rectangle and up to two footer lines. `ui-menu-rectangle` centers a bounded panel
and uses compact rows on short screens.

Use `ui-menu-views` as the active root views, then `ui-menu-focus!` to retain or
choose eligible focus. `ui-menu-event!` routes arrow navigation, Enter/Space
and primary clicks to an action ID; it never executes actions or changes values.
Home/End focus the first/last eligible item, skipping disabled/clipped controls.
Applications handle Q/Escape/F1 and invoke their own mode/model changes.
`ui-draw-menu!` paints after the background, using damage to preserve static
window/header/footer during focus or value updates. `ui-menu-item-bounds` supplies
visible bounds for invalidating a changed label/checkbox/choice.

Tetris and Pong use these helpers inside their single application loop—not
nested modal loops. Pong's difficulty markers are separate from keyboard focus,
and apply only to the next new match.

## EDIT-style menu bars and help

`ui-menu-heading` combines a stable group ID, label, one-character logical Alt
mnemonic and ordinary `ui-menu-item` data. `ui-menu-bar headings theme caption`
constructs the transient component; `ui-set-menu-bar!` attaches it to an existing
application, and `ui-menu-bar-update!` refreshes dynamic labels/enabled values.
The bar owns row0; applications keep their title/HUD below it or in its caption.

F10 or Alt+mnemonic opens a pull-down. Left/Right (or Tab) switch visible headings;
Up/Down/Home/End skip disabled or clipped actions; Enter/Space or a primary click
selects. Escape/F10 and outside clicks close it. Hovering the same item is a
no-op; a changed hover paints only old/new rows, without painting the background
or rebuilding the whole frame. Disabled clicks do not execute or close the menu.
Shortcut labels are hints; applications still own shortcut/action semantics.

Closing or switching a pull-down/help window repairs only its former rectangle.
The Tetris/Pong painters and shared controls stage that rectangle's final cells,
including any underlying window, before submitting bounded same-color row runs.
They do not clear the console or expose an intermediate blank background.
Commands that change the underlying screen stage its final presentation too
(at most65536 cells); normal gameplay and hover remain incremental. This staging
is transient CPU data, not a screen snapshot, extra layer or input owner.

The component uses the **same** input and render loop, not another reader or
native menu. It consumes foreground input, emits `menu-open`, `menu-close`
(with reason) and `command` events to the application callback, and paints last.
`command` carries its ID as target/payload. Applications stop owned sounds and
freeze simulation while `ui-menu-bar-active?` is true, reset catch-up on close,
and route command IDs to their own actions. Menu changes signal a logical batch
boundary; they do not change device epochs or flush the native queue. Resize and
recovery close foreground UI before reaching the application.

`ui-menu-bar-help! app bar title lines` shows bounded read-only help with a Close
button. Enter/Escape/F10 or Close dismisses it. It does not use file/clipboard/
text readers. File dialogs have priority over an inactive bar. Both foreground
objects and bar state are transient, not image authority.

Tetris and Pong supply Game/Options/Help headings, accurate shortcut hints,
per-run sound controls, and F2 Controls help. Their game data and physics stay
unchanged while menus are open. This is EDIT-inspired presentation/interaction,
not MS-DOS EDIT compatibility or a text-editor implementation.

## Raised buttons and interaction states

Opt into release-based button behavior with
`(ui-enable-button-states! app #t)`, then paint using:

```scheme
(ui-draw-raised-button! rectangle "Increment"
  (ui-button-state app 'increment) theme)
```

Reserve **two rows**, including one cell of right/bottom shadow. The face is
the top row excluding the right shadow cell; shadows are not click targets.
The right shadow uses CP437 **220** (`0xDC`, lower-half block `▄`) in the shadow
foreground color over the panel background, so only its lower six of twelve
pixels are dark. CP437223 is the opposite upper-half block.
The bottom now uses223 as well, making its shadow six pixels high rather than a
full twelve-pixel cell. True quarter-block glyphs are not present in this atlas;
this trial uses existing half blocks without inventing or replacing glyph IDs.
The optional final painter argument overrides the default black shadow color.
Colors otherwise come from `ui-theme`; drawing stays inside the supplied bounds.
One-row clipped surfaces fall back to compact buttons.

`ui-button-state` returns `disabled`, `pressed`, `hovered`, `focus` or `normal`,
in that priority order. Normal buttons are raised; hover changes their face;
keyboard focus uses inward-facing **►Label◄** triangles (raw CP43716 and17),
**not** the pressed
fill; disabled buttons have muted text and no shadow. Holding a primary click,
Enter or Space inverts the face's hover colors. Neither the label nor its shadow
moves. Releasing restores the hover/focus treatment and generates exactly one
`activate` event.

Focus remains after a click so keyboard navigation can continue, but press does
not. Dragging out removes the pressed color; returning while still held restores
it. Releasing outside cancels. Blur/recovery, resize, removal/disable,
focus changes and modal/menu input boundaries clear outstanding presses.
Unchanged hover is a no-op; state changes damage only affected button bounds.

The opt-in leaves existing games/Bfxr and compact `ui-draw-button!` consumers'
activation semantics unchanged. Managed applications handle `activate` rather
than executing actions on raw pointer-down, preventing duplicate activation.
Standard dialogs use these same raised faces and release semantics within their
own modal routing; applications do not need to opt in for dialog buttons.
Legacy filename dialogs keep their compact buttons and original behavior.

The counter and compatibility dialog workbench use bounded final-cell staging
for button updates, including shadow erasure, so background content is not
cleared or painted outside the damaged rectangle.

### Button mnemonics

Use `ui-button-view` for a reusable labeled button with a one-character mnemonic:

```scheme
(ui-button-view 'help "Help" 'h (ui-rectangle 2 3 12 2) #t)
(ui-enable-button-states! app #t)
```

The view participates in the existing application layout/focus loop. Alt+H
activates it, or H/Shift+H when no text/group view owns focus. Down arms and
matching release activates once; repeats, disabled or clipped buttons, and
Ctrl/Meta combinations do not activate. Choose unique mnemonic letters within
an application. Plain letters in an editable field remain text.

Pass the same mnemonic to the painter to color its matching letter red:

```scheme
(ui-draw-raised-button! rectangle "Help" (ui-button-state app 'help)
  theme (color 0 0 0) 'h (color 170 0 0) (eq? (ui-focus app) 'help))
```

The last focus argument preserves triangles independently of hover/press state;
the mnemonic color is optional. The EDIT preset supplies red. Triangles and
mnemonic marks occupy the same face cells, so pressed feedback remains stationary.

## Reusable radio groups and single-line textboxes

`lib/console-ui/radio.lisp` and `lib/console-ui/textbox.lisp` are shared controls,
**not dialog-private code**. They own bounded value/editing state, not readers,
application loops, screen receipts or native text proxies.

```scheme
(define size-options
  (ui-radio-group '((small . "Small") (medium . "Medium") (large . "Large")) #f))
(define name-field (ui-textbox "untitled"))
```

Radio groups accept1–32 symbols, strings or integers as both names and values,
or explicit `(value . label)` pairs. Values must be unique and non-`#f`; labels
have1–64 printable scalars. `ui-radio-value` returns the selected value or `#f`.
`ui-textbox-value` returns a Unicode string, including empty; `ui-set-textbox!`
replaces it and resets the caret to its end, after validating its512-scalar
single-line limit.

Embed a group as `(ui-view id 'radio rectangle #t '())`, and a textbox as
`(ui-view id 'field rectangle #t '())`. In the existing application's event
callback, pass normalized events and explicit outer focus:

```scheme
(ui-radio-dispatch! size-options event radio-rectangle
  (eq? (ui-focus app) 'size))
(ui-textbox-dispatch! name-field event field-rectangle
  (eq? (ui-focus app) 'name))
```

These return whether input was handled; they never complete a dialog or call an
application callback themselves. Radio arrows/Home/End select and scroll the
viewport; Space/Enter/clicks select on release. One group is one Tab stop,
not a separate view for each radio. Pointer capture routes outside release to
the owning radio view; drag-out release does not select. Call `ui-radio-cancel!`
on modal/menu ownership changes or teardown. Resize/recovery also cancels
radio presses, without losing selection. Keep outer focus transitions explicit.

Textboxes handle scalar Left/Right/Home/End, Backspace/Delete, printable keys
and click-to-position, horizontally scrolling to keep the caret visible.
Enter/Tab/Escape remain application commands. Ctrl/Alt/Meta combinations do not
edit. There is no selection, clipboard or IME promise; CP437 rendering fallback
does not alter the stored string.

Use `ui-radio-state`/`ui-radio-damage` to invalidate changed rows; scrolling
invalidates the viewport. Compare `ui-textbox-state` before/after editing to
invalidate its one row. Outer focus changes also require repaint. Paint with:

```scheme
(ui-draw-radio-group! size-options radio-rectangle focused? theme damage)
(ui-draw-textbox! name-field field-rectangle focused? theme)
```

The standard choice dialog uses this **same** radio group; Prompt uses this
**same** textbox and painter. Filename editing shares the pure line-edit kernel,
while preserving its original accept/empty/cancel behavior.

A non-modal form example exercises both controls and one focus loop:

```scheme
(load "/usr/examples/console-ui.lisp")
(ui-run! (ui-controls-application))
```

Tab moves radio group → textbox → Quit. Arrows change the radio selection;
typing edits the name, including Q as ordinary text while that field is focused.
Quit returns the form's `(selection, text)` vector.

## Reusable checkbox groups and multi-selection dialogs

Checkbox groups share the radio group's bounded viewport and gesture kernel,
but have **independent checked items** rather than one selected value:

```scheme
(define options
  (ui-checkbox-group '((bold . "Bold") (italic . "Italic")
                       (underline . "Underline")) '(bold)))
```

Choices use the same1–32-item, unique non-`#f` value and1–64-scalar label rules as
radio groups. Initial checks are a list of supplied values, or `#f`/`()` for none;
unknown or duplicate initial values are rejected. `ui-checkbox-values` returns
a new list in **original option order**, not toggle order.

Embed one `(ui-view id 'checklist rectangle #t '())` and pass normalized events
and outer focus to `ui-checkbox-dispatch!`. Arrows/Home/End move through the list
and scroll it **without toggling**. Space/Enter or primary-click release toggles
the original item once. Repeats, stray release, drag-out release and modifier keys
do not toggle. Pointer capture, ownership changes and cancellation follow the
same owner-managed rules as radio views.

`ui-checkbox-state`, `ui-checkbox-damage`, `ui-checkbox-cancel!` and
`ui-draw-checkbox-group!` mirror the radio control APIs. `[x]`/`[ ]` marks are
independent of focus/hover/press styling. Only changed rows are painted; scrolling
invalidates the viewport. There is no competing reader or modal dependency.

The standard dialog wraps that same control:

```scheme
(ui-open-dialog! app
  (ui-checkbox-dialog "Options" "Choose any styles:"
    '((bold . "Bold") (italic . "Italic") (underline . "Underline"))
    '(bold)
    (lambda (app result)
      ;; A list of values on OK, including ().
      ;; #f on Cancel, Escape or recovery.
      ...)))
```

Tab moves group → raised OK → Cancel. Item toggles do not close the dialog.
**Accepting zero items returns `()`; cancelling returns `#f`.** They are distinct:
only `#f` is false in cog-lisp. Initial/source selection lists are not mutated.
Close uses the existing bounded no-flash restoration path.

The counter's **Checks** button opens this dialog. A non-modal group example is:

```scheme
(load "/usr/examples/console-ui.lisp")
(ui-run! (ui-checkbox-application))
```

Tab focuses the list; arrows navigate, Space/Enter toggle, and Tab then Enter
activates Quit and returns the checked-value list.

## Standard alert, confirm, prompt and choice dialogs

### EDIT-style window chrome

All standard dialogs and filename dialogs use a **flat panel**, a centered title
on a first-row header strip matching the **normal button background**, and a
dark half-cell-offset shadow: no double-line border or separator.
Ordinary `ui-draw-window!` and menu painters
retain their existing framed styles.

The main example and Bfxr's filename modals use `ui-dialog-theme`: black text,
gray170 content, matching white header/buttons, red mnemonics, subtle hover and
gray153 textboxes. Supply the
application's background color so the uncovered halves of the shadow match it:

```scheme
(define dialog-colors (ui-dialog-theme application-background))
(ui-draw-dialog! (ui-modal app) (ui-size app) dialog-colors damage)
```

Custom `ui-theme` palettes remain supported. `ui-draw-dialog-window!` is the
reusable chrome painter. Its rectangle **includes** the shadow, so it does not
paint beyond the application damage/uncover bounds. Right shadow uses lower-half
CP437220, its middle uses full block219, and bottom uses upper-half223. Message,
field and button geometry/behavior is unchanged; the drawing remains clipped
and no-flash restoration stays inside the existing loop.

These are console equivalents of JavaScript's familiar dialogs, **not** calls to
`window.alert`, `window.confirm` or `window.prompt`. They use the existing modal
event loop and a completion callback rather than blocking the VM or nesting a
reader:

```scheme
(ui-open-dialog! app
  (ui-alert-dialog "Notice" "The operation finished."
    (lambda (app acknowledged?) ...)))
(ui-open-dialog! app
  (ui-confirm-dialog "Confirm" "Discard these changes?"
    (lambda (app accepted?) ...)))
(ui-open-dialog! app
  (ui-prompt-dialog "Name" "Enter a name:" "untitled"
    (lambda (app text-or-false) ...)))
(ui-open-dialog! app
  (ui-choice-dialog "Size" "Choose one:" '(small medium large) #f
    (lambda (app selected-or-false) ...)))
```

Run those individually, not as simultaneous modals. Alert has **OK**;
Enter/Space or Escape acknowledges it with `#t`. Explicit cancellation/recovery
returns `#f`. Confirm has **OK/Cancel**, returning `#t` or `#f`.
Prompt returns a string on OK, including `""`; Cancel/Escape/recovery returns
`#f`. Its initial caret is at the end of the provided text.

Choice renders a single-selection radio group plus raised OK/Cancel buttons.
Its initial argument is a supplied value or `#f` for **no initial selection**.
Radio Space/Enter/click release selects without closing; arrows select/navigate,
and Tab moves between the whole group, OK and Cancel. OK returns the selected
value; no selection, Cancel, Escape or recovery returns `#f` (the null sentinel).
Zero and explicitly labeled empty-string values are not null. `#f` itself cannot
be a choice value because it is reserved for null. Long lists use a bounded
viewport that follows navigation without shifting a clicked row before release.
Choice messages show up to three wrapped lines, marking omitted lines with `...`.
The main counter now has a **Choices** button alongside Alert/Confirm/Prompt.

Tab/Shift+Tab traverse visible controls; Left/Right/Home/End select buttons when
the field does not own focus. Enter activates the focused button (or accepts a
prompt field); Space activates buttons but inserts a space in the field.
Dialog OK/Cancel buttons have two-row bounds with right/bottom shadows, matching
the counter buttons. Hover changes the face, focus uses inward-facing triangles, and
holding Enter/Space or primary-down inverts the stationary face until matching release.
Release over the original face activates once; shadows are not click targets.
Dragging out removes that color, returning while held restores it, and release
outside cancels the click without closing the dialog. Resize/recovery or focus
changes cancel outstanding presses. Prompt-field Enter still accepts on key-down;
Space in that field still inserts text.

Mouse clicks activate buttons on release or position the field caret. Outside clicks do
not dismiss a dialog. Hidden controls cannot activate on tiny surfaces, but
Escape remains available. Resize reflows the window without discarding text;
recovery cancels it. Ctrl/Alt/Meta combinations do not accidentally accept or
edit. A close discards the old event-batch tail and invokes completion once,
after removing the modal; completion may open the next dialog.

Titles are bounded to64 scalars, messages to2048, and prompt text to512.
Messages hard-wrap at cell columns, respect line breaks and clip on small
surfaces; `...` marks omitted lines. Text values retain Unicode scalars, but
presentation is CP437/key-driven: no selection, clipboard or IME integration
is implied.

Paint the active dialog last with
`(ui-draw-dialog! (ui-modal app) (ui-size app) theme damage)`.
This generic painter also accepts existing filename dialogs. Hover/no-op input
does not repaint; edits and focus changes repaint affected controls only.
Standard-dialog close uses the same bounded final-cell staging as menu close;
the background painter must use the console-UI render seam for clears/raw
drawing, as the bundled workbench and games do, rather than a direct `clear`.

### Optional in-dialog Help

Standard OK/Cancel buttons highlight their O/C mnemonics in red. Add Help with:

```scheme
(ui-set-dialog-help! dialog
  "Tab: focus; Enter/Space: choose; Esc: back; Alt+key: action")
```

This adds a red **H** in Help and a real H/Alt+H activation binding. Plain O/C/H
work outside an editable prompt field; Alt+O/C/H also work from that field.
Thus typing H into a prompt remains text, not an accidental Help command.

Help shows bounded read-only text with a Back button, inside the **same modal**.
Back/B or Escape returns to the original dialog without discarding input or
checked/selected values. Help never invokes completion; recovery still cancels
the whole dialog. Help/Back transitions discard only the old read event-batch
tail. `#f` removes Help. Configure before opening, or invalidate an already open
dialog after changing help. Filename dialogs retain their legacy controls.

The counter has a reusable Help button, and its standard dialogs all demonstrate
optional in-dialog Help. The existing example also defines a finite workbench:

```scheme
(load "/usr/examples/console-ui.lisp")
(ui-run! (ui-dialogs-application))
```

Its Alert/Confirm/Prompt buttons display their callback result, including the
difference between an accepted empty string and Cancel. Q exits outside a modal.

## In-loop filename dialog

```scheme
(ui-open-dialog! app
  (ui-file-dialog "Save effect"
    (lambda (app filename)
      ;; filename is a string, or #f on cancel/empty/recovery
      ...)
    "Save"))
```

One modal at a time, no nested loop or `read-line`. The dialog has a centered
64-by-9-cell window (clipped on smaller surfaces), a flat panel/title/shadow,
filename label/field and action buttons. Controls clip to its interior, and
clipped-away controls cannot receive pointer clicks. The dialog consumes background
input, retains underlying focus, and clears capture. It edits at most 512 scalar
characters, with Left/Right/Home/End/Backspace/Delete. Tab/Shift+Tab move between
field/accept/cancel; Enter accepts, Escape cancels, and buttons accept pointer
clicks. Resize reflows it; recovery cancels it. The completion callback validates
and performs file operations; the UI itself does not grant filesystem permission.

The client paints it last with `ui-draw-file-dialog!`; pass the render callback's
damage as a fourth argument to redraw only changed controls. Its first paint,
resize and full invalidation draw the frame/header; ignored mouse moves, key-up
events and other no-op inputs do not invalidate the dialog. Text/caret changes
dirty only the filename row; focus changes dirty only the affected controls.
Bfxr pauses generation/
audition while it is open and never plays on load. Closing requests a full repaint
to uncover the background correctly. This is **key-driven CP437 presentation**,
not G4 text/IME/clipboard integration, selection editing or a native file picker.
Completion can suspend on file I/O in the same VM; this is not an asynchronous
job scheduler.

## Testing

```sh
npm run paces -- --module console-ui
npm run paces -- --module examples --check console-ui
node bin/wdos.mjs --timeout 120000 tests/console-ui/test.lisp
# Packaged utility:
npm run paces -- --module bfxr
# Packaged games (their existing game-owned loops, not console-ui):
npm run paces -- --module games
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp
```

Library sources ship through `COG_LIBRARY`, the page's offline cache, CLI and
editor runtime bundles. The guarded counter example ships at `/usr/examples`.
No `/home/ui` copy is needed. `tests/console-ui/test.lisp` runs in both evaluators
without a games checkout. Bfxr is packaged at `/usr/util/bfxr` with tests in
`tests/bfxr/`; the five games are packaged under `/usr/games`, with original
Lisp assertions in `tests/games/`. Their game loops and presentation are unchanged.
Use a fresh VM for cached tests.

`ui-driver` and `ui-drive!` allow finite deterministic injected drivers (size,
clock, read-events, wait, flush). They do **not** acquire screen/input themselves.
Tests cover geometry/clipping, bounded damage/events/time, tree focus and disabled
views, capture/recovery, modal editing and input boundaries, lifecycle/error
cleanup, and public native-scope wiring with mocks. Bfxr tests exercise its actual
application adapter, captured sliders and file-dialog Save/Load roundtrips.
The native host harness also exercises the actual guarded counter application
in both evaluators: focus, activation, model change, input release and screen
restoration. This is engine/host evidence, not a hardware/IME claim.
Core tests are Lisp; pacing wrappers are the standard wdos CI harness.

Next slices: richer focus painting/navigation, general text fields with explicit
text input, list/menu controls, modal view composition, and reusable layout.
