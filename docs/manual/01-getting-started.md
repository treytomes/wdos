# 1. Getting started

## What wdos is

wdos is a text console in the style of DOS that runs in a web browser. The page
is the screen: a grid of 8×12 characters in the original IBM PC font (code
page 437) fills the window and resizes with it. There is a prompt, a current
directory, a filesystem and programs, as on any command-line system.

The difference is the command language. **At the wdos prompt you type Lisp, not
DOS commands.** Listing a directory is `(ls)`, changing directory is
`(cd "/home")` and showing a file is `(cat "notes.txt")`. These "commands" are
ordinary Lisp procedures stored in files under `/bin`. You can read them,
change them, and write your own in the same way.

A few things set wdos apart:

- **The Lisp is cog-lisp.** It's close to Scheme (R7RS). It adds hash tables,
  exact integers of any size and exact fractions, and two kinds of macro:
  `define-macro` and `syntax-rules`. It also has Common Lisp's way of reporting
  errors, called *conditions and restarts*: an error pauses your program so
  that you can choose how to go on. Where a behaviour is in question, wdos does
  what Common Lisp would do.
- **Everything you type is compiled.** Each form is compiled to WebAssembly
  and run, by a compiler that is itself written in that Lisp. You don't have
  to do anything for this to happen: the prompt feels like an interpreter. You
  can also compile whole files to `.wasm` modules ([Chapter 4](04-source-files.md)).
- **Your whole session can be saved.** An *image* records everything you have
  defined, and `restore` brings it back later, even in another browser
  ([Chapter 5](05-images.md)).
- **It is not an emulator.** There is no x86 processor, BIOS or MS-DOS
  underneath. wdos looks and behaves like DOS, but it doesn't run DOS programs.

## What you need

A current desktop browser with WebAssembly garbage collection, tail calls and
exception references:

| Browser | Version |
| --- | --- |
| Chrome or Edge | 137 or later |
| Firefox | 131 or later |
| Safari | 18.4 or later |

The page must be served over `https://` or from `localhost`. If you open
`index.html` as a file, wdos explains why it cannot start instead of booting.

## Launching wdos

### Zoom and fullscreen

The VM toolbar has an integer **zoom** slider immediately before **fullscreen**.
Zoom starts at **1x** and steps through **16x**. Each logical screen pixel becomes
an integer-sized block; enlargement uses pixelated/nearest-neighbour sampling,
not antialiasing. This is VM zoom, separate from the browser's own page zoom.

The logical screen becomes smaller at higher zoom: all active and hidden-reserve
text, pixel, sprite, tile and background displays relayout together. Text grids
have fewer cells, and `(display-size)` reports the smaller logical pixel area.
Mouse positions and pixel-unit wheel movement are converted to those same units;
text-cell hit testing and native text candidate carets use the matching scale.
The toolbar stays normal-sized outside the drawable screen. A small remainder
at the right/bottom stays black rather than stretching the last pixel block.
Programs may refuse very small layouts at high zoom. Existing pixel layers keep
their overlapping top-left content; this is a resize, not an undoable screen snapshot.
The trusted editable REPL block is preserved and reflows into its viewport.

**Fullscreen** toggles the whole page, including the toolbar; browser Escape can
leave it. Tauri uses its native window fullscreen toggle. The button follows the
actual state, and is disabled when fullscreen is unsupported; refusals appear as
an in-VM notification. It never runs a Lisp command, interrupts or reboots the VM.
Use the button again to exit Tauri fullscreen. Zoom and the actual fullscreen
state are saved in this app/origin's local storage, not `/home/.wdos.json`.
Zoom restores automatically on the next start; Tauri also restores fullscreen
or windowed mode automatically. A browser generally requires a user gesture:
if fullscreen was saved, wdos remembers it and asks you to click **fullscreen**
to restore it. Initial windowed startup does not erase that preference.
Explicit exit (including browser Escape) saves windowed mode. Invalid or
unavailable storage falls back safely; if saving is refused, controls still
work and a notification reports it. Storage is local to this app/browser origin,
not synced between hosts; clearing it restores the1x/windowed defaults.

### In the browser

Open **<https://treytomes.github.io/wdos/>**.

On your first visit the page **reloads itself once**. That is expected. wdos
installs a service worker, and the service worker has to control the page
before the Lisp machine can run in its background thread. Later visits start
directly, in about a second.

