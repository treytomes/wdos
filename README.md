# wdos

A WASM-based DOS: a small DOS-compatible environment built to run in the browser
via WebAssembly, with Node.js used for tooling, testing and headless runs.

This repository is at the very beginning — the scaffold is in place and the
emulator core is still to be written.

## Goals

- Boot a DOS-like environment entirely in the browser, no plugins or native
  installs.
- Implement the pieces a real-mode DOS machine needs: x86 real-mode execution,
  memory layout, BIOS interrupts and a subset of DOS (`INT 21h`) services.
- Keep the core portable: the same WebAssembly module should run in the browser
  and under Node.js.
- Support a usable text-mode console plus a filesystem that can mount disk
  images.

## Status

Early scaffold. Nothing boots yet.

## Requirements

- Node.js 20 or newer (for development tooling)

## Getting started

```bash
npm start
```

For now this prints the project banner; there is no build step yet.

## Planned layout

| Path            | Purpose                                                  |
| --------------- | -------------------------------------------------------- |
| `src/index.js`  | Node entry point and host shell                          |
| `src/core/`     | Emulator core (CPU, memory, BIOS/DOS services)           |
| `src/web/`      | Browser front end: screen, keyboard, disk mounting       |
| `test/`         | Tests for the core                                       |
| `tools/`        | Build and image-preparation scripts                      |

Directories are added as the pieces land.

## Roadmap

1. Real-mode x86 interpreter with a test harness.
2. BIOS video (`INT 10h`) text output and keyboard input (`INT 16h`).
3. DOS file services (`INT 21h`) backed by an in-memory or image-backed volume.
4. Compile the core to WebAssembly and wire it into a browser front end.
5. Boot a real DOS disk image.

## License

Not chosen yet.
