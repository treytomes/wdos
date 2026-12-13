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
page has no **choose folder** button there. Use Chrome or Edge for this.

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

The `>` prompt does not come back. wdos is still computing, and it never stops a
computation by itself.

Press **Ctrl+C**. wdos stops where the computation stands and prints:

```
error: interrupted
restarts: [0] continue [1] abort
1>
```

- Type `abort` (or `0`) and wdos gives up on the computation and returns to
  `>`.
- Type `continue` and the computation runs on from where it stopped.

This is the break loop ([Chapter 6](06-errors-and-the-break-loop.md)). At its
`1>` prompt you can also look at your variables before you choose.

Ctrl+C does nothing at an empty `>` prompt, because nothing is running. If you
have selected text to copy, Ctrl+C copies it, as usual.

If the page itself does not answer, even after Ctrl+C, reload it. A reload
keeps your `/home` files and your images, but it loses what you defined in the
session.

### A form with no closing parenthesis

A form that is missing its `)` also keeps the prompt away, but nothing is
running. Ctrl+C does not help. Type the missing `)` and press **Enter**, as
[Chapter 2](02-the-prompt.md#if-a-form-is-left-unfinished) describes.

## The desktop app on Linux and macOS

The desktop app starts `cog-lisp 0.1.0` on Linux and macOS, and that banner
says you have the **reference evaluator**, not the compiled one. The compiled
REPL runs in a worker and links each line against the runtime; the browser
engine those systems use, WebKit, cannot link the runtime's exception tags
today, so the compiled machine stops on its first line. The reference
evaluator needs none of that and works.

- The language is the same, and this manual applies. The one difference is
  that the reference evaluator has no images: the window drops **save image**
  and the image list.
- It is slower, because it interprets the forms instead of compiling them.
- On Windows the app runs the compiled REPL, as the website does.

## When something looks wrong but is not

Some of what wdos does is surprising and correct. Check these before you look
for a fault.

| What you see | Why |
| --- | --- |
| The page reloads once on the first visit | The service worker has to control the page before the machine can run ([Chapter 1](01-getting-started.md#in-the-browser)) |
| `(define ...)` prints nothing | A definition answers nothing, so there is nothing to print ([Chapter 2](02-the-prompt.md#what-gets-printed)) |
| The next prompt is on the same line as your output | Output has no new line unless you ask for one: use `(newline)` or `echo` ([Chapter 2](02-the-prompt.md#what-gets-printed)) |
| `(ls "/")` does not show `home/` | `/home`, `/tmp` and `/dev` are mounts, and most mounts are not listed by their parent ([Chapter 3](03-files-and-directories.md#the-map)) |
| An old `.wdimg` file will not restore | An image belongs to the wdos version that saved it. Keep your `.lisp` files ([Chapter 5](05-images.md#what-an-image-is)) |
| `error: stack overflow` | A recursion went too deep. Write the loop with tail calls ([Chapter 6](06-errors-and-the-break-loop.md#stack-overflow)) |

Most of all, remember that this manual describes one version of wdos. If the
machine and the manual disagree, `(documentation 'name)` at the prompt is what
the machine itself says.
