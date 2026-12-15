# wdos — Agent Ramp-Up Guide

This file captures the essential, verified information future OpenCode sessions need to work in this repo without guessing. Every line answers "Would an agent likely miss this without help?" — if not, it's left out.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Prints the project banner (`wdos 0.1.0 — WASM-based DOS`) |
| `npm run atlas` | Regenerates the CP437 glyph atlas PNG + JSON from the glyph sheet `assets/fonts/oem437_12.png`. The image is **generated, not committed**; CI re-generates it each run. |
| `npm run atlas -- --check` | Fails if the committed atlas descriptor drifts from the glyph sheet. Run before committing. |
| `npm run compiler` | Rebuilds the compiled Lisp compiler from its committed seed, `assets/wasm/wdos-runtime.wasm` and `wdos-compiler.wasm`, and writes them back once they compile themselves unchanged. Run it after changing `lib/compiler/`, or the paces fail. `--from-scratch` starts from the reference evaluator; `--check` only verifies. |
| `npm run typecheck` | Runs `tsc --noEmit` — catches JSDoc/TypeScript errors in `src/` and `tools/`. |
| `npm run paces` | Headless pacing checks, run in order by `tools/paces-run.mjs`. Includes display, OS, path, VFS and Tauri-launcher checks. Exits non-zero on first failure. |
| `npm run paces -- --list` | Lists headless module names. Use `--module NAME` (repeatable) for focused runs; `--check "text"` selects full check labels by literal, case-insensitive substring. No matches fails, never silently passes. |
| `npm run paces -- --module cog-kernel --check "last interactive result" --timing` | Focused last-result checks without the expensive kernel stress tests. `--timing` reports the ten slowest checks per module and ranks module wall times (imports/setup included). Individual `node tools/paces-*.mjs` scripts accept `--check` and `--timing` too. |
| `npm run paces -- --browser` | Runs the same checks in a visible browser page; `Ctrl+C` stops it. |
| `npm run site` | Assembles `dist/`: index.html, app.js, `src/`, `lib/`, the atlas, and the compiled runtime and compiler in `assets/wasm/` that the page fetches and boots. It also converts the manual's Markdown, `docs/manual/*.md`, to the HTML pages in `dist/docs/manual/` with `tools/manual-site.mjs`: a browser shows a `.md` file as text or downloads it, so the site ships HTML, and the console page's **user manual** link opens `docs/manual/index.html`. `dist/` is not committed: CI builds it and publishes it, and a change to `lib/compiler/` still needs `npm run compiler` first. **Must run after `atlas`**; CI order is atlas → paces → typecheck → site. |
| `npm run shell` | Writes the offline shell's cache version, `public/sw.js`, as the hash of the files the shell precaches. Run it after editing anything that list holds: the manual (`docs/manual/*.md`), `tools/manual-site.mjs`, `public/`, `lib/`, or the atlas. |
| `npm run icons` | Regenerates the installed-app icons (192px, 512px, maskable-512px) from the art grid. |
| `npm run icons -- --check` | Fails if any committed icon PNG drifts from the art grid. |
| `node tools/unicode-tables.mjs` | Writes the compiled runtime's Unicode tables, the runs in `lib/compiler/runtime.lisp`, from V8's data, which is what the reference evaluator asks: upcase, downcase, the letters, the decimal digits and the white space, for every code point. Run `npm run compiler` after it. `--check` fails when the committed tables are stale; the paces run the same comparison. |
| `npm run tauri:dev` / `npm run tauri:build` | Launch desktop Tauri through `tools/tauri.mjs`, which strips Snap linker/module paths (`LD_*`, `GTK_PATH`, `GIO_MODULE_DIR`, `XDG_*`) that otherwise break the app and WebKit with `__libc_pthread_init` symbol errors. `dev` also serves `dist/` with `tools/dev-server.mjs` and points the window at it: the Tauri CLI's built-in dev server sends no COOP/COEP, so its page is not cross-origin isolated and the compiled REPL's worker cannot start. `--no-dev-server` turns that off. |
| `python3 -m http.server 3001 --directory dist` | Serves the built site locally; then open http://localhost:3001/ in a browser. |

## Monorepo Structure

