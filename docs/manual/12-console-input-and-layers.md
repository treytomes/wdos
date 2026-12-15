# 12. Console, input and program text layers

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
- [Program layers](#program-layers): handles, all text methods and presentation.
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
poll. Ctrl+C interrupts it. Compiled continue waits for a fresh frame; the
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
unaffected. The host key and Ctrl+C remain reserved system controls, never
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
ownership. Reference interruption unwinds its scope. Ctrl+C and the host key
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
while primary is held using existing positioned text, not an unshipped pixel API;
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
Host is Insert). Ctrl+C remains reserved for interruption; this adds no OS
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
3. Only `off`, `solid-color` and `text` can be selected from Lisp; pixels,
images, sprites, tiles and off-screen displays are not implemented public APIs.

### Handles, modes and solid colors

| Call | Result or effect |
| --- | --- |
| `(display-layer n)` | Borrowed opaque `#<display>` handle; exact slot 0–7 except 3. |
| `(display-mode n)` | Selected mode symbol; querying 3 may return `text`. |
| `(set-display-mode! n mode)` | Select `'off`, `'solid-color` or `'text`, except on 3; synchronous. |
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

The implemented F1/F2 console, borrowed layers and program text do not expose
Lisp pixels, image resources, sprites, tile maps or off-screen displays (F3–F8).
Pointer/wheel are G3 proposals, not available subscriptions in this source.
G4 is an input foundation, not a Unicode font or full editor.

Sound has an accepted
[H1 design contract](https://github.com/treytomes/wdos/blob/main/docs/audio.md),
but H2–H6 are not implemented here. `/dev/snd/default`, clip/playback/synthesis
procedures and activation controls in that design are **proposed and unavailable**.
No runnable example assumes an audio backend or ALSA emulation.
