# TODO — Tauri desktop shell for wdos

Package and run `wdos` as a native desktop application via Tauri v2 while keeping the browser PWA and GitHub Pages build intact. Both outlets run the exact same `dist/` frontend and `wdos-kernel.wasm` binary; Tauri adds an optional native host layer for local files, databases, CORS-free networking, and host tools.

## Goals and constraints

- **Zero bundler, shared `dist/`:** Point Tauri's `frontendDist` directly at `../dist` built by `npm run site`, and enable `withGlobalTauri: true` so `public/` and `src/` stay plain ES modules.
- **Isolated Rust crate:** Keep `src-tauri/Cargo.toml` separate from `kernel/Cargo.toml` (no shared Cargo workspace). `kernel/` is `#![no_std]` for `wasm32-unknown-unknown`; `src-tauri/` is `std` native.
- **PWA untouched:** `npm run paces`, `npm run shell`, `public/sw.js`, and the GitHub Pages workflow must continue to work with zero Tauri dependencies.
- **Same kernel, pluggable host:** `Host#syscall` stays synchronous and non-blocking (polled on `tick()`, like `read_line` in ABI v3) so async Tauri `invoke()` calls and async browser APIs (OPFS, `fetch`, `showDirectoryPicker`) sit behind the same boundary.

## 0. Prerequisites and environment check

- [x] Verify Rust/Cargo toolchain and host Tauri v2 system dependencies (e.g., WebKitGTK, GTK, `libssl-dev` on Linux).
- [x] Decide how to invoke Tauri CLI (`cargo install tauri-cli --version ^2`).
- [x] Confirm `npm run atlas && npm run site && npm run paces` passes on the current baseline before adding `src-tauri/`.

## 1. Scaffold `src-tauri/`

- [x] Create `src-tauri/` with:
  - `src-tauri/Cargo.toml` (`tauri = "2"`, `serde`, `serde_json`)
  - `src-tauri/build.rs` (`tauri_build::build()` + Linux `xsettings` compatibility schema compilation)
  - `src-tauri/src/main.rs` and `src-tauri/src/lib.rs`
  - `src-tauri/tauri.conf.json` (`frontendDist: "../dist"`, `withGlobalTauri: true`, window defaults suited to the full-viewport CP437 canvas)
  - `src-tauri/capabilities/default.json` (minimal core window/app permissions)
- [x] Generate or copy desktop app icons into `src-tauri/icons/` (generated from `public/icons/icon-512.png`).
- [x] Update `.gitignore` to ignore `src-tauri/target/` and `src-tauri/gen/`.
- [x] Add `package.json` convenience scripts (`tauri:dev`, `tauri:build`).

## 2. Boot `wdos` in the Tauri window

- [x] Guard `registerOfflineShell()` in `public/app.js` so `sw.js` does not register when running inside Tauri (`window.__TAURI_INTERNALS__`).
- [x] Verify `tauri dev` launches the window, loads `assets/fonts/cp437-8x12.atlas.png` and `assets/wasm/wdos-kernel.wasm`, renders the sanity kernel cleanly on resize/DPR changes, and accepts keyboard input at the prompt.
- [x] Verify `demo.html` also works inside the Tauri window (or link navigation behaves cleanly).
- [x] Confirm `npm run paces` still passes with no regressions.

## 3. Native host bridge (JS <-> Tauri IPC)

- [x] Add a thin runtime detection helper (`src/os/native.js`: `isTauri()`, `invokeNative()`, `getHostInfo()`) that uses `window.__TAURI__.core.invoke` when in Tauri and falls back cleanly in the browser PWA.
- [x] Implement initial Tauri commands in `src-tauri/src/` to validate the bridge end-to-end:
  - [x] `host_info`: report OS/arch and Tauri host availability.
  - [x] Scoped filesystem commands (`fs_get_root`, `fs_set_root`, `fs_stat`, `fs_list`, `fs_read_text`, `fs_write_text`, `fs_read_bytes`, `fs_write_bytes`, `fs_mkdir`, `fs_remove`) rooted in `FsScope` (`WDOS_FS_ROOT` or cwd) with traversal/symlink checks.
  - [x] `http_request` (or `fetch` proxy): CORS-free HTTP/HTTPS calls for local LLMs (Ollama, `llama.cpp`) and cloud model APIs.
- [x] Keep any async Tauri command results queued/polled cleanly so they integrate with `wdos`'s frame-loop `tick()` model.

## 4. Future integration (once VFS / Lisp layer lands)

- [ ] Wire Tauri host drivers into the Unix-style VFS mounts (`/mnt/host`, `/dev/net`, `/dev/db`) behind the syscall boundary.
- [ ] Add database bridge commands (local SQLite file access or Postgres/DB client) exposed as VFS/device nodes.
- [ ] Add optional, explicitly-permitted host process execution (`/dev/proc`) for running native CLI tools from the Lisp shell.
- [ ] Test `tauri build` for native desktop bundles and (optionally) add a dedicated GitHub Actions workflow separate from the Pages deploy.

## 5. WebAssembly features in each webview (TODO.md, Track E4)

The compiled runtime ([docs/runtime.md](docs/runtime.md)) needs WasmGC, `i31ref`,
tail calls through function references, `exnref`, GC types shared between
modules, and a shared table of `eqref`. Open `probe.html` (from `public/`, at
the site root) in the webview. It prints a verdict and a JSON record. Paste the
record here, with the OS and webview version.

- [x] Windows, WebView2: Edge 158 has every needed feature, and JSPI too
      (probed headless on 2026-12-10). WebView2 is the same engine.
- [ ] macOS, system WebKit: the first macOS release whose WebKit has all of them.
- [ ] Linux, WebKitGTK: the first WebKitGTK release that has all of them, and
      what the common distributions ship.