| Path | Purpose |
|---|---|
| `src/display/` | Page canvas, display manager, colour and all layer types (text, pixel, sprite, tile). Entry point for the display system. |
| `src/input/` | The console's one keyboard owner: line/raw routing, bounded events and held-key state shared with the worker. |
| `src/fs/` | Path normalizer, mount table (VFS) and storage providers. No DOM, no `src/display/`, no browser globals: the paces import it directly. |
| `src/os/` | Linear memory, the syscall host, the machine lifecycle and the console. |
| `src/core/` | The sanity kernel (`sanity.js`) and the text-plane adapter (`screen.js`). |
| `src/` | Small shim (`src/index.js` prints the banner). |
| `src/cog/` | cog-lisp's reference evaluator in JavaScript, and the `?kernel=cog` prompt that runs it. |
| `src/wasm/` | The compiled REPL's host: the worker its machine runs in, and the page's side of it. |
| `lib/` | cog-lisp's own library and its compiler to WebAssembly (`lib/compiler/`). |
| `assets/fonts/` | The project's own CP437 8×12 glyph sheet (`oem437_12.png`) + generated atlas PNG + JSON descriptor. The atlas PNG is **generated, not committed** — run `npm run atlas` to regenerate. |
| `public/` | Page, demos, entry points, manifest, icons, and the offline shell cache. Icons are generated from the art grid by `tools/make-icons.mjs`. |
| `tools/` | Build scripts: font atlas, icons, shell version, site assembly (the manual's HTML included), the glossary, the manual's pages, pacing checks. |
| `dist/` | Built site output — published to GitHub Pages, the manual's HTML pages at `dist/docs/manual/` included. Never edit directly; regenerate with `npm run site`. |
| `docs/` | Display architecture and design notes. |
| `docs/manual/` | The user manual, written in Markdown. `npm run site` turns it into the HTML pages in `dist/docs/manual/`; the chapter order is the file name order. |
| `TODO.md` | Remaining work and design decisions. |

## Build & Test Order Matters

CI (`.github/workflows/ci.yml`) enforces this sequence:

1. `npm ci` — install deps
2. `npm run atlas -- --check` — verify the committed atlas matches the glyph sheet
3. `npm run atlas` — generate the atlas; its PNG is not committed, so CI builds it every run
4. `npm run paces` — headless pacing checks; fails fast on first error
5. `npm run typecheck` — `tsc --noEmit`
6. `npm run site` — assemble dist/ (depends on atlas being up to date)

**Never run `npm run site` before `npm run atlas`.** The site assembly references the atlas PNG/JSON.

### When CI stops running on push

Once, for about an hour, every push to `main` created **no** `github-actions` check
suite while `workflow_dispatch` ran fine — and pushes to a probe branch, a
brand-new minimal `on: push` workflow and an API-made commit were all dropped the
same way. It was not the YAML, the `branches:` filter or the workflow being
disabled: the repo's push event stopped creating workflow runs, and a run from
before the outage was stuck in `queued` with zero jobs and refused both `cancel`
and `force-cancel` (`Cannot cancel a workflow re-run that has not yet queued`).

Recognise it by comparing check suites on the pushed commit — `gh api
repos/treytomes/wdos/commits/<sha>/check-suites` shows other apps' suites but no
`github-actions` one — and by `gh api "repos/treytomes/wdos/actions/runs?head_sha=<sha>"`
answering `0`. **A working `workflow_dispatch` alongside a silent push trigger is
the symptom, not the remedy**: do not "fix" it by adding `schedule:` or
`workflow_dispatch` as the way CI starts.

What cleared it, in one pass: give the workflow a **fresh registration** (rename
the file, e.g. `pages.yml` → `ci.yml`), **scope `concurrency.group` to the ref**
(`pages-${{ github.ref }}`) so one wedged run cannot hold a group every push
needs, and **toggle Actions** off and on for the repo
(`PUT /actions/permissions {enabled:false}` then `{enabled:true}`) so GitHub
re-provisions its event hooks. The first push after the toggle was still
dropped; the next one was not. Verify with `gh api
"repos/treytomes/wdos/actions/runs?head_sha=<full sha>"`: a `push`-event run must
appear **without** a dispatch. GitHub keeps listing the deleted workflow file as
an inactive entry afterwards; that is cosmetic and it no longer runs.

## Quirks & Gotchas

- **Only leading `~` and `~/` expand to virtual `/home`.** Internal `expandHome` runs before VFS/interpreter/Host lookup and compiled active-file path resolution; embedded `~`, `~name`, URLs and mount-registration strings remain literal. `normalize`/`isAbsolute` keep their portable literal contracts. Permission checks and image logs use canonical expanded paths, so `~/../etc` stays read-only and deleting `~` cannot remove the mount root. Compiled paths validate NUL and all components before normalization/staging. Check `--module tilde-home`, `--module path` and `--module permissions`.

- **G3 mouse/wheel input is implemented in both evaluators.** ABI 26 advertises mask511 and default general mask31 (key/pointer/wheel/resize/recovery); text still requires explicit opt-in. Terminal31 converts drawable CSS positions to current complete text cells, without DOM polling/DPR multiplication. The one owner binds its pointer source only to the page canvas; captured outside release, native cancel and blur clear button state, and adjacent compatible moves alone may coalesce. Wheel preserves pixel/line/page units. Recovery snapshots now include mouse state. Touch/pen/gamepads remain pending. Check `--module pointer` and `--module cog-kernel --check G3`; native fixture is `tools/browser/g3-native-pointer.html`.

- **Compiler tooling is compiler-owned and separate from the live REPL.** `compiler-analyze` consumes bounded URI/source/import snapshots and returns API-1 diagnostics, scalar source spans, binding IDs/scopes, expansions with macro origins and dependencies. Source mode installs safe procedure/record declarations and literal data in private public cells; module mode does not. Ordinary forms are not run, but arbitrary macros still require an isolated VM. Analysis restores compiler state and does not mutate input document objects; normal compile-file still emits deferred failures. `src-vscode-ext/` uses cancellable fresh Wasm sessions, a pooled reader, dependency invalidation and fingerprinted clean builds. Worker-only lifecycle messages distinguish prompts, continuation, application reads and debugger suspension; application input never completes an editor request. Check `--module vscode-ext`; compiler changes still require `npm run compiler`.

- **G4 text is explicit opt-in, not REPL paste or a Unicode console font.** ABI 25 supports mask499 with text/composition/edit/replacement; default general mask19 remains keyboard/resize/recovery. `set-input-text-caret!` uses terminal32 and revision-tagged `set-input-text-context!` terminal33; G3 geometry31 remains unallocated. Text-selected keys have char `#f`; committed text/replacement is the sole insertion path. Context windows are at most3000 UTF-8 bytes with scalar selection offsets; <=64KiB commits reserve all queue parts atomically. The native owner proxy is transient and external editable focus remains excluded. Native Chromium fixture `tools/browser/g4-native-text.html` proves basic typing/selection/cleanup, not OS IME/clipboard behavior. Check `--module text` and `--module cog-kernel --check G4`.

- **Prompt completion uses trusted snapshots, not live per-key VM queries.** Ctrl+Left/Right traverse scalar-indexed Lisp tokens; Ctrl+Space performs whole-symbol completion/common-prefix extension. Tab is unchanged. `editor-tokens.js` bounds and validates snapshots; only trusted initial REPL/debugger reads receive them, never application/continuation input. The protected `prompt_symbols` runtime export preserves frames/depth and its worker-local `read_line` stop=-5 capture never reaches the Host. Caches are transient and refresh at prompt acquisition; unsupported CP437 scalars and over-limit candidate sets produce no completion. Check `--module editor-tokens` and `--module cog-kernel --check "symbol completion"`.

- **Explicit program entry is `run-file`, not `load` or `require`.** Both evaluators implement `(run-file path)` and `(main-module?)`. Require is cached; load and run-file execute every time. Only run-file marks its innermost active file frame as main; ordinary nested load/require frames are false, nested run-file frames true, and unwinding restores the caller. This is a dynamic execution-context predicate for top-level guards, not lexical Python-style module identity. Calls/eval inherit the active frame; the prompt is false. Compiled files choose entry status when executed, never when compiled. Entry frames survive suspension/replay, are not image state, and native trap reset clears flags plus load paths. Check `--module main-module` and `--module cog-kernel --check main-module`. The manual is chapter 4.

- **H1 sound is a design, not an implemented device.** `docs/audio.md` specifies `/dev/snd/default`, signed16 mono finite clips, bounded upload/commit/start, eight voices, genuine toolbar activation and image/replay lifecycle. H2 must first fix handle-aware worker control dispatch and bounded binary/replay reservations; terminal request numbers alone cannot identify an audio operation. No audio procedures or ALSA emulation are available yet.

- **G2 general keyboard input is implemented alongside legacy console events.** ABI 24 adds terminal-handle requests 27–30 under existing syscall 27 (not new syscalls). `with-input-events` selects key/resize plus mandatory recovery; `input-read-event` and exact `input-event-matches?` operate on canonical wrappers from `lib/input-event.lisp`. General and legacy reads cannot compete or cross subscriptions; projection preserves the unchanged console record. General overflow reserves a priority boundary snapshot, while legacy keeps its 256-event/drop-oldest behavior. Toolbar/editable focus is excluded; settled focusout checks recover non-focusable canvas clicks. No pointer/wheel/text input yet. Check `--module cog-kernel --check G2` and `--module console`; contracts are in `docs/input.md` and manual chapter 12.

- **F2 layer handles, program text and the console backdrop are implemented in both evaluators.** ABI 23 adds graphics syscall 31. `display-layer` is separate from standard `display`; layer 3 is protected. `off`, `solid-color` and `text` modes, alpha and solid colors are implemented; pixel/tile/sprite APIs are still pending. Handle-first text APIs include `display-write-at!`, raw cells, `display-dimensions` (cells, unlike page `display-size`), colors, `display-inverse?`, clear/regions/scroll. Graphics requests 12–14 reuse drawing preflight without acquiring a terminal input owner; 100 cell mutations use two worker posts. Layer 7 is the solid backdrop: configure it with `(set-display-color! (display-layer 7) (color 24 36 56))`, without retaining an opaque handle globally. Transparent console-cell backgrounds expose it; opaque cells do not change. Successful image restore invalidates handles but preserves the current solid backdrop color/alpha; non-solid layer 7 resets to black. Input focus suppresses other program layers through presentation only. Check `--module graphics`.

- **Prompts are data-only templates, not rendering callbacks.** `lib/prompt.lisp` supplies `prompt-segment`, `set-prompt!`, `reset-prompt!` and copied `prompt-settings`. Dynamic segment symbols are `home-source`, `current-directory` and `home-relative-directory`; settings live under `'prompt` in `*env*` and retain canonical record identity in images. Private source metadata is transient. The backdrop getter is captured before user init, and environment synchronization reads exact symbol entries rather than invoking arbitrary equality procedures. Keep style restoration independent of caret restoration. Check `--module cog-kernel --check prompt`.

- **`/home/init.lisp` loads after system initialization and on successful warm home mounts.** The standard boot script enters available `/home` before user initialization on boot/reboot, even without an init file; warm mounts do not force a directory change. Missing scripts are quiet; forms execute normally without an invented `(init)` call. Safe scheduling coalesces mounts and waits for active programs, open datums, partial input and raw input. Home metadata is delivered first: actual native paths when available, browser folder names otherwise, honest memory/origin-storage labels. The worker's protected `prompt_home_source(address, UTF8ByteLength)` export must preserve reentrant VM frames/depth; never route it through the resetting REPL entry wrapper. Check `--module cog-kernel --check home` and `--module disk`.

- **The Track F console procedure core is implemented.** `docs/console.md` settles built-in `console-*` operations, protected layer 3, colors/caret/cells/regions, scoped input and state, and terminal-handle control. Colors, control (27), clear, dimensions/caret/style, effective tab width, `with-console-state`, positioned text, raw cells, clipped regions, signed scrolling, live terminal ports, public `console-control`, batching/flush and raw input are implemented in both evaluators. ABI 22 added frame/time APIs and CSS page-size queries; ABI 23 retains them and adds the F2 layer bridge. Later graphics primitives and input devices remain separate work. Controls live in `src/os/terminal-control.js`; checks use `--module console` and `--module cog-kernel --check "console drawing"`, `"console state"`, `"with-console-state"` or `"raw console"` (one filter per run). Drawing validates the whole source before effects and uses bounded visible runs. Scope restoration preserves a pending wrap at unchanged width. Keep standard `display` untouched; F2's layer accessor is `display-layer`. Do not treat other planned procedures as available yet.

- **Page size is CSS geometry, never a text-grid estimate.** ABI 22 adds `display_size` (30), returning eight bytes of unsigned width/height; public `(display-size)` is in both evaluators and is a drawing/error barrier. `public/app.js` hands `screen.page` through `createConsole`/`Machine` to `Host`. The source stays live; the renderer's reserved toolbar inset is already removed. Headless text hosts use their actual last `layout(page)`, cached BEFORE the unchanged-grid return; unlaid-out recorders refuse, zero surfaces return zero, and fractional injected measurements round to whole CSS pixels. Never multiply by DPR, use canvas backing dimensions, infer from cells/font metrics or poll the DOM in a query. CSS-only resizes notify raw input too, but `console-event-size` remains in cells; DPR-only changes produce no input resize. Page snapshots journal reply bytes at syscall argument 0, like the clock. Check `--module page-size` and `--module cog-kernel --check "display size"`; installed-app paces guard the live page binding.

- **Frame waits and time are VM-local, not file calls.** ABI 21 adds `wait_frame` (28) and `real_time` (29). `Machine.tick()` advances the Host frame BEFORE ticking its kernel; browser ticks come from requestAnimationFrame. A wait needs a frame after the request, never an unrelated callback or repeated poll. `wait-frame` flushes drawing/errors first, returns unspecified and is interruptible; compiled continue requests a fresh frame, while reference interruption unwinds. Halt/reboot cancels waits. `get-internal-real-time` uses exact monotonic elapsed milliseconds and `internal-time-units-per-second` is 1000. The worker reads a shared BigInt64 page clock without round trips (frame/message-sampled resolution); the reference journals eight-byte replies, whose target is syscall argument 0, unlike file read/control. Neither clock nor pending waits are image state. Reference waits retain the existing bounded datum-replay budget; continuous animation uses the worker. Check `--module frame` and `--module cog-kernel --check "frame and time"`. Worker test submission must let accepted line promises settle BEFORE its startup tick; `withoutFrame` observes progress without accidentally granting another frame.

- **Raw input has one owner and a canonical record type.** `TextDisplay.consoleInput` (`src/input/console.js`) owns the persistent keydown/keyup/blur listeners, routing to line editing or a 256-event raw queue, never both. Actual mode changes drop old events; blur drops events/held keys; physical key counts preserve logical Shift when only one Shift is released. Private controls 23–26 query/select mode, read a 32-byte event with timeout and query held keys. `lib/console-event.lisp` loads at boot with a private canonical `%console-event-type`; no setters, and modifier/size lists are rebuilt from scalars. Images retain event values, not input state. The worker's ten-word shared bitset makes held-key queries local (not delivery barriers). Compiled debugger scopes take line mode and restore raw on continue; abort/native traps restore line. The reference unwinds a pending raw scope on interruption, without a resumable compiled debugger. Use `--check "raw console"` and `--module console`. `HostFiles` journals whether each flush barrier originally had a private fd: acquiring it later in a pending datum must not insert a new syscall or repeat output on replay.

- **Default-console batching has explicit error barriers.** `src/fs/console-batch.js` owns 3072-byte envelopes: private control 22 defers a mutation, 20 submits a whole batch, 21 consumes its first refusal once. The worker queues and posts without a per-cell round trip; the reference Host queues owned copies. `createTerminalControl` preflights all payloads/capabilities before effects and latches errors. Non-empty output/environment changes submit earlier mutations in order; empty runtime write-buffer flushes MUST NOT split batches. Queries, input waits, batch exhaustion, datum completion and exit/reboot call `console-flush`; failed delivery preserves `_`. Explicit terminal controls remain synchronous. Use `--check "console batching"` and `--module console`; the 100-cell transport check requires two batch messages, not 100 blocking controls. Call `console-flush` before a non-yielding loop when drawing must be visible; a queued style change alone no longer implies immediate page delivery.

- **Live terminal ports share the editor and handle dispatcher.** Host views bind console/tty UTF-8 output, line input and controls per Host. Accepted input includes a newline; aliases share remaining bytes, never competing editors. `Host.cancelTerminalRead()` drops orphaned terminal read replies for compiled debugger input; ordinary pending file/network reads still join. Reference `HostFiles` snapshots logical port state on first use in a datum and restores it on pending replay; suspended `call-with-*` scopes must not close handles. Compiled `%terminal-ports` holds only live handles: closing removes metadata roots and puts a private negative position sentinel in the inert port, which ordinary read/write reject after image restoration. Images refuse reachable live terminal ports. Use `--check "live terminal ports"` or `"live duplex"` and `--module console`. Terminal UTF-8 writes use whole-character chunks of at most 768 characters.

- **Track F's color record is implemented, without a new Wasm type.** `lib/color.lisp` loads at boot in both evaluators: validated `color` (alpha defaults to 255), channel accessors, `color=?`, and the `color:` CGA palette. It follows format/json's plain built-in-library pattern (no `library color` declaration, since the compiler currently flattens that prefix). `<color>` stays lexical, but `%color-type` must retain the actual type as a private global so images restore canonical type identity. No field setters; ordinary `#<color>` record printing and identity equality remain. Use `--module color` and `--module cog-kernel --check "color records survive"`; generated metadata/glossary and both documentation-category lists include Colors. Console setters and RGBA transport are implemented.

- **`(console-clear!)` / `(clear)` use terminal-handle control, not command text.** Both flush earlier output, acquire a private cached `/dev/console` descriptor, and issue ABI 20 control (27), request 0 with an empty buffer. `/dev/console-ctl` and `/dev/tty-ctl` are removed. Each Host binds its user view's `ConsoleProvider` to its own terminal. The reference keeps private acquisition outside the replay log and discards an already-delivered output prefix when replaying a control; otherwise a later pending file call could resurrect cleared text. Host control replies must use `_join`'s `entry.deliver` so a retry/restaged input cannot overwrite the reply. Check `--module cog-kernel --check "clear"` and `--module permissions`. Definitions, files, history and `*env*` are untouched.

- **VM filesystems are restricted views.** `Host` always uses `vfs.userView()`, sharing mounts/providers but not privileged startup handles. Only `/home/**`, `/tmp/**` (ephemeral) and mounted `/mnt/host/**` are writable; mount roots and their ancestors cannot be removed. Device I/O works, but device creation/deletion is forbidden (db record removal remains I/O). Denied changes return `readOnly` (`-9`) and are not logged into images. Image restoration preflights all paths before changes or descriptor closure. Startup/boot notes use the original trusted VFS; do not hand a user view to `seedRoot` or `writeNote`. Check with `npm run paces -- --module permissions` and `--module cog-kernel --check "filesystem permissions"`.

- **Atlas is generated, not committed.** The atlas PNG and JSON are derived from `assets/fonts/oem437_12.png`. `npm run atlas -- --check` will fail if they drift. Run `npm run atlas` to regenerate.
- **The compiled REPL is committed.** `assets/wasm/wdos-runtime.wasm` and `wdos-compiler.wasm` are checked in, and rebuild themselves from that seed: run `npm run compiler` after changing `lib/compiler/`.
- **Persistent user settings are `/home/.wdos.json`.** `src/os/user-config.js` reads JSON after the page restores `/home` and before either REPL boots, staging `/etc/environment.lisp` for the boot script to merge into the VM's `*env*` hash table. The JSON key `"tab-width"` becomes the symbol `'tab-width` (default 8; 4 is supported); no `tabWidth` alias. Table mutations synchronize the effective interval through ABI 19's `console_env` (26), ordered with output and nonblocking in the worker; the host's `TextDisplay.tabWidth` is only a mirror. Missing files use defaults; invalid/unknown settings warn and never get overwritten. File/home-disk changes take effect on reboot, interactive hash-table overrides immediately. `npm run paces -- --module config` checks parsing and storage; `--module cog-kernel --check "VM environment"` checks both evaluators. New page modules must also enter `public/sw.js`'s precache.
- **`npm run tauri:dev` serves `dist/` from `tools/dev-server.mjs`, not the Tauri CLI.** The CLI's built-in dev server sends only a content type, so the page it served was not cross-origin isolated and said it could not start; the tool's server sends the COOP/COEP headers `tauri.conf.json` gives the built app. A window that still shows the "not cross-origin isolated" message is being served by the CLI, not by `npm run tauri:dev`.
- **Frame budget is 16 ms.** The display loop warns once per second when a paint exceeds it (configurable via `frameBudget` option in `createDisplaySystem()`).
- **`npm run paces` exits non-zero on any failure.** All registered pacing modules run sequentially and stop at the first failure. Prefer focused module/check filters while developing; keep the full suite for CI and milestone validation.
- **The manual ships as HTML, and `tools/paces-pwa.mjs` guards it.** `npm run site` converts `docs/manual/*.md` to `dist/docs/manual/` and `public/sw.js` precaches every page, so the manual works offline. The installed-app paces fail when the console page loses its **user manual** link, when the start-up error loses its link to chapter 7, when a chapter page loses its previous or next link, when the shell stops precaching a page the manual builds, or when a page lays out an example or a second paragraph written under a list item outside that list, or when the glossary is not what `lib/documentation.lisp` says (run `node tools/manual-glossary.mjs`). The cache version hashes the Markdown each page comes from **and** `tools/manual-site.mjs`, so editing a chapter or the converter needs `npm run shell`.
- **The error tags' type sits outside the one rec group, and must stay there.** `%runtime-types` in `lib/compiler/compile.lisp` is the rec group every module writes, indices 0 to 39; type 40 repeats the tags' `(func (params eqref) (results))` after the group, and the tag section (`(tag 40 40 40)`) and a line's `rt.tag0` to `rt.tag2` imports name 40. WebKitGTK's JavaScriptCore links a tag import whose type is that bare func type, but not one whose type is a rec group's member — which is what stopped the compiled REPL on Linux and macOS, with `imported Tag rt:tag0 signature doesn't match the imported WebAssembly Tag's signature`, until 2026-12-13. V8 accepts either layout, so only a WebKit window shows the difference. Do not move the copy into the group, and do not reorder 0 to 39: they are the ABI between modules. A layout change like this needs `npm run compiler -- --from-scratch`, because a line built with the new types cannot link against a runtime built with the old ones.
- **A silent push trigger is a repo-side outage, not a YAML bug.** See "When CI stops running on push" above before editing `.github/workflows/`.
- **`npm run site` depends on atlas + paces passing.** The CI workflow runs them in order and will fail if earlier steps fail.
- **No `npm test` alias.** Pacing checks are invoked via `npm run paces`. There is no other test runner.
- **`tsc --noEmit` checks all of `src/` and `tools/`** (`include` is `src/**/*.js`, `tools/**/*.mjs`, `tools/**/*.js`, with `checkJs`, `strict` and `noUncheckedIndexedAccess`).
- **The atlas PNG is generated without a canvas/no image library** — it uses Node's `zlib` deflate. The JSON descriptor includes a SHA-256 hash of the pixel buffer.
- **Icons are 2-bit indexed PNGs, hand-encoded** with a 4-color palette. `npm run icons -- --check` compares committed PNGs against the art grid.
- **Commands are lowercase (`cd`, `dir`) and paths are case-sensitive.** The command table matches a name regardless of case, but nothing may fold a path; the uppercase habit in the sanity kernel's table is a bug `TODO.md` removes.

## Environment

- **Node.js 24+** is required: `.nvmrc` names the version, which CI reads, and `package.json` sets the engine.
- `python3 -m http.server 3001 --directory dist` is the recommended way to serve the site locally for browsing.
- The pacing checks run headless in Node; they do not need a browser unless using `--browser`.
- The project uses `type: "module"` and `module: "NodeNext"` in `tsconfig.json`.

## What to Touch and What Not To

| Touch | How |
|---|---|
| Changing the font/atlas | Edit `assets/fonts/oem437_12.png` (a 16×16 grid of 8×12 cells), then run `npm run atlas` (or `npm run atlas -- --check` to verify). |
| Changing the Lisp compiler | Modify `lib/compiler/` then run `npm run compiler`, which rebuilds the committed seed in `assets/wasm/`. |
| Adding/fixing icons | Edit the 16×16 art grid in `tools/make-icons.mjs` (`SCREEN` / `MASKABLE` arrays), then run `npm run icons`. |
| Adding a new pacing check | Add it to the `MODULES` array in `tools/paces-run.mjs` in the correct order. |
| Changing the manual | Edit `docs/manual/*.md`, then `npm run shell` (the pages are precached, so the cache version moves) and `npm run site`. Chapter 8 is generated: change `lib/documentation.lisp` and run `node tools/manual-glossary.mjs`, never the `.md` by hand. |
| Changing the filesystem | Keep `src/fs/` free of `src/display/` and browser globals; add cases to `tools/paces-path.mjs` or `tools/paces-vfs.mjs`. |
| Changing the frame budget | Edit the `frameBudget` option passed to `createDisplaySystem()` in `src/display/index.js`; also update the value the check in `tools/paces-compositing.mjs` passes and expects. |
| Verifying the setup before making changes | Run `npm run atlas -- --check && npm run typecheck && npm run paces` to ensure everything is green. |
