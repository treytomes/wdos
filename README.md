# wdos

A DOS-style system for the browser: a full-screen text console, a command shell, a
filesystem, batch files and programs, built on WebAssembly and JavaScript.

wdos is **not an x86 emulator**. There is no CPU, no BIOS and no memory map to
virtualise; the hardware a real DOS machine needed is replaced by the browser.
What wdos reproduces is the behaviour and feel of DOS — the console, the commands,
the drive letters, the 8×12 character grid — implemented natively and compiled to
WebAssembly.

## Goals

- A DOS-like console in the browser with no plugins or native installs.
- The whole page is the screen: the display canvas fills the viewport and follows
  it as it changes size.
- Text drawn from the original 8×12 OEM code page 437 glyphs, so box drawing and
  block characters tile seamlessly.
- A command shell, a mountable filesystem with DOS-style paths, and batch files.
- Programs as WebAssembly modules behind a small, DOS-shaped system interface.

## Status

Early. The display system has the colour module, the reactive page-sized canvas,
the eight-layer manager, a solid-colour layer and the CP437 text layer: a cell grid
derived from the page, 256-glyph atlas rendering, and `print` with wrapping and
scrolling. The cursor, per-cell colours, the shell and the filesystem are still to
come.

## Requirements

- Node.js 20 or newer (for development tooling)

## Getting started

```bash
npm start        # prints the project banner
npm run atlas    # regenerates the CP437 glyph atlas from the vendored font
```

The atlas image is generated rather than committed, so build it before mounting the
text layer (CI does this on every deploy):

```js
import { createDisplaySystem, loadFontAtlas } from './src/display/index.js';

const atlas = await loadFontAtlas();
const screen = createDisplaySystem({ atlas });
screen.start();
screen.text.print('Hello from wdos\n');
```

Without an atlas the system starts with only the background layer lit. There is no
browser entry point yet; the display modules in `src/display/` are the pieces the
future front end will mount.

## Layout

| Path             | Purpose                                                   |
| ---------------- | --------------------------------------------------------- |
| `src/display/`   | Page canvas, display manager, colour and layer types      |
| `src/system/`    | Planned: shell, filesystem, program loader                |
| `assets/fonts/`  | Vendored CP437 8×12 font and the generated atlas          |
| `public/`        | Static site published to GitHub Pages                     |
| `tools/`         | Build scripts (font atlas generator)                      |
| `test/`          | Planned: tests for the display system and the core        |

## The display system

Eight layers, numbered 0 (front) to 7 (back), composited over black. Each layer
can be `off`, `solidColor`, `text`, `pixel`, `tile` or `sprite`, and each is sized
to the page rather than to a fixed resolution. Colours are plain
`{ r, g, b, a }` objects with 0–255 channels. The design notes, decisions and
remaining work live in [TODO.md](TODO.md).

## Font

The text display uses the 8×12 OEM code page 437 face, vendored from
[unix4lyfe's CP437 fonts](https://unix4lyfe.org/cp437/). No licence is stated
upstream (the files are dated 2003), so it is committed as a placeholder and will
be replaced with an owned tileset if that becomes a problem. Provenance,
checksums, the licence status and the generated atlas format are documented in
[assets/fonts/README.md](assets/fonts/README.md). The atlas image itself is built
by `npm run atlas` and by CI rather than committed.

## License

Not chosen yet.
