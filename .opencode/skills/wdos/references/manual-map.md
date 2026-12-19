# Manual lookup map

Resolve these paths from the repository root (`../../../../` from this
reference directory). Always check `docs/manual/README.md` for additions.
This map is a routing aid, not a second API reference.

| Task | Read |
| --- | --- |
| Launch, prerequisites, browser versus desktop, first session | `docs/manual/01-getting-started.md` |
| Lisp forms, printing, last result, help, editing keys, dialect differences | `docs/manual/02-the-prompt.md` |
| Persistent settings and `*env*`, prompt templates | Chapter 2: “User settings” and “Customizing the prompt from a script” |
| VM paths, permissions, storage backends, folder mounts, file/port I/O | `docs/manual/03-files-and-directories.md` |
| Boot and warm-mount setup | Chapter 3: “Session initialization” |
| Load/require/run-file, entry guards, relative dependencies, compile-file, macros, tests | `docs/manual/04-source-files.md` |
| Save/restore, compatibility, carried files, limits and excluded values | `docs/manual/05-images.md` |
| Break loop, restart selection, interrupt, guard, handlers, dynamic-wind | `docs/manual/06-errors-and-the-break-loop.md` |
| Startup failure, persistence failure, missing folder picker, missing prompt | `docs/manual/07-when-something-goes-wrong.md` |
| Exact built-in spelling, argument order and return value | `docs/manual/08-glossary.md`, generated from `lib/documentation.lisp` |
| Record constructors, accessors, identity and redefining types | `docs/manual/09-records.md` |
| Table lookup/defaults, updates, equality and traversal | `docs/manual/10-hash-tables.md` |
| Regex text/data syntax, match groups, replacement, limits | `docs/manual/11-regular-expressions.md` |
| Console state/drawing, RGBA, batching, frame/time, CSS page size | `docs/manual/12-console-input-and-layers.md` |
| Keyboard event signatures, exact shortcuts, recovery, focus, held keys | Chapter 12: “General keyboard events”; “Raw input” for legacy code |
| Explicit shared OS clipboard text, Tauri automatic permissions, browser genuine actions, races/cancellation | Chapter 12: “OS clipboard text”; `docs/clipboard.md` |
| Noninteractive system toast notifications in the canvas, Lisp queue/painter and lifetime bounds | Chapter 12: “System toasts”; `docs/notifications.md` |
| Terminal ports/controls, layer handles/modes/text, startup recipes | Chapter 12: “Live terminal ports”, “Program layers”, “Startup and prompts” |
| HTTP, text downloads, JSON/model streams, timeouts, cleanup, unsupported network features | `docs/manual/13-network-resources.md` |
| Finite audio clips, tracked voices, activation, limits and image restrictions | `docs/manual/14-finite-audio.md` |
| Circles, arcs, Bézier curves, thick lines on pixel layers; images from computed RGBA bytes | Chapter 12: “Circles, arcs, curves and thick lines”, “Building an image from pixels” |
| Reading and writing XML as SXML lists, namespaces, bounds | `docs/manual/18-xml.md` |
| Off-screen rasters: paths, transforms, fills, strokes, rendering rules | `docs/manual/19-raster-drawing.md` |
| SVG files: the subset, refusals, rendering to images, `'id` frames, tile seams | `docs/manual/20-svg-graphics.md` |

## When more evidence is needed

- `lib/` contains the Lisp libraries; VM `/lib/foo.lisp` corresponds to the
  repository's `lib/foo.lisp`. Boot-seeded commands/examples are described by
  `src/cog/programs.js`; do not assume every VM path is a host file.
- `tools/cog-transcripts.mjs` exports `typeLines` for reference or compiled
  REPL transcripts with seeded virtual files. Read its options before use.
- `tools/paces-cog-kernel.mjs` covers evaluator integration. Dedicated modules
  include `main-module`, `console`, `color`, `graphics`, `frame`, `page-size`,
  `config`, `permissions`, `disk`, `net`, `examples` and `pwa`.
  Run `npm run paces -- --list` to get the current list.
- For runtime bugs, inspect `src/cog/` (reference evaluator), `lib/compiler/`
  (compiled runtime/compiler), `src/wasm/` (worker bridge), and the relevant
  `src/os/`, `src/input/` or `src/fs/` host code. Architectural documents in
  `docs/` can include designs that are not yet implemented.

## Maintenance

Keep links and recipes aligned with the manual rather than copying the entire
glossary into the skill. Chapter 8 must be generated from
`lib/documentation.lisp`, never edited directly. Manual edits require
`npm run shell` and site regeneration; skill-only edits do not.
Follow `AGENTS.md` for compiler rebuilds, atlas-before-site ordering and checks.
