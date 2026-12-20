# Lisp notebooks: `.lispnb`

The first phase5 implementation provides a generic **wdos Lisp notebook**:
Markdown narrative plus ordinary Lisp code, independent of any application.
It must not claim or reinterpret Expert's `.kbnb` format.

## Version 1 file contract

UTF-8 JSON, with exactly these document and cell fields:

```json
{
  "format": 1,
  "cells": [
    { "id": "narrative", "kind": "markdown", "source": "# A Lisp experiment" },
    { "id": "definitions", "kind": "code", "language": "wdos", "source": "(define square (lambda (x) (* x x)))" },
    { "id": "example", "kind": "code", "language": "wdos", "source": "(map square '(1 2 3))" }
  ]
}
```

Source/Markdown is preserved exactly, including line endings. JSON whitespace
is normalized on save. IDs are unique strings of 1–64 ASCII letters, digits,
`-` or `_`; the editor assigns UUIDs to new/duplicated cells. Unsupported versions,
unknown fields, missing IDs, other languages, NUL and malformed Unicode refuse.
The editor accepts zero bytes as a blank/untitled initialization; its first save
writes explicit format1 JSON. Nonempty files always require the full contract.
The file saves only IDs and source/narrative. Outputs, execution summaries,
runtime fingerprints and VM state are transient; opening saved JSON never
restores authority or runs hidden metadata.

| Bound | Version 1 |
| --- | --- |
| File, including JSON encoding | 4 MiB |
| Cells / pending cells per notebook | 512 / 512 |
| Each cell's source, including Markdown | 256 KiB UTF-8 |
| Combined stdout + printed value per execution | 256 KiB UTF-8 |
| Running cell deadline | 30 seconds |
| Executions per VM, then explicit restart | 256 |
| Simultaneously live notebook VMs | 4 |
| External protocol frame / pending stdout | 2 MiB / 2 MiB |
| PNG snapshots per cell / aggregate encoded bytes | 8 / 4 MiB |
| Each PNG / axis / pixels | 2 MiB / 2048 / 262144 |
| Retained PNG outputs per notebook | 16 MiB |
| PNG transport chunk | 49152 bytes, then base64 inside JSON |

The notebook's ephemeral tree has an 8 MiB aggregate budget, a 2 MiB limit for
snapshot PNGs, and 256 KiB plus staging delimiters for other files. Core bitmap,
capture, PNG and 256 MiB worker JavaScript heap limits remain unchanged. This is
not a whole-process RSS or hostile-code sandbox guarantee.

## Using a notebook

Open a `.lispnb` file and select **wdos Lisp (isolated compiled VM)**. Use native
Run Cell/Run All controls. Opening does not start a notebook VM. Node.js 24+ is
required (`wdos.nodePath`); execution requires workspace trust.
`examples/experiment.lispnb` is a self-contained starting point.
**wdos: New Lisp Notebook** creates an untitled notebook without executing it;
save it with the `.lispnb` suffix.

- **wdos: Restart Lisp Notebook** discards state; the next explicit execution
  boots a fresh VM without replay.
- **wdos: Stop Lisp Notebook** stops running/queued work and discards state.
  The native running-cell cancellation button has the same policy.
- **wdos: Get Lisp Notebook Execution Status** returns copied generation, order,
  source hashes, stale flags and runtime fingerprint; it evaluates nothing.

The controller uses the project's selected runtime/source root when available,
otherwise the configured/bundled runtime and selected workspace. Without a
workspace, a saved notebook mounts its own parent read-only; untitled notebooks
use memory-only home. Saved notebooks must be inside the selected source root.
Moving/Save As or runtime/root reconfiguration requires an explicit restart to
change an already-live session's mount context.

## Runtime semantics

- One fresh isolated **compiled wdos VM per notebook**, sharing definitions
  across explicitly run cells; notebooks do not share live state.
- Run All and multi-cell selections execute in document order, one cell at a time.
  Requests capture source before queueing. Changed/deleted queued cells are skipped;
  cancelled queued cells never run. Caught Lisp errors mark one cell failed and
  subsequent requested cells still run in the same VM.
- Actual execution order is recorded, not inferred from document order. Editing,
  reordering or deleting a completed cell does not undo effects; re-running can
  replace definitions/state. Editing a running cell leaves its captured source
  executing and visibly labels the result stale.
- Opening never executes cells or personal init. Restart discards VM state and
  does not silently replay cells; source remains intact.
- A cell is one `(begin …)` evaluation unit. Its complete source must read before
  evaluation; definitions persist and its last non-unspecified value is printed.
  It is not an implicit `run-file` main module (`main-module?` is false).
  A read-only, host-owned synthetic file beside the notebook supplies the ordinary
  active-load directory for nested imports, without writing to the native tree.
  Runtime receipts identify this synthetic path and the executed cell/source hash;
  runtime conditions are text reports, not invented precise compiler spans.
- Stdout streams as copied plain text. Ordinary current-error-port text shares
  this noninteractive host's output. The last value uses the captured standard
  runtime `write`, including cycles and opaque markers; no user printer/getter is
  invoked merely to render an output. Status/value files cross a separate
  validated channel; marker-like stdout cannot become a successful result.
