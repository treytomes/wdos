# wdos

A DOS-style system for the browser: a full-screen text console, a command shell, a
filesystem rooted at `/` and programs, built on WebAssembly and JavaScript.

To use it rather than build it, start with the [user manual](docs/manual/README.md).

wdos is **not an x86 emulator**. There is no CPU, no BIOS and no memory map to
virtualise; the hardware a real DOS machine needed is replaced by the browser.
What wdos reproduces is the behavior and feel of DOS — the console, the commands,
the 8×12 character grid — implemented natively and compiled to WebAssembly, on a
single Unix-style root rather than drive letters.

## Goals

- A DOS-like console in the browser with no plugins or native installs.
- The whole page is the screen: the display canvas fills the viewport and follows
  it as it changes size.
- Text drawn from the original 8×12 OEM code page 437 glyphs, so box drawing and
  block characters tile seamlessly.
- A command shell, a filesystem rooted at `/` with mount points, and Lisp
  scripts as the system's language.
- Programs as WebAssembly modules behind a small, DOS-shaped system interface.

## Status

Early. The display system has the color module, the reactive page-sized canvas,
the eight-layer manager, a solid-color layer, a pixel layer, a sprite layer, a
tile layer and the CP437 text layer, so every layer mode is implemented: a cell
grid derived from the page, 256-glyph atlas rendering, `print` with wrapping and
scrolling, a promise-based line editor, per-cell colors, inverse video and a
blinking cursor. The pixel layer owns a page-sized RGBA buffer with `setPixel`,
lines, rectangles, polygons, ellipses, `drawImage`, scrolling and alpha blending,
presented through an offscreen canvas at nearest-neighbour scale. The sprite
layer draws centred, scaled, rotated, tinted sprites in world coordinates,
culling the ones off the page. The tile layer paints a tile set into cells, with
odd-row and odd-column offsets, scrolling and viewport culling. Layers composite
strictly back to front with a per-layer alpha, so a whole layer can fade without
its contents changing, and the manager gives every layer a clean context so
leaked state cannot reach the layer above. The loop warns when a paint passes its
16 ms budget, and the device pixel ratio is capped at 2. The deployed page runs
the text layer as a live console booting the compiled Lisp REPL, and `demo.html`
demonstrates each layer with a toolbar. The filesystem behind the prompt is in
place: a root at `/` with `/etc`, `/bin` and `/tmp`, `/home` on the browser's own
store, `/dev/db` for records that outlive a reload, images that keep a whole
session, and the user manual in `docs/manual/`.

## Requirements

- Node.js 24 or newer (development and packaging default: `.nvmrc`; SDD and Pages verification: `.github/verification/.nvmrc`)

## Command-line scripts

With Node.js 24+, run a script once and capture its actual standard streams:

```sh
node bin/wdos.mjs docs/examples/cli-arguments.lisp Ada λ > actual.stdout
# Equivalent in an installed npm package: wdos file.lisp [args...]
# Checkout convenience: npm run cli -- file.lisp [args...]
```

