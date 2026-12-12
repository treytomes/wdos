---
name: rust-kernel-builds-natively
description: Rust on Windows now serves only the desktop app (src-tauri); ~/.cargo/bin may be off PATH; tauri-cli installed 2026-12-12; check the window with tools/tauri-check.mjs, never trust the fakes alone
metadata:
  type: project
---

The owner installed Rust on Windows on 2026-12-10. Its old job, the Rust
kernel (`kernel/`, `npm run wasm`), was retired in E9 on 2026-12-11, so Rust
now builds only the desktop app, `src-tauri/`. `tauri-cli` 2.13 was installed
with `cargo install` on 2026-12-12.

- Git Bash here has no `~/.cargo/bin` on PATH. `npm run tauri:dev|build` adds
  it (tools/tauri.mjs); a raw `cargo` needs `PATH="$HOME/.cargo/bin:$PATH"`.
- The page is embedded in the executable: rebuild
  (`npm run tauri:build -- --debug --no-bundle`) before checking the window,
  or the check runs an old page.
- `node tools/tauri-check.mjs` drives the real window over WebView2's remote
  debugging (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`), typing at the prompt.
  Ask the page about itself only after it boots: the first target is blank.
- An ABI bump (`src/os/abi.js`) needs no rebuild outside JS:
  `npm run compiler`.

**Why:** the host paces drive the providers against a fake bridge, and the
fake spoke Linux's `io::Error` words. Windows words a missing file differently,
so every create under `/mnt/host` failed on Windows from D2 until the window
was checked on 2026-12-12. The bridge now sends a kind (`io::ErrorKind`).

**How to apply:** after a change to `src-tauri/`, `src/os/native.js` or a
native provider, run the window check, not only the paces. Never branch on an
OS error's words. If something mentions `npm run wasm` or `kernel/`, it is
stale; see [[committed-artifacts-regenerate]].
