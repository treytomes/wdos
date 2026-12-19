# The console API

**Console procedure core implemented for Track F1, 2026-12-14.**
`display`, `write`, `write-string`, line input, the standard color record and
the `*env*` tab-stop setting exist. Clear, dimensions, caret positioning,
colors, inverse output, cursor state, `console-tab-width`,
`with-console-state`, positioned text, raw cells, clipped regions and signed
scrolling, live terminal ports and public `console-control` are implemented
in both evaluators, with batched default-console mutations and `console-flush`.
Scoped raw/line input, event records, event waits and held-key queries are also
implemented, along with frame waiting, elapsed-time queries and CSS page-size
queries. Program-layer handles and text drawing are documented in
[display.md](display.md); other graphics families and later devices remain
separate Track F/Track G work.

General input also supports explicitly selected G4 Unicode text, composition,
native editing intentions and revision-tagged replacements. These are separate
from legacy raw events and the CP437 line editor, not a new console font or
automatic REPL paste. See [input.md](input.md) and
[manual chapter 12](manual/12-console-input-and-layers.md#text-ime-and-native-editing).
The finite [console-drawing.lisp](examples/console-drawing.lisp) and
[keyboard-inspectors.lisp](examples/keyboard-inspectors.lisp) examples use the
implemented drawing and legacy/general keyboard surfaces.

This is the low-level console core, not a rich-output or widget library.
cog-lisp's `specs/29-console.md` and `specs/32-tui.md` supply the separation:
terminal operations below renderables and TUIs. wdos uses its native CP437
screen instead of Pharo, OS-specific terminal modes or ANSI escape sequences.

## One terminal, not competing output interfaces

The VM has one default console. `/dev/console` and `/dev/tty` name that same
terminal today. `console` is the name for system output; `tty` is the conventional
name for an application's interactive terminal. A later process/terminal model
may make them different; this design does not invent that difference now.

One terminal handle has three operations:

- **Write:** ordinary text bytes, interpreted as console output.
- **Read:** line-buffered input by default, through the same input owner as the
  REPL's existing line editor.
- **Control:** operations on that terminal—clear, position, colors, dimensions,
  cursor, cells and input mode—not text injected into the output stream.

The console is not an ANSI emulator. `\n`, `\r` and horizontal tabs retain their
existing stream meanings; other CP437 control-byte glyphs remain addressable.
No printable character becomes a terminal command.

The terminal-handle control transport is implemented for clear, presentation
state and drawing. The transitional
`/dev/console-ctl` and `/dev/tty-ctl` devices have been removed. `(clear)` remains
the convenience alias for `(console-clear!)`; no command text is interpreted
in the terminal's output stream.

All console procedures listed here are available in both evaluators. Later
graphics and input-device plans are not procedures already available.

## Names and results

The core procedures are built in and available without `require`. Their
`console-` names avoid collisions with Lisp's printing procedures and leave
`(require 'console)` available for a later rich-output library.

Compound queries return ordinary lists in a consistent order. Mutators return
the unspecified value, so they do not echo a result or replace `_`. Boolean
setters require `#t` or `#f`, not arbitrary truthy values.

| Procedure | Contract |
| --- | --- |
| `(console-size)` | `(columns rows)`, the live visible text grid |
| `(console-position)` | `(column row)`, the caret for the next stream write |
| `(set-console-position! column row)` | Move the caret; clamp integer coordinates to the visible grid |
| `(console-colors)` | `(foreground background)`, the selected colors for future output |
| `(set-console-colors! foreground background)` | Select both colors atomically; do not recolor existing cells |
| `(console-inverse?)` | Whether future text output swaps the selected colors |
| `(set-console-inverse! boolean)` | Change inverse output, without changing existing cells |
| `(console-cursor-visible?)` | Selected cursor visibility |
| `(set-console-cursor-visible! boolean)` | Show or hide the cursor |
| `(console-cursor-blink?)` | Selected cursor blinking |
| `(set-console-cursor-blink! boolean)` | Enable or disable blinking; use the host's blink period |
| `(console-clear!)` | Fill the console with spaces in the selected colors and move the caret to `(0 0)` |
| `(clear)` | Convenience alias for `console-clear!` |
| `(console-clear-region! column row width height)` | Clear a clipped rectangle; leave the caret and selected style alone |
| `(console-scroll! lines)` | Positive moves text up, negative down; fill exposed cells with spaces |
| `(console-write-at! column row text [foreground [background]])` | Draw one clipped text run without moving the caret or changing selected colors |
| `(console-cell column row)` | `(glyph foreground background)` for a visible cell, or `#f` outside the grid |
| `(set-console-cell! column row glyph [foreground [background]])` | Place one raw CP437 cell without moving the caret or changing selected colors |
| `(console-tab-width)` | The effective interval selected by `*env*`, not a second setting |
| `(console-flush)` | Deliver pending console output/controls and report any refused batch; return no value |
| `(with-console-state thunk)` | Save presentation state, run the thunk, restore that state however it is left; return the thunk's value |
| `(console-control terminal-port operation . arguments)` | The same controls on an explicitly opened terminal port; reject ordinary file/string ports and closed ports |

Except for explicit `console-control`, these operations target the default console, even
when the current output port is a file or a string port. Conversely, `display`,
`write`, `write-string`, `write-char`, `newline` and `format` keep their existing
port behavior. Do not overload `display` to select a display layer.

### Coordinates, clipping and cells

`display-size` returns the live drawable page's `(width height)` in whole CSS
pixels; `console-size` and `console-event-size` are in text cells. The page may
have partial-cell margins or a zero-sized hidden surface. Neither dimension
query is a device-pixel canvas size. A CSS-only resize issues a raw resize event
with the unchanged cell dimensions; query `display-size` for the pixel change.
Both evaluators use the committed page, with no DOM polling during a query.

- The origin is top-left; **column first, row second**, both zero-based.
  Console coordinates are cells, never CSS or device pixels.
- Coordinates and scroll amounts are signed 32-bit exact integers. Rectangle
  widths and heights are non-negative 32-bit exact integers. Reject wrong
  types and unencodable values before any effect.
  The non-negative range is 0 through 2147483647.
- Caret movement clamps to the current grid. Drawing operations clip, including
  negative or wholly off-screen origins. An off-screen cell write or empty
  rectangle does nothing; an off-screen cell query returns `#f`.
- A position query may report a column equal to the width: this is the stream's
  pending wrap. Scoped restoration preserves it when the width is unchanged;
  explicit movement always clamps to a visible cell.
- `console-write-at!` takes a string, not an arbitrary printable value. It is a
  **single-row** operation: reject `\n` and `\r`, expand tabs against the console's
  absolute tab stops, and clip at the row edges. It never wraps or scrolls.
- Positioned text uses the selected colors for omitted arguments and honors
  inverse output. Raw cell writes store the specified colors literally.
- A raw `glyph` is an integer from 0 to 255. This makes every CP437 glyph
  available, including byte 9's glyph; it is not a tab in a raw cell operation.
  Ordinary string output retains its current folding to CP437.
- Scrolling moves the caret's row with the content and clamps it to the grid;
  it preserves the column. Scrolling by at least the height blanks the grid.

Clear and scroll use the effective foreground/background after inversion.
Cell queries report the colors actually stored, not the selected colors before
inversion. Existing text is never retrospectively recolored.

### Colors and state

Use the common **immutable Lisp color record**, implemented with
`define-record-type` in the standard library's `lib/color.lisp`, not a new
VM-native value type. Load the standard color library at boot so the console,
pixels, sprites and tiles share one canonical record type and palette.

The record's raw constructor and accessors are private library helpers:

```lisp
(define-record-type <color>
  (%make-color red green blue alpha)
  %color?
  (red %color-red)
  (green %color-green)
  (blue %color-blue)
  (alpha %color-alpha))
```

There are no field modifiers. Public wrappers carry documentation and validate
arguments; the constructor checks exact integer channels and supplies the
optional alpha. The public interface is:

```lisp
(color red green blue [alpha])
(color? value)
(color-red value)
(color-green value)
(color-blue value)
(color-alpha value)
(color=? first second)
```

Channels are exact integers from 0 to 255; alpha defaults to 255. A color uses
the existing record printer, `#<color>`; inspect its fields with the accessors.
`color=?` compares all four channels. Keep the language's normal record identity
semantics for `eq?`, `eqv?` and `equal?`; do not change every record's equality
to give colors value comparison.

CGA palette constants use the `color:` prefix:
`color:black`, `color:blue`, `color:green`, `color:cyan`, `color:red`,
`color:magenta`, `color:brown`, `color:light-gray`, `color:dark-gray`,
`color:light-blue`, `color:light-green`, `color:light-cyan`, `color:light-red`,
`color:light-magenta`, `color:yellow` and `color:white`, using the existing
display palette's RGB values. `color:transparent` is `(color 0 0 0 0)`.
Do not accept CSS strings or hex strings.
Represent a transparent background as an alpha-zero color, not a second
sentinel type.

At the VM/page boundary, send the four channel bytes, not a Lisp record
reference. The host builds its usual frozen `{ r, g, b, a }` value; a console
query builds a color record of the same standard-library type on the VM side.
No console, pixel or sprite library defines a competing color representation.
The implementation keeps `<color>` lexical and publishes its type object only
as a private `%color-type` boot binding. Images can therefore refer to the
canonical type instead of restoring an incompatible copy.

`with-console-state` saves caret position, selected colors, inverse, cursor
visibility and blinking. Restoration clamps the saved position if the grid
resized. It does **not** restore screen contents, history, input queues, files,
definitions or `*env*`. Input mode has its own scoped operation below.

The default tab interval remains 8. `/home/.wdos.json` uses `"tab-width"`;
the VM table uses the symbol `'tab-width`. A direct table mutation takes effect
before subsequent output/input. Invalid or absent values use the existing
eight-column fallback without rewriting the table. No independent console
setter may silently disagree with `*env*`.

## Input ownership

Keep existing port-based input procedures. `read-line` and `read-char` at the
console retain line editing by default; reading `/dev/console` or `/dev/tty`
through a file port must use the same editor, supplying accepted text with a
newline as UTF-8 bytes. The internal `read_line` syscall remains a cell-exact
fast path, not a second keyboard stream.

Keyboard events needed for animation belong to this console core:

| Procedure | Contract |
| --- | --- |
| `(console-input-mode)` | `line` or `raw` |
| `(with-console-input-mode mode thunk)` | Select an input mode for the thunk, nest safely, restore on return or unwinding |
| `(console-read-event [timeout-ms])` | In raw mode, the next event; `#f` on timeout. No argument waits, 0 polls, a positive integer bounds the wait |
| `(console-key-down? key)` | Whether a named key is currently held; does not consume an event |

Events are immutable Lisp records, not page-owned handles. Their accessors are
`console-event?`, `console-event-kind`, `console-event-key`,
`console-event-action`, `console-event-char`, `console-event-modifiers` and
`console-event-size`. A key event has kind `key`, action `down`, `up` or
`repeat`, a stable key symbol, a character or `#f`, and a modifier list using
`shift`, `ctrl`, `alt` and `meta`. A resize event has kind `resize` and size
`(columns rows)`; irrelevant fields are `#f` or an empty modifier list.

Use key names such as `left`, `right`, `up`, `down`, `enter`, `escape`, `tab`,
`backspace`, `delete`, `home`, `end`, `space` and `f1` through `f12`. Printable
keys also carry their character; do not make a program decode browser-specific
key strings or ANSI escape sequences.

Held-key queries read mirrored keyboard state without consuming queued events
or requiring a round trip for each key. The host remains the source of that state.
They deliberately do not force a console delivery/error barrier.

There is one input consumer. Raw events do not also enter the line editor.
Explicitly nest line mode to ask for a line during a raw-mode program.
Entering/leaving raw mode discards queued events from the previous mode; held
key state remains current and is cleared when the window loses focus.
Blur also discards stale queued events. The queue holds at most 256 events;
overflow drops the oldest while held-key state remains current. Both physical
Shift keys contribute to the logical `shift` held-key query.

Host chords remain system controls. Host+C interrupts a computation
or input wait, not a raw event the application must remember to handle.
The compiled debugger temporarily acquires line input and restores raw mode
on a continue restart; abort and native engine-trap recovery restore line
ownership. The reference prompt, which has no resumable compiled debugger,
interrupts a pending raw read by unwinding its scoped mode without invoking
Lisp condition handlers. In both, Host+C is not delivered as an input event.
Ordinary Ctrl+C and Ctrl+Z are delivered to application input for Copy/Undo;
this does not implement selection or clipboard actions for the application.

The record type is the boot-loaded `lib/console-event.lisp` type, with a private
canonical `%console-event-type` anchor for images. It has no field setters.
Modifier/size accessors rebuild lists from scalar fields, so callers cannot
mutate the event through an accessor. Ordinary record identity equality and
`#<console-event>` printing are unchanged. Images save event values, never
queued input, keyboard state or the active input mode.

Mouse, gamepad, paste support, cursor shapes, alternate screens, renderables and
widgets are later work. They must build on this input/output owner rather than
introducing another listener or writer.

## Transport and ordering

### Explicit terminal ports

`open-input-file`, `open-output-file` and `open-input-output-file` select the
mode without creating or truncating a terminal device. Their `call-with-*` and
redirection scopes release terminal handles on return or unwinding.

Reads use the existing editor and return accepted UTF-8 with a newline; a
partial byte read leaves remaining bytes on the shared terminal. There is one
editor owner, so a competing handle cannot open a second editor. A compiled
debugger break cancels the waiting handle read, retaining its live port for
continue; abort closes enclosing scoped ports normally. The reference keeps
logical port positions/closed state in its pending-datum replay snapshots.

Images refuse reachable live terminal ports. Close them before saving; closed
compiled ports restore inertly, without an fd. Closing releases private
metadata roots, so repeated open/close does not retain closed ports.

Opening `/dev/console` or `/dev/tty` returns a live terminal port, not a regular
file's deferred string buffer. Writes, input and controls share the terminal
and are ordered with default-console operations. User-opened ports own their
handles; closing one does not close the VM's internal default terminal.

`console-control` accepts these symbols: `get-size`, `get-position`,
`set-position`, `get-colors`, `set-colors`, `get-inverse`, `set-inverse`,
`get-cursor-visible`, `set-cursor-visible`, `get-cursor-blink`,
`set-cursor-blink`, `clear`, `clear-region`, `scroll`, `write-at`, `get-cell`
and `set-cell`. Their arguments and Lisp results match the corresponding
`console-*` procedures above. Input mode is deliberately managed by its scoped
operation, not an unscoped control command.

For example:

```lisp
(call-with-output-file "/dev/tty"
  (lambda (terminal)
    (console-control terminal 'clear)
    (console-control terminal 'set-position 0 0)
    (write-string "hello" terminal)))
```

Mutations require a writable port. Queries may use any open terminal port.
Unknown operations, wrong arguments, ordinary file/string ports and closed
ports raise conditions before effects. This is an operation on the port, not
the string `"clear"` written into its output.

### Host boundary

ABI version 20 adds **terminal-handle control**, syscall 27:

```text
control(fd, request, address, length)
```

The request selects an operation; its payload uses fixed little-endian fields
and RGBA bytes, not an escape language or JSON. Queries write their reply to
the caller's buffer and return its length; mutators return 0. Invalid requests,
wrong handle kinds or insufficient buffers return a negative status without
effects. Mutating controls require a writable terminal handle; queries use
any valid terminal handle. Ordinary files and string ports reject these
terminal requests; control does not grant filesystem mutation permissions.

Implemented requests require the exact buffer size below, except for the
variable-length positioned text packet. All integer fields are little-endian;
boolean flags are unsigned 32-bit values restricted to 0 or 1.

| Request | Operation | Buffer |
| --- | --- | --- |
| 0 | Clear | Empty |
| 1 | Get size | 8 bytes: unsigned columns, rows |
| 2 / 3 | Get / set position | 8 bytes: signed column, row |
| 4 / 5 | Get / set colors | 8 bytes: foreground RGBA, background RGBA |
| 6 / 7 | Get / set inverse | 4 bytes: flag |
| 8 / 9 | Get / set cursor visibility | 4 bytes: flag |
| 10 / 11 | Get / set cursor blinking | 4 bytes: flag |
| 12 / 13 | Get / restore scoped state | 32 bytes: position, colors, three flags, saved unsigned width |
| 14 | Get effective tab width | 8 bytes: unsigned interval (preserves the full safe-integer setting range) |
| 15 | Clear region | 16 bytes: signed column/row, unsigned width/height (0..2147483647) |
| 16 | Scroll | 4 bytes: signed lines |
| 17 | Write at | 20-byte header: signed column/row, color flags, two RGBA colors; followed by CP437 text bytes |
| 18 | Get cell | 16 bytes: input signed column/row plus 8 spare bytes; reply presence flag, unsigned glyph, two RGBA colors |
| 19 | Set cell | 24 bytes: signed column/row, unsigned glyph, color flags, two RGBA colors |
| 20 | Submit batch (private) | At most 3072 bytes: repeated unsigned request/length pairs followed by each payload |
| 21 | Delivery/error barrier (private) | Empty; returns the first refused batch's negative status once, otherwise 0 |
| 22 | Defer a default mutation (private) | Unsigned original request followed by its payload; worker queues it, reference Host owns it |
| 23 | Get input mode (private) | 4 bytes: 0 line, 1 raw |
| 24 | Select scoped input mode (private) | 4 bytes: 0 line, 1 raw; synchronous, never batched |
| 25 | Read event (private) | 32 bytes: input signed timeout (-1 waits); event reply length 32, timeout result 0 |
| 26 | Held-key query (private) | 4 bytes: stable key index in, boolean out; worker uses the shared mirror |

Drawing color flags are 0 (both selected), 1 (explicit foreground) or 3
(both explicit). Raw cell glyphs must be 0..255. Positioned text rejects
CR/LF throughout its payload before drawing; tab bytes expand at absolute
stops. The built-ins validate the entire source string and optional colors,
expand/clip against queried geometry and send visible runs in chunks of at
most 1024 glyphs, without allocating off-screen tab padding. Raw alpha-zero
backgrounds keep their RGB bytes in cell storage and queries.

An event reply has seven unsigned little-endian words plus a reserved zero
word: kind (1 key, 2 resize), stable key index, action (1 down, 2 up, 3 repeat),
Unicode character (`0xffffffff` means none), modifier mask (shift 1, ctrl 2,
alt 4, meta 8), columns and rows. Resize replies have no key/action/character.
The Lisp boundary validates replies and constructs the canonical event record.
Event reads require read access; input-mode mutations require write access.
Held-key reads validate an open terminal handle, but do not consume events.

Scoped state is private transport, not a public Lisp record or image datum.
Other requests are rejected without effects. The bridge
already supports input/reply buffers and asynchronous providers, re-delivering
reply bytes when a pending answer is taken after its input was restaged.
The same host terminal dispatcher handles both conventional device names.

Console built-ins hold an internal default-terminal handle. Do not expose or
serialize its fd as session data; acquire it anew after reboot/restore.
The existing `console_env` delivery may remain an internal fast path, but must
update the same terminal state as ordinary controls, not a second state store.

**Implemented:** default-console mutations accumulate on the worker side in
bounded 3072-byte batches and are posted without a per-cell round trip. The
reference Host queues the same owned payloads. Batch envelopes forbid queries,
nested batches and unknown operations; the dispatcher preflights every payload
and capability before any effect. A refused batch applies no valid prefix.

Non-empty output and environment changes submit preceding mutations in message
order. Empty internal output-buffer flushes do not split a mutation batch.
`console-flush` is the explicit delivery/error barrier: it flushes ordinary
output, submits queued controls and raises the first refusal once. Queries,
input waits, batch-buffer exhaustion, datum completion and VM exit/reboot are
barriers too. A failed datum delivery does not print its result or replace `_`.
Debugger/trap recovery drains remaining work rather than leaking an error into
the next datum. Queries and waits may block the worker, never the page.

Use `console-flush` before a long computation when its preceding drawing must
already be visible.
`wait-frame` is implemented and is that barrier; it waits for a future machine
tick, not a fixed sleep or a frame that preceded the request. Elapsed-time
queries use `get-internal-real-time` and `internal-time-units-per-second` (1000).
Clock reads are not drawing barriers. The compiled clock is a shared page sample,
and the reference retains its existing bounded pending-datum replay model.

Output and mutations have one ordered stream. In particular, pending text keeps
its original colors, position and tab width; clear cannot let old output
reappear afterwards. The Lisp boundary validates arguments, and the host
validates the whole payload and handle capabilities before applying a batch.
Surface a refused batch as a condition at the next barrier (including the end
of a datum), rather than silently discarding it or killing the VM.

Explicit console control on an arbitrary file port can use the synchronous
handle-control path; the built-ins' private, live terminal handle permits the
batched path. They share one dispatcher and semantics. Reference-evaluator
pending-call retries must not apply an already-delivered mutation twice.

## Display layers, resize and session images

The console owns text layer 3. The layer API cannot replace, detach, install
over, or directly edit that layer: use this console API. Layers 0–2 can draw
in front and 4–7 behind it; the console does not acquire pixel/sprite/tile
methods. Its clear operation leaves all other layers alone.

Use `(display-layer n)` for the F2 layer accessor, not `(display n)`.
Selecting layer 3's handle is a protected-console error; `(display-mode 3)`
may still report `text`.
Non-console text layers use the generic display API and do not own the REPL's
caret, input or terminal controls.

When the REPL or debugger owns input, the host must keep the console readable
even with program layers in front. This is a presentation/focus override, not
permission to erase those layers; continuing a program restores its presentation.
The override suppresses layers 0–2 and 4–6, keeps a solid-color layer 7, and
suppresses non-solid 7 over fresh opaque black. It never changes selected alpha,
layer content, console colors/inverse state or history. The independent backdrop
can be configured from an init file or script with the generic layer setters;
see [the backdrop recipe](display.md#configure-the-console-backdrop-from-an-init-file-or-script).
Transparent cells show it, while opaque existing cell backgrounds continue to
hide it. Backdrop setters do not choose a transparent console background or clear
cells automatically.

Resize clips the existing backing grid, never reflows text or replays the
program. Clamp the caret, update dimensions and issue a raw-mode resize event.
Scoped state restores against the new dimensions.

Images continue to save `*env*` and Lisp values, not the live console screen,
history, pending input or internal terminal handles. Restore returns to normal
line input and a visible cursor, and reapplies the restored environment's
effective tab interval. Full display/image persistence remains F1's separate
graphics-handle decision.

## Implementation and acceptance

1. **Done:** the standard color record, validation, accessors, comparison and
   palette are in both evaluators' boot libraries, with image and parity checks.
2. **Done:** terminal-handle control, clear request 0, `(console-clear!)` and
   `(clear)`, with sibling devices removed and pending/output ordering checks.
3. **Done:** dimensions, position, colors, inverse, cursor state, effective tab
   width and scoped restoration, including errors, interrupts, pending input,
   nested scopes, output redirection and resize checks.
4. **Done:** positioned text, raw cells, clipped regions and signed scrolling,
   with literal cell RGBA, long-string chunking and pending-retry parity checks.
5. **Input done:** live terminal input/output/duplex ports and public
   `console-control`, with shared editor ownership, pending replay, cleanup,
   compiled debugger and image checks; scoped raw/line mode, immutable records,
   event polling/timeouts and shared held-key state are implemented in both
   evaluators, including resize, focus loss and pending-retry checks.
6. **Batching done:** bounded default-console batches and `console-flush`,
   whole-batch preflight, first-error barriers, output/environment ordering,
   pending replay and last-result checks. A 100-cell worker update uses two
   batch messages instead of 100 blocking control calls.
7. **Raw examples and documentation done.** Build graphics and TUIs on this core,
   with frame/time APIs now implemented and the display-layer work in `TODO.md`.

Both evaluators must have the same public contracts. Test headlessly against a
recording terminal and inspect actual cells/caret at a live compiled prompt:

- clear, color and position ordering within one datum;
- clipped writes/regions, raw control glyphs, wrapping stream text and tab stops;
- no caret/style changes from positioned drawing;
- scoped restoration after errors, interrupts and resizes;
- redirected ports versus explicit console operations;
- private handles and independent terminals for hosts sharing a filesystem;
- raw/line input ownership, timeout, repeat, focus loss and debugger restarts;
- no device deletion or image-based terminal commands;
- preservation of standard `display` semantics.
## Default-console system presentation

The boot prompt library implements `set-console-presentation!`,
`reset-console-presentation!` and copied `console-presentation-settings`.
The symbol-keyed `*env*` entry `'presentation` contains validated bounded data;
diagnostics and syntax default on, optional accepted-restart status off.
See manual chapter 2 for the exact association-list contract.

Reporting hooks classify system spans at the reader, final REPL handler,
compiled debugger, interrupt and reset/fault paths. Ordinary output is never
parsed for diagnostic words. Style setup/restoration changes only colors and
inverse, never caret/cursor/tab/input state, and targets the default console.
Setup failures emit the existing plain text once; optional success notices are
omitted on fallback. Continue/abort notices require a REPL-selected restart
object to reach its actual unwind target; application restarts do not install
that transient identity marker.

Trusted input snapshots carry bounded unread lexical context separately from
symbol completion. Cached pure scalar spans map through the existing cell/tab
layout. No compiler tooling runs during keys or painting. Application/masked
reads and raw/general G4 text streams receive no syntax metadata.
