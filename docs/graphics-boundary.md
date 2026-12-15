# Track F graphics boundary — first layer milestone

**F2 layers and program-owned text drawing implemented locally for review.**
The console API in [console.md](console.md), frame/time APIs and CSS page-size
query are already available. None of the work below blocks prompt styling,
positioned text, raw CP437 cells or foreground/background colors.

## Boundary

- Graphics uses syscall **31**, ABI **23**, not a file device or a reused slot.
- Keep graphics messages separate from terminal-handle controls, but use the
  same ordered worker/page delivery discipline: bounded asynchronous mutation
  batches, synchronous queries and explicit error barriers.
- Flush before a query, input wait, frame wait and datum completion. `wait-frame`
  must drain graphics as well as console work once graphics batches exist.
- Copy payloads before returning to the VM. Colors cross as validated RGBA
  bytes from the existing standard color record, never JS objects or CSS strings.
- Validate complete envelopes, operations, handle kinds and protected-slot rules
  before applying a batch. Surface backend failures as Lisp conditions.

## First public milestone: layers

Expose the initial layer operations through `(require 'display)`:

- `display-layer`, `display-mode`, `set-display-mode!`;
- a display predicate and selected alpha query/setter;
- solid-color query/setter.

Keep Lisp's existing `display` procedure unchanged. Program-owned text drawing
uses cell coordinates and its own `display-dimensions`; `display-size` remains
the CSS page query. Pixels, images, sprites and tiles follow later.

## Console protection is a prerequisite

- Layer **3** is the console. `display-mode 3` may report `text`, but obtaining
  its graphics handle or changing its mode, alpha, color or contents is refused.
- Never register the console object as a VM-accessible graphics resource.
  Guessed IDs must not bypass that rule.
- Future installation/moving operations must reject destination 3 before
  detaching their source. Trusted bootstrap is distinct from the VM layer API.
- When line input owns the console, temporarily suppress program layers 0–2
  and 4–6 for readability. Retain solid-color 7; suppress non-solid 7 over a
  fresh opaque black backing. This is a renderer presentation override, not a mutation of
  selected alpha or an erasure of program-layer contents. Raw mode/program
  execution restores normal presentation; debugger line input uses the override.

## Handle model

- One registry per VM/renderer binding; no JS objects travel into Lisp.
- Typed opaque wrappers with private IDs and no public field setters. Prefer
  canonical library records initially, avoiding a new Wasm value type.
  Handle-specific printing must recognize actual registered types, not merely
  record names, and must leave ordinary record printing unchanged.
- IDs increase monotonically and are not reused within the VM's lifetime.
  Every request validates the registry entry and its kind.
- A layer handle also identifies its attachment generation. Add a monotonic
  slot revision at the manager boundary so an old handle remains invalid even
  when the manager later reactivates the same reserved JS display object.
- Repeated queries within the same attachment generation refer to the same
  resource. Mode changes invalidate the old generation before subsequent use.
  Wrappers use ordinary canonical record printing (`#<display>`), without
  changing the printer for other record types.
- Layer-owned displays are borrowed, bounded resources. Off-screen displays
  and other owned resources need explicit release/session cleanup; their
  dependency/free rules must be settled before those families are exposed.

## Conservative first image policy

Refuse saving reachable opaque graphics wrappers, including stale wrappers,
until a reconstruction/persistence contract exists. Do not serialize an ID that
could accidentally refer to a different resource after restore.

Successful session restoration/reboot must invalidate the old graphics registry
and clean up program-layer resources without replacing the console. A refused
restore must leave resources intact. Detailed image/sprite/tile dependency rules
and GPU disposal remain decisions for their implementation milestones.

The managed-backdrop exception is explicit: successful restore preserves the
**current** solid layer-7 color and alpha while invalidating its old handles.
Non-solid 7 resets to solid black/alpha 1. Reboot uses the normal stack and
normal user initialization; restore does not rerun initialization.
Scripts use the generic setters with ephemeral handles, not a new public setter.
The internal `%console-backdrop-color` contrast getter uses operation 7 under
graphics 31 and allocates no handles; see the recipe and contract in display.md.

## Focused acceptance

- Slot bounds/mode/alpha/color validation and guarded errors in both evaluators.
- Layer-3 refusal on the Lisp surface **and** raw host request path.
- Stale generation rejection, including mode-away/mode-back to a reserved object.
- Ordered mutation/query/frame behavior and posts counted for batched mutations.
- Line/debugger readability without changing selected program alpha/content.
- Save/restore refusal and cleanup without damaging the console or user files.

The prompt agent works on terminal presentation independently. Its changes must
not depend on these proposed graphics procedures.

The implemented packet format and public contracts are in
[display.md](display.md#lisp-layers-first-f2-milestone). Other
graphics families remain later milestones; owned-resource dependencies and
full persistence have deliberately not been invented here.

## Additive text transport

Operations 12–14 extend graphics syscall 31 without changing ABI 23:

- 12 is a text operation: unsigned handle ID, unsigned drawing operation,
  then the drawing payload. Only clear (0), dimensions (1), colors (4/5),
  inverse (6/7), region clear (15), signed scroll (16), positioned text (17),
  cell query (18), literal cell write (19), and the private VM tab-interval
  query (20) are allowed. The last reads synchronized VM settings through the
  host's existing mirror, without acquiring a terminal descriptor.
- 13 defers an owned copy of a text mutation. Queries are synchronous barriers.
- 14 submits a whole batch of length-prefixed operation-12 packets, at most
  3000 bytes. Every envelope, attachment and drawing payload is validated
  before any effect. Text and existing fixed-width graphics batches retain order.

These drawing payloads reuse the console drawing validator directly on the
program-owned `TextDisplay`, not via a console descriptor. No input controls,
port routing or keyboard owner is exposed. Managed text construction receives
its actual slot, so a non-console layer never transiently attaches keyboard
listeners. Public `display-write-at!` preflights source strings before chunking;
the host also rejects CR/LF in an entire positioned-text packet. The complete
approved handle-first API is documented in display.md and lib/documentation.lisp.
