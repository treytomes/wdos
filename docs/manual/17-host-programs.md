# Host programs

The desktop app can run the computer's own programs, such as `sort`, `git`
or a compiler, behind **`/dev/proc`**. The `proc` library turns the device's
files into a few calls: run a program and take its output as a string, or
start one and talk to it through ports while it runs. This chapter covers
allowing a program, running one, failures, long-running programs, and the
files underneath.

## What you need

Use the **Tauri desktop app and its default compiled Lisp evaluator**. The
browser/PWA has no `/dev/proc`, as it has no `/dev/sql`: a web page cannot
start programs. The JavaScript reference evaluator cannot hold a run, which
needs `open-input-output-file`.

```lisp
(require 'proc)
```

Requiring the library defines its procedures; it starts nothing. The examples
below continue from one another, as one session: save them in a file and use
`(run-file "/home/program-demo.lisp")`, or type their forms at the prompt.

## Allowing a program

A program is asked for by its **name**, such as `"sort"`, never by a path. The
app looks the name up on the computer's `PATH`, as a command prompt does, and
the first time a name is asked for it shows a dialog naming the program it
found, with **Allow** and **Don't allow**. The answer is kept in
`programs.json`, in the app's settings folder beside `disks.json`, so it is
asked once; to change your mind, edit or delete that file while the app is
closed. A name is 1 to 64 letters, digits, `.`, `-` and `_`, and is folded to
lower case.

Two kinds of name are refused without asking: a name found nowhere on `PATH`,
and a name that is a script, such as a `.bat` or `.cmd` file, rather than a
program. If a program allowed earlier has moved or gone, it is refused until
`programs.json` says where it is now.

## Running a program

```lisp
;; program-example: first
(require 'proc)
(display (run-program/input "pear\napple\nfig\n" "sort"))
```

prints:

```text
apple
fig
pear
```

`run-program` takes the program's name and then its **arguments**, each a
string, and answers everything the program wrote to its output, as one
string, once it has ended. `run-program/input` takes a string first, which the
program reads as its standard input; with `run-program`, the program reads
none. Programs written for Windows usually end their lines with a carriage
return and a line feed, so a string they write may hold `\r` before each
`\n`.

The program is started **directly, with no shell**: each argument is passed
to it as it is, spaces, quotes, `;` and `|` included. There are no pipes, no
redirections and no wildcards, and batch files cannot be run. To run a
command prompt's built-in command, such as `dir`, write the Lisp instead:
`directory-list` is the same thing.

A program starts in **the folder `/home` is pointed at** (host+O, chapter 3),
so files your Lisp writes under `/home` are the files the program sees by the
same name:

```lisp
;; program-example: files
(call-with-output-file "/home/fruit.txt"
  (lambda (out) (write-string "plum\ncherry\n" out)))
(display (run-program "sort" "fruit.txt"))
```

prints:

```text
cherry
plum
```

While `/home` is the app's own store rather than a folder on disk, there is
nowhere for a program to start, and starting one is an error that says so.

## When a program fails

A program says it succeeded by exiting with **code 0**. Any other code makes
`run-program` an error, whose message gives the name, the code and what the
program wrote to its error output; the error's irritants are the code and the
whole error output.

```lisp
;; program-example: failing
(define why
  (guard (e ((error-object? e) (error-object-message e)))
    (run-program "sort" "no-such-file.txt")))
```

Here `why` holds a message such as `run-program: sort exited with 2: The
system cannot find the file specified.`, its code and words those of the
computer's `sort`.

A program that is not allowed is an error that says so before anything runs:

```lisp
;; program-example: refused
(define refusal
  (guard (e ((error-object? e) (error-object-message e)))
    (run-program "hostname")))
```

Once you have chosen **Don't allow** for `hostname`, `refusal` holds
`run-program: hostname: hostname is not allowed to run`, followed by where
`programs.json` is. A name found nowhere says `no such program on PATH`, and
a script says it is a script only a shell can run.

## Talking to a running program

`process-start` takes the same name and arguments, starts the program and
answers a **process** at once, without waiting for it to end. Its standard
input, output and error output are ports:

- `(process-input p)` writes to the program; each write reaches it at once.
  Close the port when the program should read the end of its input.
- `(process-output p)` reads what the program writes, as it writes it, and
  reaches its end when the program closes its output.
- `(process-error p)` reads its error output the same way.

```lisp
;; program-example: process
(define p (process-start "sort"))
(display (process? p))
(newline)
(write-string "pear\napple\n" (process-input p))
(close-port (process-input p))
(display (read-line (process-output p)))
(newline)
(display (process-wait p))
(newline)
(process-close p)
```

prints:

```text
#t
apple
0
```

`process-wait` waits until the program has ended and answers its **exit
code**, or `#f` if it was killed. `process-name` answers the name it was
started by, and `process?` is true of a process and nothing else. `process-close` closes the ports and lets the run go; **a program
still running when its process is closed is killed**, so a program never
outlives the code that started it unseen. Closing the app, too, kills every
program it started.

`sort` cannot sort until it has read all of its input, so the next one waits
for input that never comes, until it is killed:

```lisp
;; program-example: kill
(define q (process-start "sort"))
(process-kill q)
(display (process-wait q))
(newline)
(process-close q)
```

prints:

```text
#f
```

`process-kill` stops the program and any program it started in turn. Its
output reaches its end, and `process-wait` answers `#f`.

A program that writes a lot of output waits for it to be read, so read
`process-output` as you go rather than waiting first. Its error output is
kept for you meanwhile, up to 4 MiB, so reading the output to its end and
then the error output, as `run-program` does, never leaves a program stuck.

At most **sixteen** runs may be open at once.

## The files underneath

The library is made only of `/dev/proc`'s files (docs/fs.md, "The program
device"), so a program can do the same by hand. Opening `/dev/proc/clone`
makes a run folder and reads its number; `program` and `arg` lines written to
it say what to run; `stdin` takes its input; opening `stdout` starts the
program and reads its output; `stderr` reads its error output, and `wait`
reads how it ended once it has.

```lisp
;; program-example: by-hand
(define ctl (open-input-output-file "/dev/proc/clone"))
(define dir (string-append "/dev/proc/" (number->string (read ctl)) "/"))
(write-string "program sort\n" ctl)
(call-with-output-file (string-append dir "stdin")
  (lambda (out) (write-string "b-side\na-side\n" out)))
(call-with-input-file (string-append dir "stdout")
  (lambda (in) (display (read-line in)) (newline)))
(display (call-with-input-file (string-append dir "wait") read-line))
(newline)
(close-port ctl)
```

prints:

```text
a-side
exit 0
```

`status` reads how the run stands now: `ready`, `running`, `exit` and the
code, `killed`, or `error` and why it did not start. A `kill` line written to
`ctl` kills the program. The run lives while any of its files is open, and
closing `ctl` here lets it go.

## Limits and what is not here

- Input written before a program starts is at most **4 MiB**; after it starts,
  input goes straight to the program.
- There is no shell, no pipe between two programs and no environment of your
  own: a program gets the app's environment.
- A program's window, if it opens one, is its own: there is no way to drive a
  program that waits on its own keyboard rather than its standard input.
- A restored image has no runs: start them again after `restore`.
