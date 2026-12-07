# The virtual machine

wdos boots a kernel into the display layer. `src/display/` is the machine's
screen; `src/os/` is the machine itself: paged linear memory, a syscall host, and
a kernel image that runs on both. This document covers the stage-1 boundary — the
part that has to be right before the kernel is compiled to WebAssembly.

The whole point of this stage is that the boundary is numeric. The kernel does
not hold a reference to the display or the clock. It writes arguments into linear
memory and calls a number; the host turns that number into an effect. A
`wasm32-unknown-unknown` kernel implements the identical sequence, so the only
thing that changes when the kernel becomes WASM is where the instructions come
from.

## Lifecycle

A machine moves through three states and never goes back:

```
  off ──boot()──▶ running ──exit(status)──▶ halted
```

- `boot()` runs the kernel's `boot(host)` once. A kernel that calls `exit` during
  boot leaves the machine `halted` instead of running.
- `tick()` advances one unit of machine time. A halted machine refuses, so a
  render loop cannot keep asking a dead kernel to work.
- `exitCode` is the status the kernel halted with, or `null` while it runs.

`Host` refuses every syscall after `exit`, which is what keeps a kernel that
wanders past its halt from printing into a console the user has already been told
is gone.

## Linear memory

One `ArrayBuffer`, addressed by byte offset, with values written little-endian as
WASM mandates.

| Property | Value |
| --- | --- |
| page size | 4096 bytes, the ABI's page |
| initial size | 16 pages (64 KiB) |
| growth | `grow(pages)`, byte-for-byte, old addresses stay valid |
| reads and writes | bytes: `readU8`/`writeU8`; 32-bit words: `readU32`/`writeU32` |
| byte runs | `readBytes` (a copy), `writeBytes` |
| text | `writeString` stages UTF-8 and returns the byte length; `readString` decodes |

The ABI page is deliberately smaller than a WebAssembly page (64 KiB): a JS
kernel counts its heap in 4 KiB pages, while a compiled kernel brings the memory
it was linked with and the loader adopts that image as-is, so an adopted image is
counted in the same 4 KiB pages but grows in whole WebAssembly pages.

Every accessor is bounds-checked by `DataView`, so a bad address raises a
`RangeError` naming the address instead of quietly reading `undefined` into a
kernel's arithmetic. Stage 1 has no allocator: the kernel owns the whole image and
lays its data segment out itself, exactly as a `no_std` WASM kernel will.

## The syscall ABI, version 1

`host.syscall(number, first, second)` — integers in, integers out. A compiled
kernel imports this one function; extra arguments are simply ignored, so an
import signature with three operands stays valid.

| Number | Name | Arguments | Returns |
| ---: | --- | --- | --- |
| 0 | `exit` | `status` | `0`, and the machine halts |
| 1 | `write` | `address`, `length` | the number of bytes printed |
| 2 | `timeMs` | — | whole milliseconds since boot |
| 3 | `clear` | — | `0` |

- `write` reads `length` UTF-8 bytes from `address` and appends them to the
  console. The text layer folds anything outside its CP437 code page to `?` on its
  own, so the ABI does not care what the console can draw.
- `timeMs` comes from an injected clock, so the pacing checks drive time instead
  of waiting for it.
- An unknown number is a `RangeError`, never a silent no-op: a kernel compiled
  against a newer ABI should find out immediately.

`ABI_VERSION` is exported from `src/os/abi.js` and reported in the kernel banner.
The loader compares it against the kernel's build-time constant before booting.

## Why the kernel is still JavaScript

Stage 1 ships the kernel as a plain ES module (`src/os/kernel.js`) on purpose. The
ABI is the part that is expensive to change once a compiler is in the loop, so it
is settled and covered first. The stage-1 kernel already behaves like the WASM
one: it owns its memory, stages a data segment, and prints the banner through
syscall 1.

The compiled kernel in the next section is that replacement, and nothing in
`Machine` or `Host` changed for it: the loader binds the module's `syscall`
import to `Host#syscall` and adopts the memory the module exports.

## The same kernel, compiled

`kernel/` is that stage-1 kernel in Rust: `#![no_std]`, no dependency beyond
`core`, and a module of about a kilobyte for `wasm32-unknown-unknown`. It imports
one function, `syscall`, and exports `memory`, `abi_version`, `boot` and `tick`;
its banner is the same text the JS kernel prints. `npm run wasm` builds it and
writes `assets/wasm/wdos-kernel.wasm`, which is committed, so a checkout and CI
need no Rust toolchain. Building it needs `cargo` and the target
(`rustup target add wasm32-unknown-unknown`). The committed module is what ships
and what the paces boot, so the deployed site and the checks see the same bytes.

`src/os/wasm.js` is the loader the ABI always promised. It instantiates the
module with `Host#syscall` bound as the import, refuses a module built against a
different `ABI_VERSION` before anything boots, and hands the machine the module's
own memory, so `write` reads the bytes the kernel staged:

```js
const { kernel, memory } = loadWasmKernel(bytes);
const machine = createMachine({ terminal, memory, kernel });
machine.boot();
```

The machine does not care which of the two kernels it is running: `boot` and
`tick` are the same two entry points, reached through the same numbered syscalls.

`public/app.js` boots the deployed console this way: it fetches the committed
module, and hands `createConsole` the kernel and memory the loader returned. The
offline shell precaches both, so the console boots the compiled kernel with no
network at all.

## Verification

`npm run paces` runs `tools/paces-os.mjs` last. It covers:

- byte and 32-bit word accessors with the little-endian layout, byte runs, and
  that `readBytes` copies rather than exposing the image;
- growth keeping old bytes and zeroing new pages, and out-of-bounds access
  raising `RangeError` instead of returning `undefined`;
- UTF-8 staging and decoding, including multi-byte characters;
- a boot that clears the console and prints the banner, memory size and all, in
  the text layer's own cells;
- the page console (`src/os/console.js`) booting the kernel, painting its banner
  inside the frame, and repainting the same boot at a new page size;
- the compiled Rust kernel booting through the loader on the same ABI: its banner
  in the text layer, the memory it reports matching the module memory the host
  adopted, a tick reaching it through the `syscall` import, and the loader
  refusing a module without the ABI's exports;
- `write` printing exactly the bytes it was given and reporting the byte count;
- `timeMs` counting from boot with a controlled clock;
- `clear` blanking the console;
- `exit` halting the machine, preserving the exit code, and refusing later ticks
  and syscalls;
- unknown syscalls raising, and two machines not sharing an image.

## Next

The emulator core behind the kernel: the console itself now boots the compiled
module.
