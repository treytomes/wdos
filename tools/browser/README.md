# Native browser fixtures (developer tools)

## One G5 acceptance workflow

Use [the finite human acceptance card](g5-acceptance.md) for all remaining
G5 rows. The existing compiled Host Save fixture now runs a **Mixed VM**
contextless or revision1/hello[1,4) inspector, with actual production worker/
terminal APIs. The owner-only mixed page remains useful for fine DOM geometry
and masks, not VM proof. Both pages have a bounded copied in-memory evidence
dashboard with separate human/DOM-tool/emulated/headless proof levels.
No report auto-certifies a gate. All new physical rows are pending.

Zero/restore on the mixed page now changes the actual canvas CSS dimensions
to0, observed by ResizeObserver. This is a labelled **DOM style** test, not
physical window/zoom/monitor evidence. Arm resets that style. Candidate caret
placement adds the fractional bound canvas origin once (headless regression),
not its2× backing scale. Full geometry/IME hardware acceptance still needs
human observation. Large event text in dashboard snapshots is a labelled
256-scalar preview, not truncated production input.

No browser tools or browser skill were exposed in this delegated child session
(discovery returned no browser tools). No browser/Tauri window, OS clipboard,
layout/IME configuration or live user session was accessed. Tauri isolation
was not proved; no Tauri launch/results are claimed.

## G5 isolated compiled Host Save (human-ready, physical acceptance OPEN)

Unlike the input-only fixtures below, this needs isolation headers and the
generated atlas. From the **isolated checkout**, run:

```sh
npm run atlas
node tools/browser/serve-host-save.mjs
```

Open the exact URL it prints, of the form
`http://127.0.0.1:<fresh-port>/tools/browser/g5-host-save.html`, in a new tab.
Do **not** open or restore into your running personal console. The server is
loopback-only with a random port, expires in20 minutes and stops on Ctrl+C.
The owned fixture disposes after15 minutes or **Dispose fixture**/pagehide;
closing it terminates its worker and input/display listeners. No server/tab
is left running by this implementation session.

Isolation is explicit: `createRoot` makes new memory home/tmp; only normal
system/library sources, one finite example and a harmless home note are seeded.
No home init/config, disk chooser, OPFS, IndexedDB, localStorage, real folder,
native bridge, service worker or Restore action is used. Reload loses all
test state. There is no public startup flag or persistence/security bypass.
Both actual toolbar and Host+S callbacks use production `createSessionSave`,
production semantic `createPromptCommand`, direct `TextDisplay.submitHostLine`
and the actual compiled worker/Host. Downloads use only that VM-written image.
The fixture list is read-only and cannot restore anything. Filename is deliberately
`g5-test-session.wdimg`, unlike production's `session.wdimg`.

Follow manual5's [walkthrough](../../docs/manual/05-images.md#isolated-host-save-check).
**Install finite context** executes `host-save-context.lisp` using run-file;
load alone is quiet. It installs harmless image-safe data and a colored prompt,
not a Lisp system-shortcut interceptor. Cleanup restores prompt synchronously.
Type42 first as `_` sentinel. Snapshot diagnostics are available from
`window.g5HostSave.snapshot()` (state, host code, download **requests**, draft,
copied history, colors/inverse, input selection and queued-record count).
Snapshots do not query/evaluate live VM state or inject keys.

| Physical row (repeat with default and allowed custom Host key) | Expected | Evidence this session |
| --- | --- | --- |
| Empty custom top-level prompt; actual toolbar then Host+S | Actual save command/history, `/home/session.wdimg`, list refresh, one harmless download each; `_`42 and colors unchanged | Shared production action + actual memory VM tested headlessly; physical/download UI OPEN |
| Hold/repeat S; Host-up before S-up and reverse; new chord | One action/new S press; no stray press/release to application or stuck host | Fake-target routing tested; hardware/OS/chrome OPEN |
| Select Insert/Menu or other allowed non-typing key | Choice visible; no persistence in fixture; old Right Ctrl becomes ordinary input | Headless configurable capture tested; physical learning OPEN |
| Half-draft; executing/wait; application read; raw/TEXT; debugger; continuation | Busy/half-line refusal, no download, no changed draft/history/style/ownership/last result or forced abort | Headless semantic refusals tested; integrated physical rows OPEN |
| Ordinary Left Ctrl+S and unmodified s in application/raw/TEXT | Generic application data when delivered; never session-image Save; no Host chord in queue | Headless generic owner tests; platform-reserved Ctrl+S may be intercepted, OPEN |
| Reference evaluator | Images unsupported; no claim of reference image/replay capability | Headless gate tested; fixture is compiled ONLY |
| Actual Tauri/WebKit and browser/PWA chrome | Record physical key delivery and download UI, not merely DOM events | NOT RUN; independent native identity/data isolation required |

