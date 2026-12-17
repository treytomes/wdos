# G5 acceptance card

## Current-profile sign-off complete (do not repeat passed tests)

Profile: Ubuntu/Tauri and standalone Brave (exact Brave version unrecorded),
standard QWERTY, Bluetooth trackball with two regular buttons, a clickable wheel
and two auxiliary buttons. The user reported the following results:

| Area | Recorded evidence |
| --- | --- |
| Host Save | Tauri REPL routing/busy refusal; isolated Brave completed download, last result, repeats, both release orders, custom Host and all listed refusal states passed |
| Geometry | Tauri resize/edges and Brave125%/150%/100% zoom/resize/margins looked reasonable; Brave zero/restore passed |
| Pointer/menu | Tauri outside release/menu/focus recovery passed; Brave primary+secondary chord, blur/re-entry, scope exclusions/menu behavior and Stop cleanup passed |
| Text/paste | Tauri contextless Ctrl+V, Shift+X and selected paste looked reasonable; the user passed the final Brave compiled contextless/selected Ctrl+V cases without duplication |
| Actual-VM keyboard | Parent browser-tool Chromium152 pass: Ctrl+Enter, one scalar97 typing commit, one revision1/range[1,4) Shift+X replacement with scalar88, and clean return to prompt |

**No required manual scenarios remain for this profile.** The user passed native
Brave Ctrl+V in the compiled contextless and selected scopes: one transaction
per paste without duplication. Shift+Insert remains optional/unverified, not
another required round. Reuse the full card below only when qualifying a broader
setup or investigating a regression.

The fixture now exposes a visible readiness indicator and bounded copied
console-cell output in `snapshot()`. This is diagnostic data, not another VM
reader/evaluation or clipboard access. Browser-tool checks establish DOM/VM
behavior, not physical Brave/OS clipboard acceptance.

Unverified variants are **not** silently passed: real IME/dead keys/autocorrect,
physical monitor/DPR changes, auxiliary/middle/horizontal-wheel/native-capture
variants not observed, native Tauri download details, installed-PWA chrome and
other OSs/engines. The full card below remains a reusable broader qualification
checklist, not additional required tests for this current-profile sign-off.

Use only an isolated developer checkout and new tab, never a personal console.
Run `npm run atlas`, then `node tools/browser/serve-host-save.mjs`. The printed
random-port loopback URL serves repository sources with isolation headers.
The server expires after20min, compiled fixture after15min; Dispose/close the
tab and Ctrl+C the owned server when finished. No Tauri launch is authorized
by this card. Never use the production app identifier while another app is open.

The **same origin** also serves `/tools/browser/g5-native-mixed.html`. Use it
for fine DOM geometry/masks; use the Host Save page's **Mixed VM** buttons for
the actual compiled evaluator/worker/terminal bridge. The owner-only page is
not VM proof. Neither page runs automatic physical steps or reads/writes the
OS clipboard. No persistence, disk chooser, home restore, native bridge, init
script/config, service worker, sound or Restore control is installed.

## Evidence and required targets

Required initial targets: **Ubuntu Linux Chromium browser**, its installed PWA
chrome when claimed, and **Ubuntu Linux Tauri/Wry/WebKitGTK** in a separately
proved isolated identity/data/single-instance setup. Record the Ubuntu release,
Chromium version, Tauri/Wry/WebKitGTK versions, keyboard/mouse/wheel hardware,
layout and installed IME, monitor scale/DPR and zoom. Windows/macOS, Firefox,
Safari/iOS, Android and other engines/OSs are untested, not implicitly certified.
Hardware/engine-unavailable line/page wheels, composition or reserved chords
are explicit limitations. A substitute injected deltaMode is not acceptance.

| Proof level | What it can establish | What it cannot establish |
| --- | --- | --- |
| Headless owner/actual-VM paces | Deterministic routing, codec, replay, scalar transaction and scope behavior | Native ingress or UX |
| DOM style/emulated scale | Actual DOM geometry/math at that fixture configuration | Physical monitor DPR or browser zoom |
| Trusted DOM browser tool | Delivered native DOM ingress and cancellation | Hardware/OS IME, host-chrome shortcuts or completed download |
| Human physical report | Named gestures/OS/engine/hardware and observable results | Other targets or omitted steps |

The dashboard stores **32 copied observations in memory only**, max64KiB JSON
characters per record, with result/proof/conditions/observations and a snapshot.
Every report remains `reviewed:false` and certification remains pending parent
review. It never checks TODO boxes. Snapshot-only does not evaluate Lisp, take
another input reader, insert keys, scrape an external field or export a file.
Manually copy the readonly text if wanted; do not paste secrets into either page.
Counts named `downloadRequests` are requests, not browser download completion.
Context scalar arrays preserve non-BMP/combining evidence independently of CP437.
Large owner-only event text is a labelled256-scalar diagnostic preview; the
production transaction is not truncated. See complete VM scalar output for
small known test payloads.

## A — Host Save (5–10 minutes, its own tab)

1. Install finite context, enter `42`, wait for the empty colored prompt.
   Snapshot, use **Save test image**, wait for prompt/list. Confirm actual
   browser completed download `g5-test-session.wdimg`, nonempty file byte size,
   `/home/session.wdimg` list and one command/history entry. Enter `_`: expect42.
   Compare foreground/background/inverse and no forced clearing/abort.
2. Physically hold the displayed Host key and press S. Repeat while holding S;
   release Host before S, then reverse release order on another chord. One Save
   per new S press, no repeat Save, no stuck private chord or application S/up.
   Choose an allowed Insert/Menu Host key and repeat; choice is fixture-local.
   Record exact down/repeat/up order, downloaded filename/size/completion and
   snapshot request count. Browser Save Page interception is a limitation.
