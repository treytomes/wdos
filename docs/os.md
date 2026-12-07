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
| page size | 4096 bytes, fixed as WASM fixes it |
| initial size | 16 pages (64 KiB) |
| growth | `grow(pages)`, byte-for-byte, old addresses stay valid |
| reads and writes | bytes: `readU8`/`writeU8`; 32-bit words: `readU32`/`writeU32` |
| byte runs | `readBytes` (a copy), `writeBytes` |
| text | `writeString` stages UTF-8 and returns the byte length; `readString` decodes |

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
A future loader compares it against the kernel's build-time constant before
booting.

## Why the kernel is still JavaScript

Stage 1 ships the kernel as a plain ES module (`src/os/kernel.js`) on purpose. The
ABI is the part that is expensive to change once a compiler is in the loop, so it
is settled and covered first. The stage-1 kernel already behaves like the WASM
one: it owns its memory, stages a data segment, and prints the banner through
syscall 1.

The loader that replaces it instantiates a `wasm32-unknown-unknown` module with
its linear memory attached to `Memory` and its `syscall` import bound to
`Host#syscall`; `Machine` then takes the module's exports as its `boot` and `tick`.
Nothing in `Machine`, `Host` or `Memory` needs to change for that.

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
- `write` printing exactly the bytes it was given and reporting the byte count;
- `timeMs` counting from boot with a controlled clock;
- `clear` blanking the console;
- `exit` halting the machine, preserving the exit code, and refusing later ticks
  and syscalls;
- unknown syscalls raising, and two machines not sharing an image.

## Next

The Rust `no_std` kernel compiled to `wasm32-unknown-unknown` against this ABI,
then the emulator core behind it.