The application-read button automatically interrupts after10 seconds if still
waiting; raw/TEXT loops make10 reads with1000ms timeout. Stop the fixture to
end a debugger/continuation without touching any other window. To test ordinary
application data, type non-sensitive `s`; in TEXT mode use actual native insertion,
not duplicate key-character insertion. Save refusal diagnostics live in the
fixture footer, so checking them cannot alter the VM's caret or style.

Record date, OS, engine/version, keyboard/layout, Host code, exact physical
down/repeat/up order, observed command/history/list, actual download filename/
bytes/completion and refusal-state comparisons. Browser automation **press**
sends page keys, not OpenCode or OS Host shortcuts; `dispatchEvent` is never
physical evidence. Right Ctrl+S may invoke browser Save Page before DOM delivery;
Menu/AltGr are layout/container dependent. Denied/reserved shortcuts must be
recorded, not retried through another mechanism. Toolbar is the safe fallback.
No attached browser tools were exposed in this session (tool search returned
none), no browser skill was available, no browser/Tauri window was opened and
no physical gate is signed off. Tauri must not be launched with the production
identifier/data directory: single-instance handling could redirect into the
user's app. No isolated native identity was established, so that row is pending.

A test-image data/prompt round trip ran **headlessly in a separate fresh VM**
in `paces-examples`; it never restored a real console or a personal image.
The human fixture intentionally has no Restore button. Native round-trip
acceptance, if desired, needs another separately created ephemeral VM.

The input-only fixtures below are not Lisp programs, shipped manual examples,
or VM transport tests.
Serve the **repository root**, not `dist/`:

```sh
python3 -m http.server 3001 --directory .
```

Open <http://localhost:3001/tools/browser/g4-native-text.html>. Its relative
`../../src/` imports still use the production input owner and codecs. No build
or Lisp compilation is needed; the fixture is deliberately absent from the
offline shell and `/usr/examples`.

## G4 controlled Unicode buffer

Arm input, click the surface, type `hello`, enter scalar offsets 1 and 4,
apply selection, return to the surface and type Shift+X. Expect `hXo`.
The selection-field draft stays separate from installed selection while focus
recovery renders the model; this preserves the verified scalar-selection fix.
Ctrl+Enter reports a neutral application command. Escape/Stop removes the native proxy
and pending read. Diagnostic state is available through `window.g4TextDemo`.

Native Chromium validation already covered typing, newline/deletion, the
selected replacement above, Ctrl+S and Escape cleanup. Moving the fixture does
not establish new evidence for OS IME, clipboard integration or WebKit/Tauri.
Synthetic checks in `text` and `cog-kernel --check G4` prove owner/codec and
VM behavior respectively, not native platform UX.

## G5 mixed-device acceptance (new fixture; not certified)

Open `/tools/browser/g5-native-mixed.html` from the repository-root server above.
It binds the production owner/codecs to the actual canvas, with fractional CSS
origin, partial-cell margins and an intentionally 2× backing store. It logs at
most64 immutable records, stops after120 reads/30 seconds or Escape, and owns no
document model. `window.g5Mixed` exposes bounded diagnostics; it never accesses
the clipboard. Context installation is for **one-operation observation**, not
automatic editing. Recovery removes that context; reinstall explicitly.

Record browser **name/version**, OS, device/layout/IME, DPR, zoom, actual steps
and observed event kinds/sequence/epoch before signing off each row. Scripted
`dispatchEvent`, injected clipboard data and screenshots alone are not native
delivery evidence. Do not poll/read a system clipboard or bypass browser tool
restrictions. Paste requires a human supplying non-sensitive clipboard data;
IME requires a real installed input method and candidate interaction.

