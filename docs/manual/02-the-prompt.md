# 2. The prompt

The `>` prompt is a Lisp REPL: it **r**eads a form, **e**valuates it,
**p**rints the value and **l**oops back for the next one. It's the only shell
wdos has, so you do all your work through it.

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
  hi>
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

## Keys

| Key | What it does |
| --- | --- |
| **Enter** | Submit the line |
| **Escape** | Throw away the line you are typing and show the prompt again. The line is not added to the history |
| **Backspace**, **Delete** | Delete the character before or under the cursor |
| **←**, **→**, **Home**, **End** | Move within the line |
| **Tab** | Insert a tab and advance to the next configured stop (eight columns by default). The console keeps the focus, so Tab never moves to the buttons on the page |
| **↑**, **↓** | Go back and forward through the last 64 lines you typed |
| **Ctrl+C** | Interrupt the form that is running, or leave a read that waits for a line ([Chapter 6](06-errors-and-the-break-loop.md#interrupting-with-ctrlc)) |
| **Right Ctrl+O** | Choose a folder on your computer for `/home` ([Chapter 3](03-files-and-directories.md#mounting-a-folder-from-your-computer)) |

**Right Ctrl** is the *host key*. While you hold it, the key you press goes to
the page, not to the program that is running, so every other Ctrl key stays
free for programs. **Right Ctrl+C** interrupts, as **Ctrl+C** does.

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

You can't paste into the console yet. To bring in a long piece of code, put it
in a file and `load` it ([Chapter 4](04-source-files.md)).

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
("Special forms" "Derived forms" "Equality and types" "Numbers" "Lists" ...)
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

`(exit)` stops the Lisp machine, and the console no longer accepts input.
Reload the page to start a new session. Your `/home` files and saved images are
kept.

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