No banner, prompt, returned filename or implicit value is printed. Standard
output is UTF-8, not the screen's CP437 glyphs; stderr is separate. The source
folder is mounted read-only at `/home`; `--writable-home` opts into writes.
No home init/config runs. Defaults are a 30-second deadline and 4 MiB combined
output; `--timeout MS` and `--max-output BYTES` set positive finite limits.
See [CLI semantics and capture tests](docs/manual/04-source-files.md#running-from-a-native-terminal).

## Standalone application pages

`npm run package-app -- --source DIRECTORY --manifest FILE --out NEW-DIRECTORY`
builds a static page that starts one application directly, without the general
REPL or personal home/session controls. The output includes its selected
source/data, runtime/compiler and isolated offline shell; existing output is
refused, never deleted. See [standalone applications](docs/manual/15-standalone-applications.md)
and the [ELIZA manifest](docs/applications/eliza.app.json).

## VS Code extension

This checkout includes project configuration, extension recommendations and
explicit validation/build tasks. See [the extension workflow](docs/extension-workflow.md).

[`src-vscode-ext/`](src-vscode-ext/README.md) contains the wdos Lisp extension:
documentation and completion, signatures, references, conservative rename,
compiler diagnostics, macro expansion, a persistent compiled WebAssembly REPL,
Run File, condition/restart debugging and portable MCP editor tools.
It bundles wdos's runtime and manual and needs Node.js 24+, not Pharo.

```sh
npm ci --prefix src-vscode-ext
npm run vscode:test
npm run vscode:package
code --install-extension src-vscode-ext/wdos.vsix
```

Its terminal mounts the selected workspace as writable `/home`; only run code
you trust. Browser rendering and native Tauri devices are separate hosts.

## Getting started

```bash
npm start        # prints the project banner
npm run atlas    # regenerates the CP437 glyph atlas from the vendored font
npm run compiler # rebuilds the Lisp compiler in assets/wasm/ from its seed
npm run site     # assembles dist/: index.html, app.js, src/ and the atlas
npm run icons    # regenerates the installed-app icons from their art grid
npm run shell    # rewrites the offline-shell cache version from the precached files
npm run paces    # headless display checks; exits non-zero on failure
npm run paces -- --list      # list selectable headless modules
npm run paces -- --module cog-kernel --check "last interactive result" --timing
npm run paces -- --browser   # browser-only checks in a visible page (Ctrl+C stops it)
python3 -m http.server 3001 --directory dist   # any static server, then open / 
```

`npm run paces` drives the color, page, manager, solid-color, text, pixel, sprite
and tile layers through their checks without a browser, then runs
`tools/paces-compositing.mjs` for draw order, layer alpha, context isolation, the
DPR cap and the frame budget, `tools/paces-reactivity.mjs` for resize, zoom,
zero-size and orientation/keyboard behavior, `tools/paces-input.mjs` for the
text line editor, `tools/paces-glyphs.mjs` for the 256-glyph sheet,
`tools/paces-tiles.mjs` for overlapping tiles, `tools/paces-cog.mjs` and
`tools/paces-cog-kernel.mjs` for cog-lisp and its REPL at the prompt, and
`tools/paces-pwa.mjs` for
the installable app — manifest, icons, precache list and cache version; the Pages
workflow runs it before every deploy. `npm run paces -- --browser` instead serves
`tools/paces-browser/` and opens it in the default browser: real raster output, a
glyph in its device-pixel cell at the current DPR, the 256 glyphs rasterising
distinctly with their box-drawing joins and blocks tiling seamlessly, each layer
mode painting, and real keydown events driving the line editor. The server runs
until Ctrl+C; `--port <n>` pins its port.

For everyday development, select a module with `--module NAME` (repeat it for
several modules) and optionally select checks with `--check "text"`. The check
filter is a literal, case-insensitive substring of the full label, including its
group; omitted check bodies do not run. A filter matching nothing fails instead
of reporting a false pass. `--timing` shows the ten slowest checks in each module
and ranks module durations; module wall time includes imports and setup.
Direct invocations such as `node tools/paces-cog-kernel.mjs --check "last interactive result" --timing`
support the same check filter and timing report.

Plain `npm run paces` remains the complete sequential, fail-fast validation used
by CI. Focused runs do not replace it before a release or milestone.

The atlas image is generated rather than committed, so build it before serving the
site; CI runs the same site step and publishes `dist/` to Pages, so
<https://treytomes.github.io/wdos/> is the console itself. `public/app.js` is the
browser entry point: it loads the atlas, boots the Lisp REPL into the CP437
console, and ticks the machine once per animation frame. The prompt is Lisp land:
type a form such as `(* 6 7)` and press Enter, and the kernel prints its value at
the prompt through `write_cells`, so the console scrolls the way a DOS one does
and asks for the next line. `(+ 1 2)` → `3`; `(define (square n) (* n n))` then
`(square 7)` → `49`, because a session's definitions survive from line to line.
The REPL is cog-lisp compiled to WebAssembly, its machine in a worker, so a
line can wait on a `/home` file; a first visit reloads once to become
cross-origin isolated, which the worker needs. `?kernel=cog` boots the
JavaScript evaluator it is checked against.
<https://treytomes.github.io/wdos/demo.html> shows each display type on its own,
and all of them together, with a toolbar (or keys 1-6), and links back to the
console.

`public/sw.js` is the offline shell: it precaches the console, the demos, the
display modules, the atlas and the icons, answers navigations from the network
first so a deploy is picked up on the next load, and answers everything else from
the cache first, so a page that has loaded once starts with no network at all.
The cache name carries a hash of those precached files, written by `npm run
shell`; change one of them and the version moves, and `npm run paces` fails until
it does. `npm run icons` regenerates the installed-app icons from the 16x16 art
grid in `tools/make-icons.mjs`.

The modules can also be driven directly:

```js
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';

const atlas = await loadFontAtlas();
const screen = createDisplaySystem({ atlas });
screen.start();
screen.text.print('Hello from wdos\n');
```

Without an atlas the system starts with only the background layer lit.

## Layout

| Path             | Purpose                                                    |
| ---------------- | ---------------------------------------------------------- |
| `src/display/`   | Page canvas, display manager, color and layer types       |
| `src/fs/`        | Path, mount table, VFS and storage providers              |
| `src/os/`        | Linear memory, syscall host, machine and console          |
| `src/core/`      | The sanity kernel and the text-plane adapter              |
| `assets/fonts/`  | The CP437 8×12 glyph sheet and the generated atlas        |
| `lib/`           | cog-lisp's own library, and its compiler to WebAssembly   |
| `assets/wasm/`   | The compiled runtime and compiler the page boots           |
| `docs/`          | Display architecture and design notes                      |
| `docs/manual/`   | The user manual: launching, the prompt, files, compiling, images, glossary |
| `LICENSES/`      | Third-party notices and licence status                     |
| `public/`        | Page, demos, entry points, manifest, icons and the offline shell |
| `tools/`         | Build scripts (font atlas, icons, shell version, site assembly) |
| `tests/`         | cog-lisp's suites and transcripts, and the compiler's sessions and programs |

## Filesystem permissions

System files are read-only from the VM. Ordinary files are editable only inside
`/home`, `/tmp` (memory-only scratch space, cleared on reboot), and the mounted
`/mnt/host` folder. Device I/O remains available, but device entries and mount
points cannot be deleted. Image restoration obeys the same restrictions.

## Color records

The standard library provides immutable RGBA color records at boot:
`(color 255 0 0)`, `color?`, the channel accessors and `color=?`.
Alpha defaults to 255; `color:red` and the other CGA palette constants are
shared by the planned console/graphics APIs. See the
[color-record examples](docs/manual/02-the-prompt.md#color-records).

## Console controls

`(clear)` clears the console and moves its caret home without losing the session.
`(console-clear!)` is the canonical form. Both flush earlier output and control
the same terminal handle used for `/dev/console` and `/dev/tty` I/O; there are
no sibling `*-ctl` devices.

## User settings

`/home/.wdos.json` holds persistent user preferences. To use four-column tab
stops instead of the default eight, write `{"tab-width":4}` and reboot.
Settings are read from the mounted `/home` disk before either REPL starts.
A missing file uses defaults; invalid settings warn without preventing startup.
The settings initialize the VM's `*env*` hash table. For a session-only change,
evaluate `(hash-table-set! *env* 'tab-width 4)`; subsequent console output and
editing use the new interval immediately.
See [the manual](docs/manual/02-the-prompt.md#user-settings-homewdosjson).

## The display system

Lisp tile maps, owned tile sets and CPU atlas composition are documented in
[manual12](docs/manual/12-console-input-and-layers.md#tile-sets-and-maps).
Finite examples are `tile-map.lisp` and `tile-composition.lisp` under
`/usr/examples`; use a fresh unused layer0. Generic off-screen display handles
remain a separate pending milestone.

Eight layers, numbered 0 (front) to 7 (back), composited over black. Each layer
can be `off`, `solidColor`, `text`, `pixel`, `tile` or `sprite`, and each owns a
surface sized to the page rather than to a fixed resolution. Colors are plain
`{ r, g, b, a }` objects with 0–255 channels, and every display has an `alpha`
from 0 to 1 for whole-layer fades.

The manager composites strictly back to front and gives every layer a clean
context — page transform, layer alpha, `source-over`, smoothing off — before it
draws, so leaked state cannot reach the layer above. The page is reactive: a size,
zoom or DPR change re-lays every layer once, a zero-sized page (hidden tab,
minimised window) paints nothing, and the visual viewport follows an orientation
flip or the on-screen keyboard. `createDisplaySystem()` takes `frameBudget`
(default 16 ms, warned once a second when exceeded) and `maxDpr` (default 2).

Coordinates are CSS pixels with the top-left origin, matching the canvas and
`ImageData`; text is an 8×12 CP437 grid. The full layer model, mode table,
coordinate conventions and the deliberate differences from Mini Micro are in
[docs/display.md](docs/display.md). The design notes, decisions and remaining
work live in [TODO.md](TODO.md).

## Font

The text display uses the 8×12 OEM code page 437 face, drawn from the project's
own glyph sheet, `assets/fonts/oem437_12.png`: a 128×192 PNG holding a 16×16 grid
of 8×12 cells, one per code page 437 byte, ink on a transparent background. It is
an owned asset with no third-party terms, which is why it replaced the earlier
unix4lyfe BDF (that face, pixel for pixel, so the console renders as it did). The
sheet's checksum and provenance are in [assets/fonts/README.md](assets/fonts/README.md),
and [LICENSES/README.md](LICENSES/README.md) records that no third-party material
is vendored. `npm run atlas` rebuilds the atlas image and descriptor,
`npm run atlas -- --check` fails if the committed descriptor drifts from the
sheet, and the image itself is generated rather than committed so it can never
disagree with the checksummed source.

## License

WDOS is licensed under the [MIT License](LICENSE). See [third-party notices](LICENSES/README.md) for component attribution and license terms.