| Native case | Expected observation | Current gate |
| --- | --- | --- |
| All devices: Shift+A, exact Ctrl+Enter, repeat/release; drag outside/up; wheel; type | One chronological stream; key char absent with text; complete text once; outside up buttons0/capture released; wheel native unit | Historical Shift+A/Ctrl+S-as-data/text/drag/release/pixel-wheel run passed on Linux Chromium152; new command/repeat/layout variants pending |
| Physical secondary click, chord and outside release | Secondary down/up/held mask; canvas gesture menu prevented, no fake key or stuck capture; keyboard Menu and external menus untouched | Production handler and synthetic policy checks; physical Chromium/WebKit/Tauri chrome acceptance pending |
| Configured Host+S in an isolated memory-home compiled console | Same toolbar image Save/download only at empty top-level prompt; active/raw/text/debugger/half-line busy, no program chord events | Semantic helper/worker tests; physical Host gesture/download acceptance pending |
| Install `hello[1,4)` then Shift+X | One revision/range `[1,4)` replacement `"X"`; no text or deletion duplicate | Mixed fixture passed on Linux Chromium152: one final part, revision1/range[1,4), textX |
| Keys only; canvas down/outside up and wheel | Pointer/wheel do not queue or prevent defaults; general scope still observes capture/held release | Native mask/capture policy pending |
| External editable/toolbar, then canvas; window blur/refocus mid-drag/preedit | No excluded input; cleared button/key state and recovery; late removed proxy input cannot commit | Existing toolbar/canvas-return evidence; mixed drag/preedit boundary pending |
| Resize and actual browser zoom; DPR-only monitor/emulation change | CSS extent/current complete-cell query, no backing-pixel multiplication; DPR-only no resize event | Headless geometry checks only; native zoom/DPR pending |
| Zero page while captured/composing; restore | Capture/draft canceled, outside/partial/zero cell query absent; no new zero-page pointer/wheel | Headless checks only; native pending |
| Hardware horizontal/vertical line/page wheels and multiple buttons/native capture loss | Native units unchanged, exact changed/held buttons, cancel not invented ups | Pixel-wheel/outside-release Chromium evidence only; hardware rows pending |
| Real IME candidates, update/end/cancel, dead keys/layouts | Preview never inserts; one final commit/replacement; accepted native order; candidate caret follows supplied geometry | Human OS-IME/keyboard-layout acceptance pending |
| Human paste multiline/non-BMP/combining/CRLF text with/without context | Complete scalar-safe transaction once; correct revision/range with context; raw commit data retained | Synthetic codecs/VM checks only; native clipboard pending |
| Native autocorrect, selection drift, stale/ambiguous/out-of-window operation | Proven replacement or explicit invalidation recovery, never guessed range | Synthetic native-state/VM checks only; engine-specific acceptance pending |
| Repeat the applicable matrix in WebKit/Safari and Tauri | Same contracts; record unsupported/reserved gestures honestly | Pending; Chromium evidence is not cross-engine certification |

The older G3 fixture `/tools/browser/g3-native-pointer.html` remains available
for capture/buttons/zero-page inspection. Existing Chromium evidence supplied
for G2/G3/G4 is not a new run of this fixture and has no version recorded here.
The headless CLI has no native key/pointer/text capabilities. H2 sound controls
and activation are separate and intentionally untouched by this matrix.

### Compiled inspector DOM smoke — 2026-12-15

Linux x86_64, Chrome/152.0.7977.167, DPR1. In a fresh memory-home
`g5-host-save.html` fixture, browser-tool clicks selected **Mixed VM contextless**;
browser-tool page keys `a` and Escape exercised the actual compiled worker.
The console reported key down/up with char `#f`, one complete typing payload
`(97)` and `(completed 1)`. On return, snapshot state was `prompt`, empty typing,
line selection, no proxy/pending reader/queued events and no pointer capture.
No image/download, clipboard, persistent home or real user session was used.

This is browser-tool DOM ingress/compiled cleanup evidence only: not physical
Host+S, OS IME/paste, hardware pointer/wheel, zoom/DPR or Tauri certification.
The owned fixture tab and temporary server were closed after the smoke check.

