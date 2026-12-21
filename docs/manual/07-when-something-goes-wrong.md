# 7. When something goes wrong

This chapter covers four problems that stop a new user. For an error inside a
form, and for the break loop, see
[Chapter 6](06-errors-and-the-break-loop.md).

## The page will not start

When wdos cannot start, it replaces the page with a message that begins:

```
wdos could not start.
```

### The page is not isolated

The most common message is:

```
wdos could not start.

The Lisp REPL runs in a worker, which needs the page cross-origin isolated,
and this one is not. wdos isolates itself through its service worker, so
it must be served over https or from localhost, not opened as a file.
If it is served that way already, reload the page once more.
```

wdos runs its Lisp machine in a background thread. The browser only allows
that on a page that is **isolated**, and wdos makes the page isolated through
its service worker. A service worker needs `https://` or `localhost`.

- **If you opened the file from your disk**, open
  <https://treytomes.github.io/wdos/> instead, or serve a copy of the site as
  [Chapter 1](01-getting-started.md#from-a-copy-of-the-source) describes.
- **If you served it over `http://`**, use `localhost`, not the machine's
  network name.
- **If it should work now**, reload the page once more. The first visit
  installs the service worker and reloads the page by itself.

### A file did not load

A message that names a file, such as:

```
assets/wasm/wdos-runtime.wasm did not load: 404 Not Found
```

means the site is incomplete. Reload the page. If the message stays, the copy
of the site is missing files: build it again with `npm run atlas`, then
`npm run site`.

## `home: memory only`

The `home:` line comes after the banner. It normally reads:

```
home: treytomes.github.io, 1.2 MB of 10.0 GB used, persisted
```

If it starts with `home: memory only`, the browser gave wdos no storage:

```
home: memory only, this browser gives the origin no store
```

Then `/home` is a folder in memory only. Your files work as usual, but a
reload deletes them. Nothing else changes.

The words after `memory only` say why:

| The line says | What it means |
| --- | --- |
| `this browser gives the origin no store` | The browser has no storage for this site |
| `this browser cannot write its store` | The browser has storage, but wdos cannot write files in it |
| `this browser refused the origin its store` | The browser blocked storage for this site |
| `this browser did not answer about its store` | The browser did not answer in time |

A private or incognito window, a browser setting that blocks site data, and an
old browser all cause this. Leave private mode, or allow site data for this
site, then reload. The line changes when the browser gives wdos its storage.

Until then, keep work that matters outside the browser:

- point `/home` at a folder on your computer with **Right Ctrl+O** and write there
  ([Chapter 3](03-files-and-directories.md#mounting-a-folder-from-your-computer));
- use **save image** to download each image you make
  ([Chapter 5](05-images.md#the-buttons-on-the-page));
- keep your `.lisp` files on your own disk.

## A browser without the folder picker

Press **Right Ctrl+O** and the console prints:

```
home: unchanged, folders cannot be chosen here
```

Choosing a folder for `/home` uses the browser's folder chooser, which is not
in every browser. Chrome and Edge have it. Firefox and Safari do not, so the
**/home** menu has no **choose a folder…** item there. Use Chrome or Edge for
this.

The other lines that choosing a folder can print:

| The line | What happened | What to do |
| --- | --- | --- |
| `home: unchanged, no folder was chosen` | You closed the chooser | Press **Right Ctrl+O** again |
| `home: unchanged, the folder may not be written` | You did not allow the folder | Press **Right Ctrl+O** again, and allow it |
| `home: projects waits for a click to reconnect` | The browser asks again for a folder you chose on an earlier visit | Click **reconnect projects**, and allow it |

In Firefox and Safari you can still work. Write a small file from the prompt
([Chapter 4](04-source-files.md#getting-files-onto-the-machine)), or use the
desktop app, which chooses folders with its own dialog
([Chapter 1](01-getting-started.md#as-a-desktop-app)).

## A form that never returns

The `>` prompt does not come back. wdos is still computing, and it does not stop
a loop by itself.

Press **Host+C** (Right Ctrl+C by default). wdos stops where the computation stands and prints:

```
error: interrupted
restarts: [0] continue [1] abort
1>
```

- Type `abort` (or `1` in this displayed list) and wdos gives up on the computation and returns to
  `>`.
- Type `continue` and the computation runs on from where it stopped.

This is the break loop ([Chapter 6](06-errors-and-the-break-loop.md)). At its
`1>` prompt you can also look at your variables before you choose.
Interrupt warnings and restart choices have contrasting colors, but the labels
and actual offered numbers—not colors—identify the actions. If colors are
unreadable, use `(set-console-presentation! '((diagnostics . #f) (syntax . #f)))`
at a usable prompt to select plain reports and editable input. This does not reset your
definitions, files, custom prompt or selected console style. Native engine
traps return to the top prompt rather than preserving the suspended computation;
worker faults can stop the machine entirely. Presentation cannot recover a
failed worker or promise OS input-method/clipboard behavior.

A form that waits for a line keeps the prompt away too. Press **Host+C** in the
same way, and `continue` reads a line again.

Host+C does nothing at an empty `>` prompt, because nothing is running. If you
have selected text to copy, Ctrl+C copies it, as usual.

If the page itself does not answer, even after Host+C, reload it. A reload
keeps your `/home` files and your images, but it loses what you defined in the
session.

### A form with no closing parenthesis

A form that is missing its `)` also keeps the prompt away, but nothing is
running. Host+C does not help. Type the missing `)` and press **Enter**, as
[Chapter 2](02-the-prompt.md#if-a-form-is-left-unfinished) describes.

## When something looks wrong but is not

Some of what wdos does is surprising and correct. Check these before you look
for a fault.

| What you see | Why |
| --- | --- |
| The page reloads once on the first visit | The service worker has to control the page before the machine can run ([Chapter 1](01-getting-started.md#in-the-browser)) |
| `(define ...)` prints nothing | A definition answers nothing, so there is nothing to print ([Chapter 2](02-the-prompt.md#what-gets-printed)) |
| The next prompt is on the same line as your output | Output has no new line unless you ask for one: use `(newline)` or `echo` ([Chapter 2](02-the-prompt.md#what-gets-printed)) |
| Tests print their summary after `(run-tests)`, but no prompt follows (or the Tauri window closes) | The batch runner calls `exit`, which halts the VM and closes the Tauri console. Use `(run-tests/report)` to keep working; relaunch Tauri or use the browser's reboot menu/reload ([Chapter 4](04-source-files.md#running-tests-at-the-prompt)) |
| An old `.wdimg` file will not restore | An image belongs to the wdos version that saved it. Keep your `.lisp` files ([Chapter 5](05-images.md#what-an-image-is)) |
| Saving refuses a display handle or live terminal port | Close ports and keep handles local, not in globals or `_`; stale handles are refused too ([Chapter 5](05-images.md#what-cannot-be-saved)) |
| A program text overlay disappears at the prompt | Line/debugger input suppresses program layers for readability, without erasing them; solid layer 7 remains visible ([Chapter 12](12-console-input-and-layers.md#program-layers)) |
| `console-read-event` fails inside `with-input-events` | General and legacy readers cannot cross subscriptions. Use `input-read-event` and project the event if you need legacy accessors ([Chapter 12](12-console-input-and-layers.md#general-keyboard-events)) |
| Host+S does not save | Use the configured Host key (default Right Ctrl) at an empty compiled top-level prompt; active programs, debugger/continuation or half-typed input are busy. It saves a session image, not an editor document ([Chapter 5](05-images.md#the-buttons-on-the-page)) |
| An application command such as Ctrl+Enter is not delivered | Return focus from toolbar/editable controls to the drawable page; browser/OS-reserved shortcuts still are not guaranteed ([Chapter 12](12-console-input-and-layers.md#recovery-focus-and-interruption)) |
| `error: stack overflow` | A recursion went too deep. Write the loop with tail calls ([Chapter 6](06-errors-and-the-break-loop.md#deep-recursion-and-stack-overflow)) |

Most of all, remember that this manual describes one version of wdos. If the
machine and the manual disagree, `(documentation 'name)` at the prompt is what
the machine itself says.
