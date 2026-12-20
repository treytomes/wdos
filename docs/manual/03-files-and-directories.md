# 3. Files and directories

## One tree, rooted at `/`

wdos has a single tree of folders, as on Unix. There are no drive letters. A
path starts at `/` and uses forward slashes, such as `/home/notes.txt`.

- **Names are case-sensitive.** `/home/Notes.txt` and `/home/notes.txt` are two
  different files.
- **Leading `~` means `/home`.** `(cd "~")` enters your virtual home, and
  `"~/notes.txt"` names `/home/notes.txt`, regardless of the current directory
  or the native folder mounted there. Only exact `~` and leading `~/` expand:
  `~name`, `/tmp/~` and `a/~/b` are literal names.
- **Other paths that don't start with `/` are relative to the current directory.**
  `.` means the current directory and `..` its parent. `..` at `/` stays at
  `/`.
- A name can be up to 255 bytes long.

Home expansion happens before resolving separators, `.` and `..`: `"~//notes.txt"`
names `/home/notes.txt`, while `"~/../etc/init.lisp"` names the read-only system
file `/etc/init.lisp`. It changes no permissions. This shorthand applies to
filesystem path arguments, not ordinary strings passed to `display` or string
procedures, and not URLs.

## The map

| Path | What it is | Survives a reload? |
| --- | --- | --- |
| `/etc` | Read-only system settings. `/etc/init.lisp` is the boot script | No: rebuilt each start |
| `/bin` | Read-only programs: `ls`, `cat`, `cp` and the rest | No: rebuilt each start |
| `/lib` | Read-only Lisp libraries and built-in documentation | No: rebuilt each start |
| `/usr/examples` | Read-only example programs, one topic each; `load` definitions or `run-file` guarded demos | No: rebuilt each start |
| `/home` | **Your files**: the browser's storage for this site, or a folder on your computer that you chose ([below](#mounting-a-folder-from-your-computer)) | **Yes**, unless the boot line says `memory only` |
| `/home/.wdos.json` | [User settings](02-the-prompt.md#user-settings-homewdosjson), including the tab-stop interval | Yes, on a persistent `/home` disk |
| `/home/init.lisp` | Optional Lisp session initialization ([below](#session-initialization)) | Yes, on a persistent `/home` disk |
| `/tmp` | Writable scratch space, in memory; empty after reboot | No |
| `/dev/console`, `/dev/tty` | The terminal: live output, line-edited input and handle controls | — |
| `/dev/null` | Discards whatever is written to it. Reading it gives end of file | — |
| `/dev/db/<key>` | A small value kept under a name, in the browser's local storage | Yes |
| `/mnt/host` | Desktop app only: a folder on your computer's disk | Yes: they are on your disk |
| `/dev/net/<host>/<path>` | Desktop app only: reads a URL as a file | — |
| `/dev/sql` | Desktop app only: SQLite databases, kept in the app's data folder | Yes |
| `/dev/proc` | Desktop app only: the computer's own programs, once you allow them ([Chapter 17](17-host-programs.md)) | — |

## What you can change

Ordinary files and directories are editable only **inside `/home`, `/tmp`, and
the mounted `/mnt/host` folder**. Everything else is read-only. You can read,
copy and load system files, but writing, truncating, creating or deleting them
raises a file error saying `read-only filesystem`. Copy a system program into
`/home` before editing your own version.

Mount points themselves are protected: you cannot delete `/home`, `/tmp`,
`/mnt/host`, `/dev`, or `/`. Paths are checked after resolving `.` and `..`, so
`/home/../etc/init.lisp` is still a protected system file.

Devices are different from ordinary files. Writes to `/dev/console`,
`/dev/tty`, `/dev/null` and the network or records devices still perform their
normal I/O operations. You cannot create or delete device entries—not even
`/dev/console`. Deleting a record under `/dev/db` removes that record, not the
device.

`/tmp` is the session's ephemeral storage. Use it for scratch files and temporary
compiled modules; reboot discards its contents. Use `/home` for anything you
want to keep. Unlike a multi-user Linux `/tmp`, it needs no sticky bit: there is
one user's session, with no other users' temporary files to protect.

So:

- **Keep work you care about in `/home`, or in a folder you have mounted.**
- **`/etc`, `/bin`, `/lib` and `/usr` are read-only.** Keep customized copies
  under `/home`; an image cannot override the system's files.
- `/home` belongs to the site you loaded wdos from. A copy served from
  `localhost` has a different `/home` from the one on `treytomes.github.io`.

**A mount point is a folder in the tree it hangs off.** `(ls "/")` shows
`home/`, `tmp/` and `dev/` beside `etc/`, `bin/`, `lib/` and `usr/`, and `cd`
goes into each one. The folder itself stays empty: what you see inside it is what
is mounted there, not what the folder holds. `/mnt` is made the same way, so it
appears in `/` as soon as a folder is mounted at `/mnt/host`. In the desktop app
it is there from the start.

## Session initialization

Put your own forms in `/home/init.lisp` to define helpers, change `*env*`, or
customize the terminal. wdos loads this file once at boot (including reboot),
after its standard libraries, user settings and system programs, before the
fresh prompt. It does not create the file; a missing file is skipped quietly.
This is separate from the read-only system boot script `/etc/init.lisp`.

Boot and reboot start in `/home` when it is available, even without an
`init.lisp`. This happens before your script loads, so the script can choose
another current directory. Changing the mounted home disk in a live session
does not automatically move you out of your current directory.

Choosing a different home disk also loads that disk's `init.lisp` in the
**existing session**, without rebooting or clearing definitions. If a program
is running or input is partly typed, initialization waits for a safe, empty
top-level prompt. Several pending disk changes load only the current disk;
cancelled or failed choices do not initialize anything.

The forms run through ordinary `load`, with normal filesystem permissions.
For example:

```lisp
(load "helpers.lisp") ; a sibling of init.lisp
(define (hello) (display "Hello!\n"))
(hash-table-set! *env* 'tab-width 4)
```

Definitions and settings remain in the session. Relative loads resolve from
the loading file, and an explicit `change-directory` is not undone. Errors
use the normal Lisp error reporting (and the compiled debugger); correct the
file and load it again, or reboot. There is no extra call to an `init` procedure.

Prompts with a dynamic `home-source` segment use the mounted disk's cached source
label, updated before initialization even when `init.lisp` is absent. A desktop
folder shows its actual native path when available; a browser-chosen folder can
show only its name, not an absolute computer path. The built-in store is labeled
`OPFS` (with its origin when known), or `memory` when persistence is unavailable.
This is transient mount information, not a setting saved in an image. Rendering
the prompt does not read the disk.

## Writing to the screen

Use **`(clear)`**, or its canonical form **`(console-clear!)`**, to clear the
console and move its caret to the top-left:

```lisp
> (clear)
>
```

The next prompt is at the top of the cleared screen. Definitions, files, the
current directory, command history, `_` and `*env*` are unchanged. This clears
the console's text, not other graphics layers.

`clear` flushes earlier output before clearing, so output buffered in the same
form does not reappear afterwards:

```lisp
> (display "old") (clear) (display "new") (newline)
new
>
```

It uses a control operation on a private `/dev/console` terminal handle.
`/dev/tty` is the same terminal under the conventional Unix name. The old
`/dev/console-ctl` and `/dev/tty-ctl` devices have been removed: writing the
string `clear` to the console now simply prints that text.

No ANSI escape sequences or CP437 glyphs are repurposed. Public
`console-control` on a live terminal port provides dimensions, caret/style,
clearing, positioned drawing, cells and scrolling. See
[Chapter 2](02-the-prompt.md#explicit-terminal-ports).

`/dev/console` and `/dev/tty` are the screen. They are one device with two
names: `console` is wdos's own, and `tty` is the name a Unix program looks for.
Writing to either prints at the caret, which is where the prompt is.

A program prints with `display`, `write` or `write-string`, and those already go
to the screen. The names matter when a program's output goes somewhere else,
such as a file:

```lisp
> (with-output-to-file "/home/log.txt"
    (lambda ()
      (display "step one\n")
      (with-output-to-file "/dev/console" (lambda () (display "working...")))))
working...> (cat "/home/log.txt")
step one
```

The file holds `step one`, and the screen says `working...` while the form runs.
`display` writes no line break, so `working...` ends where the prompt begins.
Add `\n`, or call `(newline)`, to end a line.

The two names need no setup. They are there in the browser and in the desktop
app, and a missing one cannot happen.

You can read either name through a live input port. It uses the prompt's line
editor and waits for a line:

```lisp
> (call-with-input-file "/dev/tty" read-line)
hello
"hello"
```

Output ports write immediately. Closing a user terminal port does not close
the default console; `call-with-*` closes its port on return or unwinding.
Do not use `cat` to ask for one line: it reads until end of file, whereas a
terminal remains available for more input.
Inside a raw-input scope, explicitly nest line mode before reading a terminal
port; see [Chapter 2](02-the-prompt.md#raw-keys-and-resize-events).

The keyboard belongs to the prompt. To ask a person for a line, read with no
port: the line editor opens where the program printed, and the line typed there
is the line the program reads.

```lisp
> (display "Name? ") (read-line)
Name? ada
"ada"
```

`read-line` answers the line without its line break. Enter alone answers `""`.
`read-char` and `peek-char` take their characters from the same line, one at a
time, and `(char-ready?)` is false at the prompt until a line is typed.

Press **Host+C** to stop waiting for a line: the break loop opens where the read
stands, and `continue` reads a line again.

For individual key presses/releases/repeats and held keys, select a scoped raw
view: [legacy console input](12-console-input-and-layers.md#raw-input) or
[general keyboard events](12-console-input-and-layers.md#general-keyboard-events).
The general view also reports recovery; neither view competes with the editor.
Mouse/wheel and opt-in text/composition/native replacement use that same general
reader, not additional ports or a separate input owner. See the finite
[mixed-device loop](12-console-input-and-layers.md#mixed-device-loop).

Ordinary output uses the caret and selected console colors. Lisp can also
select colors and draw positioned text or raw cells without moving the caret;
see [drawing](12-console-input-and-layers.md#drawing). Program-owned text layers
are available too. `demo.html` demonstrates host graphics modes, not a promise
that pixel, sprite or tile APIs are available from Lisp.

## The current directory

```lisp
> (pwd)
/home
> (cd "/home")
"/home"
> (cd "..")
"/"
> (cd)
"/"
```

`cd` with no argument returns to `/`. `cd` answers the directory it moved to,
which is why the path appears in quotes. In your own code, use
`(current-directory)` and `(change-directory path)`, which `pwd` and `cd` are
built on.

## The programs in `/bin`

These are ordinary Lisp procedures, except for the `more` macro. `/etc/init.lisp` loads them before the
first prompt. Each one has documentation: try `(documentation 'cp)`.

| Program | What it does |
| --- | --- |
| `(ls)`, `(ls dir)` | Lists a directory, one name per line. Directory names end in `/` |
| `(cd)`, `(cd dir)` | Makes `dir` (or `/`) the current directory and answers it |
| `(pwd)` | Displays the current directory |
| `(cat path ...)` | Writes each file to the screen, one after another |
| `(view filename)` | Displays Markdown, syntax-colored Lisp source or plain text; headed SVG opens an interactive graphical preview |
| `(more expression ...)` | Pages cooperating `view` output; establishes paging before evaluating its expressions |
| `(cp from to)` | Copies a file. The target is created or replaced |
| `(rm path ...)` | Removes files, and directories that are empty |
| `(mkdir path ...)` | Makes directories. The parent must already exist |
| `(echo item ...)` | Displays its items separated by spaces, then ends the line |

`/bin` holds nine files. `cd.lisp` defines both `cd` and `pwd`, so
`(ls "/bin")` does not show a `pwd.lisp`.

Arguments are Lisp values, so paths go in double quotes: `(cat "notes.txt")`,
not `cat notes.txt`. Because the programs are procedures, you can combine them
with the rest of the language:

```lisp
> (cd "/bin")
"/bin"
> (for-each (lambda (f) (cp f (string-append "/tmp/" f))) (directory-list "."))
> (ls "/tmp")
echo.lisp
ls.lisp
cat.lisp
view.lisp
more.lisp
cp.lisp
rm.lisp
mkdir.lisp
cd.lisp
```

The names come back relative to the current directory, so make `/bin` current
first; `cp` then finds each file and writes its copy into `/tmp`.

To read how a program works, `cat` it: `(cat "/bin/ls.lisp")`.

### Styled viewing and paging

```lisp
(view "/home/notes.md")
(view "/bin/ls.lisp")
(more (view "/home/notes.md"))
```

`view` preserves Lisp source and comments, without reading forms or evaluating
them. `.md` and `.markdown` use the console Markdown renderer; `.svg` is described
below, and other extensions
stream as plain text. CRLF and tabs are normalized, control characters are
sanitized, and unsupported display glyphs become `?` in the compiled console.
The reference evaluator retains its existing byte-oriented file-text limitation.
Markdown renders incrementally regardless of document size. Only an individual
line or pending fenced block is bounded to 8,192 source/display scalars:
oversized lines show a plain-text fallback notice, and oversized fences retain
code color without whole-block syntax coloring. Later Markdown still renders.
Oversized `.lisp` source retains its visible plain-text fallback. No file is
silently truncated.

### SVG in the same viewer

```lisp
(view "/usr/images/jrpg-tiles.svg")
```

On a headed graphical host, `.svg` opens an interactive preview: **Fit**, **100%**
and **200%** buttons (F/1/2), **F2/Open** for another file, arrows/wheel for pan,
and **Escape/Quit** to return. It runs in the compiled VM's normal UI/input loop,
without a console screen lease. Reference execution retains its smaller existing
time/replay limits and can refuse graphical work.

The preview owns only previously-unused layers0/1, including hidden reserves.
It preserves other layers and console cells/caret/style, and removes/releases its
planes and images on return/unwind. A busy layer or existing raw/UI owner refuses
before taking over. Repeated use does not leave an off-mode reserve.

SVG is parsed with the existing strict SVG library, never evaluated. Initial
unsupported features report a normal error before graphic ownership; a failed
Open/render inside the preview shows its refusal and keeps the previous image.
100% means one normalized viewBox unit per CSS pixel, 200% means two; Fit follows
the actual drawable page with96px top/24px bottom/16px side insets. Rendering
retains4096-axis/4194304-pixel limits. Host+C interrupts lengthy rendering;
Continue retains the application and Abort unwinds its resources.

Redirected/headless output remains normalized **SVG source text**, not a picture
or a claim of SVG validation. `(more (view "file.svg"))` cannot start a graphical
viewer inside the pager's reader; use ordinary `view`. Redirected `more` still
prints source normally. File paths retain case and leading `~`; graphical
preview rejects canonical `/dev` paths and never changes cwd or writes files.
The SVG subset/refusals are documented in [Chapter20](20-svg-graphics.md).

Cleanup attempts all owned resources; a genuine Host cleanup refusal is reported
and can require Host teardown. It is not a filesystem writer or an atomic transaction.

### Paging text

`more` starts at the current caret and pauses before filling the bottom status
row. **Enter/Down** reveals one more line; **Space** reveals another page;
**Q/Escape** quits. EOF finishes without an extra pause. Resize and focus
recovery retain the next source row; narrowing rewraps buffered rows. Exit
restores input and colors but leaves the viewed text visible.

The pager uses one general-input scope and refuses nested pagers or an existing
raw-input owner. It needs at least two console rows. On headless hosts or inside
`with-output-to-string`/`with-output-to-file`, output is plain and never waits.
`more` cooperates with `view` and the `console-view` library's `emit-view-row!`;
it does **not** intercept arbitrary `display`/`cat` output or page return values.
For example, `(more (cat "notes.txt"))` still prints without paging.
The renderer is imported only on use, not at boot.

## Directories from Lisp

| Procedure | Answers |
| --- | --- |
| `(directory-list path)` | The names in a directory, as a list of strings |
| `(directory? path)` | `#t` if `path` is a directory |
| `(file-exists? path)` | `#t` if there is a file at `path` |
| `(make-directory path)` | Makes one directory |
| `(delete-file path)` | Deletes a file, or a directory that is empty |
| `(current-directory)` | The current directory's full path |
| `(change-directory path)` | Moves there, and answers the full path |

## Reading and writing files

Files are read and written through *ports*, as in Scheme.

**Writing.** `with-output-to-file` redirects `display`, `write` and `newline`
into the file. `call-with-output-file` passes your procedure a port to write to
instead:

```lisp
> (with-output-to-file "/home/notes.txt"
    (lambda ()
      (display "first line") (newline)
      (display "second line") (newline)))
> (call-with-output-file "/home/data.lisp"
    (lambda (out) (write '(1 2 3) out)))
```

A file is written in full when its port is closed, and these procedures close
the port when your procedure returns. If you open a port yourself with
`open-output-file`, call `close-port` when you have finished, or the file will
not be written. Opening a file for output replaces its previous contents.

**Reading.** `read-line` gives you one line at a time, without the line break.
`read` gives you the next Lisp datum. Both answer the end-of-file object when
there is nothing left:

```lisp
> (call-with-input-file "/home/notes.txt"
    (lambda (in)
      (let loop ((line (read-line in)) (n 1))
        (unless (eof-object? line)
          (display n) (display ": ") (display line) (newline)
          (loop (read-line in) (+ n 1))))))
1: first line
2: second line
> (call-with-input-file "/home/data.lisp" read)
(1 2 3)
```

Text is read and written as UTF-8.

**Errors.** A file that is missing, or a directory that isn't one, raises a
*file error* that names the procedure and the path. You can catch it with
`guard` and test it with `file-error?`:

```lisp
> (cd "/nowhere")
error: change-directory: file not found: /nowhere
restarts: [0] abort
```

## Streaming SHA-256

Hosts provide an ephemeral `/dev/hash/sha256` device for bounded incremental
binary hashing. It does not install a Lisp digest library or retain input.
Clients keep a binary `clone` input port open, write exact bytes to the returned
session's `data` file, then read its 64-character lowercase hexadecimal `digest`.
Opening `digest` seals the session; further writes fail. Close all session ports
on return and errors, and do not retain live ports in session images.
The complete host protocol and limits are described in the project's
`docs/hash.md`; a portable client may fall back only when the device is absent.

## Extracting ZIP archives

Load the optional standard library once:

```lisp
(require 'zip)
(unzip "/home/archive.zip" "/home/archive-files")
```

`unzip` returns the absolute destination after every member's stream, size and CRC
checks pass and all ports close. The destination must be fresh, with an existing
parent under `/home`, `/tmp` or mounted `/mnt/host`; no overwrite or merging.
Omitting it uses the source basename without its final `.zip` suffix, in the
current directory. Relative paths also use the current directory.

Support is deliberately limited to ordinary single-volume ZIP, stored/raw
DEFLATE entries and printable ASCII entry names. Encryption, ZIP64, archive
links/special files, unsafe paths and aliases are refused. `require` downloads
nothing and extracts nothing. Obtain archives separately with `wget`.

Failures after reservation retain partial output with
`.wdos-unzip-incomplete`; directory existence or marker absence is not proof of
success. No competing writers, automatic cleanup, execution of extracted files,
transactional commit or power-loss guarantee is implied.

Limits are scoped parameters: `unzip-archive-limit` defaults to 64MiB,
`unzip-file-limit` to 64MiB, `unzip-total-limit` to 256MiB and `unzip-entry-limit`
to 4096. Name/path/depth/node/inventory/plan parameters bound metadata too.
`(parameterize ((unzip-progress #f)) (unzip source destination))` is quiet.

### Try it offline

```lisp
(run-file "/usr/examples/zip-local.lisp")
```

This finite example creates a tiny stored ZIP under the fresh directory
`/tmp/zip-local-example`, extracts `hello.txt`, and prints:

```text
Extracted: /tmp/zip-local-example/unpacked
Hello ZIP!
```

It needs no network or dataset downloads. Running it again refuses the existing
root without changing its files. To choose another fresh root, load the example
without executing its guard, then call its procedure:

```lisp
(load "/usr/examples/zip-local.lisp")
(zip-local-demo "/home/my-zip-example")
```

`/tmp` is ephemeral; `/home` persists only when its mounted backend does.
No files are created merely by loading either ZIP example.

### Download, then extract

The separate download example defines `download-and-unzip`. Loading it is quiet;
only an explicit procedure call or `run-file` starts network activity:

```lisp
(load "/usr/examples/zip-download.lisp")
(download-and-unzip "https://trusted.example/data.zip"
                   "/home/data.zip" "/home/data-files")
```

Replace the placeholder URL with a trusted source and choose fresh paths.
This requires desktop `/dev/net`. Explicitly running the example itself
downloads the WordNet ZIP to `/home/wordnet-download.zip` and extracts it into
`/home/wordnet-download`; it does not convert or activate a dataset.
CRC verifies corruption, **not publisher authenticity**. Neither example loads,
executes or deserializes any extracted file.

### Defaults, limits and errors

An omitted destination uses the source basename in the current directory:
`MODEL.ZIP` becomes `MODEL`, `bundle` becomes `bundle-extracted`, and `.zip`
alone becomes `archive-extracted`. Only the final `.zip` suffix is removed.
Explicit relative source/destination paths use the current directory, never the
directory of the currently loaded script. Leading `~`/`~/` expands to `/home`;
embedded tildes and `~name` are literal.

| Parameter | Default |
| --- | --- |
| `unzip-archive-limit` | 64MiB compressed archive |
| `unzip-file-limit` | 64MiB per expanded entry |
| `unzip-total-limit` | 256MiB total expanded bytes |
| `unzip-entry-limit` | 4096 entries |
| `unzip-inventory-limit` | 8MiB central directory |
| `unzip-name-limit` | 1024 entry-name bytes; individual components are at most 255 |
| `unzip-path-limit` | 255 bytes for complete output paths |
| `unzip-depth-limit` | 32 components |
| `unzip-node-limit` | 16384 planned files/directories |
| `unzip-plan-limit` | 8MiB logical tree-plan bytes |
| `unzip-progress` | `#t`; `#f` disables progress |

Limits must be positive exact integers. Check an error before treating a
destination as usable:

```lisp
(guard (e ((error-object? e)
           (display (error-object-message e)) (newline)))
  (unzip "/home/archive.zip" "/home/fresh-output"))
```

Argument, inventory and tree-policy errors create no destination. Later I/O,
stream, size or CRC failures may leave partial output and the incomplete marker;
start a new attempt with a new destination rather than merging or deleting
unknown contents. Compiled debugger `continue` may resume a suspended read;
`abort` closes ports and retains incomplete output. These are not power-loss,
filesystem-snapshot or hostile-concurrency guarantees.

## Raw DEFLATE payloads

`/dev/inflate` is a bounded host payload decoder for ZIP clients, not an archive
extractor. It checks the raw DEFLATE stream, exact compressed/expanded lengths
and CRC-32. Sessions use binary `clone`, `config`, `data` and `output` ports;
clients must drain output between input batches and require status `done`.
An output read returning EOF between batches is **not** final completion.
Close ports on return and unwind. The project's `docs/inflate.md` describes
the binary protocol, limits and portable-fallback rules.

## Entries in `/dev/db`

`/dev/db` holds small values that should survive a reload without being files
in a folder. Each entry is a file named by its key. Keys can't contain `/`, and
there are no subfolders. (For tables, queries and transactions, the desktop
app has SQLite; [Chapter 16](16-databases.md) covers it.) An entry is written
and listed like any file:

```lisp
> (call-with-output-file "/dev/db/high-score" (lambda (out) (write 1200 out)))
> (ls "/dev/db")
high-score
> (call-with-input-file "/dev/db/high-score" read)
1200
```

An entry is **not** a Lisp record ([Chapter 9](09-records.md)). It is one file
holding one value: `/dev/db` has no fields and no types, and the value is
whatever `read` gives back. An entry is a place to keep a value, and a record is
a kind of value with named fields.

Entries are kept in the browser's local storage for this site (in the desktop
app, its own storage), apart from `/home`.

## Mounting a folder from your computer

`/home` works like a disk drive. It starts with the app's own store in it:
the browser's storage for this site, or the desktop app's own storage. You can
put a folder from your computer in its place, and put the store back later.
Nothing is copied. While `/home` shows the folder, the store's files wait where
they are, and putting the store back shows them again.

To choose a folder, hold **Right Ctrl** and press **O**, or click **choose
folder** at the bottom left of the page. Choose a folder, and in the browser
allow wdos to read and change it. The console prints a line:

```
home: the folder projects
```

Any change you make under `/home` now changes the real files in that folder.
This is the best way to work on source files with an editor outside wdos
([Chapter 4](04-source-files.md#getting-files-onto-the-machine)).

- Right Ctrl+O doesn't disturb the line you are typing.
- The **/home** button in the toolbar says what `/home` shows. Choose **app's
  store** from its menu to put the store back.
- wdos remembers the folder. The desktop app shows it again the next time it
  starts. The browser remembers it too, but asks for permission again on your
  next visit. Until you give it, `/home` is the store, and the boot line says
  `home: projects waits for a click to reconnect`. Choose **reconnect
  projects** from the **/home** menu, or press Right Ctrl+O.
- If you cancel, the line reads `home: unchanged, no folder was chosen`. If
  you don't allow the folder, it reads
  `home: unchanged, the folder may not be written`.
- Chrome, Edge and the desktop app can choose a folder. Firefox and Safari
  can't, so the **/home** menu has no **choose a folder…** item there.
- No Right Ctrl on your keyboard? Choose another host key
  ([Chapter 2](02-the-prompt.md#keys)), or use the button.

## The desktop app's extra mounts

In the desktop app, `/mnt/host` is a folder on your computer: the one in the
`WDOS_FS_ROOT` environment variable, or the folder the app was started from.
wdos can't reach anything outside it.

`/dev/net` is the desktop app's HTTP device. Its VFS-level shorthand maps a host
and path to a GET, for example `/dev/net/example.com/docs/index.html`. Current
Lisp input-port checks can reject those shorthand paths, including through
`cat`; use the `net` library in the compiled desktop evaluator instead.
The browser/PWA does not mount this device.

[Chapter 13](13-network-resources.md) gives the complete network guide:
GET and JSON requests, streamed replies, connection folders, safe cleanup,
timeouts, binary ports, `(wget url [destination])`, configurable body limits
and the current gaps in the device and Lisp interfaces.

### Sending a request

To send data, choose the method or add headers, load the `net` library and call
`net-request` with the method, the URL, a list of headers and the body. This asks
a language model running on your computer (Ollama, in this example) to answer a
question:

```lisp
> (require 'net)
> (define r (net-request "POST" "http://localhost:11434/api/generate"
              (list (cons "content-type" "application/json"))
              "{\"model\":\"llama3\",\"prompt\":\"Why is the sky blue?\"}"))
> (net-response-status r)
200
```

`net-request` returns once the server has started answering. The first time you
ask, the model may take a minute or more to load before it does; `net-request`
waits up to five minutes, and Host+C stops the wait. To wait a different time,
give `net-timeout` a number of milliseconds:
`(parameterize ((net-timeout 30000)) (net-request ...))`.

The answer itself is read from `(net-response-body r)`, a port like any file's,
as it arrives. Ollama sends its reply a few words at a time, each as a line of
JSON such as `{"response":" blue","done":false}`. This prints each line's words
as soon as they come, then closes the port, which ends the request:

```lisp
> (let ((body (net-response-body r)))
    (let loop ((line (read-line body)))
      (unless (eof-object? line)
        (display (hash-table-ref/default (json-read line) "response" ""))
        (loop (read-line body))))
    (newline)
    (close-port body))
```

`json-read` turns a line into Lisp data, an object into a hash table. Close the
body when you have read what you need: if the server is still sending, closing
it stops the request.

The headers and the body are optional, so `(net-request "GET" url)` is the
simplest request. Any method works, `PUT`, `PATCH` and `DELETE` included.
`(net-response-headers r)` lists the response's headers as `(name . value)` pairs,
and `(net-header r "content-type")` finds one by name. A response with an error
status, such as `404`, is still a response: its status says what happened, and its
body often says why. A server that doesn't answer is an error:
`net-request: no answer in time: <url>` when it didn't start answering within
`net-timeout`, or `net-request: the request failed: <url>` when it couldn't be
reached at all.

`net-request` works the way everything else in wdos does: through files. Opening
`/dev/net/clone` starts a request and reads its number, say `3`, and the request's
files are in `/dev/net/3/`:

| File | What it is |
| --- | --- |
| `/dev/net/clone`, or `ctl` | write lines such as `url http://...`, `request POST` and `header name: value` |
| `postbody` | write the request's body here |
| `body` | opening it sends the request; read the answer from it |
| `status` | the status, such as `200 OK` |
| `headers` | the response's headers, one per line |

`open-input-output-file` opens `clone` so you can both read its number and write
its lines. You won't usually need this, since `net-request` does it all, but
`(ls "/dev/net")` lists the requests that are open, and their files can be read
while a request is going.