### Recorded mixed Chromium run — 2026-12-15

Linux x86_64, Chrome/152.0.7977.167, DPR1. Native browser click/press/drag/scroll
actions—not synthetic event dispatch—produced one ordered sequence:
pointer down/up; key `a` with Shift and no character; one committed `A`;
Ctrl+S key down/up; captured drag/up outside the647px extent; and a pixel wheel
with dx40/dy120. Capture returned null and held buttons0. Installing
hello[1,4) then Shift+X produced exactly one revision1 replacement X, without
text/edit insertion duplicates. Escape left line mode, no proxy, no pending
reader and no capture.

The fixture canvas received an accessibility role for targeting, without adding
tabindex or focus behavior. Its CSS height was enlarged and measured on scope
acquisition so the native wheel action hit the canvas; this is **not** browser
zoom, DPR-change, hardware wheel or OS-IME validation. The remaining matrix
gates above remain open.

No attached browser tools were available for the new shortcut/right-click/paste
fixes in this implementation session. The historical Ctrl+S application event
above **does not verify Host+S**. These fixtures do not implement image Save.

### Finite manual gates for the new fixes

1. Use the mixed fixture, Arm then physically secondary-click inside the canvas.
   Confirm down/up secondary, held mask cleared, no native canvas menu; repeat
   with primary+secondary, drag outside then release, blur and Stop. Try keyboard
   Menu/Shift+F10, the external field and toolbar: unrelated menus must remain.
   Repeat keys-only mode in the G3 fixture. If the container takes a right-click
   before DOM delivery, record that boundary rather than claiming suppression.
2. Use a **fresh isolated memory-home** compiled console, not personal persistent
   home. Set a custom colored prompt, use toolbar Save and physical configured
   Host+S; keep only test downloads. Verify `/home/session.wdimg` and expected
   command history, unchanged `_`; then half-type a line and run a finite raw/text
   example: Host+S must say busy without changing input or delivering an `s`.
   Try another allowed Host key (Insert/Menu), repeat and release Host first.
   Reference images must report unsupported; reachable handles/ports must retain
   normal errors. Never force-abort a program or clear resources for Save.
3. A human supplies non-sensitive `A😀é` plus multiple lines in the clipboard.
   On the armed TEXT proxy physically use Ctrl+V, Meta+V where applicable, and
   Shift+Insert. Key records have no character; one text commit (or one selected
   revision/range replacement) contains the complete supplied payload. No key
   handler inserts another copy. Repeat with context `hello[1,4)`, text-only mask,
   and external editable focus. Do not use clipboard APIs or synthetic paste
   as native evidence; Ctrl+C retains its interrupt policy.

For each applicable target (Chromium browser/PWA and actual Tauri/WebKit; Safari
when supported), record engine/version, OS, physical gestures/hardware, layout/
installed IME, DPR/zoom and result. Resize/zoom/DPR-only, fractional origins,
partial/zero cells, hardware wheel units, IME candidate placement/cancel,
autocorrect/selection drift and integrated focus recovery remain open native
rows. Unsupported OS/browser shortcuts are limitations, not synthetic passes.

### Recorded secondary DOM check — 2026-12-15

Linux x86_64, Chrome/152.0.7977.167, DPR1. A native browser right-button action
on the actual canvas delivered pointer down/up as public secondary button3,
held mask4 then0, with capture released. The trusted contextmenu event was
unprevented at window capture and prevented after the canvas listener in a
general POINTER scope. In line mode the same event remained unprevented.

The canvas received an accessibility role for targeting, not tabindex or new
focus behavior. This establishes native DOM dispatch/cancellation, **not**
physical host-chrome interception, outside-secondary/hardware chords,
WebKit/Tauri, Host+S downloads, clipboard or IME certification. Those manual
gates remain open.

## G6 clipboard (fake only)

`g6-clipboard.html` tests the genuine-action relay against an injected in-memory
backend, never the OS clipboard. Physical read/write/paste is still gated by
explicit human consent; see `g6-clipboard-acceptance.md`. Do not use browser
clipboard tooling or launch a personal Tauri/home/profile for automated tests.
