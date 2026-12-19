# 5. Images

## What an image is

This chapter means a **saved session**, not a bitmap picture. Owned graphics
[bitmap images](12-console-input-and-layers.md#bitmap-images) have separate
creation/drawing/release APIs and cannot be carried as session-image handles.
`load-image`/`save-image` read/write ordinary PNG files through the VM filesystem;
they do not perform session `save`/`restore`. Written PNG files may travel as
ordinary files, but restoring them does not reconstruct a live bitmap handle.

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
It does not hold OS clipboard authority, native handles, pending actions or
private snapshots. An explicitly returned clipboard string is ordinary data and
can be saved; restoring it never changes shared OS clipboard text. Accepted
restoration cancels unissued clipboard jobs; a refused restore preserves current
unrelated resources. Already-issued OS writes may still finish, without rollback.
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

## Isolated Host Save check

Do not experiment with Restore in your working console: it replaces definitions
and can rewrite files. A developer fixture provides a separate compiled console
with a fresh **memory-only home**, no home init/config, folder restoration,
OPFS, real-home mount or Restore control. It shares production Host routing,
the semantic prompt gate and the toolbar Save action; it is not a new normal
startup mode. In a source checkout, run:

```sh
npm run atlas
node tools/browser/serve-host-save.mjs
```

Open the printed `/tools/browser/g5-host-save.html` URL in a **new tab**, not
your existing console. The server uses a fresh loopback port and isolation
headers; ordinary `python -m http.server` lacks the headers this compiled
fixture needs. Stop the fixture with **Dispose**, close its tab, then Ctrl+C
the server. The fixture expires after 15 minutes, the server after 20.

1. Click **Install finite context**. This runs the quiet-load,
   `main-module?`-guarded
   [host-save-context.lisp](../examples/host-save-context.lisp), installing
   `demo-host-save-value` and a colored `image-test! ` prompt. It does not write
   files or capture Host+S. Type `42` and Enter as a harmless last-result sentinel.
2. At an **empty top-level prompt**, click **Save test image**, then physically
   hold the configured Host key and press S. Each accepted action runs
   `(save "/home/session.wdimg")`, refreshes the image list and requests a test
   image download. Only keep these harmless test downloads. Successful Save
   appears in line history; `_` remains `42`. A download request is not proof
   the browser allowed or finished it.
3. Hold S to repeat; release Host before S, then reverse the release order.
   Expect one Save per new S press, no extra `s` in the prompt, and no stuck
   chord after release. Click the Host-key button to select an allowed
   non-typing key such as Insert or Menu and repeat. This fixture does not
   persist the selection; the normal console keeps it when storage permits.
4. Half-type `abc` without Enter and try Host+S and the Save button: expect
   refusal and the same draft, history, last result and colors. Remove the
   draft yourself. Repeat with the fixture's executing frame wait, application read, raw-key, TEXT,
   debugger and continuation controls. Save must refuse without interruption,
   injected text, changed ownership or a new image download. Ordinary `s`
   and Left Ctrl+S remain application data when the platform delivers them;
   the Host chord never becomes an application Save. Raw/TEXT checks end
   after ten reads (each at most one second); the application read has a
   ten-second interrupt deadline. Use the offered debugger abort/continue
   commands and finish or cancel a continuation yourself.
5. At top level, `(demo-host-save-cleanup)` synchronously restores the prior
   prompt, without changing colors or persistent settings. The harmless data
   definitions remain until this isolated VM is disposed. No reference replay
   or physical keyboard certification is implied by this example.

Browser tools that send **page keys** do not prove physical OS/Chrome Host-key
delivery. Right Ctrl+S may be a browser Save-page chord; Menu, AltGr and other
keys may be reserved or layout-dependent. If the OS/container intercepts a
gesture or a download is blocked, record it as a limitation, choose a supported
Host key where possible, and use the toolbar—do not synthesize an event and
call it a pass. Tauri/WebKit needs its own physical run in an independently
isolated app identity and data directory; do not launch a test that can be
rerouted by single-instance handling into your running app.

Implementation/headless checks are not physical acceptance. Record OS,
engine/version, keyboard/layout, configured key, actual gestures, download
outcome and any reserved chords. The developer checklist has the full evidence
matrix; native browser/PWA and Tauri gates remain open until those observations
are supplied.

The developer page now includes **Mixed VM contextless** and **Mixed VM
hello[1,4)** controls for the
[finite native inspector](12-console-input-and-layers.md#native-acceptance-not-automatic-certification).
These execute the actual compiled worker with one ordered reader; Host+S must
refuse while that scope is active. Contextless mode expires after120 polls
of250ms; selected mode also ends on its first complete valid replacement.
Escape leaves the scope normally. They do not save an editor document, call
clipboard APIs or install persistent settings.

Expand **G5 evidence dashboard** to record a named gate, proof level, conditions
and exact observation plus copied diagnostics. It stores at most32 reports
in this page's memory, with no clipboard access or export downloads. Snapshot
includes request count/image byte size, copied history/style, semantic state,
reader/mask, proxy/context/capture/buttons and CSS/cell geometry. A top-level
line reader is expected; only a leftover raw/general reader is a cleanup failure.
Reports remain unreviewed until the parent/human acceptance process checks the
applicable targets. In the source checkout, `tools/browser/g5-acceptance.md`
has small groups with explicit pass/failure/unavailable observations.

## What cannot be saved

Nearly every value can be saved. The exceptions are a *restart* (a value from
the condition system, [Chapter 6](06-errors-and-the-break-loop.md)) and a
condition or port that contains itself. If a variable holds one of these,
`save` reports an error instead of saving.

Reachable **live terminal ports** and opaque **graphics handles**, even stale
ones, are also refused. This includes released/stale bitmap, sprite and tile-set wrappers:
explicit release invalidates authority but does not make a rooted wrapper serializable.
Sprites retain image backing independently of released image authority; attached
released sprites retain backing until cleared/reset. Neither graph is saved.
Tile sets retain source images, and tile reserves retain released sets until
detached/replaced/reset. No such authority travels in a session image; a saved
ordinary map matrix or PNG path does not reconstruct it. The reader refuses
canonical tile-set wrappers before restoring files.
Close terminal ports and keep layer, sprite, tile-set and bitmap handles local;
owned off-screen display wrappers, live or stale, are likewise refused by the
session writer and canonical incoming reader. Display-source consumers retain
immutable bitmap snapshots, not serializable native/mutable display authority.
Explicit release does not make a wrapper image-compatible. Portable capture/PNG
files are separate from session images.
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
