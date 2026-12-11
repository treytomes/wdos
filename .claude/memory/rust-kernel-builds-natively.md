---
name: rust-kernel-builds-natively
description: Rust is installed on Windows (2026-12-10) with ~/.cargo/bin needed on PATH; the Rust wasm kernel it once built was retired in E9 (2026-12-11), so Rust now serves only src-tauri
metadata:
  type: project
---

The owner installed Rust on Windows on 2026-12-10, with the
`wasm32-unknown-unknown` target. It built the old Rust kernel (`kernel/`,
`npm run wasm`), which Track E9 removed on 2026-12-11 along with
`assets/wasm/wdos-kernel.wasm`, `src/os/wasm.js` and `src/os/image.js`.

- A session started before the install has no `~/.cargo/bin` on its PATH: prefix
  `PATH="$HOME/.cargo/bin:$PATH"` for `cargo` (now only the desktop app,
  `src-tauri/`).
- An ABI bump (`src/os/abi.js`) no longer needs any rebuild outside JS: the
  compiled REPL is rebuilt with `npm run compiler`.

**Why:** the earlier note said ABI bumps needed a kernel rebuild; that is no
longer true, and following it would send a session looking for a crate that is
gone.

**How to apply:** if something still mentions `npm run wasm` or `kernel/`, it is
stale; see [[committed-artifacts-regenerate]].
