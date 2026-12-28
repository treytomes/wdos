# 2. The prompt

The `[/home]>` prompt is a Lisp REPL: it **r**eads a form, **e**valuates it,
**p**rints the value and **l**oops back for the next one. It's the only shell
wdos has, so you do all your work through it.

The brackets show the current directory: `(cd "/home")` changes the next
prompt to `[/home]>`. The prompt uses a cyan accent on dark backgrounds and a
blue accent on light ones, then restores your colors and inverse setting
before you type. It does not move output to a new line or change your history.
Accent contrast uses the effective background: a transparent cell exposes the
focused solid backdrop, and a partially transparent cell blends over it.
Long paths keep their tail with `...`; the prompt uses at most 32 cells and
shortens further on narrow screens to leave typing room. Control characters,
brackets inside a path, and characters outside printable ASCII appear as `?`
in this label only; the real path is unchanged.

Examples below abbreviate the directory prompt to `>` for readability.
Terminals without presentation controls keep that plain marker too.

### Customizing the prompt from a script

`set-prompt!` installs **data**, not a callback. Any Lisp script can call it.
The standard startup loads optional `/home/init.lisp` after system initialization;
that file can contain the same calls. See
[session initialization](03-files-and-directories.md#session-initialization).
Without mounted-home metadata, the source label is honestly `"home"`.

For a shell-style prompt with a green mounted-home source, a white colon,
blue current directory and a white `$ ` marker and editing text:

```lisp
(set-console-colors! color:white color:transparent)
(set-prompt!
  (list
    (prompt-segment 'home-source color:light-green)
    (prompt-segment ":" color:white)
    (prompt-segment 'home-relative-directory color:light-blue))
  "$ ")
```

The display library is already loaded at boot; `require` below is harmless,
not mandatory. The same init script can select a solid
backdrop before setting console style and prompt segments:

```lisp
(require 'display)
(set-display-mode! 7 'solid-color)
(set-display-color! (display-layer 7) (color 24 24 24))
(set-console-colors! color:white color:transparent)
(set-prompt!
  (list
    (prompt-segment 'home-source color:light-green)
    (prompt-segment ":" color:white)
    (prompt-segment 'home-relative-directory color:light-blue)))
```

This acquires a layer handle only for the setter call; do not keep it in a
global just for setup, because saved images refuse opaque graphics handles.
During line/debugger input, a solid layer 7 remains visible; program layers
are suppressed, and a non-solid/missing backdrop is treated as black.
The default prompt adjusts its accent for the effective backdrop, including
layer alpha over black. Explicit segment foregrounds remain your choices,
and the configured marker still inherits the selected foreground.

For example, a mounted folder labelled `projects` gives `projects:~$ ` in
`/home`, or `projects:~/work$ ` in `/home/work`. The source is a genuine native
folder path if the desktop backend supplies one, otherwise an honest backend
label. A browser normally knows the chosen folder's **name**, not its absolute
OS path. The prompt never invents a username, hostname or physical path.

Each segment takes a literal string or a dynamic selector:

- `'home-source`: the current cached mounted-home source.
- `'current-directory`: the absolute logical VM directory.
- `'home-relative-directory`: `/home` becomes `~`, and `/home/work` becomes
  `~/work`. `/home2` is not inside `/home` and stays unchanged.

The foreground must be a color record. An optional background color applies
to that segment only; otherwise it inherits your selected background.
The marker inherits your selected foreground and background. Colors/inverse
are restored before the editor starts; the caret stays after the prompt.

Selectors resolve again **at every prompt**, so `cd` and source-cache updates
take effect without rerunning the script. `format #f` can build a segment's
literal text, but formatting `(current-directory)` once makes a static string,
not a dynamic selector. Formatting does not add color or interpret ANSI codes.

`set-prompt!` accepts a proper list of at most **16 segments**, with at most
**512 literal characters** in total. Its marker defaults to `"$ "` and must
contain **1–8 printable ASCII characters**. Literal text and dynamic labels
replace non-printable/non-ASCII characters with `?`. Rendering is bounded to
80 cells and the available row space, reserving the marker and typing room;
long segments keep an abbreviated tail, with room reserved for later segments.
Unsupported/headless terminals print only the configured marker. If a narrow
screen cannot fit it, a short plain `>` marker (`!` at a break) is used instead;
if no cell can be spared, no marker is drawn. The break loop
prefixes a configured marker with its level, such as `1$ ` or `2$ `.

`(reset-prompt!)` returns to the built-in colored directory prompt.
`(prompt-settings)` returns a fresh `(segments marker)` inspection list, or
`#f` for the default/invalid configuration. Constructors, installation and
inspection copy strings and list structure, so mutating your originals or
inspection result does not unexpectedly change the installed template.
Neither setter changes `_`; both return no value.

Configuration lives under the symbol `'prompt` in `*env*` and survives saved
images. The mounted-home source cache does **not**: restoring an image keeps
the current backend's source rather than restoring an old folder label.
Malformed direct table edits fall back to the built-in prompt, including
circular segment lists. Rendering never evaluates a supplied procedure or
performs file reads, input waits or frame waits.

## Words this manual uses

- A **form** is a piece of Lisp text that can be evaluated: `42`, `"text"`,
  `square`, `(square 12)`.
- A **procedure** is what other languages call a function. `(square 12)`
  *calls* `square` with the *argument* `12`.
- A procedure **answers** a value, which means it returns it.
- A **special form** or **macro** looks like a call but has its own rules for
  which parts are evaluated. Examples are `define`, `if`, `let` and `cond`.
- A **symbol** is a name used as data, written with a quote: `'car`.
- The **session** is everything you have defined since wdos started, or since
  the last `restore`.

## Typing forms

### Editing and completing symbols

- **Ctrl+Left / Ctrl+Right** move to a Lisp token's start/end, skipping spaces.
  Parentheses and quote prefixes are separate tokens; names such as `string=?`
  and `color:white` stay whole. Strings, character literals and comments are
  single lexical spans, even when unfinished.
- **Ctrl+Space** completes a symbol at an ordinary prompt (or a compiled break
  prompt). For example, `(get-internal-real-ti` becomes
  `(get-internal-real-time`. Multiple matches extend only their common prefix;
  no further common text, no matches or too many matches leave the line alone.
  There is no candidate popup or cycling.
- **Tab** always inserts a real tab, using your configured tab width; it is
  **not** completion. Arrow keys, Home/End, history and Enter keep their usual
  behavior. Escape cancels the line, as before.

Completion uses the prefix before the caret and replaces that **whole symbol**,
including its existing suffix, without touching neighboring tokens. Names are
case-sensitive. It does not complete filenames, numbers, strings, comments,
character literals, escaped/bar-quoted symbols, or continuation lines of an
unfinished multiline form. Move to a new prompt to complete again.
The current line transport is CP437-range text; a completion requiring a
character outside that range is refused rather than changing the symbol's spelling.

The candidates are copied from the live session before input starts: built-ins,
global user definitions, macros and loaded library names. Completion never
evaluates Lisp or calls a user procedure. Snapshots are transient and refreshed
after commands, loads and image restoration. Private `%` names and names with
control/format characters are excluded. Work is bounded: at most 8,192 inspected
entries, 2,048 names of 128 characters within 64 KiB, and 64 matching candidates.
If a limit or unsupported runtime prevents completion, keep typing normally.

Completion is disabled for application line reads and terminal ports; raw/general
keyboard scopes still receive Ctrl+Space and Ctrl+arrow events normally.
Some operating systems or input methods reserve Ctrl+Space, so the shortcut
cannot be guaranteed on every platform; no alternate OS shortcut is hijacked.

A form runs as soon as it is complete. If you press Enter before the closing
parenthesis, wdos waits for more without printing a prompt, so you can spread a
form over several lines:

```lisp
> (define (sum-to n)
  (if (= n 0)
      0
      (+ n (sum-to (- n 1)))))
> (sum-to 100)
5050
```

You can also put several forms on one line. Each one runs in turn:

```lisp
> (define (sq x) (* x x)) (sq 12)
144
```

### Input colors and console presentation

Editable Lisp at the ordinary prompt, compiled break prompt and restart
`value:` prompt is syntax-highlighted by default. Delimiters/quote prefixes
are cyan (blue on light backgrounds), numbers green, strings/characters
magenta and comments gray. Ordinary symbols inherit your selected foreground.
The `#;` datum-comment marker is gray; its following datum keeps ordinary
lexical colors rather than being read/evaluated by the highlighter.
The lexer handles incomplete strings and nested block comments across
continuation lines. It does not evaluate code, expand macros or discover names.
Ctrl+Space completion remains disabled on continuation lines.

Highlighting changes cells only: input, history, caret, literal tabs and submitted
source stay unchanged. It does not recolor previous output, application
`read-line`, masked input or raw/general text events. G4 composition previews
are not editable REPL source. The CP437 input/font limits still apply.
Scans are cached until text changes and bounded to 8,192 scalars each for the
unread prefix and editable line. Unsupported/oversized context falls back to
plain input rather than guessing its string/comment state.
Edits reuse the stable token prefix and rescan from a preceding safe boundary;
tokens that began in a prior string/comment use the full bounded context.
Grid-size changes retain the editor's existing cancellation behavior; CSS-only
resizes that leave the grid unchanged do not cancel input.

These boot-loaded procedures configure the **default console**, not other
display layers, ANSI strings or explicitly opened terminal controls:

```lisp
(set-console-presentation! '((syntax . #f) (diagnostics . #f)))
(reset-console-presentation!)
(console-presentation-settings)
```

The setter accepts a proper association list with unique symbol keys:
`diagnostics` and `syntax` default to `#t`, `restart-status` to `#f`, and
`palette` to an empty association list. Boolean options require exact booleans.
Unknown/duplicate keys, improper/circular lists and non-color overrides are
rejected before installation. A palette accepts unique roles `error`,
`warning`, `restart`, `abort`, `continue`, `delimiter`, `symbol`, `number`,
`string`, `character`, `comment` and `quote`, each with a canonical color:

```lisp
(set-console-presentation!
  (list (cons 'palette (list (cons 'number color:yellow)))))
```

Explicit colors remain your choices. Omitted accents adapt to the effective
background, including inverse and the focused solid backdrop; omitted symbol
colors inherit your selected foreground. Prompt segments remain untouched.
No rendering callback is accepted.

Inspection returns fresh normalized
`((diagnostics . #t) (syntax . #t) (restart-status . #f) (palette))` data by
default, with only configured palette overrides—not resolved contrast colors.
The setter copies list structure; inspection cannot mutate the installed lists.
Valid settings live under `'presentation` in symbol-keyed `*env*` and survive
images with their canonical colors. Invalid direct table edits use defaults.
Native snapshots/caches do not survive images. Reset removes only this setting.
Neither setter changes `_`. Use `/home/init.lisp` for startup choices; these are
not new `/home/.wdos.json` keys.

### If a form is left unfinished

A form that is missing its closing parenthesis keeps the prompt away. wdos is
still waiting for the rest of the form, so finish it: type the missing `)` and
press **Enter**.

```lisp
> (define (double n) (* 2 n)
  )
> (double 5)
10
```

If what you type does not make a valid form, wdos prints an error and opens the
break loop. Type `abort` to go back to the `>` prompt
([Chapter 6](06-errors-and-the-break-loop.md)).

A line that you have not submitted yet is different. Press **Escape** to throw
it away. Escape also works on a line that you started and then changed your
mind about.

### What gets printed

- **A value is printed the way `write` prints it**, so you can tell what kind
  of thing it is. Strings appear in quotes and characters as `#\a`:

  ```lisp
  > (list 1/2 "s" #\a (vector 1 2))
  (1/2 "s" #\a #(1 2))
  ```

- **Some forms print nothing.** `define` prints nothing, and so does anything
  whose value is *unspecified*. That includes the `/bin` programs such as `ls`
  and `cat`, which display their output and then answer nothing.
- **Output is not followed by a new line unless you ask for one.** `display`
  writes exactly what you give it, so the next prompt continues on the same
  line:

  ```lisp
  > (display "hi")
  hi[/]>
  ```

  Add `(newline)` when you want the line ended, or use `echo` from `/bin`,
  which ends the line for you:

  ```lisp
  > (echo "hello" 42 'world)
  hello 42 world
  ```

### Horizontal tabs

An actual tab advances to the next tab stop (eight columns by default), using blank spaces
on the screen. Stops are measured from the left edge, at columns 8, 16, 24 and
so on (counting from column 0). At the right edge, the next character wraps to
the next row.

```lisp
> (write-string (string-append "a" "\t" "c")) (newline)
a       c
```

The same stops apply to `display`, `write-char`, console files and the Tab key
while editing. A tab remains one character in the input and in files: Left,
Right, Backspace and Delete cross or remove it as one character.

A string printed by `write`, or echoed as a REPL result, still shows `\t`:
`"a\tc"`. This is the readable spelling of the tab inside the string, not
console padding. String ports and files keep the actual tab byte.

### User settings, `/home/.wdos.json`

User settings live in `/home/.wdos.json`, separate from the temporary system
boot script in `/etc`. To use **four-column** stops, make this JSON file:

```json
{
  "tab-width": 4
}
```

You can create or replace it from the prompt:

```lisp
> (call-with-output-file "/home/.wdos.json"
    (lambda (out) (display "{\"tab-width\":4}\n" out)))
> (reboot)
```

Settings are read before the prompt starts, in both evaluators and in the
browser and desktop app. Reboot after changing the file. With `tab-width` set
to 4, stops are at columns 4, 8, 12 and so on, and the example above prints
`a   c`. Set it to 8 to restore the default. The interval may be any positive
whole number.

The file belongs to whichever disk is mounted at `/home`: the app's store or
your chosen folder. It survives a reboot unless `/home` is memory only.
Changing disks during a session does not change the current settings; reboot
to read settings from the newly selected disk.

A missing file uses defaults; wdos does not create one or overwrite yours
automatically. Invalid JSON or an invalid interval prints a `config:` warning
at startup and uses the default. Unknown settings are ignored with a warning.
Settings files are limited to 16 KiB. Currently `tab-width` is the only setting.

The VM keeps its environment in the global hash table `*env*`, with **symbol
keys**, not string keys. At reboot it starts with defaults, then merges the
settings file. Inspect or override it at the prompt:

```lisp
> (hash-table-ref *env* 'tab-width)
8
> (hash-table-set! *env* 'tab-width 4)
> (write-string "a\tc") (newline)
a   c
```

Table changes immediately affect subsequent console output and editing; they
do not reflow text already printed. Deleting `tab-width`, clearing the table,
or giving it an invalid value makes the console use eight columns without
rewriting the table. Other symbols can hold your own VM environment values.
Interactive overrides last for the session; reboot reads the configuration
file again. The JSON spelling is `"tab-width"` only.

### Bitmap capacity

Set the symbol key in an initializer or at the prompt. No special configuration
file, permission dialog or restart is needed:

```lisp
(hash-table-set! *env* 'bitmap-limit 256)
(bitmap-limit)
```

The table holds the **request**, initially 64. `(bitmap-limit)` returns the
**effective limit**, not free slots: the lesser of the request and this Host’s
maximum (normally 256). Only exact integers 1 through 256 are valid. A missing
or invalid value, a string key alone, or a non-table environment selects 64
before the cap, without rewriting the table. The 32 MiB backing budget is separate.

Any executing Lisp can change this session-wide preference. It takes effect at
the next allocation or query, even in the same form. Returning to the REPL does
not undo it. Set it back to 64 or restore a previous value with `dynamic-wind`.
A saved image carries the preference, not permission to exceed the receiving
Host’s cap. Reboot starts fresh and runs the usual initialization. Direct file
launch does not implicitly run a sibling `init.lisp`; put shared setup in a
procedure called by the actual entry as well. See [Chapter 12](12-console-input-and-layers.md).

### Console position and colors

For every signature, argument range and result, including program text layers,
see [Chapter 12: Console, input and program text layers](12-console-input-and-layers.md).
The examples here introduce the same implemented API.

Console operations are available without `require`. They target the screen
even when ordinary output is redirected to a file or string port:

```lisp
(console-size)                  ; (columns rows)
(console-position)              ; (column row), zero-based
(set-console-position! 5 3)      ; clamps to the visible grid
(set-console-colors! color:white color:blue)
(display "hello")
(newline)
```

Colors affect future output, not existing text. `console-colors` returns the
selected foreground and background as two color records. Use `color=?` to
compare them; `color:transparent` selects a transparent background.
`set-console-inverse!`, `set-console-cursor-visible!` and
`set-console-cursor-blink!` require `#t` or `#f`; their queries are
`console-inverse?`, `console-cursor-visible?` and `console-cursor-blink?`.
`console-tab-width` reports the effective interval from `*env*`.

Use a scope for temporary presentation changes:

```lisp
(with-console-state
  (lambda ()
    (set-console-colors! color:yellow color:blue)
    (display "temporary style")
    42))
```

The scope returns `42` and restores the caret, colors, inverse and cursor
settings, including when it unwinds after an error or interrupt. It does not
erase text or undo environment changes. A resumable break remains inside the
scope until you continue or abort it. Restoration clamps to the new grid after
a resize. A caret column equal to the width denotes a pending wrap.

### Page pixels and text cells

`display-size` reports the drawable page in **whole CSS pixels**; `console-size`
reports its text grid in **cells**:

```lisp
(list (display-size) (console-size))
; for example: ((647 247) (80 20))
```

The extra seven pixels along the edges are not another text cell. The page
excludes the reserved toolbar inset, and its size is not multiplied by device
pixel ratio. Queries return committed measurements rather than forcing a
browser resize or layout. A hidden/minimized surface may report `(0 0)` even
though the console keeps a minimum internal `(1 1)` grid.

`display-size` delivers earlier drawing/errors without otherwise changing
caret, colors or output-port behavior. It takes no arguments. A headless host
without an actual page or text layout raises a condition rather than guessing.

In raw mode, CSS-only resizes also issue `resize` events. Their
`console-event-size` remains in cells; call `display-size` for the new pixels.
For example, `(646 246)` and `(647 247)` can have the same `(80 20)` text grid.
DPR-only changes do not change CSS coordinates.

### Drawing without moving the caret

`console-write-at!` draws a single row, clipping at the screen edges rather
than wrapping or scrolling. It expands tabs at the console's absolute stops
and rejects newline and carriage return:

```lisp
(console-write-at! 5 3 "status: ready" color:yellow color:blue)
(console-write-at! -2 4 "ABCD")   ; shows CD at columns 0 and 1
(console-clear-region! 5 3 13 1)
```

These operations leave the stream caret and selected style unchanged.
Omitted colors use the selected colors, and text honors inverse output.

Raw cells use CP437 glyph numbers and literal colors, without inverse:

```lisp
(set-console-cell! 0 5 9 color:white color:blue) ; byte 9's glyph, not a tab
(car (console-cell 0 5))                       ; 9
(console-cell -1 5)                           ; #f outside the grid
```

`console-cell` returns `(glyph foreground background)`, with two standard
color records. Use their channel accessors or `color=?` to inspect them.
Cell writes outside the grid do nothing, but arguments must still be valid.

`console-scroll!` takes a signed number of rows: positive moves text up,
negative down. It moves the caret's row with the text, clamps it to the grid
and preserves its column. Exposed cells use the selected colors after inverse;
scrolling by at least the height blanks the grid. Region dimensions must be
integers from 0 to 2147483647; zero width or height does nothing.

### Explicit terminal ports

Open `/dev/tty` or `/dev/console` with the normal port procedures. Output is
delivered immediately, rather than waiting for the port to close:

```lisp
(call-with-output-file "/dev/tty"
  (lambda (terminal)
    (console-control terminal 'set-position 0 5)
    (write-string "live output" terminal)
    (console-control terminal 'get-position)))
```

`console-control` takes an operation symbol: `get-size`, `get-position`,
`set-position`, `get-colors`, `set-colors`, `get-inverse`, `set-inverse`,
`get-cursor-visible`, `set-cursor-visible`, `get-cursor-blink`,
`set-cursor-blink`, `clear`, `clear-region`, `scroll`, `write-at`, `get-cell`
or `set-cell`. Arguments and results match the corresponding console procedures.
Queries accept either input or output terminal ports; mutations require output
access. Ordinary file ports, string ports and closed ports are rejected.

Terminal input uses the same line editor as the prompt:

```lisp
(call-with-input-file "/dev/tty" read-line)
```

Type a line and press Enter; the call returns that string. `read-char` and
`peek-char` use the accepted line's characters, including its newline.
`open-input-output-file` opens one terminal handle for both directions.
Closing any of these user ports leaves the default console alive. The
`call-with-*` and redirection scopes close terminal ports even on an error.
At a compiled Host+C break, continue resumes a waiting read; abort closes
the enclosing scope. Close live terminal ports before saving an image.

### Delivering queued drawing

Default-console mutations are batched. Queries, input waits, batch-buffer
exhaustion and completion of a prompt datum deliver earlier work automatically.
Use `console-flush` to make drawing visible before a long computation:

```lisp
(begin
  (console-write-at! 0 5 "working...")
  (console-flush)
  (let loop ((n 100000) (sum 0))
    (if (= n 0) sum (loop (- n 1) (+ sum n)))))
```

`console-flush` returns no value. A refused batch raises a condition at its
next barrier, once; no valid prefix of that batch is applied. A failed datum
delivery does not print its result or replace `_`. Output, colors, position
and tab changes keep their order. Controls on an explicitly opened terminal
port remain synchronous.

### Frames and elapsed time

Use `wait-frame` rather than a busy loop when updating an animation. It delivers
pending drawing, reports any refused batch, and waits for a page frame **after**
the request. It returns no value, so it does not replace `_`.

```lisp
(with-console-state
  (lambda ()
    (let loop ((n 0))
      (if (< n 5)
          (begin
            (console-write-at! 0 5 (number->string n))
            (wait-frame)
            (loop (+ n 1)))))))
```

A frame is not a fixed 16-millisecond sleep; it follows the page's frame loop.
Host+C can interrupt a frame wait. In the compiled debugger, continue waits
for a fresh frame and abort restores the enclosing scopes. The reference
prompt unwinds a suspended wait on interruption and retains its bounded
datum-replay budget; use the default compiled prompt for continuous animation.

The elapsed-time clock uses exact integers and does not wrap at a signed-fixnum
or 32-bit boundary. `internal-time-units-per-second` is 1000:

```lisp
(let ((start (get-internal-real-time)))
  (wait-frame)
  (/ (- (get-internal-real-time) start)
     internal-time-units-per-second))
```

This returns elapsed seconds as an exact number. It measures elapsed time, not
CPU time. Values never go backwards within a VM. The compiled worker reads a
shared page-sampled clock without round trips, so resolution follows page
sampling even though units are milliseconds. A fresh VM starts a fresh clock;
do not compare timestamps across reboots. Clock reads do not flush drawing.

### Raw keys and resize events

Use a scope to read individual keyboard events without line editing or echo:

```lisp
(with-console-input-mode 'raw
  (lambda ()
    (let ((event (console-read-event)))
      (list (console-event-kind event)
            (console-event-key event)
            (console-event-action event)
            (console-event-char event)
            (console-event-modifiers event)
            (console-event-size event)))))
```

The scope restores line mode when it returns or unwinds. `console-input-mode`
reports `line` or `raw`; scopes nest, and changing modes discards old queued
events. A resize event has kind `resize` and size `(columns rows)`. A key event
has kind `key`, action `down`, `up` or `repeat`, a stable key symbol and a
Unicode character or `#f`. Events include releases, so the first event may be
the release of Enter after submitting your form.

Key names include `left`, `right`, `up`, `down`, `enter`, `escape`, `tab`,
`space`, `f1` through `f12`, and modifier keys. Printable physical keys use
lowercase names: Shift+A is key `a` with character `#\A`. To construct a
digit or punctuation key symbol, use `string->symbol`, for example
`(console-key-down? (string->symbol "1"))`.

`console-read-event` without an argument waits. An argument of 0 polls;
a positive exact integer up to 2147483647 bounds the wait in milliseconds.
It returns `#f` on timeout and requires raw mode. `console-key-down?` reads
current held-key state without consuming an event; the compiled worker uses a
shared mirror, not a round trip. It is not a drawing-delivery barrier.

Modifiers are a list of `shift`, `ctrl`, `alt` and `meta`, in that order.
Events have no field setters; modifier and size accessors return fresh lists,
so changing a returned list does not change the event. Characters remain
Unicode even when screen output folds a glyph to `?`.

There is one input owner. To ask for a line inside a raw scope, nest:

```lisp
(with-console-input-mode 'line read-line)
```

The enclosing raw mode resumes afterwards. Reading a terminal line directly
in raw mode raises a condition; ordinary file and string ports are unaffected.
The queue holds at most 256 events, dropping the oldest on overflow. Changing
modes clears the queue; losing window focus clears queued events and held keys.

Host chords remain system controls, not raw events. Ordinary Ctrl+C and Ctrl+Z
are application keys, available for Copy and Undo. In the compiled
debugger, line input temporarily replaces raw input: continue restores raw mode,
and abort or an engine trap restores line ownership. The reference prompt
unwinds a pending raw scope on interruption rather than offering that debugger.
Images preserve event records, never live keyboard state, queued events or input
mode; a restored VM starts with normal line input.

Legacy raw has no mouse or paste events. General input supports mouse/wheel
and explicitly selected committed text; gamepads, touch and pen remain later work.
Ordinary `display`, `write` and port operations keep their existing meanings.

### General keyboard events and exact shortcuts

For new keyboard programs, `with-input-events` selects the general view of the
same input owner. Its default admits `key`, `pointer`, `wheel`, `resize` and
mandatory `recovery`; committed text/composition/native edits require explicit
text opt-in. Select just keyboard/resize when that is what your program wants.
A finite poll is:

```lisp
(with-input-events '(key resize)
  (lambda ()
    (let ((event (input-read-event 0)))
      (list (if event (input-event-kind event) #f)
            (if event (input-event-matches? event 'enter '(ctrl) 'down) #f)
            (input-key-down? 'left)))))
```

The matcher requires exactly Ctrl+Enter, not Ctrl+Shift+Enter or auto-repeat. In this
scope use `input-read-event`, not `console-read-event`; project an already-read
key/resize with `input-event-console-event` to use legacy accessors.
Recovery reports focus, scope changes or lost events so programs can reset
edge-derived state. See [General keyboard events](12-console-input-and-layers.md#general-keyboard-events)
for both scope signatures, recovery snapshots and a finite interactive inspector.
Browser/OS-reserved shortcuts are not guaranteed to reach the program.
For mouse coordinates/native wheel units and a single mixed keyboard/text/mouse
reader, see the [mixed-device loop](12-console-input-and-layers.md#mixed-device-loop).
These program captures do not change prompt editing or trusted syntax/completion.

**Host+S** invokes the page's **save image** action only at an empty compiled
top-level prompt (custom or colored prompts work too). The configured physical
Host key defaults to Right Ctrl; **Host+O** chooses/reconnects home and
**Host+C** interrupts. Host chords are captured before program input and never
become key/text events. Busy programs, application reads, debugger/continuation
prompts and half-typed lines are not interrupted or injected into by Save.
This saves a session image, not an editor document. In EDIT use **F3** to save a document.
The [isolated Host Save walkthrough](05-images.md#isolated-host-save-check)
uses a separate memory-home compiled console and a custom prompt. Never test
Restore in your working session. OS/browser-reserved chords and blocked
downloads require physical observation, not injected page-key evidence.
Ordinary application shortcuts remain generic data, subject to browser/OS
reservations. See [Images](05-images.md#the-buttons-on-the-page).

For physical acceptance use the isolated developer workflow, not your live
session. Its dashboard distinguishes a request from a **completed download**
and human hardware gestures from page-key/DOM tooling. The
[native acceptance inspector](12-console-input-and-layers.md#native-acceptance-not-automatic-certification)
uses neutral Ctrl+Enter and one TEXT insertion path; it does not override `_`,
history/tabs, trusted completion or the page's Host+S policy with an application
Save shortcut. Ordinary printed return values still update `_` normally.

### Reusing the last result

`_` holds the last value printed by the REPL:

```lisp
> (* 6 7)
42
> (+ _ 8)
50
> _
50
```

Each complete form updates it, even when several forms share a line. Errors,
blank lines and forms that answer nothing (such as `define` or `display`)
leave it unchanged. Evaluations inside a function or a loaded file do not
update it; only the result of the form typed at the prompt does. Before the
first result, `_` is unbound.

### Printed forms of values

| You type | wdos prints | What it is |
| --- | --- | --- |
| `42`, `-7` | `42`, `-7` | exact integer, of any size |
| `(/ 6 4)` | `3/2` | exact fraction, always in lowest terms |
| `1.5`, `(sqrt 2)` | `1.5`, `1.4142135623730951` | floating-point number |
| `#t`, `#f` | `#t`, `#f` | true and false. Every value except `#f` counts as true |
| `"text"` | `"text"` | string |
| `#\a`, `#\space` | `#\a`, `#\space` | character |
| `'apple` | `apple` | symbol |
| `:size` | `:size` | keyword: a symbol that evaluates to itself |
| `'(1 2 3)`, `'()` | `(1 2 3)`, `()` | list, and the empty list |
| `(vector 1 2)` | `#(1 2)` | vector |
| `car` | `#<procedure car>` | procedure |

### Color records

Colors are standard-library records, already available at the prompt:

```lisp
> (define red (color 255 0 0))
> red
#<color>
> (list (color-red red) (color-green red) (color-blue red) (color-alpha red))
(255 0 0 255)
> (color=? red (color 255 0 0))
#t
```

The optional fourth argument is alpha, from 0 (transparent) to 255 (opaque).
All four channels must be exact integers from 0 to 255. Records have no field
setters; create a new color to change one. Ordinary record equality compares
identity, so use `color=?` to compare channel values.

The CGA palette is available as `color:black`, `color:blue`, `color:green`,
`color:cyan`, `color:red`, `color:magenta`, `color:brown`, `color:light-gray`,
`color:dark-gray`, `color:light-blue`, `color:light-green`, `color:light-cyan`,
`color:light-red`, `color:light-magenta`, `color:yellow` and `color:white`.
`color:transparent` is transparent black. `(require 'color)` is harmless but
unnecessary: it does not reload the library or create a different record type.

Color records survive saved images. Constructing a color does not itself change
the screen; use `set-console-colors!` for future output, or the
[layer setters](12-console-input-and-layers.md#program-layers) for program layers.

## Keys

| Key | What it does |
| --- | --- |
| **Enter** | Submit the line |
| **Escape** | Throw away the line you are typing and show the prompt again. The line is not added to the history |
| **Backspace**, **Delete** | Delete the character before or under the cursor |
| **←**, **→**, **Home**, **End** | Move within the line |
| **Tab** | Insert a tab and advance to the next configured stop (eight columns by default). The console keeps the focus, so Tab never moves to the buttons on the page |
| **↑**, **↓** | Go back and forward through the last 64 lines you typed |
| **Ctrl+C**, **Meta+C** | Copy the editable REPL block; applications own their own Copy behavior |
| **Ctrl+V**, **Meta+V**, **Shift+Insert** | Stage native plain-text paste at a top-level/continuation REPL prompt; Enter executes |
| **Shift+Enter** | Insert a newline in a REPL block without submitting |
| **Host+O** | Choose/reconnect a folder on your computer for `/home` ([Chapter 3](03-files-and-directories.md#mounting-a-folder-from-your-computer)) |
| **Host+C** | Interrupt the running form or a waiting read ([Chapter 6](06-errors-and-the-break-loop.md#interrupting-with-hostc)) |
| **Host+S** | Save the compiled session image and download a copy at an empty top-level prompt; busy input is untouched ([Chapter 5](05-images.md#the-buttons-on-the-page)) |

**Right Ctrl** is the *host key*. While you hold it, the key you press goes to
the page, not to the program that is running, so every other Ctrl key stays
free for programs. **Host+C** interrupts; ordinary **Ctrl+C** does not. Host is configurable;
these commands use your chosen physical key, not always Right Ctrl.

If your keyboard has no Right Ctrl, choose another host key. Click **host
key** at the bottom left of the page, then press the key you want, such as
**Right Alt** or **Menu**. **Escape** keeps the key you have. A key that types
a character can't be the host key, and neither can keys programs need, such as
Left Ctrl, either Shift, Enter, Tab, Escape, Backspace, Space and the arrows. wdos remembers your choice, and the keys in
this manual then mean your key wherever they say Right Ctrl.

Next to **host key** is the **reboot** menu, which restarts the machine or
stops it without typing. Its **reboot** item does what `(reboot)` does, and
works even while a program is running. Its **shut down** item types `(exit)` at
the prompt, as the image buttons type their calls, so the console shows the line
that stopped the machine. [Ending a session](#ending-a-session) explains both.

## Copying and pasting at the REPL

At a top-level or continuation prompt, **Ctrl+V**, **Meta+V** or **Shift+Insert**
uses the native plain-text paste event. The entire block is staged at the caret,
including multiple lines. **Nothing runs until you press Enter.** Review and edit
it first; **Shift+Enter** inserts a newline and **Escape** cancels the staged input
without adding it to history. Escape at a continuation keeps the REPL's already
submitted incomplete form, just as cancelling an ordinary continuation line does.
**Host+C**, not ordinary Ctrl+C, is interruption.

For example, copy these forms as one block, paste, then press Enter:

```lisp
(define paste-count 0)
; this comment keeps its newline
(set! paste-count (+ paste-count 1))
(display "PASTE_ONCE")
(+ 2 3)
```

The last result is `5`, and `(list paste-count _)` then returns `(1 5)`.
Each datum runs once through the normal reader; incomplete forms wait at a
continuation prompt. Newlines inside strings and after comments are retained.
Pasted trailing forms never become answers to a running program's `read-line`.
Paste is not available in application line/raw input or the debugger.

The complete editable block is limited to **4096 UTF-8 bytes** and **65536 visual
cells**, including any existing typed text. CRLF and lone CR become LF; tabs and
valid Unicode are retained. NUL, invalid Unicode and other control characters
refuse atomically with a visible status, never a truncated prefix. Unsupported
font glyphs display as `?` without changing the Lisp data. Large blocks scroll
through a bounded viewport: Left/Right edit across lines, Home/End reach the
block's ends, and Up/Down recall accepted blocks as one history entry.

**Ctrl+C/Meta+C** copies the whole editable REPL block, not printed canvas output
or a selected region. Empty input leaves the clipboard unchanged. These shortcuts
use supplied native clipboard events, not background clipboard reads or the
browser API's separate permission/action relay. Other editable page controls
retain their normal copy/paste behavior. No REPL IME or selection editor is implied.

The block is transient: closing the read, resizing, rebooting or halting discards
unsubmitted input under the existing line-input rules. Blur/focus alone preserves
the draft. For longer code, use a file and `load` it
([Chapter 4](04-source-files.md)).

Paste/Copy feedback now uses timed
[system toasts](12-console-input-and-layers.md#system-toasts) inside the canvas,
not a REPL-specific HTML banner. It does not change your input or take focus.

## Definitions last for the whole session

A name you `define` stays defined until you redefine it, `restore` an image, or
reload the page. Procedures can use names that you define later, so you can
write definitions in any order.

You can also redefine built-in names. A definition of your own `car` replaces
the built-in for your code. The system's own libraries keep using the original,
so they don't break.

## Getting help at the prompt

Every built-in name has documentation. The first line is the call form, and the
rest describes what it does:

```lisp
> (documentation 'car)
"(car pair)\nThe first element of pair."
> (display (documentation 'map))
(map proc list)
A new list of the results of calling proc on each element of list.
> (documentation-category 'map)
"Lists"
> (documentation-categories)
("Special forms" "Derived forms" "Equality and types" "Numbers" "Colors" "Lists" ...)
```

Wrap `documentation` in `display` to read the text without the quotes and the
`\n`. The same text, grouped by category, is in the
[glossary](08-glossary.md).

### Documenting your own procedures

If the first thing in a procedure's body is a string, and at least one more
form follows it, that string is the procedure's documentation. By convention
its first line is the call form:

```lisp
> (define (greet name)
    "(greet name)
Says hello to name."
    (string-append "Hello, " name "!"))
> (documentation 'greet)
"(greet name)\nSays hello to name."
```

`(procedure-documentation greet)` does the same lookup, given the procedure
itself rather than its name.

## About the language

wdos's Lisp is cog-lisp's. If you know Scheme, most of it will be familiar:
`define`, `lambda`, `let`, named `let`, `cond`, `case`, `do`, tail calls that
use no stack, `syntax-rules` macros, `call-with-output-file` and the rest. It
differs from standard Scheme in a few ways:

- **Common Lisp conditions and restarts.** Errors don't unwind the stack
  before handlers run, and `restart-case`, `invoke-restart`, `use-value` and
  `store-value` are built in ([Chapter 6](06-errors-and-the-break-loop.md)).
- **Extras:** hash tables, records (`define-record-type`), multiple values,
  parameters (`make-parameter`, `parameterize`), `gensym`, `define-macro`,
  `format` with Common Lisp
  directives, JSON (`json-read`, `json-write`), and *setters*, so that
  `(set! (car x) 1)` and `(set! (vector-ref v 0) 1)` work.
- **Not included:** `call/cc`, bytevectors and promises.
- **Keywords** such as `:output-file` evaluate to themselves, as in Common
  Lisp.
- **More Common Lisp:** `(require 'cl)` adds `defun`, `setf`, `dolist`,
  `handler-case`, `unwind-protect` and other Common Lisp names
  ([glossary](08-glossary.md#not-listed-here)).

When this manual and a Scheme or Common Lisp book disagree, wdos does what the
manual says. When the manual doesn't cover something, wdos aims to do what
Common Lisp would.

## Ending a session

`(exit)` stops the Lisp machine and closes the console window in Tauri.
In a browser the tab stays open, but the console no longer accepts input.
Relaunch Tauri or reload the browser page to start a new session. Your `/home`
files and saved images are kept; unsaved definitions are not automatically saved.

`(reboot)` restarts the machine instead. The page loads again, the kernel and
`/etc/init.lisp` run from the top, and the banner appears as it did at the
start. `/home` keeps its files, and any image you saved is still there. `/tmp`
and everything else in memory starts over, so a definition you have not saved is
gone.

```lisp
> (reboot)
```

The console clears as the page loads again. Give it a moment, then the banner
and the `>` prompt are back.
