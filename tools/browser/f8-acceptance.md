# F8 isolated display acceptance

Run `npm run atlas`, then:

```sh
node tools/browser/run-f8-display.mjs --browser /absolute/path/to/actual/browser
```

The runner serves only this checkout over a fresh loopback origin with COOP/COEP,
starts a new headless process with a fresh `/tmp/opencode/f8-browser-*` profile,
and removes only that profile on exit. A120s deadline bounds the process; fixture
expiry is120s. No production app/Tauri, home mount, persistence, remote forms,
network/audio backend or OS clipboard is used. A graphical manual fixture can
instead be served by `startDevServer`; ordinary Python HTTP lacks isolation headers.
The runner retains the browser sandbox. If an installed browser's sandbox helper
is misconfigured, launch is refused; do not add `--no-sandbox` as a workaround.

The protocol waits for actual compiled lifecycle plus line ownership, never a
drawn `>` marker. It loads the quiet example, runs six modes, sets up the five-layer
scene, explicitly loads the owned tiny PNG through restricted VFS, observes
motion across frames, resizes while execution owns presentation, sends CDP Ctrl+C
through production page routing, checks debugger suspension/continue with retained
owned IDs, interrupts again, aborts and verifies
owned display/image/sprite/tile counts are zero, then checks repeat/busy/PNG
refusal without leaked resources or a second decode. Canvas readback is native engine
evidence, distinct from portable CPU capture and recording-context assertions.

## Recorded scope

### Accepted connected Chromium run — 2026-12-17

The user accepted Chromium evidence instead of the unavailable Edge target.
The connected OpenCode browser identifies as **Chrome152.0.7977.167**.
The complete fixture protocol passed without changing browser security flags:
six individual scenes and combined layers; actual PNG/font data and native canvas
readback; sprite motion; actual child-page resize640x480→420x300; interruption,
continue retaining the same six owned IDs, and abort releasing all graphics;
busy/repeat refusals; and final disposal.
[f8-chromium-evidence.json](f8-chromium-evidence.json) records the observations.

For this run, [f8-chromium.html](f8-chromium.html) hosts the same-origin fixture in
a640x480 iframe. Changing that iframe's CSS width/height to420x300 resizes the
actual child-window viewport and production display system, not injected geometry.
Its `contentWindow.f8Display` exposes the same bounded command/snapshot/debugger
actions. The test used `interrupt()` (semantic `Machine.interrupt`) because browser
tools prohibit clipboard chords. This proves debugger lifecycle and cleanup,
**not physical Ctrl+C or a new keyboard-routing certification**.
The fixture still uses fresh memory only and expires after120s.

### Earlier standalone headless attempt

Linux executable `/snap/brave/current/opt/brave.com/brave/brave` identifies itself
as **Brave Browser158.1.100.62**, with Chromium CDP runtime/version recorded by the
runner. The earlier isolated child run passed the protocol with sandboxing disabled.
The integrated runner no longer disables sandboxing: a parent retest refused to
launch because the installed Snap Brave SUID helper was not configured correctly.
That host limitation remains open; the previous run is historical software evidence,
not a passing sandboxed parent run. The runner explicitly uses `--disable-gpu`;
neither run certifies physical GPU output.

No `microsoft-edge`, `microsoft-edge-stable`, `chromium`, `chromium-browser` or
`google-chrome` executable was on PATH. The repository's historical Edge tool
expects Windows `msedge.exe`; neither standard Windows installation path exists
here. A `playwright` launcher existed but its Python3.11 interpreter was missing;
the successful run uses Node's WebSocket/CDP, not Playwright or a fabricated
browser integration. No browser-tool catalog or browser skill was available.
These availability observations describe the child run, not every possible host.

**Optional exact Edge gate:** run this same fixture with an actual Microsoft Edge
executable and record `--version`, CDP runtime, readiness, PNG/font, motion,
resize, interrupt/abort, cleanup/repeat/refusal. Exact Edge remains unverified;
the user-approved Chromium software gate above is complete.
CDP key injection is software evidence, not physical keyboard/Host/IME proof.
Monitor/DPR/hardware/GPU, Tauri/WebKit and other platforms remain unverified.
G5 input and H5 audio human-tested profiles are unaffected.
