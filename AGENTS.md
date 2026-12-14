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