After one visit wdos also works offline, because the service worker keeps a
copy of everything it needs. The browser may also offer to *install* wdos as an
app (an install icon in the address bar, or **Install** in the browser menu).
Installed, wdos opens in a window of its own, without the browser's toolbars.

The installed app does a little more, in Chrome and Edge:

- **Shortcuts.** Right-click its icon in the taskbar or dock for **User
  manual** and **Glossary**, which open offline too.
- **Opening files.** A `.lisp` or `.wdimg` file opened with wdos from your
  computer is copied to `/tmp/opened/` and loaded (or, for an image,
  restored), in the window already open if there is one. The browser hands
  over the file but not its folder, so unlike the desktop app, the files
  beside it are not there: a script that loads its neighbours needs the
  desktop app, or its folder chosen with host+O (chapter 3).
- **Sharing to wdos.** Where the system's **Share** menu lists wdos, text,
  a link or a file shared with it arrives at the prompt but **waits for you
  to press Enter**: one short line is put in the line editor as it is, and
  anything longer, or a shared file, is saved under `/tmp/shared/` with a
  `(load ...)` of it put there instead. Nothing another app sends runs until
  you enter it. `/tmp` is emptied when wdos starts again.

### From a copy of the source

You need Node.js 24 or later. In the repository:

```sh
npm ci                 # install the build tools
npm run atlas          # build the font atlas the console draws with
npm run site           # assemble the site in dist/
python3 -m http.server 3001 --directory dist
```

Then open <http://localhost:3001/>. Any static web server will do, as long as
you reach it through `localhost` or `https`.

### As a desktop app

