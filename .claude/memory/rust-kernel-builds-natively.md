---
name: rust-kernel-builds-natively
description: The Rust toolchain and wasm32 target are installed on Windows (2026-12-10); npm run wasm rebuilds the kernel natively, with ~/.cargo/bin on PATH
metadata:
  type: project
---

The owner installed Rust on Windows on 2026-12-10. The `wasm32-unknown-unknown`
target was added the same day, and `npm run wasm` (`tools/build-kernel.mjs`)
rebuilds `assets/wasm/wdos-kernel.wasm` natively.

- A session started before the install has no `~/.cargo/bin` on its PATH. Run
  `PATH="$HOME/.cargo/bin:$PATH" npm run wasm`.
- An ABI bump (`src/os/abi.js`) needs the kernel's `ABI_VERSION` in
  `kernel/src/lib.rs` raised and the kernel rebuilt. Otherwise the `os wasm` paces
  fail. The loader pace in `tools/paces-os.mjs` also lists each supported
  version.
- The native build and a `rust:1-slim` Docker build (rustc 1.100.1) write the same
  bytes. Docker stays a fallback.

**Why:** ABI 16 (math, for floats) needed a kernel rebuild before Rust was here. It
was done in Docker. The build script also had a Windows-only bug, `import()` of a
drive-letter path, which is now fixed.

**How to apply:** for kernel changes, run the native build and then `npm run shell`
(see [[committed-artifacts-regenerate]]).