- Default noninteractive input is EOF. Explicit live terminal reads/debugger waits
  stop the VM and cancel the queue; no input UI or future-cell-as-input path exists.
  General/raw input has no notebook event UI and remains bounded by the deadline.
- Running cancellation, timeout, output overflow, unhandled host/transport failure,
  close and restart discard the VM. Forced termination does not promise Lisp
  unwind cleanup or rollback. VS Code itself requests cancellation when deleting
  an executing cell; this likewise stops the VM, rather than pretending deletion
  is a source transaction. Restart is always explicit.
- Completed output remains evidence of captured source, not a current-state view.
  A native cell status item and the status DTO mark changed-source/stopped/restarted
  results stale. Reordering is not a new execution. Deleted-cell results are not
  attached to another cell.
- Project source is read-only, `/tmp` is bounded ephemeral storage, and no personal
  initialization/configuration is imported. No native network, clipboard, audible
  audio or live graphical notebook presentation is supplied. Explicit PNG
  snapshots are supported; the underlying text/off-screen host
  is not a physical console/canvas certification.

## Inline images and display snapshots

`(notebook-image! source)` is an **explicit, notebook-only** presentation call.
It accepts a live wdos image or capturable owned display, returns no value, and
does not release or modify the source. A returned image by itself is still an
ordinary value: there is no automatic capture or traversal of arbitrary values.

```lisp
(let ((d (make-display 'pixel)))
  (dynamic-wind
    (lambda () #f)
    (lambda ()
      (resize-display! d 256 128)
      (clear! d color:blue)
      (draw-line d 0 0 255 127 color:white)
      (notebook-image! d))
    (lambda () (release-display! d))))
```

Use existing wdos bitmap/raster/SVG and owned-display APIs to produce the source.
The same notebook VM performs the drawing. `notebook-image!` captures through
the standard **`save-image`** source pipeline into temporary VFS PNGs; the
extension only validates/transports bytes and uses VS Code's standard
`image/png` output beneath the cell. There is no second graphics VM, renderer,
compositor, JavaScript plotting library, canvas readback or preview window.
No arbitrary native paths, URLs, raw SVG/HTML or executable output is accepted.
The small helper is installed only in notebook sessions, not normal Run File,
CLI or the standard library.

Capture is a snapshot **at the call**, so subsequent edits, resizing or release
of the source cannot change its PNG. Up to eight snapshots can be emitted per
cell. Successful snapshots are delivered on normal/caught cell completion, in
call order after its text output, including snapshots preceding a caught error.
Cancelled/terminated cells do not promise delivery of staged pictures. Re-running
replaces a cell's outputs; editing or restarting marks them historical/stale,
not live graphics. Text and image outputs are not saved in format1.

Borrowed layers refuse: use `make-display` with explicit dimensions. Pixel,
solid-color, sprite/tile and bitmap paths reuse the existing CPU source
renderers. Owned text capture currently reports the core missing-CPU-CP437-atlas
refusal; the notebook does not supply a fake font or pretend to be the browser
host. Images exceeding notebook bounds refuse before capture where dimensions
can be checked. Unavailable/stale sources and encoding refusal are visible
caught errors, not silent fallback rendering.

Each PNG is validated by the core structural/CRC and full decode checks before
transport. Bounded chunks await real stream backpressure; the receiving side
checks count, offsets, dimensions, PNG structure and SHA-256 before constructing
an output. Completion must match the cell/source and image receipts. At most
16 MiB of encoded PNG outputs are retained per notebook; clearing/deleting image
outputs or re-running their cells releases this accounting. This is not an OS
memory or physical rendering certification.

## Language tooling and follow-up

Notebook-cell documents use ordinary highlighting, completion, hover, local
definitions and isolated compiler/dependency diagnostics. Their owning notebook
URI supplies import context; it is explicitly registered/validated, not treated
as a native cell filename. Analysis is per-cell source, **not** a reconstruction
of earlier executed cells. Notebook Rename is refused for now; global references
are not merged with other notebooks merely because names match.
Existing isolated compiler-macro policies still apply: ordinary forms are not
executed, arbitrary macros can run in a separate bounded compiler VM, never the
notebook's live VM.

The notebook-only image helper has scoped hover/completion; it is not a new
standard-library name.

Two further tasks remain separate:

- **Optional saved data-only outputs:** define opt-in bounded PNG/text storage
  with captured source/runtime receipts and historical/stale labels. Decide
  format evolution separately; never persist VM images/handles, restore runtime
  authority, or rerun cells merely to open saved output.
- **Embedded interactive graphics:** reuse the existing preview host/transport,
  input and visibility lifecycle. First settle ownership of the one notebook VM;
  do not silently start a separate graphics VM or replay cells to manufacture a
  canvas. No parallel renderer, automatic sound/network activation or
  knowledge-specific notebook protocol.

Unsupported capabilities must remain visible.
Specialized domain cells, serializers, ask/inference protocols and renderers
remain the responsibility of companion extensions.

Headless `test/notebook.test.mjs` exercises real compiled VMs and external transport.
`npm run test:notebooks` exercises the actual VS Code1.90 serializer/controller,
two notebooks, native queued/running cancellation, edit/delete races, restart,
inline snapshots in later cells, transient saves and language-client
import/diagnostic context in a fresh profile.
This does not certify physical input/rendering or other VS Code/OS versions.
