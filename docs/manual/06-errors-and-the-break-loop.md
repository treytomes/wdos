# 6. Errors, the break loop and interrupting

wdos handles errors the way Common Lisp does. An error doesn't throw you back
to the prompt and discard what was happening. It **pauses** the computation and
opens a prompt *inside* it, where you can look around, then decide how to
continue.

On screen, a break prompt includes the directory and level, such as
`[/home]1>` or `[/home]2>`. Its accent is yellow on dark backgrounds and red on
light ones, distinct from the ordinary prompt. Colors and inverse are restored
before editing or continuing the paused computation. Examples below omit the
directory label.

A script-selected prompt keeps its configured segments and adds the level to
its marker: for example, `projects:~1$ ` and `projects:~2$ `. Restart selection,
`continue`, and `abort` work exactly as below; presentation does not replace
the debugger or introduce a second input editor.

The compiled break prompt also supports [Ctrl+Space symbol completion](02-the-prompt.md#editing-and-completing-symbols).
Its snapshot lists global bindings, not the paused procedure's lexical locals or
restart choices. Completing does not evaluate a form or choose a restart.

The default compiled evaluator has the resumable debugger described here.
The reference evaluator (`?kernel=cog`) reports errors and available restart
names, then returns to its ordinary prompt; it does not keep a nested break loop.

## Reading an error

System reports now color their existing text: the `error:` prefix is red,
interrupt warnings yellow/brown, and restart labels/numbers/names cyan/blue.
The words, numbering, line breaks and partial-output behavior are unchanged.
Colors supplement the labels; they do not select a restart. Reports target the
default console even inside redirected application output, restore selected
colors/inverse without rewinding the caret, and fall back to the same plain
text when presentation controls fail. Ordinary `display` text—even
`"error: fake"`—and strings returned by `condition-report` retain your style.
A handled condition does not become a debugger report.

See [console presentation settings](02-the-prompt.md#input-colors-and-console-presentation)
to disable colors or override the palette. Extra status text is **off by
default**. To opt in:

```lisp
(set-console-presentation! '((restart-status . #t)))
```

After an actual compiled REPL-owned restart reaches its destination, this can
print `aborted break 1` or `continued break 1`, naming the level left. Nested
levels retain their existing prompts and restart order. Internal `(abort)`,
application restarts, cancelled/invalid choices, normal exit and reboot do not
claim a successful debugger action. A reporting-capability fallback omits these
optional notices. The reference evaluator still reports then unwinds; this
setting does not give it a resumable debugger.
Setting `diagnostics` to `#f` also suppresses optional status notices.
Restart-status identity bookkeeping is bounded to 256 active debugger targets;
deeper/untracked targets omit optional notices rather than guess a level.

```lisp
> (car 5)
error: car: not a pair: 5
restarts: [0] abort
1>
```

- `error:` is followed by what went wrong. It usually names the procedure that
  complained (`car`) and the value it was given (`5`).
- `restarts:` lists the ways to continue from here, numbered.
- `1>` is the **break loop**'s prompt. The number is the level: how many
  errors deep you are.

## Choosing a restart

At a break prompt, type a restart's **number** or its **name**:

```lisp
> (car 5)
error: car: not a pair: 5
restarts: [0] abort
1> abort
>
```

`abort` gives up on the computation and goes back one level. Here, that is the
top-level `>` prompt.

Some errors offer more than `abort`. A name that isn't defined offers to
supply a value:

```lisp
> (* 2 missing)
error: unbound variable: missing
restarts: [0] use-value [1] store-value [2] abort
1> use-value
value: 21
42
```

- **`use-value`** asks for a value to use *this once*. The computation goes on
  as if `missing` had been `21`, and the original form finishes with `42`.
- **`store-value`** asks for a value and also *defines* `missing` with it, so
  that later uses of the name work too.

At the `value:` prompt, the line you type is evaluated, so it can be any form,
such as `(+ 20 1)`, not just a number.

## Looking around before you choose

Anything at a break prompt that isn't a restart is evaluated as a form, inside
the paused computation. You can inspect variables, call procedures, or define
the missing procedure before choosing `use-value`:

```lisp
> (define n 0)
> (let loop () (set! n (+ n 1)) (loop))
error: interrupted
restarts: [0] continue [1] abort
1> (> n 0)
#t
1> continue
error: interrupted
restarts: [0] continue [1] abort
1> abort
>
```

Here the loop was interrupted with **Host+C** and inspected. `continue` let it
run on, and after a second Host+C, `abort` stopped it.

## Errors inside errors

An error in a form you type at a break opens the next level, `2>`. The list
grows with an `abort` for each level, innermost first, so `abort` climbs back
one level at a time:

```lisp
> (car '())
error: car: not a pair: ()
restarts: [0] abort
1> (vector-ref (vector 1 2) 5)
error: vector-ref: index 5 out of range for a vector of length 2
restarts: [0] abort [1] abort
2> abort
1> abort
>
```

Typing `(abort)` as a form ends just that form and keeps you at the same
level.

## Interrupting with Host+C

**Host** is Right Ctrl by default, so the default interrupt is **Right Ctrl+C**.
If your keyboard lacks that key, choose another using the page's **host key**
control (for example Menu or Insert). The chosen physical Host key is reserved
for the page; ordinary **Ctrl+C** and **Ctrl+Z** remain application Copy/Undo keys.
This does not create selection or clipboard behavior in applications that lack it.
The headless command-line runner still uses terminal **Ctrl+C/SIGINT** to cancel.

wdos does not stop a loop for you: one that never ends runs until you stop it.
A recursion stops only when it runs out of room, as
[the next section](#deep-recursion-and-stack-overflow) describes. Press
**Host+C** while a form is running:

```
error: interrupted
restarts: [0] continue [1] abort
1>
```

- **`continue`** resumes the computation exactly where it stopped.
- **`abort`** abandons it. Cleanup code (the *after* part of `dynamic-wind`)
  still runs on the way out.

Host+C also stops a form that waits for a line. The break loop opens where the
read stands, and `continue` reads a line again ([Chapter 3](03-files-and-directories.md#writing-to-the-screen)).

It also interrupts raw event and frame waits. The compiled debugger temporarily
owns line input; continue restores the saved raw subscription, with a
`scope-return` recovery for general input, or requests a fresh future frame.
Abort unwinds scopes; a native engine trap restores line ownership. The reference
evaluator instead unwinds a pending input scope without a resumable debugger.
See [input recovery](12-console-input-and-layers.md#recovery-focus-and-interruption)
and [frame waits](12-console-input-and-layers.md#delivery-frames-and-page-size).

Host+C does nothing at an idle prompt. Ordinary Ctrl+C does not interrupt, and
browser-selected text retains its normal Copy shortcut. Your own error handlers never see an interrupt, so a
`guard` can't swallow it.

## Deep recursion and stack overflow

A call's frame is kept in the machine's memory, not on the engine's stack, so a
recursion that is *not* in tail position can nest a million calls and answer:

```lisp
> (define (depth n) (if (= n 0) 0 (+ 1 (depth (- n 1)))))
> (depth 100000)
100000
> (depth 1000000)
1000000
```

A recursion that never ends is still stopped for you. The machine counts the
calls it holds, and past about 2,666,000 of them, for a procedure that keeps one
value live, it raises:

```lisp
> (define (down n) (+ 1 (down (+ n 1))))
> (down 0)
error: stack overflow
>
```

The session keeps every definition and returns straight to the `>` prompt. The
reference prompt, `?kernel=cog`, runs on the engine's own stack instead, so a
recursion there overflows at a small fraction of that depth.

Calls in **tail position** need no frame at all. So a loop written as `named
let`, `do`, or recursion whose last act is the call runs in constant space for
any n:

```lisp
;; Tail recursive: runs in constant space for any n.
(define (sum-to n)
  (let loop ((i n) (total 0))
    (if (= i 0) total (loop (- i 1) (+ total i)))))
```

## Handling errors in your own code

### Raising an error

`(error message irritant ...)` raises an error. The irritants are the values
that explain it, and they are shown after the message:

```lisp
> (error "it broke:" 42)
error: it broke: 42
```

### Catching with `guard`

`guard` catches what is raised in its body. Each clause is written like a
`cond` clause. If no clause matches, the condition carries on outward
unhandled:

```lisp
> (guard (e ((error-object? e) (error-object-message e)))
    (error "it broke:" 42))
"it broke:"
> (guard (e ((string? e) (string-append "caught " e)))
    (raise "a string"))
"caught a string"
> (guard (e ((file-error? e) (condition-report e)))
    (cat "/missing.txt"))
"call-with-input-file: file not found: /missing.txt"
```

- `(error-object-message e)` and `(error-object-irritants e)` take an error
  apart.
- `(condition-report e)` gives the full text the prompt would print.
- `error-object?`, `file-error?` and `read-error?` test what kind of error it
  is.
- `raise` can raise any value, not only error objects.

### Offering restarts with `restart-case`

A procedure can offer its callers ways to recover, without deciding for them:

```lisp
> (define (safe-div a b)
    (restart-case
      (if (= b 0) (error "division by zero:" a) (/ a b))
      (use-value (v) v)))
> (safe-div 10 4)
5/2
> (safe-div 10 0)
error: division by zero: 10
restarts: [0] use-value [1] abort
1> use-value
value: 0
0
```

A program can choose the restart itself, from a handler. A handler runs
*before* anything is unwound, so the restart is still there to invoke:

```lisp
> (with-exception-handler
    (lambda (c) (invoke-restart 'use-value 99))
    (lambda () (safe-div 1 0)))
99
```

With `(require 'cl)` you can write the same thing with Common Lisp's
`handler-case`, `handler-bind`, `ignore-errors` and `unwind-protect`.

### Cleaning up with `dynamic-wind`

`(dynamic-wind before thunk after)` makes sure `after` runs however `thunk` is
left: normally, through an error, or by a restart:

```lisp
> (dynamic-wind (lambda () (display "in "))
                (lambda () (error "oops"))
                (lambda () (display "out ")))
in error: oops
restarts: [0] abort
1> abort
out >
```

`after` ran when the `abort` restart unwound the computation, not when the
error was raised. In wdos, handlers and the break loop run while the
computation is still in place.

## The words in error messages

wdos uses the same wording as cog-lisp, so errors are predictable:

| Message | Meaning |
| --- | --- |
| `unbound variable: x` | Nothing is defined with the name `x` |
| `car: not a pair: 5` | A procedure was given a value of the wrong kind |
| `vector-ref: index 5 out of range for a vector of length 2` | An index past the end |
| `file not found: /path` | No such file or directory |
| `interrupted` | You pressed Host+C |
| `stack overflow` | Recursion too deep; see above |