wdos can also run in a desktop window through [Tauri](https://tauri.app). From
the repository, with a Rust toolchain installed:

```sh
npm run tauri:dev
```

The desktop app adds two things the browser doesn't have:

- `/mnt/host`, a folder on your computer's disk. It's the folder named by the
  `WDOS_FS_ROOT` environment variable, or the folder the app was started in.
- `/dev/net`, for reading web pages and other URLs as if they were files.

It also opens files. Name one when you start it, or open a `.lisp` or `.wdimg`
file from your computer once the app is installed:

```sh
wdos game.lisp
```

`/home` then shows the folder the file is in, so the file can load the files
beside it, and wdos types `(load "/home/game.lisp")` at the prompt. A `.wdimg`
file is restored instead, with `(restore ...)`. If wdos is already running, the
file goes to the window that is open.

The app has been run on Windows and on Linux. On macOS it hasn't been tested
yet, and the minimum version it needs there is not known.

## What you see

When wdos has started, the window shows something like this:

```
wdos 0.1.5
home: treytomes.github.io, 1.2 MB of 10.0 GB used, persisted
>
```

- `wdos 0.1.5` is the banner: the app and the version it ships as.
- The `home:` line says where your files in `/home` are kept. *persisted*
  means the browser has agreed to keep them. `home: memory only` means the
  browser gave wdos no storage, so files in `/home` disappear when the page
  reloads. Your figures will differ from the ones shown here.
- `>` is the prompt. wdos is waiting for you to type a form.

The page also has a few controls:

- The toolbar along the bottom holds the controls. Its **/home** button says
  what `/home` is and offers the ways to change it. Its **session image** menu
  saves and restores images ([Chapter 5](05-images.md)).
- **display demos** opens a demonstration of the graphics layers.
- **user manual** opens this manual in a new tab, so the session stays where it
  is. In the desktop app it opens in a window of its own.
- The browser tab's title shows the size of the text grid, such as
  `wdos - 160x50`.

## Your first session

Type each line after the `>` and press **Enter**:

```lisp
> (+ 1 2)
3
> (define (square n) (* n n))
> (square 12)
144
> (expt 2 100)
1267650600228229401496703205376
> (/ 1 3)
1/3
> (exact->inexact 1/3)
0.3333333333333333
```

A few points about what happened:

- A form is evaluated as soon as it is complete, and its value is printed.
- `define` prints nothing. The name `square` is now defined for the rest of
  the session.
- Integers have no size limit, and dividing two integers gives an exact
  fraction. `exact->inexact` turns a fraction into a decimal number.

[Chapter 2](02-the-prompt.md) covers the prompt in full: forms that span
several lines, the editing keys and command history, and the documentation that
is built into the system.

### Look around the filesystem

```lisp
> (pwd)
/home
> (ls "/bin")
echo.lisp
ls.lisp
cat.lisp
cp.lisp
rm.lisp
mkdir.lisp
cd.lisp
> (cd "/home")
"/home"
> (cat "/bin/cd.lisp")
;; (cd "/home") moves the current directory; (pwd) says where it is.
(define (cd . directory)
  "(cd [directory])
Makes directory the current one, or / with none, and answers it."
  (change-directory (if (null? directory) "/" (car directory))))
...
```

The last command shows that `cd` is just a Lisp procedure in a file.

**Keep your own work in `/home`.** It's the only folder that survives reloading
the page. Everything else under `/` is rebuilt each time wdos starts.
[Chapter 3](03-files-and-directories.md) has the full map and the programs in
`/bin`.

### Write a source file, then load it

At the standard compiled prompt, type `(edit)` to open EDIT. Save your file
under `/home` and quit to return to the prompt. You can also write a file from
the prompt, or
point `/home` at a folder on your computer with **Right Ctrl+O** and edit files
there in your usual editor ([Chapter 4](04-source-files.md#getting-files-onto-the-machine)).
This example writes a file from the prompt and loads it:

```lisp
> (call-with-output-file "/home/hello.lisp"
    (lambda (out)
      (write-string "(define (greet name) (string-append \"Hello, \" name \"!\"))" out)))
> (load "/home/hello.lisp")
"/home/hello.lisp"
> (greet "world")
"Hello, world!"
```

`load` reads each form in the file and evaluates it, as if you had typed it.
Its value is the full path of the file it loaded.

### Compile a file, then run the result

```lisp
> (compile-file "/home/hello.lisp")
"/home/hello.wasm"
> (load "/home/hello.wasm")
"/home/hello.wasm"
```

`compile-file` writes a WebAssembly module next to the source file. `load` can
tell a module from source text and runs either. See
[Chapter 4](04-source-files.md) for when compiling is worth it.

### Save your session as an image

```lisp
> (save "/home/session.wdimg")
saved /home/session.wdimg: 105064 bytes
```

The number of bytes will be different for you. That file now holds everything
you have defined: `square`, `greet` and any data you have built. Later, even after reloading the page, bring it all back:

```lisp
> (restore "/home/session.wdimg")
session started over
restored /home/session.wdimg: 105064 bytes
> (square 5)
25
```

The **save image** button does the same as the `save` call, and also downloads
the image so that you have a copy outside the browser.
[Chapter 5](05-images.md) covers images in full.

### When something goes wrong

```lisp
> (car 5)
error: car: not a pair: 5
restarts: [0] abort
1> abort
>
```

An error opens the *break loop*. Its prompt is `1>` instead of `>`. To return
to the normal prompt, type `abort` (or its number, `0`). To stop a program that
is running too long, press **Host+C** (Right Ctrl+C by default). A form that waits for a line stops the
same way, and `continue` reads a line again. [Chapter 6](06-errors-and-the-break-loop.md)
explains the restarts it offers.

### Stopping, and starting again

`(exit)` halts the machine and, in Tauri, also closes the console window after
VM cleanup. In a browser it leaves the tab open with the console stopped; reload
the page to start a new session. Your files in `/home`, and any image you saved,
are still there. Unsaved VM definitions are lost; exit does not save an image.
Explicit nonzero exit codes close the Tauri window too. Ordinary errors/debugger
pauses and native worker faults do not close it. A refused native close reports
the refusal and leaves the halted console visible.

`(reboot)` starts the machine again instead. The page loads once more and the
console shows the banner as it did at the start. `/home` keeps its files, and
everything you defined since the page loaded is gone. The **reboot** menu at the
bottom of the page does the same without typing, and its **shut down** item does
what `(exit)` does.

## Where to go next

- To find out what a built-in name does, type `(documentation 'name)` at the
  prompt, or look it up in the [glossary](08-glossary.md).
- To draw console or program-layer text, or read keyboard events and exact
  shortcuts, see [Chapter 12](12-console-input-and-layers.md).
- If you already know some Lisp, skim [Chapter 2](02-the-prompt.md) for what
  is specific to wdos, then read [Chapters 3](03-files-and-directories.md) and
  [4](04-source-files.md).
- If you are new to Lisp, try the examples in each chapter as you read them.
  Common Lisp and Scheme tutorials mostly apply. Where a tutorial and wdos
  differ, the glossary describes wdos.
