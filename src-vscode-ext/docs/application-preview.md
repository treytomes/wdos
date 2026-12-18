# Real wdos application preview

**Run in wdos Preview** runs the active saved Lisp file or a configured entry.
**Preview Packaged Application** chooses an existing exact `application.json`
bundle from `wdos.project.json`. Names and entries remain project data.
Trust the workspace first.

## Actual runtime and renderer

VS Code1.90 webviews lack SharedArrayBuffer. The preview runs the unchanged
compiled worker in external Node.js24+ and the actual browser Host, VFS,
canvas display stack and input owner in the webview. A bounded generation-tagged
transport relays worker calls, replies, clocks and held keys. No second
interpreter/renderer, new VM ABI or browser-isolation bypass is implemented.

Each panel freezes its selected runtime into an owned temporary snapshot:
at most2048 files,8MiB/file and64MiB total, with Host JS/Wasm fingerprinted
together. The VSIX includes its font atlas; custom checkouts need `npm run atlas`.

## Development versus production

Development uses a fresh debugger-capable VM and a host-owned `run-file` entry
wrapper—not personal `init.lisp`/`.wdos.json`. Source mounts read-only at `/home`;
sibling imports stay inside that root. `/tmp` is bounded ephemeral memory.
There is no source writer, native networking or dataset activation action.

Production validates the existing exact bundle and uses the core application
script entry. Only its immutable files appear under `/app`; `/home` and `/tmp`
are fresh bounded memory. It has no personal initialization, native filesystem
mount, general REPL/debugger or audible backend. Return/failure ends the run.
No package build, allowlist expansion or publishing happens automatically.

The real input owner handles physical down/up, held state, pointer/wheel,
resize and opted-in text. Geometry comes from the drawable webview viewport,
not the terminal's synthetic geometry.

## Controls

Interrupt/Host+C (Right Ctrl+C by default) enters the existing condition/restart
debugger where supported. Ordinary Ctrl+C remains application input/Copy, never
a preview interruption shortcut; the Node terminal's Ctrl+C policy is separate.
The Host button uses the core key learner to choose another key for this document
(Escape keeps it); a fresh document returns to the default.
Its overlay shows bounded shallow globals and actual restart names. Evaluate an
explicit expression there or use **Evaluate in Preview Debugger**. Continue and
Abort select only offered restart ordinals; partial/application input is never
replaced. No stepping, source breakpoints, lexical-local inspector or automatic
Watch evaluation is advertised.

Development sound starts blocked. Only a genuine Enable sound button click can
create/resume PageAudio; synthetic clicks/messages and VM code cannot authorize
it. Activation creates no test tone or queued playback. Interrupt cancels voices
through the existing lifecycle.

Restart/close dispose owned resources. Hiding stops the VM and destroys its
document/AudioContext, so returning cannot revive old sound or computation.
Use **Restart wdos Preview** explicitly; editor and preview can stay side by side.
Changing runtime settings requires a new panel.

## Validation and limits

`npm run test:preview` uses a fresh VS Code profile. It checks the real debugger,
evaluation/abort/restart, actual canvas pixels, trusted Chromium key delivery,
audio gesture/refusal and hidden-document cleanup, standard modal ownership,
and exact production startup. With `../lisp-wdos` present, it stages selected
ELIZA/VADER code/data and smoke-launches chat/authoring; personal init/images,
installed datasets and local-only PDFs are not copied.
Full ELIZA/VADER cold starts have taken about40–54 seconds over the preview
relay; full application/console-UI imports have a60-second startup deadline
(small fixtures and interactive actions retain20).
Retired documents and stale-generation state cannot replace a current panel.

This is webview/core-worker evidence, not physical OS/hardware, audio-route or
latency, clipboard/IME, universal shortcut or engine certification. The older
combined language/PTY/DAP/project-run `test:vscode` sequence has intermittent
stalls; the independent preview suite does not silently turn those into passes.
