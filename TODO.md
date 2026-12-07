# TODO — the system behind the prompt

What is finished lives in [DONE.md](DONE.md): the display system, the font and its
atlas, the WASM machine, the console and the shell. This file is what is still
open, and the decisions that constrain how it gets built.

## Goals and constraints

- **A DOS-like console in the browser** with no plugins or native installs, where
  the canvas *is* the page: full viewport, no scrolling, no other page content.
- **Eight layers**, numbered 0 (frontmost) to 7 (backmost), composited over black,
  with six modes each: `off`, `solidColor`, `text`, `pixel`, `tile`, `sprite`.
- **Text is 8x12 OEM code page 437**, all 256 glyphs, drawn from the project's own
  sheet.
- **Host-side compositing only**: no emulated hardware semantics leak upward.
- **Everything reactive**: every display follows the page size, the device pixel
  ratio and browser zoom, and never draws stale geometry after a resize.
- **A DOS-shaped machine**: a kernel behind an ABI, a shell in front of it, and
  programs loaded from the filesystem it can walk.

## Settled decisions

These hold for the work that remains; the reasoning is in
[docs/display.md](docs/display.md) and [docs/core.md](docs/core.md).

- **Coordinate origin: top-left.** `(0, 0)` is the page's top-left corner, `x`
  grows right and `y` grows down, matching the canvas and `ImageData`. Text row 0
  is the top row. One convention everywhere, no flips at the API boundary.
- **Color objects, not hex strings.** `{ r, g, b, a }` with 0–255 channels
  everywhere; a CSS string exists only inside the draw call.
- **Attribute bit 7 is a bright background, never blink.** Blinking is hostile on
  a modern display; revisit only if a program depends on it as a signal.
- **A page shrink clips, it does not reflow.** Text keeps its backing buffer, so a
  program's own layout survives a transient resize.
- **The console owns the caret.** A program prints through `write_cells` at the
  caret the console keeps; it does not paint the screen itself.
- **One ABI, two kernels.** Anything the JavaScript kernel can do, the compiled
  one does too, and a pace compares their screens.
- **One root, `/`.** No drive letters and no volumes the shell has to track: a
  single absolute namespace with mounts hanging off it, `/dev` for devices, and
  everything path-shaped resolved the Unix way. The reasoning is in
  [docs/fs.md](docs/fs.md).

## Next: one root, `/`

[docs/fs.md](docs/fs.md) settles the shape: nodes, a mount table, path
resolution, `/dev`, and OPFS as the writable provider behind a polled ABI.

- [ ] Path parsing and normalization: absolute and relative paths, `.` and `..`
      (clamped at the root), component and length errors — and a pace that drives
      a normalization table rather than one example.
- [ ] The mount table with a memory provider, so `CD` and `DIR` walk a real tree
      and `DIR` lists names, sizes and dates instead of `(no files)`.
- [ ] `/dev`: `console`, `tty`, `null` (and `random` later) as devices the VFS
      enumerates, so `CD /dev` and `DIR /dev` are real before anything is stored.
- [ ] Files as byte ranges with the DOS attributes that matter here (directory,
      read-only, hidden), plus the commands that read and write them — `TYPE`,
      `DEL`, and copying between paths.
- [ ] ABI v5: `open`, `close`, `read`, `write`, `seek`, `scan`, with the pending
      convention (`-1` and call again) documented in `docs/os.md` alongside v1–v4.
- [ ] The OPFS provider behind `/home`: the tree on the main thread, sync access
      handles in a dedicated worker, Web Locks for the per-file lock, and
      `estimate()`/`persist()` surfaced rather than assumed.
- [ ] Paces for all of it: path tables, the VFS over the memory provider, the
      devices, reading back what was written, and the same behavior from the
      compiled kernel.

## Next: the first program

- [ ] A program image the shell loads from the filesystem and runs — the first
      thing this machine executes that is not the kernel.
- [ ] An ABI surface for a program rather than for a kernel: argv, exit code,
      standard output through the console, and the filesystem calls above.
- [ ] The loader: where programs live, how they are found, and what happens when
      one asks for more memory than is free.
- [ ] `kernel/` gains a second crate, so a program can be built from Rust the way
      the kernel is, and a pace runs the JS and compiled paths side by side.

## Next: the shell grows up

- [ ] Batch files (`.BAT`): a file of commands run line by line, so a program and
      the shell can be exercised together.
- [ ] Command history and recall, and editing the line the console already
      supports, so `F3`-style repeats need no new editor.
- [ ] Redirection of a program's output to a file, which is the filesystem and the
      shell meeting.
- [ ] Errors that say what went wrong, in the style the prompt already uses
      (`Bad command or file name`).

## Out of scope for now

Sound, keyboard, mouse and gamepad input beyond text input, and disk images. The
filesystem comes first; programs and batch files follow it, and the display layer,
the boot path, the shell and the core's first devices stay covered by
`npm run paces`.
