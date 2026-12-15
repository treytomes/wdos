# 5. Images

## What an image is

An **image** is your whole working session saved in one file. It holds
everything the session has built up, not the text you typed:

- every procedure you defined, including closures and the private state they
  hold;
- every value your variables hold, such as lists, vectors, strings, hash
  tables and numbers of any size, with shared parts and cycles intact;
- the macros you defined and the libraries you loaded;
- the current directory;
- **the files your session wrote**: files it created or changed, directories
  it made and files it deleted inside `/home`, `/tmp`, or the mounted `/mnt/host`.

When you restore an image, the session continues where it left off. A counter
that had reached 2 counts on from 2. A hash table still holds its keys.

Smalltalk and Common Lisp systems work this way too. A source file holds the
*instructions* for building something. An image holds the *thing itself*,
already built. You need both:

| | Source file (`.lisp`) | Image (`.wdimg`) |
| --- | --- | --- |
| Holds | the text of your definitions | the live session: code, data, state, written files |
| Readable and editable | yes | no |
| Keeps data built at the prompt | only if you write it out | yes |
| Survives a wdos update | yes | no: an image belongs to the wdos version that saved it |

An image doesn't hold the screen's contents, your command history, or a
computation that is still in progress.
The image procedures described here are supported by the compiled prompt,
not the reference (`?kernel=cog`) evaluator.

## Saving

```lisp
> (save "/home/day1.wdimg")
saved /home/day1.wdimg: 85980 bytes
```

Save to `/home` (or a mounted folder) so the image survives a reload. The
extension doesn't matter to wdos, but the page's image list only shows files in
`/home` whose names end in `.wdimg` (or `.img`, which images were called
before).

## Restoring

```lisp
> (restore "/home/day1.wdimg")
session started over
restored /home/day1.wdimg: 85980 bytes
```

Restoring **replaces** the current session; it doesn't merge with it. In
order, `restore`:

1. reads and checks the whole image. If the image is damaged, cut short, or
   not an image at all, `restore` refuses it and **your session is left
   exactly as it was**:

   ```lisp
   > (restore "/home/fake.wdimg")
   error: restore: not an image of this session's Lisp: it does not start as one
   ```

2. puts back the files the image carries;
3. starts the session over, which removes every name you have defined
   (built-in names return to their original values);
4. brings back the image's code and values.

Images obey the same [filesystem permissions](03-files-and-directories.md#what-you-can-change)
as programs. An image that tries to change a system file, remove a mount point
or touch a device is refused before its file section changes anything.

Anything you defined after the save is gone once the restore finishes:

```lisp
> (define later 1)
> (restore "/home/day1.wdimg")
session started over
restored /home/day1.wdimg: 85980 bytes
> later
error: unbound variable: later
```

You can restore in a new session, after a reload, in another browser, or on
another computer with a compatible compiled runtime and compiler. The version
label alone is not sufficient: a rebuilt runtime may refuse an older image.
To restore
on another computer, copy the `.wdimg` file there — the one you downloaded with
**save image** — then use **from a file…** in the **session image** menu
([the buttons on the page](#the-buttons-on-the-page)).

## The buttons on the page

The **session image** menu, in the toolbar along the bottom of the page, does
the same work with the mouse:

| Item | What it does |
| --- | --- |
| **save image** | Types `(save "/home/session.wdimg")` at the prompt, then downloads the image to your computer as `session.wdimg` |
| the images under **restore image:** | Lists the `.wdimg` files in `/home`. Choosing one types `(restore "/home/…")` |
| **from a file…** | Lets you choose an image on your computer. It is copied to `/tmp/restore.wdimg` and restored from there |

**Host+S** uses the same **save image** action, including the `/home/session.wdimg`
copy and download. Host is your configured physical key (Right Ctrl by default);
Host+O chooses/reconnects home and Host+C interrupts. Save is a session image,
not future editor-document Save, and never an application key/text event.
The reference evaluator does not support images and reports that limitation.

The buttons submit real Lisp directly to the empty line editor, so you see what
ran and what it answered; no synthetic keyboard events are injected. They only
work at an empty **top-level compiled prompt**, regardless of its text/colors.
Programs, application reads, raw/text scopes, debugger and continuation prompts
are busy: Save neither aborts them nor replaces their input. If a line is half typed or
still running, the console tells you instead:

```
error: cannot save: a line is half typed
```

Image refusals (for example reachable live ports or graphics handles) retain
the normal runtime error/debugger behavior. Save never force-closes resources.

The download from **save image** is your copy outside the browser. Keep it if
you might clear the browser's site data, or if you want to move a session to
another computer.

In the desktop app, opening a `.wdimg` file from your computer, or starting
the app with one (`wdos day1.wdimg`), restores it: `/home` shows the file's
folder, and wdos types `(restore "/home/day1.wdimg")` for you
([Chapter 1](01-getting-started.md#as-a-desktop-app)).

## Files that travel with an image

The image carries what your session did to files, so a restored session finds
the files it expects:

```lisp
> (call-with-output-file "/home/todo.txt" (lambda (out) (write-string "buy milk" out)))
> (save "/home/day1.wdimg")
saved /home/day1.wdimg: 85980 bytes
> (delete-file "/home/todo.txt")
> (restore "/home/day1.wdimg")
session started over
restored /home/day1.wdimg: 85980 bytes
> (cat "/home/todo.txt")
buy milk
```

Limits:

- The image file itself is never included, so an image doesn't contain the
  image saved before it.
- About 1 MiB of files fits in an image. If your session wrote more, `save`
  tells you how many files were left out:
  `saved /home/big.wdimg: 972953 bytes (1 file not carried)`. When you restore
  that image, wdos reminds you: `image was saved without 1 file`.
- Only files the session *wrote* are carried. A file you only read is not.

## What cannot be saved

Nearly every value can be saved. The exceptions are a *restart* (a value from
the condition system, [Chapter 6](06-errors-and-the-break-loop.md)) and a
condition or port that contains itself. If a variable holds one of these,
`save` reports an error instead of saving.

Reachable **live terminal ports** and opaque **graphics handles**, even stale
ones, are also refused. Close terminal ports and keep layer handles local;
do not leave a handle in `_`. See [ports](12-console-input-and-layers.md#live-terminal-ports)
and [layer handles](12-console-input-and-layers.md#handles-modes-and-solid-colors).

Reachable live **binary file ports** are also refused: close them before saving.
Closed binary ports remain inert after restore; bytevectors retain their values
and type. See [binary I/O](13-network-resources.md#byte-oriented-file-and-network-ports).

Color records, prompt templates and historical console/general input events
can be saved, including shared projected records. Input queues, held keys,
subscriptions, live counters and waits cannot. Successful restore starts line
input, invalidates graphics handles and discards program layers. It preserves
the **current** solid layer-7 color/alpha, not a backdrop from the image;
non-solid layer 7 resets to solid black. Restore does not rerun `/home/init.lisp`.
See [startup and prompts](12-console-input-and-layers.md#startup-and-prompts).

## Good habits

- **Keep your source files.** An image can't be edited, and it won't restore
  after a wdos update. Your `.lisp` files can always rebuild the session.
- **Save under different names** (`day1.wdimg`, `day2.wdimg`) when you want to be
  able to go back to an earlier state.
- **Download a copy** from time to time with the **save image** button. Files
  in `/home` live in the browser, and clearing the site's data deletes them.