3. Half-type a line and try Host+S: refusal, draft/history/style unchanged.
   Clear **only this test draft** normally. Try frame-wait, application read,
   raw, TEXT, debugger and continuation buttons: no Save/download or input
   takeover. Application read self-interrupts in10s; raw/TEXT expire in10 reads.
   Dispose/reload the owned fixture to leave debugger/continuation if needed.
4. In raw/TEXT use ordinary Left Ctrl+S and unmodified `s`: generic data when
   delivered, never image Save. Host chord is private. Reserved Ctrl+S cannot
   be forced through chrome; toolbar is fallback. Reference images remain
   unsupported (headless gate); this page is compiled only, not reference Save.

Pass only named rows actually observed, not the entire group from one gesture.

## B — geometry, pointer, secondary (5–10 minutes)

1. Owner-only mixed page: Arm All, click the canvas. Its origin is fractional,
   extent has partial8×12 cells and backing store is2× CSS. Inspect pointer CSS
   coordinates/current cells and snapshots. Points in partial margins/outside
   have no cell. Resize the **actual window**; compare CSS and complete cells.
   Physically change browser zoom and available monitor scale/DPR, recording
   before/after. DPR-only with unchanged CSS/cells must produce no input resize;
   if CSS also changes this is not the DPR-only row.
2. Drag primary outside and release; try primary+secondary/middle chords.
   Public button3 is secondary; held mask4 then0 for secondary-only. No invented
   up on cancel/loss, no stuck capture/buttons. Physically blur while dragging,
   refocus canvas, inspect recovery and cleanup. Native capture loss may require
   an engine/OS action; if unavailable report it, do not call releasePointerCapture
   and name it hardware proof. Use real horizontal/vertical wheel hardware;
   record dx/dy and emitted pixel/line/page units without conversion.
3. Physically secondary-click: record up-before-menu or menu-before-up as emitted;
   menu prevented only in focused canvas POINTER scope. Repeat outside release,
   multi-button chord, blur, Stop and Keys-only. Keyboard Menu/Shift+F10, toolbar
   and external editable menus retain native behavior. No global chrome suppression.
   If a container intercepts before DOM, report that boundary, not a false pass.
4. Zero/restore button changes the actual canvas CSS extent to0; it is a **DOM
   style test**, not physical window minimization/zoom. Mid-drag/preedit check
   capture/draft cancellation, no zero-surface pointer/wheel, absent cell query.
   Restore/Arm and verify fresh input. Repeat applicable drag/wheel/focus steps
   with **Mixed VM contextless** for actual terminal/worker output.

## C — text/layout/IME and human paste (5–10 minutes)

1. Mixed VM contextless runs120 polls×250ms (about30s unattended), Escape exits.
   Observe one chronology, key char absent, Ctrl+Enter exact command (not Save),
   `preview` separate from `complete`; no key-derived insertion. Try real typing,
   newline, non-BMP and combining text. `complete` prints full known scalar payload.
2. **Mixed VM hello[1,4)** installs revision1 selection in `"hello"`. Shift+X
   must print one complete replacement, revision1/range[1,4), payload(88), then
   return to line input with no context/proxy/capture. It observes a transaction,
   not an editor applying `hXo`; use `unicode-buffer.lisp` for document application.
   Re-arm for each selected operation. Do not insert both text and replacement.
3. Use an **already installed human-selected IME/layout**, without changing OS
   configuration through tools. Observe start/update/end/cancel, candidate caret
   at supplied drawable CSS geometry, selected commit, dead keys and alternate
   layout. Blur during preedit, return, Escape. Preview never completes; final
   text/replacement completes once. Record actual emitted order and unavailable
   phases; synthetic composition cannot close these rows.
4. A human independently supplies non-sensitive clipboard content, e.g.
   `A😀é` plus a newline and `second`. No agent clipboard read/write is authorized.
   On the owned TEXT proxy physically use Ctrl+V/Shift+Insert, Meta+V only where
   supported. Compare supplied scalar payload and exactly one complete commit,
   then selected revision/range replacement. Do not assume CRLF survives native
   ClipboardEvent normalization; record supplied vs delivered CR/LF explicitly.
   Repeat owner-only TEXT-only mask, external editable focus and cleanup.
5. Use actual native autocorrect/selection drift if offered by that engine.
   Expect proven scalar-range replacement or explicit recovery, never guessed
   document offsets. Stale/ambiguous/out-of-window refusal is deterministically
   covered by paces; if the engine cannot produce it natively, leave that
   physical row unavailable. No fabricated proxy mutation/clipboard event
   counts as native proof, and no G6 clipboard query/read/write API exists.

## D — integrated ownership and engine review (5 minutes per target)

Run both VM modes, mix keys/mouse/wheel/composition/text/replacement/resize/
recovery/edit as **actually emitted** (nine kinds need not all be emitted by
every gesture). Toolbar/external editable input stays excluded. Return to
canvas, blur/refocus mid-drag/preedit, Escape/timeout and inspect:
line selection0, no pending raw reader, no text proxy/context/capture/buttons.
Top-level line reader may legitimately be pending; it is not a stale raw reader.
Text before a recovery never joins a later transaction. Event sequence order is
monotonic (gaps/coalescing allowed), epochs mark ownership boundaries, not clocks.
An initial scope-return recovery predates context installed by the example;
later loss removes its authority and discards partial assembly.

For Tauri first have the parent prove a distinct application identifier,
data/config/profile directory and plugin single-instance identity with no native
folder/home restore; otherwise **do not launch**. This implementation provides
no such isolated native wrapper and no Tauri results. Review each required
target/group individually; pending physical rows remain unchecked in TODO.
Never infer broader G5 completion from historical Chromium DOM evidence or H5
audio acceptance.
