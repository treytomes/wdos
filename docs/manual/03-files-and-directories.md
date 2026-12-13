# 3. Files and directories

## One tree, rooted at `/`

wdos has a single tree of folders, as on Unix. There are no drive letters. A
path starts at `/` and uses forward slashes, such as `/home/notes.txt`.

- **Names are case-sensitive.** `/home/Notes.txt` and `/home/notes.txt` are two
  different files.
- **A path that doesn't start with `/` is relative to the current directory.**
  `.` means the current directory and `..` its parent. `..` at `/` stays at
  `/`.
- A name can be up to 255 bytes long.

## The map

| Path | What it is | Survives a reload? |
| --- | --- | --- |
| `/etc` | System settings. `/etc/init.lisp` is the boot script | No: rebuilt each start |
| `/bin` | The programs: `ls`, `cat`, `cp` and the rest | No: rebuilt each start |
| `/lib` | Lisp libraries for `require`, and the built-in documentation | No: rebuilt each start |
| `/home` | **Your files**: the browser's storage for this site, or a folder on your computer that you chose ([below](#mounting-a-folder-from-your-computer)) | **Yes**, unless the boot line says `memory only` |
| `/tmp` | Scratch space, in memory | No |
| `/dev/console`, `/dev/tty` | The screen. Writing to either prints at the prompt | — |
| `/dev/null` | Discards whatever is written to it. Reading it gives end of file | — |
| `/dev/db/<key>` | Small named records in the browser's local storage | Yes |
| `/mnt/host` | Desktop app only: a folder on your computer's disk | Yes: they are on your disk |
| `/dev/net/<host>/<path>` | Desktop app only: reads a URL as a file | — |

So:

- **Keep work you care about in `/home`, or in a folder you have mounted.**
- **Changes to `/etc`, `/bin` and `/lib` last until the next reload.** To keep
  a changed system, save an image ([Chapter 5](05-images.md)), which carries
  the files your session wrote.
- `/home` belongs to the site you loaded wdos from. A copy served from
  `localhost` has a different `/home` from the one on `treytomes.github.io`.

**Most mount points are not listed by their parent.** In the browser, `(ls "/")`
shows `etc/`, `bin/` and `lib/`, but `/home`, `/tmp` and `/dev` are still there,
and you can `cd` into them and list them. `/mnt` is a real directory, so it
appears in `/` as soon as you mount a folder. In the desktop app it is there
from the start.

## The current directory

```lisp
> (pwd)
/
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

These are ordinary Lisp procedures. `/etc/init.lisp` loads them before the
first prompt. Each one has documentation: try `(documentation 'cp)`.

| Program | What it does |
| --- | --- |
| `(ls)`, `(ls dir)` | Lists a directory, one name per line. Directory names end in `/` |
| `(cd)`, `(cd dir)` | Makes `dir` (or `/`) the current directory and answers it |
| `(pwd)` | Displays the current directory |
| `(cat path ...)` | Writes each file to the screen, one after another |
| `(cp from to)` | Copies a file. The target is created or replaced |
| `(rm path ...)` | Removes files, and directories that are empty |
| `(mkdir path ...)` | Makes directories. The parent must already exist |
| `(echo item ...)` | Displays its items separated by spaces, then ends the line |

`/bin` holds seven files. `cd.lisp` defines both `cd` and `pwd`, so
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
cp.lisp
rm.lisp
mkdir.lisp
cd.lisp
```

The names come back relative to the current directory, so make `/bin` current
first; `cp` then finds each file and writes its copy into `/tmp`.

To read how a program works, `cat` it: `(cat "/bin/ls.lisp")`.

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

## Records in `/dev/db`

`/dev/db` holds small values that should survive a reload without being files
in a folder. Each record is a file named by its key. Keys can't contain `/`,
and there are no subfolders:

```lisp
> (call-with-output-file "/dev/db/high-score" (lambda (out) (write 1200 out)))
> (ls "/dev/db")
high-score
> (call-with-input-file "/dev/db/high-score" read)
1200
```

Records are kept in the browser's local storage for this site (in the desktop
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
- The label at the bottom left says what `/home` shows. Click **app's store**
  to put the store back.
- wdos remembers the folder. The desktop app shows it again the next time it
  starts. The browser remembers it too, but asks for permission again on your
  next visit. Until you give it, `/home` is the store, and the boot line says
  `home: projects waits for a click to reconnect`. Click **reconnect
  projects**, or press Right Ctrl+O.
- If you cancel, the line reads `home: unchanged, no folder was chosen`. If
  you don't allow the folder, it reads
  `home: unchanged, the folder may not be written`.
- Chrome, Edge and the desktop app can choose a folder. Firefox and Safari
  can't, so the page has no **choose folder** button there.
- No Right Ctrl on your keyboard? Choose another host key
  ([Chapter 2](02-the-prompt.md#keys)), or use the button.

## The desktop app's extra mounts

In the desktop app, `/mnt/host` is a folder on your computer: the one in the
`WDOS_FS_ROOT` environment variable, or the folder the app was started from.
wdos can't reach anything outside it.

`/dev/net` turns a URL into a path. The first part of the path is the host and
the rest is the page:

```lisp
> (cat "/dev/net/example.com")
```

This reads `https://example.com/`, the front page of that host. Add a path to
read a page of it: `/dev/net/example.com/docs/index.html` reads
`https://example.com/docs/index.html`. The page is shown as it arrives, so a
server that sends its answer a piece at a time, such as a language model running
on your computer, shows each piece as it comes. A server on your own computer is
reached over `http`: `/dev/net/localhost:8080/` reads `http://localhost:8080/`.
If a server hasn't started answering within ten seconds, the read fails as
*busy*, and Ctrl+C stops a read that is still waiting. A `404` is reported as a
file that wasn't found. `/dev/net` can only be read, and the browser version
doesn't have it.
