# wdos — Agent Ramp-Up Guide

This file captures the essential, verified information future OpenCode sessions need to work in this repo without guessing. Every line answers "Would an agent likely miss this without help?" — if not, it's left out.

## Spec-driven development

Follow [SDD.md](https://github.com/treytomes/spec-driven-design/blob/6686cf973e53d74a1db34ea73c3cf138b66ce427/SDD.md)
and load the `sdd` skill before behavior-changing edits.

- **No behavior change without an accepted spec issue, however small.** Name
  the issue and compare its current contract with the owner-approved revision
  before editing. If missing or stale, stop and offer to shape a spec.
- Documentation, tooling, CI, dependencies and behavior-preserving refactors need
  only an authorized lightweight issue (goal, scope, verification), not a full spec.
- Repository: `treytomes/wdos`; default branch: `main`; owner: Trey Tomes.
  No active Epic or GitHub Project is assumed. Setup is tracked in
  [#8](https://github.com/treytomes/wdos/issues/8).
- Kind labels: `epic`, `spec`, `bug`, `maintenance`. Use one lifecycle label:
  `sdd:draft`, `sdd:accepted`, `sdd:building`, `sdd:review`, `sdd:ready`,
  `sdd:blocked`, or `sdd:deferred`. Acceptance requires a dated owner approval
  comment binding the contract text or fingerprint; a label alone is insufficient.
- Owner alone decides acceptance, amendments, completion, cancellation and
  deferral. Announce the issue/action/effect before shared writes; act only on
  explicit authorization and record the owner's words and date.
- Headless QA: **`npm run verify`** (Node24+, Python3, Git; `npm ci` first).
  It checks/generates the atlas, verifies—not rebuilds—the compiler seed,
  typechecks, and runs all registered paces. Register new pace modules in
  `tools/paces-run.mjs`; SDD Node/Python suites are discovered automatically.
  Existing optional sibling fixture absence is the only sibling-related skip;
  presence plus failure must not be hidden. No new CI service skips are allowed.
  No lint suite is configured; typecheck is required, not a lint replacement.
- Native VS Code checks (`src-vscode-ext`: `test:vscode`, `test:preview`,
  `test:explorer`, `test:manifests`, `test:packaging`, `test:publisher`,
  `test:notebooks`) need extension dependencies and a display/Xvfb. They and
  physical/manual acceptance remain separately scoped evidence, not a headless
  pass. Do not launch the personal Tauri app automatically.
- Report merged whole-project line coverage before/after against the 80% target,
  including untested files; do not average overlapping suites or invent totals.
  Coverage is reported, not gated. Until measured, mark it **UNVERIFIED**.
- Required SDD post-merge **push workflow name**: `SDD checks`. Set
  `SDD_REQUIRED_WORKFLOWS='SDD checks'` for the installed `watch_pr.sh` and
  `handoff_check.sh`. Deployment/release and applicable existing CI remain
  separate gates; an SDD pass does not certify deployment. Initial live runs and
  branch protection are unverified/pending owner authorization.
- Every authored commit and PR title cites a confirmed issue (`#8: ...` or
  `owner/repo#8: ...` across repos). Use `Refs #8`, never automatic closing
  keywords. Prefer `feature/8_short_description`; preserve unrelated work when
  branching. Never stage or commit someone else's changes.
- Hook: `.githooks/commit-msg`, enabled per clone by running
  `sh .opencode/skills/sdd/scripts/install_hook.sh`. It checks reference syntax,
  not existence or acceptance; do not bypass it.
- Completion requires merged code, required merge-SHA push Actions success,
  dated delivery comment/body index, applicable QA gates, then explicit owner
  approval. Reconcile open/recently merged PRs at session start; never auto-close.
- Installed skill source: `treytomes/spec-driven-design` commit
  `6686cf973e53d74a1db34ea73c3cf138b66ce427` (source snapshot, not a certified release).
  OpenCode rules in `opencode.jsonc` add approval checkpoints; alternate shell,
  scripts, HTTP/MCP paths and overriding approvals are not a security boundary.
  Live prompt behavior remains unverified until exercised in the actual client.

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
| `npm run paces -- --module zip --module zip-library` | Runs the authoritative ZIP library, native/portable fixture suites, storage/replay/interrupt tests and guarded examples without a sibling checkout. Optional full pinned archives are checked by `node tools/zip/release-check.mjs --run --wordnet PATH --pos PATH`; no publishing occurs. |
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

- **Explicit Lisp exit closes only the Tauri console window.**
  Both kernels' host-only `onExit` runs after Host exit/cleanup; faults/reboot do
  not emit it. `window-exit.js` defers one normal current-window close, never
  forced destroy/app-wide exit; browser tabs remain open. Main-window-only
  `core:window:allow-close` permission and refusal notification stay page-owned.
  Check window-exit (both actual VMs plus injected bridge, not OS certification).

- **VM toolbar zoom is logical relayout, not DPR or browser zoom.**
  `Page.setZoom` accepts integers1..16, divides the chrome-free viewport and
  relays out installed/hidden reserves together. Above1x backing DPR is1 and
  CSS enlargement is integer/pixelated; residual edges stay black. Pointer
  positions/pixel wheel deltas divide by `ConsoleInput.presentationScale`;
  native caret offsets/heights multiply once, never DPR. Nonempty trusted REPL
  blocks reflow without completing their reader; empty prompts reacquire their
  size-dependent prefix and ordinary line resize behavior
  is unchanged. `view-controls.js` targets the whole browser document or actual
  Tauri window and follows real state/refusals. `wdos.view.zoom`/`fullscreen`
  localStorage preferences restore integer zoom/native fullscreen at startup;
  browser fullscreen requires a real click and retains intent until then.
  Initial observations/close teardown never erase it; storage refusal is safe.
  Check view-controls plus display,
  pointer/text/repl-clipboard. Isolated browser fixture is not physical/Tauri
  certification; never launch the personal app automatically.

- **PCM streams use a bounded audio-clock queue, not frame-paced sample playback.**
  Core `audio-open-stream` opens silent priming; write1..1912 signed16 samples,
  Start after prefill, Finish/drain, Stop on unwind. Sound-local33..37 under27,
  existing3840-byte atomic transport; no ABI/budget/activation change. One of
  eight voices and capacity1920..48000*14 shared media, maximum64 queued chunks.
  Capacity refusal returns#f/zero consumed; retain/retry the same chunk. Native
  BufferSources schedule consecutive ends on currentTime; starvation is silence,
  one episode per gap then fresh20ms lead, never replay. PCMStream also powers
  recording clocks. All canonical stream tokens, even stale, refuse both image
  directions; reference control receipts retain identity and don't repeat effects.
  Suspension/halt/restore share finite cancellation and master gain. Check
  `--module audio-stream` and audio; compiled guarded examples load quietly.
  Physical listening remains separate; no hard-real-time/gapless/RSS promise.

- **Sprite frame swaps retain immutable conversion caches.** `src/os/sprites.js`
  must not clear an entire `SpriteDisplay` on image/tint changes, including
  off-screen actors. The renderer keeps a per-surface LRU under the unchanged
  32-surface/4194304-pixel cap, preserves hot bases across cold tints/images and
  cleans provisional failures. Remove/clear/reset still dispose backing.
- **World tile patches do not relax visible-cell bounds.**
  `(set-tile-cells! d updates)` uses synchronous graphics432: count plus at most
  240 `(x y signed-index)` triples, validated atomically inside the last full
  map's declared extent. `#f` deletes; duplicates/poisoned suffixes fail without
  prefix writes. Clear removes the extent; legacy scroll/set-cell do not expand
  it. Spatial indexing preserves insertion/cover order and reuses coordinates
  for value-only patches. Check graphics `"world tile patches"` and layers;
  display/compiled bridge changes require compiler, documentation and shell.

- **`view` dispatches headed `.svg` to an owned preview, not another command.**
  `lib/view-svg.lisp` loads quietly; text/Markdown/Lisp and headless/redirected
  SVG still use console-view's row sink. Graphical `more` nesting/raw/UI/caller
  reserves refuse. Preview owns text0/pixel1; one general scope and `ui-drive!`,
  no console screen lease/writes. Fit/100%/200%, F2/Open, arrows/wheel and Quit;
  100% is normalized viewBox units, actual CSS page has96/24/16px insets.
  SVG/render preflight precedes replacement; resource registry retains cleanup
  refusals. Clip the image viewport with source rectangles, never bleed into
  header/footer. Uninstall/release both planes and images on unwind; persistent
  Host failures may require teardown. Check graphics `--check "SVG view"` and
  console-view; no physical GPU/input certification.

- **Audio master volume is per Host, before the unchanged output clamp.**
  `audio-master-volume` / `set-audio-master-volume!` are boot APIs, finite0..16,
  default2 (twice unity), zero mute, boost can clip. Sound-local controls31/32 under27
  use16-byte packets/f64 at8; never confuse terminal geometry/text controls.
  Configure before activation without context/source creation; current/future
  voices share master/8 pre-scale, original voice gain and curve budget remain.
  Last-voice mixer disposal retains gain; fresh Host/restore/reboot resets2.
  Getter does not create a writer on reader exhaustion; failed setter acquisition
  does not open another owner for diagnostics. Mounted init may set it explicitly;
  no `.wdos.json` alias or personal init edit. Check audio `--check "master volume"`.

- **I11 Tiled is a strict optional data loader, not an editor/graphics importer.**
  `(require 'tiled)` uses XML and ordinary VFS reads only; `tiled-load` follows
  one TSX, `string->tiled` is inline-only. `docs/tiled.md` freezes refusals and
  bounds (262144 UTF8 bytes/file,16384 total cells,4096 axes). Binary ports
  avoid reference eager text I/O; decode strictly and keep unchanged budgets. Preserve case/~,
  validate original components before normalization and refuse canonical devices.
  No image reads/cwd changes/writes/display acquisition. Plain alists/matrices
  are image data; copied matrices feed F6 explicitly. Layer/object ids use separate
  namespaces. Check tiled (both VMs) and graphics `--check I11`; finite SVG-backed
  example is compiled graphics evidence, not physical rendering certification.
  The example must make/install/uninstall/release an owned tile plane: merely
  setting a borrowed mode off retains reserves and breaks repeat execution.
  Quota checks must instrument actual bitmap preflight from an unused slot,
  not label every refusal as quota; caller-owned busy planes remain untouched.

- **System toasts use an isolated Lisp service and a ninth, private compositor plane.**
  `(require 'toast)` is quiet; `toast! text [level [ms]]` posts1..256 scalars,
  info/warning/error and250..10000ms. `lib/system/toast-service.lisp` owns bounded
  eight/three queue, same-Host coalescing, promotion/expiry and final cell rows.
  It runs in a bare reference evaluator with no user globals, syscalls or I/O,
  never evals message text, and is scheduled by the display loop's deadlines.
  The plane is not a user layer/index/handle; it stays above0..7 through REPL/
  debugger/screen leases, without cell/caret/input changes. `/dev/toast` commits
  one copied <=2048-byte JSON+LF packet; close cancels incomplete staging.
  Existing HostFiles replay delivers once, no new ABI/budgets. Native REPL
  Paste/Copy calls the same per-Host backend; its HTML status banner is gone.
  Clear only its owner's messages/fds on teardown/accepted restore, never refused
  restore or another Host. Check `--module toast` and repl-clipboard; headless
  service-less hosts refuse, no OS notification/clipboard APIs.

- **JRPG preparation has a bounded loading log, not another input loop.**
  Direct run allocates text0 early, then paints the latest12 stage messages
  before sound and SVG work, flushing and waiting a fresh frame before CPU work.
  SVG/SFX imports are deferred on main entry; explicit quiet load prepares
  finite/reference helpers. Sound loading is inside the visible preparation
  scope, not a let initializer before the UI exists. Normal layout clears the
  loading plane; all partial resources share unwind cleanup. One general input
  scope now spans preparation and gameplay: stage-boundary reads consume Escape
  cancellation, then yield ownership to the sequential `ui-drive!` reader.
  A private cancellation token unwinds cleanup without becoming an error or
  future key. Finite smoke has no panel/extra frame waits. Graphics `--check "JRPG loading"` covers cold
  entry; `--check jrpg-scene` observes actual native layer presentation before
  bitmap allocation and loading Abort cleanup. No console/screen lease or
  competing reader. `--check "JRPG finishing"` covers early/partial Escape.

- **JRPG finishing stays inside one UI loop and reuses its assets.**
  F1/Help opens a standard Controls alert. F2/File resets player/camera/time/
  water/pause/motion, preserving grid and sound preferences and all image/set IDs.
  Old held-arrow repeats are blocked until release/fresh down. Face:L/R/U/D is
  status data, not new directional artwork; touch hints require standing/in-reach.
  Failed movement tints the body briefly (120ms), using bounded native caches.
  Modal completion repairs the owned text target, not console uncover.
  Graphics `--check "JRPG finishing"` verifies these; the actual-app card
  `tools/browser/jrpg-acceptance.md` remains a human checklist, not certification.

- **JRPG sound is a per-run optional SFX bank, not Bfxr or startup audio.**
  `sfx-load`/`sfx->clip` cache wall/pickup/rotate once; quiet low-gain step/bump,
  sign-touch and UI cues reuse clips. View/Sound effects or M mutes. Check
  readiness per explicit event; no activation, queued replay or hover sounds.
  One canonical tracked voice is local to the run. Stop only that voice on
  menu/pause/recovery/mute/exit, never audio-stop-all/caller voices. Keep failed
  stop tokens for final cleanup retry; failure is visible, and final refused
  cleanup reports after graphics release. Asset/start refusals disable effects,
  not gameplay. Six-row menu damage covers the third View item. Graphics
  `--check "JRPG sounds"` uses both VMs/recording backends and compiled UI, not
  actual OS audio. Tauri startup/browser Enable policy remains unchanged.

- **Native REPL paste stages one block, not synthetic keys or future input.**
  Top-level/continuation `Host.readPromptLine` opts into a transient native-event
  proxy on the one ConsoleInput; debugger/application/raw/TEXT reads do not.
  Enter submits, Shift+Enter adds LF, Escape cancels; Copy exports editable input,
  not output/selection. Complete4096-UTF8-byte/65536-visual-cell preflight refuses
  controls/NUL/invalid Unicode, normalizes CRLF/CR and retains unsupported glyph
  data. A viewport preserves offscreen text/history. Trusted REPL/debugger replies
  now decode UTF8 in both VMs; ordinary syscall6/application bytes stay unchanged.
  Check `--module repl-clipboard`; no automated tests access real OS clipboard.

- **Page interruption belongs to Host+C, not ordinary Ctrl+C.** Host defaults
  to Right Ctrl and is configurable. Capture it before creating console input;
  repeat/release stays private even after Host up. Ordinary Ctrl+C/Ctrl+Z are
  application Copy/Undo keys in raw/general/TEXT scopes; clipboard actions stay
  application-owned. The headless CLI's Ctrl+C/SIGINT remains cancellation.
  Check input-integration/console/disk and cog-kernel `--check "Host+C"`.

- **Tile drawing origin is a pixel translation, not map scroll.**
  `tile-origin`/`set-tile-origin!` use graphics430/431, two f64 CSS pixels within
  +/-1048576, with431 deferred in reference/runtime/worker/page preflight.
  Native TileDisplay placement/culling and portable capture share originX/Y;
  cells, dimensions, dependencies and map transactions remain unchanged.
  100 setters use one2800-byte worker post. No syscall/ABI/journal-limit change.
  Changing `lib/display.lisp` requires compiler rebuild plus metadata/glossary/
  shell refresh. Check graphics `--check "tile origin"` for both VMs, native/
  capture parity, fractional/negative origins and poisoned suffix refusal.

- **JRPG sign collision uses ground footprints, not sprite radius bounds.**
  Entity descriptors carry id/tile position/local collider; the sign's padded
  post is `(26,48,12,10)` within its64px cell. Slime feet are at tile
  `(x*64+32,y*64+26)` with a20×12 footprint. Sweep the whole axis-aligned step
  before starting motion, so clear endpoints cannot tunnel through the post.
  The overhead board can overlap the slime standing behind it; native stable
  Y sorting puts the sign above a rear slime and below a front slime.
  Space touches from nearby cardinal positions or clear space behind the board,
  only while standing. Graphics `--check jrpg-scene` covers both-VM pure sweeps
  and actual compiled approach/block/walk-around/touch plus native draw order.

- **G6 is explicit shared OS text, not paste ingress.** `(require 'clipboard)`
  is quiet; capability never reads/prompts, has/read are separate snapshots,
  write validates all scalar/UTF8 data before effects and empty explicitly clears.
  Tauri custom commands are automatic under main-window/local-origin permissions,
  with lazy retained arboard3.6.1 text service (Wayland/X11), no Enable/opt-in/app
  confirmation. Browser pending operation buttons call APIs directly in real
  clicks; no manufactured activation, polling, key or TEXT-proxy changes. Node/
  editor/initial app hosts have no backend. Provider identity, private per-call
  fds/control27, 64KiB text, eight handles/one job per Host/four late realm jobs;
  close cancels, only explicit commit writes. Compiled continue joins; abort/
  halt/reboot/accepted restore cancel unissued work; issued writes can finish
  after cancellation, no rollback. Returned strings are image data, not authority.
  Check `--module clipboard`, both VMs and injected backends; native unit tests
  never open OS clipboard. The user passed the short practical Tauri multiline
  REPL paste/Copy and Unicode/multiline API write/read card on2026-12-19. G6 is
  closed for that scope, not every browser/format/isolation case. Future physical
  tests still need explicit consent/card; no agent OS clipboard access was granted.
  Reference preflight is a private host primitive so64KiB fits its unchanged
  time budget. Per-request AbortSignals isolate shared browser actions; a
  cancelled late job stays charged but cannot claim a later unrelated interrupt.

- **The console demo's editor is a reusable bounded control, not a full editor app.**
  `editor-model.lisp` owns copied text, selection, patch history and saved revision;
  `text-editor.lisp` owns dispatch/painting and cached line indexes. Defaults are
  8192 scalars/256 lines, with explicit limits up to65536/4096.
  tabs render at four-cell stops, unsupported glyphs do not alter data.
  The opt-in `'editor` view captures drag and routes Tab/Shift+Tab to indentation;
  Ctrl+Tab traverses focus. Legacy fields retain normal Tab. Shift navigation/
  Ctrl+A select; Ctrl+Z/Y/Shift+Z undo/redo. History128/262144 patch scalars groups
  typing/deletion and drops redo on edits; saved revision survives undo/redo.
  `ui-editor-application` stays key-only; `ui-editor-text-application` opts into
  `ui-text-input` on app18. One general scope adds TEXT/composition/replacement.
  Snapshots distinguish editor/modal fields; monotonic750-scalar contexts and
  bounded64KiB multipart jobs reject stale/partial text. Native Enter/deletion
  key edges never also edit; Undo/Redo is key-owned with native history intentions
  unselected (the recreated proxy cannot own document undo). Injected adapters
  can consume edit intentions instead. Help/overwrite/buttons have no text target.
  `set-input-text-cell-caret!` additively flags terminal32 space1, mapping through
  actual measured cells (no ABI/syscall/DPR/font inference); rebuild compiler.
  Clipboard actions are explicit F4 Copy/F5 Cut/F6 Paste (Ctrl+Shift+C/Ctrl+X);
  Ctrl+C copies, Host+C interrupts and native Ctrl+V never also reads the clipboard API.
  Cut deletes only after accepted copy/matching snapshot. No automated OS access.
  The example is a
  guarded-example workbench; F2/F3 open/save through existing path-only dialogs
  and explicit callback VFS I/O. Open stages/validates before replacement;
  Open/Quit confirm dirty edits; cancel/refusal preserves text. Save confirms
  overwrite but is not atomic and can leave a partial file on failure. Legacy
  `ui-file-selection-application` remains path-only. Check console-ui `--check
  editor` (both VMs) and examples `--check "multi-line editor"` (compiled native
  console/input recorder), examples `--check "native text editor"` and console
  `--check "text cell caret"`. Native Continue/Abort and model/cleanup faults
  preserve document data and restore input/proxy; physical IME/clipboard remains
  separate.
  `docs/editor-roadmap.md` records remaining stages; file lists now accept native
  `page-up`/`page-down` names (legacy aliases retained).
  Stage3 uses optional `lib/editor-file.lisp` for strict binary UTF8/BOM/EOL
  snapshots and verified non-atomic saves. New/Open/Quit and mixed-EOL Save
  confirmations explicitly focus Cancel. Named F3/Ctrl+S saves directly;
  Shift+F3/Ctrl+Shift+S asks Save As. File/Edit bars stay on the same loop.
  Raw snapshots are compared before backup/write and again before writing;
  fresh sibling .wdos-editor-backup-1..32 directories keep original/target.txt,
  never prune/overwrite known entries. No competing backup writers, atomic
  replace/CAS/lock/rollback/crash guarantee. Close refusal latches file I/O off
  until a fresh Host/reboot (editing/clipboard remain); no unsafe descriptor retry.
  Mark the captured saved revision, not later edits; a New/Open generation
  survives late completion. Model5 holds text/path/dirty/status/format-info,
  with EOL/BOM/mixed/last-backup/state in the final vector. Check console-ui
  `--check "editor file service"`/`"editor document lifecycle"` and examples
  `--check "editor document menus"`. Physical filesystem proof remains separate.
  Stage4 workbenches use65536 scalars/4096 lines. `editor-buffer.lisp` owns a
  fixed-capacity scalar gap plus incrementally spliced line/tab vectors; avoid
  reading private cached text0 (it may be#f). Public value/state deliberately
  materialize copies; presentation-state/damage/native-target stay lightweight.
  Native nine-slot targets carry a750-scalar window/origin/document-length and
  mutation version (seven-slot targets still work). The live example model0
  holds the editor; use `ui-editor-application-text`. Cleanup materializes the
  original final text/path/dirty/status/format-info vector. Painter skips unrelated
  staging damage and offscreen tails; caret/selection repair rows, line-count
  changes repair visible tails. Focus changes/replacement/untracked edits may
  need full viewport. History cost updates incrementally; groups cap256 scalars.
  Check console-ui `--check "match oracle"`/`"compiled large gap"` and examples
  `--check "large editor"`:64K/4096-line Open/Edit/Save,72/144-cell line repairs,
  zero-cell no-ops/refusal. No ABI/budget or physical latency/RSS claim.

- **`view`/`more` are lazy `/bin` commands, not a general output pipe.**
  `lib/console-view.lisp` supplies the styled-row sink; `more` is a macro so its
  context precedes producer evaluation. Markdown/Lisp use the existing bounded
  renderers. Markdown streams by physical line/complete bounded fence, never
  downgrading an entire document merely because it exceeds8192 scalars. Oversized
  lines/fences visibly fall back locally; oversized Lisp source uses plain text.
  Prefix collection spans short reads, with at most256 scalars per read to avoid
  the compiled text-port multi-refill issue observed with8193-scalar reads.
  One general keyboard scope reserves the bottom status row; Enter/Down line,
  Space page, Q/Escape quit. Restore input/style, never screen/caret; EOF has no
  extra pause. Redirected/headless output never waits. Existing raw owners and
  nested pagers refuse; arbitrary `display`/`cat` output is not intercepted.
  Check `--module console-view`: both actual VMs, batch CLI, compiled resize/
  recovery and large-file completion. No physical OS input/rendering certification.

- **Reference replay checkpoints builtin settings entries, not arbitrary data.**
  `src/cog/kernel.js` saves the `*env*` binding plus tab-width/prompt/presentation
  at datum entry, restores before retry, and drops the checkpoint on completion/
  abort. Standard setters already copy prompt/presentation data; custom keys and
  mutable value graphs are not transactional. Logical envWidth rewinds, while
  existing console_env uses the bounded I/O journal so output/host changes do not
  repeat across multiple waits. No new syscall/journal-limit change. Check
  cog-kernel `--check "settings snapshot replay"`.
  `tools/path-cases.mjs` shares44 namespace goldens with the compiled boundary;
  provider-root floors stay host-only. The600ms CLI deadline test seeds an actual
  blocked caller write so it does not require cold workers to reach stdout.

- **Recovery preserves modal dialogs; it is not Cancel.**
  `ui-dispatch!` clears root capture/menu/button gestures and
  `%ui-dialog-recover!` clears modal hover/press/click chains and forces repaint,
  retaining text/caret, focus, selections, Help and overwrite state. Completion
  is only on explicit action/Cancel (owners can still close intentionally).
  Fresh same-stream keys after focus-return remain valid; stale releases have
  no armed action. Window-focus fixtures observe production recovery callbacks,
  not a sleep/poll delay or an invented pending read.
  File/folder double-click requires two completed primary clicks on the same
  pane/directory/path/row index within500 UI-observed ms, including the second
  release (a long second hold does not activate). Browser17 holds press/last
  click at15/16; namespace/filter/confirmation changes, layout, keyboard/wheel,
  pointer cancellation/drag-out, Help and recovery clear the pair. Single click
  selects; second release navigates folders and atomically refreshes both lists,
  or activates files through normal Open validation/Save overwrite confirmation.
  Typed Save names on navigation and VM cwd remain intact. No new ABI/event
  reader or filesystem writes.
  Both VMs and compiled blur/focus/double-click fixtures pass; hardware/OS
  double-click settings and broader native qualification remain separate.

- **Open/Save file selection is a VFS browser, never a native picker or writer.**
  `ui-file-selection-dialog title mode directory initial completion` is a
  standard14-slot modal with browser17 at11: mode/dir/box/filter/files/folders/
  cursors/offsets/status/pending/revision/horizontal columns. Files/Folders panes,
  parent/available-root shortcuts, keyboard/scrollbar/wheel navigation and F5
  use metadata only (never file-exists?, which opens a read handle). Paths retain
  case, expand leading~ and validate all UTF-8 components before normalization;
  no cwd mutation, content read, create or truncate. Open validates presence;
  Save permits new names and confirms existing ones, default Cancel; returning
  a path is not write permission or an atomic snapshot. Caller owns I/O/races.
  Catalog256/filter128/field512 limits refuse visibly; tiny controls cannot accept.
  Revision boundaries drop only old already-read tails on navigation/filter/
  confirmation changes. Standard Help and no-flash repair remain shared.
  `ui-file-selection-application` is an optional path-only workbench; legacy
  filename dialog unchanged. Both actual VMs and compiled filter/Open/new-Save/
  Replace/cancel/Help/folder/scrollbar fixtures pass, not physical OS certification.
  Add file-selection.lisp to COG_LIBRARY/offline inventory and rebuild the shell.

- **Compiled debugger entry preserves console control scratch.** A fuel interrupt
  can pause `%console-call` during byte staging/reply copying at32768. Debugger
  colors/input controls reuse that window, so `%break` saves/restores its3072
  bytes around all reporting and restart unwinding; interrupt-style recovery
  must run inside that protection too. Do not "fix" corrupted resumed packets by
  reopening fds, swallowing refusals or replaying drawing. The opt-in Node worker
  scratch fixture is test instrumentation only, with unchanged VM/fuel budgets.
  Check `--module cog-kernel --check "console staging scratch"`. The former ELIZA
  modal-uncover/continue `/dev/console` refusal has four targeted Chromium152
  browser retests; broader OS/Tauri chord qualification is separate.

- **The interactive F8 tour uses console UI without hiding program graphics.**
  `display-demo-ui.lisp` owns text0 over sprites1/pixels2/text4/tiles5/solid6;
  `ui-drive!` and one general-input scope run until Quit/Escape. P pauses/plays,
  T/X/S/L/C/A choose scenes; recovery pauses. Scene changes release the old graph
  before allocating the next, and final cleanup restores input with no image roots.
  `ui-draw-to-display!` stages shared painters to a text target, not console3;
  direct console calls are not redirected. Ordinary `ui-run!` screen ownership
  is unchanged. The ongoing loop is compiled-only; finite/staged demos still
  cover reference. Check display-demo and console-ui, including release/cancel,
  resize, interruption/continue/abort and partial-quota cleanup.

- **EDIT header/focus/mnemonics are scoped to owned console UI.**
  Dialog header uses normal button color, content stays separate. Focus markers
  are actual CP43716/17 inward triangles; label mnemonics are red. `ui-button-view`
  adds label/mnemonic metadata to managed button views: Alt+letter or plain letter
  outside text/group focus arms once, matching release activates, disabled/clipped
  views refuse. Painter optional shadow/mnemonic/color/outer-focus args preserve
  triangles across hover/press. The blank-led bottom shadow shares one row write.
  Standard descriptors now14 slots: existing0..10, resource11, help-text12,
  help-visible13. `ui-set-dialog-help!` adds Help/H; O/C/B actions use the same
  dispatch. Plain letters never steal prompt text; Alt works inside it.
  Help/Back uses the same modal, retains text/checks, never completes parent;
  transitions end the current read batch, not native epochs. Main example shows
  root/in-dialog Help. Both-VM models and compiled glyph/RGB/H/Alt+H tests pass;
  real OS chord delivery remains separate. Filename controls/ordinary menus stay
  unchanged. Extra preset color is mnemonic red, not new theme authority.

- **F8 is an optional finite Lisp tour, not a boot or standard-library import.**
  `docs/examples/display-demo.lisp` loads quietly. Individual modes use owned0;
  combined sprites0/pixels1/text2/tiles4/solid6 preserve console3/backdrop7.
  Single-datum all is compiled-only; reference uses separate begin/assets/layer/
  step/finish datums under the unchanged256-call/1MiB budget. Its sole private
  transient ownership root clears on finish/error/active-stage unwind. Explicit
  PNG writes only fresh/tmp/f8-display.png and refuses repeat. Check display-demo;
  tools/browser/f8-display.html/run-f8-display.mjs use an isolated compiled worker,
  native canvas and explicit actual executable/fresh profile. Headless Brave
  evidence is not actual Edge or physical GPU/input/cross-platform certification.

- **Dialog chrome is EDIT-style without changing ordinary window/menu painters.**
  `ui-dialog-theme [backdrop]` is the black/gray170/white/gray153/red preset;
  seven-color ui-theme palettes still work. `ui-draw-dialog-window!` draws a flat
  panel and centered first-row title on a button-colored strip, no border/separator. Its bounds
  include shadow ownership: lower220 at right-top, full219 at right-middle,
  upper223 at bottom, with supplied backdrop behind uncovered halves.
  Preset extra cells are private shadow/backdrop/textbox/mnemonic colors, not new theme
  authority. Main standard dialogs and Bfxr filename modals use it; compact
  filename button semantics and restoring UI loop remain unchanged.
  Both VMs and compiled RGB/glyph/no-clear checks pass; physical acceptance
  is separate. Check console-ui and examples `--check "EDIT-style dialogs"`.

- **Checkbox dialogs use a reusable multi-selection group, not radio semantics.**
  `ui-checkbox-dialog` wraps `ui-checkbox-group`; values/state/damage/dispatch/
  cancel/draw APIs work in one non-modal `'checklist` view too. Radio's shared
  viewport/gesture kernel branches on a private seventh mode slot; radio keeps
  single selection, checkbox keeps copied index lists. Arrows navigate only,
  Space/Enter or primary release toggles once; drag-out/repeat/cancel refuses.
  Initial supplied-value lists validate uniqueness/membership. Results are in
  option order; OK with no checks returns(), while Cancel/Escape is#f; recovery preserves.
  Standard slot7 kind'checkbox is choice-like and keeps its group at11.
  Main example adds Checks; `ui-checkbox-application` is non-modal. Both VMs and
  compiled dialog/non-modal checks pass; no native hardware certification.
  `checkbox.lisp` enters COG_LIBRARY/offline inventory; scalar checkbox painters,
  compact filename behavior and game rules remain unchanged.

- **F7 owned displays capture through portable CPU renderers, not canvas readback.**
  `make-display` supports all six modes; `resize-display!` sizes independent
  objects, `install-display!` follows actual page layout, `uninstall-display!`
  removes active/hidden reserves, and `release-display!` invalidates ownership.
  Owned IDs10000000..1fffffff differ from borrowed generation IDs below10000000.
  Source consumers use immutable snapshots; source edits/releases never mutate
  retained sprite/tile planes. Native on-screen rendering remains unchanged.
  Text capture needs actual CP4378x12 CPU atlas bytes, additively decoded by
  loadFontAtlas; missing CPU font refuses without blocking native-only boot.
  Explicit source size starts0x0 (native text cells still80x25); no page inference.
  Sixteen retained entries/32MiB conservative CPU/128MiB backing, capture4Mp/
  16Mp raster visits and bounded tint caches; no engine RSS/physical claims.
  Lifecycle/source barriers use graphics31 ABI26 and unchanged replay budgets.
  `display-slot-unused?` guards demos against hidden off-mode reserves; private
  op506 reports missing CPU font/image/raster capability before capture,507
  queries unused slots. Constructors track accepted consumers before temporary
  source-release barriers; failure/unwind cannot orphan a new sprite/set.
  Check graphics/application `--check F7`; finite offscreen-reuse/capture examples
  have local dependency cleanup. Canonical live/stale owned wrappers refuse
  session writer/reader. F8 physical acceptance remains separate.

- **Choice/Prompt dialogs use reusable radio/textbox controls.**
  `ui-choice-dialog` accepts1..32 names or value/label pairs, unique non-#f
  values, optional initial selection and callback; OK/no-selection/Cancel yield
  value/#f/#f. `radio.lisp` owns shared selection/navigation/hover/press and a
  stable clipped viewport; clicks must not shift the clicked row before release.
  `textbox.lisp` owns512-scalar single-line value/caret editing and painting;
  Prompt delegates to it; filename editing shares its pure edit kernel.
  Standard descriptors are14 slots, with choice-group/prompt-box at11;
  slot7 kind distinguishes them. One `'radio` view is one group Tab stop;
  `'field` is a textbox view. Owners dispatch normalized events, compare state,
  invalidate and cancel on ownership changes; no reader/clipboard/IME added.
  Main example adds Choices; `ui-controls-application` embeds radio and textbox
  without a modal. Both actual VMs and compiled dialog/non-modal examples pass;
  physical renderer/input certification is separate. New files enter COG_LIBRARY
  and the offline cache; compact filename buttons and game rules are unchanged.
  The reference counter smoke uses a normal80x24 surface, not the harness's
  200x200 stress grid. Raised-button single blank cells use raw cell writes to
  avoid unnecessary geometry/tab queries under its unchanged journal budget.

- **Raised console buttons opt into managed release activation.**
  Right-edge shadows use CP437220 (lower-half block), with shade foreground
  and panel background; upper-half is223, full block219. The font-sheet check
  verifies220 is six clear rows then six ink rows in the actual8x12 atlas.
  Button bottoms now use223 over panel background too. No true quarter-block
  masks exist in the current sheet. Press feedback inverts face colors with
  label/shadow coordinates unchanged; no full-cell movement or shadow removal.
  `ui-enable-button-states! app #t`, `ui-button-state`, and
  `ui-draw-raised-button!` separate disabled/hover/focus/press. Two-row bounds
  own shadow erasure; top-row face excludes the right shadow cell. Focus uses
  inward CP437 triangles, not a held fill; press uses stationary inverted colors. Mouse/key release
  activates once; drag-out release, recovery/resize, focus/removal and input
  boundaries cancel. App slots15/16/17 are hover/press/opt-in, not image authority.
  Legacy games/Bfxr/filename controls are unchanged. Counter now includes
  standard-dialog and disabled buttons; compatibility dialog-only entry remains.
  Tests cover both VMs and actual compiled keyboard/pointer routing/painting;
  examples `--check "raised buttons"` is synthetic host evidence, not hardware proof.

- **F6 tile maps retain immutable tile sets and share bitmap backing.**
  `make-tile-set`/`release-tile-set!`, attachment, cell size, offsets, overlap,
  tile/set-tile!, clear/scroll and set-tile-map! are boot-loaded. Native scroll
  drops negative-edge cells; out-of-source indices store but do not draw.
  64 sets include released attachments; source planes share64-image/32MiB.
  Maps limit16384 cells/4096-axis; one transaction stages700 indices/packet,
  then commits atomically.100 writes use one2400-byte post. `compose-image`
  validates<=64 full image rectangle parts and transfers a narrow CPU-only
  off-screen PixelDisplay plane into bitmap ownership; generic F7 APIs stay pending.
  Mode reserves retain dependencies; clear empties cells, not set attachment.
  All live/stale roots refuse session writer/reader. Check graphics/application
  `--check F6`; finite tile-map/tile-composition examples include partial-quota
  cleanup. Actual VMs and native recorders are not physical renderer certification.

- **Standard console dialogs are callback-driven, not JavaScript popups.**
  `ui-alert-dialog`, `ui-confirm-dialog`, `ui-prompt-dialog` share the existing
  modal loop; `ui-draw-dialog!` paints them or legacy filename dialogs.
  Standard OK/Cancel buttons use two-row raised/shadowed faces and release
  activation, with dialog-private slots9/10 for hover/press (14-slot standard descriptor).
  Drag-out release cancels a click; shadows do not hit. Resize/focus/recovery
  cancels presses. Prompt-field Enter remains immediate; filename controls stay
  compact. Paint/damage covers old/new button faces plus shadows, not frames.
  Alert acknowledges with#t (Escape too), confirm returns boolean, prompt
  returns a string including empty or#f on cancel; recovery clears gestures and preserves all.
  Limits:64 title/2048 message/512 single-line prompt scalars, wrapped/clipped
  messages, eligible focus/clicks, no clipboard/IME/selection promise.
  Completion runs after removing the modal, once; it may open the next dialog.
  App slot14 holds bounded standard-modal uncover damage, separate from bar7;
  final-cell staging avoids clears on close. Legacy filename close is unchanged.
  The guarded counter example additionally defines `ui-dialogs-application`;
  its compiled smoke tests standard results and no clears. Check console-ui and
  examples `--check "standard dialogs"`; physical presentation is not certified.

- **F5 sprites use native geometry and retained immutable image backing.**
  Boot-loaded `make-sprite`, field getters/`set-sprite-*!`, bounds/overlap,
  `display-add/remove-sprite!`, stable y sorting, `display-clear-sprites!` and
  `release-sprite!` use graphics31 operations300–317 (ABI26 unchanged).
  Bounds are the native rotation-independent radius-square, not tight rotated
  or pixel-perfect collision.100 position calls produce one2800-byte post.
  256 entries include released attachments; bitmap64/32MiB includes retained
  released planes. Release invalidates aliases; detached sprites dispose,
  attached released sprites remain until clear/reset. Mode reserves retain
  attachments; cross-display adoption refuses. Conversion caches bound each
  layer to32 surfaces/4194304 pixels and zero discarded backing. Live/stale
  roots refuse session writer/reader. Reference synchronous setup/release may
  need smaller datums under its unchanged256-call journal;100 moves fit.
  Check graphics `--check F5` and application `--check F5`; full graphics85,
  layers28, compositing7 and application19 pass. Native CPU/canvas recorders
  and actual VMs are not physical renderer/hardware certification.

- **EDIT-style bars share the existing console UI loop.** `menu-bar.lisp` supplies
  headings, themed row0 chrome, F10/Alt mnemonic pull-downs, arrows/Enter/Escape,
  disabled actions, click/hover routing and bounded read-only Controls help.
  Close/switch repairs stage only uncovered rectangles; game painters use the
  private render seam so intermediate clears/fills never reach the console.
  Same-color row runs deliver final cells, with at most65536 staging cells;
  screen-changing bar commands also stage their final presentation.
  Applications freeze simulation and stop owned sounds on `menu-open`; closing
  resets catch-up, not model pause state. Overlay-only hover damage skips the
  background painter, so static frames do not flash. Resize/recovery closes bars;
  file modals have priority. Tetris/Pong use Game/Options/Help plus F2 Controls.
  Their physics are unchanged (807 game assertions); UI objects/bar state remain
  transient and private layout is not image authority. Check console-ui and
  examples `--check "EDIT-style bar"`; engine fixtures are not OS/hardware proof.

- **F4 ships owned immutable bitmap construction/snapshots/drawing and PNG files.**
  `make-image`, `image?`, `image-width/height`, `image-pixel`, `image-region`,
  `draw-image`, `release-image!` are boot-loaded opaque immutable CPU resources.
  Rectangles are origin/positive-size, not F3 corners. The default request is 64
  images; the `bitmap-limit` symbol in `*env*` requests 1–256 subject to the
  immutable Host maximum (default 256). The separate 32 MiB backing limit,
  4096/axis and 4194304 pixels per image still apply. See
  [bitmap transport](docs/graphics-boundary.md) and [Chapter 12](docs/manual/12-console-input-and-layers.md).
  Graphics request 12 operations 200–205 are synchronous;
  206 batches via13/14 (60 explicit draws:one2880-byte post). Release drains
  drawing; regions own copies. Live/stale wrappers refuse session writer/reader.
  Reset frees backing, IDs never reuse across Host instances. Headless Hosts
  support bitmap-only operations without fake geometry. `load-image`/`save-image`
  use graphics12 ops207/208, restricted private VFS I/O and small joined ID/count
  replies; no fetch or native filesystem bypass. Paths retain active-file/~ rules.
  PNG8 noninterlaced only:8MiB encoded/1048576 pixels/256 chunks/4096 blocks;
  one transaction/Host (four unfinished/realm, including cancelled native jobs),
  64MiB conservative staging separate from32MiB image backing.
  Pure bounded DEFLATE+CRC/Adler preflight precedes optional native bitmap readback.
  Encoder validates completely before output open/truncate; provider failure/cancel
  may leave a prefix. IDs are unpublished until accepted reply, cancellation closes
  private FDs (including late opens). A refused close quarantines one handle and
  blocks new PNG work until reset/recovery retries it. Fixture generator:
  `node tools/images-fixtures.mjs`. Check graphics `--check F4`; physical native
  decode/presentation remains unverified.

- **F3 pixels share F2's variable-length graphics envelope.** Pixel operations
  100–114 use existing graphics31 requests12/13/14 and the historical worker
  `graphics-text-batch` message; ABI26 and text IDs remain unchanged. Native
  `PixelDisplay` rasterizes after whole-envelope preflight.100 public point calls
  cost one2800-byte post. Use `--module graphics --check F3`; manual12 freezes
  signatures and non-geometric clipping. Pen initially opaque white; `clear!`
  defaults transparent, not pen/console clear. Limits:128 vertices, line axis
  span65536,4096/axis and4194304 pixels. Handles remain image-refused;
  fresh-session demos touch only layer0. Headless checks are not native proof.

- **Shared console menus now power Tetris and Pong.** `lib/console-ui/menu.lisp`
  supplies item/menu descriptors, compact clipped layout, eligible focus,
  arrows/Home/End/activation routing, marked choices and partial painting.
  Menu actions and screen transitions stay application-owned; no extra reader
  or nested loop. Pong's start/pause/serve/match/settings/difficulty screens use
  one UI application; difficulty choices apply to the next new match, and mute
  stays local to the run. Pong's original constants/rules/physics are unchanged.
  Check games (807 assertions), console-ui, and examples `--check "Pong shared
  menus"` plus the existing Tetris/menu and packaged-game smoke checks.

- **Tetris is the first game using one `console-ui` application loop.**
  `/usr/games/tetris/init.lisp` owns menus/input/adapters and keeps the pure core
  unchanged: start/pause/settings/game-over views share UI focus and pointer
  routing; no nested reader/loop. F1 settings pauses, Back remains paused, and
  mute is local to this run without activation/replay or disk writes.
  `ui-input-boundary!` drops only the old already-read batch tail on mode changes;
  it is not a device epoch/queue flush. Held movement/drop needs release.
  `game-with-sounds` supplies audio-only ownership; UI cleanup cancels voices
  before restoring screen/input, then an entered game explicitly clears.
  Refused screen acquisition must not clear caller presentation.
  The collection README is now `/usr/games/README.md`; the old home `games/`
  folder and approved stray recipe were removed. Check games (807 assertions)
  and examples `--check "Tetris console-ui"`; Pong now shares the menu library,
  while the other three game loops are unchanged.

- **Standalone app pages use the compiled script entry, never a typed REPL command.**
  `node tools/package-app.mjs --source DIR --manifest FILE --out NEW-DIR` builds
  an exact-allowlist static bundle; existing output/symlink/hidden/traversing
  sources refuse. `src/app/` validates size/SHA data, seeds readonly `/app`,
  fresh memory `/home`/`/tmp` and directional `ConsoleAliasProvider` stdio
  (a real ConsoleProvider subclass, so per-Host binding/identity stays trusted).
  No personal init/storage/native/network/audio backend or session-image UI.
  Return/fault ends without a REPL; restart reloads a fresh VM. The scoped
  offline shell injects isolation headers with at most one cold-page reload.
  App source is shipped, not encrypted or a hostile-VM sandbox. Check
  `--module application`; manual15 and docs/applications/eliza.app.json describe
  ELIZA's explicit VADER dependency/notice bundle. Never copy the whole personal
  home or auto-publish when packaging.
- **Five console games are optional read-only applications under `/usr/games`.**
  `src/cog/games.js` inventories Breakout, JezzBall, Nibbles, Pong, Tetris and
  shared `common/` support for page/Tauri, CLI, transcript/example and editor
  hosts. No system boot loading or `/bin` commands. Directory `run-file` calls
  distinct `*-run!` entries; lazy system defaults precede home overrides (#93).
  Pong/Nibbles keep rest options (difficulty/player count); option wrappers use
  `require` plus `apply`, since `run-file` is path-only. Existing game loops and
  cleanup remain game-owned; Tetris now uses console-ui for its single loop and
  menus, while its pure rules are unchanged. `tests/games/` retains the original
  Lisp assertions plus UI-adapter regressions; check `--module games` and `--module examples --check
  "packaged game"`. Reference tests are models only. Compiled host checks include
  real input/exit and injected recording-backend voice cleanup, not physical
  keyboard/pointer/audio or OS certification. The former lisp-wdos stray
  `games/bfxr/power-on.sfx` was removed only after explicit user approval.

- **Bfxr is an optional `/usr/util/bfxr` app, not a system boot command.**
  `src/cog/utilities.js` inventories its code/help/private support files; page,
  CLI, editor and full host harnesses seed them as read-only data, never auto-load.
  Explicit `run-file` selects `init.lisp` and calls `bfxr-run!`, not `bfxr`.
  Standard boot defines a lazy `(bfxr)` before home init (#93); loading/running the
  utility must preserve it and must not overwrite `game-*` helpers (private
  names are `bfxr-support-*`). No `/bin` launcher or eager app load.
  `--module bfxr` covers both-VM models/authoring, quiet load, readonly paths and
  repeated home-launcher identity; `--module examples --check "packaged Bfxr"`
  covers compiled UI launch/quit. Full reference UI exceeds its existing replay
  budget; do not widen VM limits or claim interactive parity from pure tests.
  Save personal effects under `/home`; the formerly preserved stray game-folder
  recipe was later removed with explicit approval, without changing the system cue.

- **Console UI is an optional standard library, not a home/game dependency.**
  `(require 'console-ui)` loads `lib/console-ui.lisp` and `lib/console-ui/`;
  existing `ui-*` names remain the console-specific API, distinct from future
  pixel/tile UI. Import is quiet. One `ui-run!` loop owns a restoring screen and
  general input; damage is bounded and modal no-op mouse movement draws nothing.
  `tests/console-ui/` covers both VMs and batch capability refusal; the guarded
  `/usr/examples/console-ui.lisp` counter has actual host focus/activation/screen
  restoration checks. Use `--module console-ui` and `--module examples --check
  console-ui`. Bfxr imports the standard library; no `/home/ui` copy is needed.
  Close UI scopes before images; no new hardware/IME certification is implied.

- **Bundled sound assets live at `/usr/sounds`, independent of `/home`.**
  `src/cog/sounds.js` inventories the15 canonical `assets/sounds/*.sfx` files and
  maps them to virtual paths. Page/Tauri fetch before boot; CLI and editor runtime
  seed their packaged copies; full-library transcript/example harnesses seed the
  same data. No automatic playback. User VFS denies edits/deletes under `/usr`.
  `tools/sounds/make-sounds.lisp` generates a fresh maintainer directory, not
  system files; `tests/sounds/` and `--module sfx` check generation, both VMs,
  read-only protection, CLI availability and packaging. The hand-tuned power-on
  is1s with10Hz initial pitch and independent sustain metadata, not the original
  0.55s draft. lisp-wdos game banks/init now use `/usr/sounds/`; personal variants
  stay under `/home`. Assets must enter the offline cache and site/editor bundles.

- **SFX playback is an optional standard library, not Bfxr code.** `(require 'sfx)`
  loads `lib/sfx.lisp`: `sfx-load`/`string->sfx` validate format1 data only,
  `sfx->clip` renders purely, and `sfx-play!`/`sfx-play-voice!` explicitly accept
  a filename or recipe with stored/override gain. No activation, retries, queue,
  UI, authoring or game-bank dependency. Codec limits are4096ASCII chars/depth16,
  complete parameters and exact version fields; read ports close on unwind.
  Packaged Bfxr's reader names delegate here; saving stays in `/usr/util/bfxr`.
  Check `--module sfx` (both VMs, recording playback and pending replay), plus audio/PWA.

- **Persistent console headers use scoped reservations, not overlay exceptions.**
  `console-reserve-top!`/`console-release-top!` and `with-console-reserved-top`
  use terminal controls34–36 under existing syscall27; acquisition returns a
  receipt but still requires a writer. The console owns bounded LIFO header
  snapshots (<=64rows, eight scopes, <=65536backing cells each). Stream output,
  clear, signed/automatic scroll and the one line editor stay below the effective
  header; positioned drawing still addresses the full grid. Release restores
  hidden backing too; halt cancels input and releases reservations. Resize clips
  to leave one input row; exact extreme-shrink semantics are in manual12.
  Close scopes before image operations; receipts are transient, not image
  authority. Layer suppression during line/debugger input is unchanged.
  Check `--module console` and `--module cog-kernel --check "reserved console header"`.

- **Dedicated console applications have a restoring screen scope.**
  `with-console-screen`/`console-save-screen!`/`console-restore-screen!` use
  four-byte terminal controls37/38 (existing syscall27, writer required for
  acquisition despite its receipt reply). One scope, no active header/line
  editor, <=65536 initial backing cells. It owns console presentation only,
  hiding—not resetting—other program layers even in general raw input, and
  restores previous cells/caret/style including clipped backing on exit/halt.
  Input ownership is separate. Close before image operations. Check
  `--module console` and `--module cog-kernel --check "application screen scopes"`.

- **G5 practical sign-off is complete; broader certification is deferred.** The user passed the described Ubuntu/Tauri and standalone Brave profile with standard QWERTY and a Bluetooth trackball, including final Brave compiled contextless/selected Ctrl+V cases without duplication. No further manual tests are required for this profile. `tools/browser/g5-acceptance.md` records the results and retains a reusable broader card; real IME/dead keys/autocorrect, monitor/DPR, unused hardware variants, unobserved native download details, installed-PWA chrome and other targets remain unverified. Fixtures have bounded copied diagnostics/readiness and no automatic TODO certification. Candidate caret uses drawable CSS plus canvas viewport origin once, never DPR/backing scale. No automated Tauri launch without independent identity/data/single-instance isolation.
- **Example-harness readiness is line ownership, not a drawn `>` marker.** `tools/paces-examples.mjs` waits for `text.inputActive` plus stable output. Worker prompt metadata can leave a marker visible before the reader opens; typing then loses the test line. Custom `! ` markers must work too. Both actual evaluators have G5 readiness regressions.

- **Physical Host Save uses an isolated developer fixture, not the personal app.** `node tools/browser/serve-host-save.mjs` prints a fresh loopback-origin URL with COOP/COEP. `g5-host-save.html` uses the actual compiled worker, fresh memory home and production `createSessionSave` shared with toolbar/Host routing; no persistent/home restore/native bridges or Restore control. It expires after15min, server20min. Manual5 and `host-save-context.lisp` provide finite harmless context and synchronous prompt cleanup. The user passed the isolated Brave physical Save/download/repeat/refusal group; headless round trips do not certify unobserved OS/chrome/native download variants. Do not launch Tauri automatically without independent identity/data/single-instance isolation.

- **Page Save must defer the later menu callback.** Construct `createSessionSave` with `closeMenus: () => closeMenus()`, not shorthand `closeMenus`: the page declares that const later, so eager access crashes main before startup completes. The PWA checks execute the production constructor before that declaration, not just match its source.

- **Hash/inflate accelerators are ephemeral per-Host devices.** `/dev/hash/sha256` and `/dev/inflate` use ordinary bounded binary ports, not new syscalls/ABI or native bridges. Keep binary `clone` open throughout the scope (reference text inputs are eager). Inflate output read 0 is a feed/drain boundary, not final EOF; only status `done` certifies exact input/output/CRC. Sessions close on last handle/Host halt, never retain ports/IDs as image authority, and errors after acquisition must not silently fall back. Inflate queues at most64KiB, history32KiB, output4KiB chunks; check `--module hash` and `--module inflate`. Memory/Host `data` now hides geometric backing capacity: reads, EOF, end-seek, images and bridge writes must use the view length, never `data.buffer.byteLength`. The sibling lisp-wdos pinned WordNet importer may select ten members only after whole-archive SHA verification; generic unzip remains full-archive, and skipped payloads are not individually CRC-audited.

- **ZIP is authoritative wdos standard-library source, not boot code.** `(require 'zip)` loads `lib/zip.lisp` and `lib/zip/`; all runtime files enter `COG_LIBRARY` and the offline cache. There is no vendor sync or lisp-wdos source dependency. Tests are `tests/zip/`, tooling/fixtures/pins are `tools/zip/`, and the user examples are `zip-local.lisp` (finite/offline/fresh root) and `zip-download.lisp` (network only on explicit execution). Harness `/home/zip` paths hold fixtures/tests, never runtime copies. Check `--module zip` and `--module zip-library`; generic unzip decodes/CRC-checks every member, and native UI certification remains separate.

- **Host+S is session-image Save, not an application Ctrl+S binding.** Page Save shares one serialized action with the toolbar, gated by semantic idle/top-level lifecycle and direct `submitHostLine`; it never injects keyboard events into busy application/raw/text/debugger input. Reference images are unsupported. Host key/chord releases remain consumed even if the host key is released first. Application demos use Ctrl+Enter; ordinary Ctrl+S remains generic key data. A canvas-only contextmenu listener suppresses matching secondary gestures in focused POINTER scopes, not keyboard menus or external UI. Native Ctrl+V/Meta+V/Shift+Insert defaults pass only to the owned TEXT proxy; G6 OS clipboard APIs are not implemented. Headless routing/save tests and native Chromium DOM secondary suppression pass; physical host/chrome/clipboard/Tauri gates remain open.

- **G5 parity/docs and the tested practical profile are complete; universal native certification is not.** `--module input-integration` and `--module cog-kernel --check G5` cover mixed nine-kind chronology, atomic text/replacement, recovery, scoped ownership and pending replay in both evaluators. `input-mixed-devices.lisp` is contextless; `unicode-buffer.lisp` remains the revision-replacement model. Human Ubuntu/Tauri/Brave Save, resize/zoom, pointer/menu/recovery and Ctrl+V observations are recorded alongside Chromium152 DOM-tool evidence. Real IME/autocorrect, physical monitor/DPR, unobserved hardware/download variants and other platforms/engines remain deferred. Do not turn scoped user acceptance or synthetic checks into full Track G native certification.

- **Fresh extraction-tree attestation is read-only and host-owned.** `filesystem-safe-extraction?` uses VFS control `0x7a10` under existing syscall27, with four zero bytes plus canonical absolute UTF-8 path and a one-byte boolean reply. Known Memory/OPFS and explicitly marked confined Host bridges attest; unknown providers or nested mounts refuse before creation. This is not permission, snapshot or hostile-concurrency protection: callers must reserve new roots, reject archive links and disallow unexpected descendants. Native scoped paths now detect dangling links with `symlink_metadata`; Host empty create/truncate commits on close. Check `--module extraction` and the Rust `scoped_paths_reject_existing_and_dangling_outside_symlinks` test.

- **The headless compiled script runner is `node bin/wdos.mjs file.lisp [args...]`.** Installed package bin is `wdos`; `npm run cli` adds npm status lines, so use the executable for exact captures. The runner emits only UTF-8/binary program stdout, separate stderr, stdin with EOF, and explicit exit status; no REPL/banner/result filtering. Native target directory mounts at `/home`, read-only unless `--writable-home`; `/tmp` is ephemeral and home init/config is skipped. Defaults are 30s and 4MiB combined output. Hard failures allow at most250ms output flushing after worker cleanup, then exit; undrained bytes may be lost on failure, normal completion preserves backpressure. No browser keys/graphics/audio capabilities or full hostile-VM sandbox promise. Check `--module cli`; manual chapter4 documents flags.

- **Console presentation is data-only and source-classified.** `set-console-presentation!`, `reset-console-presentation!` and `console-presentation-settings` use symbol `'presentation` in `*env*`: diagnostics/syntax default on, restart-status off, with bounded palette overrides. Runtime-owned errors/restarts are colored without scanning user output; only accepted debugger-owned restart targets emit optional status. Colors/inverse restore without caret rewind. Trusted REPL/break/value/continuation input carries bounded lexical context; application/masked/raw/G4 text is excluded. Protected `prompt_presentation` uses worker-local read_line stop=-6, separate from symbols -5; no new syscall/control. Check `--module prompt-presentation`; native presentation guarantees remain unverified.

- **Explicit directory entry loads select `init.lisp`.** Both `load` and `run-file` resolve actual directories through protected kind queries, reject missing/wrong-kind initializers before executing them, and use the chosen file for relative siblings/current-load-path/main-module context. They preserve the provided argument-path return contract; no implicit cwd/main call/extension guessing or recursive initializer search. Require/bootstrap stay file-only. Whole-program literal loads and compiled worker paths agree. Check `--module directory-entry`, `--module main-module` and `--module tilde-home`.

- **Only leading `~` and `~/` expand to virtual `/home`.** Internal `expandHome` runs before VFS/interpreter/Host lookup and compiled active-file path resolution; embedded `~`, `~name`, URLs and mount-registration strings remain literal. `normalize`/`isAbsolute` keep their portable literal contracts. Permission checks and image logs use canonical expanded paths, so `~/../etc` stays read-only and deleting `~` cannot remove the mount root. Compiled paths validate NUL and all components before normalization/staging. Check `--module tilde-home`, `--module path` and `--module permissions`.

- **G3 mouse/wheel input is implemented in both evaluators.** ABI 26 advertises mask511 and default general mask31 (key/pointer/wheel/resize/recovery); text still requires explicit opt-in. Terminal31 converts drawable CSS positions to current complete text cells, without DOM polling/DPR multiplication. The one owner binds its pointer source only to the page canvas; captured outside release, native cancel and blur clear button state, and adjacent compatible moves alone may coalesce. Wheel preserves pixel/line/page units. Recovery snapshots now include mouse state. Touch/pen/gamepads remain pending. Check `--module pointer` and `--module cog-kernel --check G3`; native fixture is `tools/browser/g3-native-pointer.html`.

- **Compiler tooling is compiler-owned and separate from the live REPL.** `compiler-analyze` consumes bounded URI/source/import snapshots and returns API-1 diagnostics, scalar source spans, binding IDs/scopes, expansions with macro origins and dependencies. Source mode installs safe procedure/record declarations and literal data in private public cells; module mode does not. Ordinary forms are not run, but arbitrary macros still require an isolated VM. Analysis restores compiler state and does not mutate input document objects; normal compile-file still emits deferred failures. `src-vscode-ext/` uses cancellable fresh Wasm sessions, a pooled reader, dependency invalidation and fingerprinted clean builds. Worker-only lifecycle messages distinguish prompts, continuation, application reads and debugger suspension; application input never completes an editor request. Check `--module vscode-ext`; compiler changes still require `npm run compiler`.

- **G4 text is explicit opt-in, not REPL paste or a Unicode console font.** ABI 25 originally supported mask 499 with default 19. ABI 26 supports 511 with default 31; text/composition/edit/replacement still require opt-in. `set-input-text-caret!` uses terminal32 and revision-tagged `set-input-text-context!` terminal33; G3 position conversion uses terminal request 31. Text-selected keys have char `#f`; committed text/replacement is the sole insertion path. Context windows are at most3000 UTF-8 bytes with scalar selection offsets; <=64KiB commits reserve all queue parts atomically. The native owner proxy is transient and external editable focus remains excluded. Native Chromium fixture `tools/browser/g4-native-text.html` proves basic typing/selection/cleanup, not OS IME/clipboard behavior. Check `--module text` and `--module cog-kernel --check G4`.

- **Prompt completion uses trusted snapshots, not live per-key VM queries.** Ctrl+Left/Right traverse scalar-indexed Lisp tokens; Ctrl+Space performs whole-symbol completion/common-prefix extension. Tab is unchanged. `editor-tokens.js` bounds and validates snapshots; only trusted initial REPL/debugger reads receive them, never application/continuation input. The protected `prompt_symbols` runtime export preserves frames/depth and its worker-local `read_line` stop=-5 capture never reaches the Host. Caches are transient and refresh at prompt acquisition; unsupported CP437 scalars and over-limit candidate sets produce no completion. Check `--module editor-tokens` and `--module cog-kernel --check "symbol completion"`.

- **Explicit program entry is `run-file`, not `load` or `require`.** Both evaluators implement `(run-file path)` and `(main-module?)`. Require is cached; load and run-file execute every time. Only run-file marks its innermost active file frame as main; ordinary nested load/require frames are false, nested run-file frames true, and unwinding restores the caller. This is a dynamic execution-context predicate for top-level guards, not lexical Python-style module identity. Calls/eval inherit the active frame; the prompt is false. Compiled files choose entry status when executed, never when compiled. Entry frames survive suspension/replay, are not image state, and native trap reset clears flags plus load paths. Check `--module main-module` and `--module cog-kernel --check main-module`. The manual is chapter 4.

- **H2/H3 finite audio and tracked voices are implemented.** `/dev/snd/default` uses provider-local controls20–30 under syscall27, not ALSA. Trusted Host identity is returned in shared control word3 (0 other,1 terminal,2 sound); never classify controls by request number alone. Signed16 mono clips are bounded to5s/480k PCM bytes, eight voices and16MiB media. `lib/audio.lisp` provides immutable clips, readiness/capabilities, unspecified play/stop-all and tracked play/state/stop/gain. Voice tokens contain private session/owner/id, use exact START/writer-owner receipts and preserve wrapper identity on reference replay. Every canonical token in the saved user graph, including terminal/stale, is image-refused; incoming graphs are rejected before effects. State queries use at most64 terminal descriptors and never acquire a writer for stale tokens. Cold reference uploads use at most125 binary writes and reserve writes+20 slots; no new protocol/ABI was needed for tracking. Chromium lifecycle and a user listening run of the direct fixture pass tone/overlap/Stop/tab-hide-return; the user also passed audio-overlap.lisp, audio-voice-control.lisp and audio-voice-completion.lisp in Tauri. Output route, measured latency, OS interruptions and broader Tauri/WebKit acceptance remain open. Check `--module audio` (58 checks); manual14 and audio voice examples describe the API.

- **Tauri enables sound automatically before user init; browsers do not.** `public/app.js` gates `PageAudio.enableOnStartup` on `native.isTauri()`, using the existing native Wry autoplay policy without new browser flags/settings. Activation creates/resumes one context, never a source/test tone or queued playback. Actual running state is required, with a two-second deadline; late timed-out completions cannot authorize sound. Tauri hides the sound button/status normally; refusal reveals trusted manual retry controls, which disappear on successful recovery. Browsers retain controls. Hidden/context interruption still cancels voices without restarting them. The user confirmed native startup activation; headless refusal/recovery and page-wiring checks are not broader OS certification.

- **Native Tauri minimize audio recovery has human acceptance.** The user passed the five-second tone minimize/restore test, active-voice cleanup query and fresh audio-overlap playback: cancellation and no restart on return were verified. This is separate from the later OS sleep/wake acceptance; output-device interruptions and numerical latency remain unverified.

- **H5 audio acceptance is complete only for the tested Ubuntu/Tauri and Linux Chromium152 setup.** The initial built-in-speaker system-sleep test failed (old sound resumed on wake); the user retested the fixed build and confirmed old-tone silence, active-voices0 after wake, successful fresh overlap and no system-sleep warning. Linux Tauri uses system-bus logind PrepareForSleep and its own delay inhibitor, released after exact-generation page cancellation ACK or <=750ms/half logind maximum. `src-tauri/src/audio_sleep.rs` owns the FD; `src/os/audio-sleep.js` subscribes then snapshots before activation and keeps system sleep independent of visibility. Wake rearms/resumes context under native startup policy, never sources. Bus/inhibitor/ACK failures are visible, other OSs unsupported. ACK means cancellation issuance, not physical stop; mocks are not OS proof. Stop latency is user-perceptual, not numerical measurement; other platforms/engines remain untested.

- **H4 synthesis is pure and explicitly required, never boot audio.** `(require 'audio-synth)` loads `lib/audio-synth.lisp`; parameters/rate/duration/seed are explicit, SI-unit ranges and exact Park–Miller arithmetic are frozen in `docs/audio-synthesis.md` and manual14. Float quantization is separate from strict integer-only `audio-clip`; normalization is explicit. Seeds0 and2147483646 alias deliberately. Check `--module audio-synth` for both actual VMs, tolerances, image data and pending replay. `node bin/wdos.mjs docs/examples/audio-seeded.lisp` is device-free; the separate seeded-play example checks readiness/gain0.02. No bfxr algorithm/file compatibility or native listening certification is claimed.

- **H7 extensions are versioned pure kernels, not H6 or native certification.** `audio-synth-waveforms` returns fresh symbol/version pairs: four unchanged v1 waves plus White/Breaker/Tan/Whistle/Voice/Bitnoise/Rasp/FMSyn v2. No new fields; preserve old randomize/mutate table order and one Park–Miller draw/sample. Intrinsic noise shares the blend draw; Bitnoise holds8 samples, Rasp4; Tan floors cosine magnitude at1/8 and exact quarter-cycle poles return0. Definitions/aliasing limits are frozen in docs/audio-synthesis.md/manual14. `npm run paces -- --module bfxr` now tests the packaged `/usr/util/bfxr` in fresh VMs without a sibling checkout or sound; compiled launch/quit is a separate examples check. Guarded audio-extended examples are quiet; each new label's human comparison and broader native workbench rendering/listening remain pending.

- **G2 general keyboard input is implemented alongside legacy console events.** ABI 24 adds terminal-handle requests 27–30 under existing syscall 27 (not new syscalls). `with-input-events` selects key/resize plus mandatory recovery; `input-read-event` and exact `input-event-matches?` operate on canonical wrappers from `lib/input-event.lisp`. General and legacy reads cannot compete or cross subscriptions; projection preserves the unchanged console record. General overflow reserves a priority boundary snapshot, while legacy keeps its 256-event/drop-oldest behavior. Toolbar/editable focus is excluded; settled focusout checks recover non-focusable canvas clicks. No pointer/wheel/text input yet. Check `--module cog-kernel --check G2` and `--module console`; contracts are in `docs/input.md` and manual chapter 12.

- **F2 layer handles, program text and the console backdrop are implemented in both evaluators.** ABI 23 adds graphics syscall 31. `display-layer` is separate from standard `display`; layer 3 is protected. `off`, `solid-color` and `text` modes, alpha and solid colors are implemented; F3 adds pixel drawing, while tile/sprite APIs are still pending. Handle-first text APIs include `display-write-at!`, raw cells, `display-dimensions` (cells, unlike page `display-size`), colors, `display-inverse?`, clear/regions/scroll. Graphics requests 12–14 reuse drawing preflight without acquiring a terminal input owner; 100 cell mutations use two worker posts. Layer 7 is the solid backdrop: configure it with `(set-display-color! (display-layer 7) (color 24 36 56))`, without retaining an opaque handle globally. Transparent console-cell backgrounds expose it; opaque cells do not change. Successful image restore invalidates handles but preserves the current solid backdrop color/alpha; non-solid layer 7 resets to black. Input focus suppresses other program layers through presentation only. Check `--module graphics`.

- **Prompts are data-only templates, not rendering callbacks.** `lib/prompt.lisp` supplies `prompt-segment`, `set-prompt!`, `reset-prompt!` and copied `prompt-settings`. Dynamic segment symbols are `home-source`, `current-directory` and `home-relative-directory`; settings live under `'prompt` in `*env*` and retain canonical record identity in images. Private source metadata is transient. The backdrop getter is captured before user init, and environment synchronization reads exact symbol entries rather than invoking arbitrary equality procedures. Keep style restoration independent of caret restoration. Check `--module cog-kernel --check prompt`.

- **`/home/init.lisp` loads after system initialization and on successful warm home mounts.** The standard boot script enters available `/home` before user initialization on boot/reboot, even without an init file; warm mounts do not force a directory change. Missing scripts are quiet; forms execute normally without an invented `(init)` call. Safe scheduling coalesces mounts and waits for active programs, open datums, partial input and raw input. Home metadata is delivered first: actual native paths when available, browser folder names otherwise, honest memory/origin-storage labels. The worker's protected `prompt_home_source(address, UTF8ByteLength)` export must preserve reentrant VM frames/depth; never route it through the resetting REPL entry wrapper. Check `--module cog-kernel --check home` and `--module disk`.

- **The Track F console procedure core is implemented.** `docs/console.md` settles built-in `console-*` operations, protected layer 3, colors/caret/cells/regions, scoped input and state, and terminal-handle control. Colors, control (27), clear, dimensions/caret/style, effective tab width, `with-console-state`, positioned text, raw cells, clipped regions, signed scrolling, live terminal ports, public `console-control`, batching/flush and raw input are implemented in both evaluators. ABI 22 added frame/time APIs and CSS page-size queries; ABI 23 retains them and adds the F2 layer bridge. Later graphics primitives and input devices remain separate work. Controls live in `src/os/terminal-control.js`; checks use `--module console` and `--module cog-kernel --check "console drawing"`, `"console state"`, `"with-console-state"` or `"raw console"` (one filter per run). Drawing validates the whole source before effects and uses bounded visible runs. Scope restoration preserves a pending wrap at unchanged width. Keep standard `display` untouched; F2's layer accessor is `display-layer`. Do not treat other planned procedures as available yet.

- **Page size is CSS geometry, never a text-grid estimate.** ABI 22 adds `display_size` (30), returning eight bytes of unsigned width/height; public `(display-size)` is in both evaluators and is a drawing/error barrier. `public/app.js` hands `screen.page` through `createConsole`/`Machine` to `Host`. The source stays live; the renderer's reserved toolbar inset is already removed. Headless text hosts use their actual last `layout(page)`, cached BEFORE the unchanged-grid return; unlaid-out recorders refuse, zero surfaces return zero, and fractional injected measurements round to whole CSS pixels. Never multiply by DPR, use canvas backing dimensions, infer from cells/font metrics or poll the DOM in a query. CSS-only resizes notify raw input too, but `console-event-size` remains in cells; DPR-only changes produce no input resize. Page snapshots journal reply bytes at syscall argument 0, like the clock. Check `--module page-size` and `--module cog-kernel --check "display size"`; installed-app paces guard the live page binding.

- **Frame waits and time are VM-local, not file calls.** ABI 21 adds `wait_frame` (28) and `real_time` (29). `Machine.tick()` advances the Host frame BEFORE ticking its kernel; browser ticks come from requestAnimationFrame. A wait needs a frame after the request, never an unrelated callback or repeated poll. `wait-frame` flushes drawing/errors first, returns unspecified and is interruptible; compiled continue requests a fresh frame, while reference interruption unwinds. Halt/reboot cancels waits. `get-internal-real-time` uses exact monotonic elapsed milliseconds and `internal-time-units-per-second` is 1000. The worker reads a shared BigInt64 page clock without round trips (frame/message-sampled resolution); the reference journals eight-byte replies, whose target is syscall argument 0, unlike file read/control. Neither clock nor pending waits are image state. Reference waits retain the existing bounded datum-replay budget; continuous animation uses the worker. Check `--module frame` and `--module cog-kernel --check "frame and time"`. Worker test submission must let accepted line promises settle BEFORE its startup tick; `withoutFrame` observes progress without accidentally granting another frame.

- **Raw input has one owner and a canonical record type.** `TextDisplay.consoleInput` (`src/input/console.js`) owns the persistent keydown/keyup/blur listeners, routing to line editing or a 256-event raw queue, never both. Actual mode changes drop old events; blur drops events/held keys; physical key counts preserve logical Shift when only one Shift is released. Private controls 23–26 query/select mode, read a 32-byte event with timeout and query held keys. `lib/console-event.lisp` loads at boot with a private canonical `%console-event-type`; no setters, and modifier/size lists are rebuilt from scalars. Images retain event values, not input state. The worker's ten-word shared bitset makes held-key queries local (not delivery barriers). Compiled debugger scopes take line mode and restore raw on continue; abort/native traps restore line. The reference unwinds a pending raw scope on interruption, without a resumable compiled debugger. Use `--check "raw console"` and `--module console`. `HostFiles` journals whether each flush barrier originally had a private fd: acquiring it later in a pending datum must not insert a new syscall or repeat output on replay.

- **Default-console batching has explicit error barriers.** `src/fs/console-batch.js` owns 3072-byte envelopes: private control 22 defers a mutation, 20 submits a whole batch, 21 consumes its first refusal once. The worker queues and posts without a per-cell round trip; the reference Host queues owned copies. `createTerminalControl` preflights all payloads/capabilities before effects and latches errors. Non-empty output/environment changes submit earlier mutations in order; empty runtime write-buffer flushes MUST NOT split batches. Queries, input waits, batch exhaustion, datum completion and exit/reboot call `console-flush`; failed delivery preserves `_`. Explicit terminal controls remain synchronous. Use `--check "console batching"` and `--module console`; the 100-cell transport check requires two batch messages, not 100 blocking controls. Call `console-flush` before a non-yielding loop when drawing must be visible; a queued style change alone no longer implies immediate page delivery.

- **Live terminal ports share the editor and handle dispatcher.** Host views bind console/tty UTF-8 output, line input and controls per Host. Accepted input includes a newline; aliases share remaining bytes, never competing editors. `Host.cancelTerminalRead()` drops orphaned terminal read replies for compiled debugger input; ordinary pending file/network reads still join. Reference `HostFiles` snapshots logical port state on first use in a datum and restores it on pending replay; suspended `call-with-*` scopes must not close handles. Compiled `%terminal-ports` holds only live handles: closing removes metadata roots and puts a private negative position sentinel in the inert port, which ordinary read/write reject after image restoration. Images refuse reachable live terminal ports. Use `--check "live terminal ports"` or `"live duplex"` and `--module console`. Terminal UTF-8 writes use whole-character chunks of at most 768 characters.

- **Track F's color record is implemented, without a new Wasm type.** `lib/color.lisp` loads at boot in both evaluators: validated `color` (alpha defaults to 255), channel accessors, `color=?`, and the `color:` CGA palette. It follows format/json's plain built-in-library pattern (no `library color` declaration, since the compiler currently flattens that prefix). `<color>` stays lexical, but `%color-type` must retain the actual type as a private global so images restore canonical type identity. No field setters; ordinary `#<color>` record printing and identity equality remain. Use `--module color` and `--module cog-kernel --check "color records survive"`; generated metadata/glossary and both documentation-category lists include Colors. Console setters and RGBA transport are implemented.

- **Track I's pixel helpers rasterize in Lisp, not in `PixelDisplay`.** `draw-circle`, `fill-circle`, `draw-arc`, `draw-bezier` and `draw-thick-line` live in `lib/display.lisp` (so changing them needs `npm run compiler` then `npm run shell`). They query `pixel-dimensions`, clip in Lisp and send each pixel once (operation 105, or one operation 106 span a filled row), because the native ellipse/polygon clip their bounds first and revisit pixels, which distorts edge-crossing shapes and double-blends translucent ink. Library code runs in both evaluators: the reference `apply` takes exactly two arguments and its `map` one list, so write `(apply f (append (list ...) rest))` and pair lists by hand. In the reference evaluator each pixel call is a logged syscall and a datum that waits a frame may log 256, so `pixel-curves.lisp`'s frames are refused there by design. Check with `--module graphics --check I2`.

- **`rgba->image` is a staged upload, operations 209–212** (`src/os/bitmap.js` `begin/open/finish`, `src/os/graphics.js` `prepareBitmap`; `lib/display.lisp`). 210 is in the 2992-byte payload bound with 421/429 in **both** `src/cog/system.js` and `lib/compiler/runtime.lisp`. One upload is open per Host and `Bitmaps.reset` drops it. The reference evaluator journals about three calls a chunk, so `system.js` refuses an upload that would overflow one datum's journal before begin (about 240 KB). A test that leaves an image handle in a global, even released, makes the next `save` refuse: clear it. Check with `--module graphics --check I5`, `--module application --check I5` and `node tools/tauri-check.mjs`.

- **`(require 'xml)` is plain Lisp, and its documentation section is the glossary's.** `lib/xml.lisp` reads XML text into SXML and `xml-write` writes it back (the root's namespace as the default, others declared on the root) in both evaluators; `tools/fixtures/xml/` holds the round-trip files; `docs/xml.md` is the design and chapter 18 the manual, whose `> ` examples `tools/paces-xml.mjs` types into both REPLs. Its `"XML"` section in `lib/documentation.lisp` must also be in `documentation-categories` in `lib/core.lisp` **and** `lib/compiler/runtime.lisp` (so a new section needs `npm run compiler`); a required library's procedures answer `documentation` from their own strings, and `documentation-category` gives `#f` for them, as for `sql` and `proc`. The former internal-`define` heap-frame bug is fixed: `%gen` may rerun a stable `let` initializer on rewind only for an unassigned binding, never merely an unboxed one. Otherwise it overwrites the saved procedure/value and skips its assignment. Check `--module wasm --check heap`; the XML helper-hoisting workaround remains harmless. Large bounds (1 MiB text, 65536 nodes, 256 KiB values) are paced in the compiled runtime only, because the reference evaluator takes too long on them.

- **`(require 'raster)` is plain Lisp over premultiplied bytevectors.** `lib/raster.lisp` flattens paths after the transform (Wang's formula, 1/8 px), fills by scanline with 4×4 samples or one (`'crisp`), sample columns half-open on the right, whole-pixel spans in a difference array, and composites source-over. Its `"Raster drawing"` documentation entries are generated from the library's docstrings: regenerate them rather than editing by hand, and keep the section in `documentation-categories` in **both** `lib/core.lisp` and `lib/compiler/runtime.lisp`. Without `sin`/`cos`/`atan` the two evaluators draw identical pixels; paces compare the bytes. The graphics paces' compiled prompt seeds `/lib/raster.lisp` for `raster-tile.lisp`. Speed is load-time; time with `get-internal-real-time` (the compiled clock steps about 16 ms) over repeated draws, minimum of interleaved runs. `(exact x)` for an integral float under 2^26 is a fast path in `%fl->exact`; the old path cost about 6 µs a call. `raster-stroke!` outlines in path units (the path flattened there, to 1/8 px over the transform's largest stretch), one rectangle a segment and one piece a join or cap, then transforms each piece, orients it to positive area and fills them all in one nonzero pass, so overlap paints once. Round joins and caps use a rational circle (no `sin`/`cos`), keeping strokes identical in both evaluators. The flattener returns `(closed? . points)`, keeping one-point subpaths (M then Z) for caps; fills take only those with two or more points. Library code must not use multi-list `map`/`for-each` (neither evaluator takes them). Check with `--module raster` and `--module graphics --check I6`/`I7`.

- **`(require 'svg)` validates into the normalized form in docs/svg.md.** `lib/svg.lisp` reads with `xml-read` and `((svg . URI))`, so elements are `svg:name`; an element outside the SVG namespace is skipped with its subtree, and an unmapped document (URI:name) is accepted too. Path data, colors (the 148 CSS names are a string table), transforms and lengths are parsed in Lisp; numbers go through `%svg-number-at`, never `string->number` on raw text. The style alist keeps a property where it was first given, the `style` attribute overriding presentation attributes. The `"SVG graphics"` documentation entries come from the docstrings, like raster's, and the section is in `documentation-categories` in both `lib/core.lisp` and `lib/compiler/runtime.lisp`. `/usr/images` is seeded from `src/cog/images.js` (`COG_IMAGES`) by every host that seeds `/usr/sounds`: `src/node/script.mjs`, `public/app.js` and `sw.js`, the VS Code runtime and bundle, `tools/build-site.mjs`, `tools/cog-transcripts.mjs` and `tools/paces-examples.mjs`. A typed line of several kilobytes does not reach the REPL in `typeLines`: seed long text as a file. Check with `--module svg`.

- **`svg-render` walks the normalized tree; it never reparses.** Style cascades as an alist through `%svg-cascade` (only the properties in `%svg-inherited`); `opacity` and `display` stay on their element. An element with opacity below 1 is drawn on its own full-size raster and blended with `raster-draw!`, except a shape with one paint, whose opacity folds into the paint's. `'id` finds the line of nodes from the root down (`%svg-line`) and draws only along it, forcing `display` and `visibility` there and nowhere below. Applications get `/usr/images` too: `src/app/page.js` downloads `COG_IMAGES` with the library, and `tools/package-app.mjs` ships `assets/images`. The wasm documentation-parity check loads xml, raster and svg and skips `library:name` and `<record>` names, which only the reference binds.

- **Track I's JRPG workbench owns text0, sprites1 and tiles2.** One key/pointer/wheel/resize scope and `ui-drive!` keep graphics visible without a console screen lease. Motion interpolates160ms steps, caps advancement40ms/frame, checks ground/entity collision and immediately continues held keys (no OS-repeat delay or clock reset). Camera follows interpolated feet in CSS pixels, clamps to world size minus actual `display-size`, and pins larger viewports to zero. `set-tile-origin!` translates the full map, with the same offset on sprites; no camera-window rebuild. Water switches cached full-world maps (indices1/5) every400ms. Path horizontal edging avoids brown water spill. UI paints only damaged rectangles (movement/camera footer, top6/menu and modal regions); layout clear removes hidden footers. Alert completion clears app14 console-uncover and repairs its target. Menus/modals/Pause freeze both animations and movement; no runtime image allocation/upload. Graphics `--check jrpg-scene` covers pure/finite both-VM checks plus compiled smooth movement/pixel camera, edge/oversized viewport clamps, sign collision/touch/draw order, water/seam, View, resize/recovery/abort/quota cleanup. Protect caller reserves with `display-slot-unused?`, uninstall/release owned resources. `(demo-jrpg-scene 10)` stays a32px finite path-animation smoke at64px geometry; normal20×10 exploration is compiled-only.

- **`(console-clear!)` / `(clear)` use terminal-handle control, not command text.** Both flush earlier output, acquire a private cached `/dev/console` descriptor, and issue ABI 20 control (27), request 0 with an empty buffer. `/dev/console-ctl` and `/dev/tty-ctl` are removed. Each Host binds its user view's `ConsoleProvider` to its own terminal. The reference keeps private acquisition outside the replay log and discards an already-delivered output prefix when replaying a control; otherwise a later pending file call could resurrect cleared text. Host control replies must use `_join`'s `entry.deliver` so a retry/restaged input cannot overwrite the reply. Check `--module cog-kernel --check "clear"` and `--module permissions`. Definitions, files, history and `*env*` are untouched.

- **VM filesystems are restricted views.** `Host` always uses `vfs.userView()`, sharing mounts/providers but not privileged startup handles. Only `/home/**`, `/tmp/**` (ephemeral) and mounted `/mnt/host/**` are writable; mount roots and their ancestors cannot be removed. Device I/O works, but device creation/deletion is forbidden (db record removal remains I/O). Denied changes return `readOnly` (`-9`) and are not logged into images. Image restoration preflights all paths before changes or descriptor closure. Startup/boot notes use the original trusted VFS; do not hand a user view to `seedRoot` or `writeNote`. Check with `npm run paces -- --module permissions` and `--module cog-kernel --check "filesystem permissions"`.

- **Atlas is generated, not committed.** The atlas PNG and JSON are derived from `assets/fonts/oem437_12.png`. `npm run atlas -- --check` will fail if they drift. Run `npm run atlas` to regenerate.
- **The compiled REPL is committed.** `assets/wasm/wdos-runtime.wasm` and `wdos-compiler.wasm` are checked in, and rebuild themselves from that seed: run `npm run compiler` after changing `lib/compiler/`.
- **Generated `do` procedures must stay anonymous.** Their recursive bindings use gensyms for hygiene, but diagnostic names must not contain the global gensym counter: that leaks compilation history into module bytes and compatibility stamps. The Wasm paces compare repeated builds after extra gensym calls and reference/self-hosted runtime bytes. Changing compiler expansion can require `npm run compiler -- --from-scratch` when the old seed's first runtime stage differs from the new compiler's.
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

- **Node.js 24+** is required: `package.json` sets the engine floor. Root `.nvmrc` selects the development, desktop and VS Code default; `.github/verification/.nvmrc` pins SDD and Pages full verification.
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
