# G6 physical OS clipboard — practical Tauri acceptance and reusable card

## Accepted scope — 2026-12-19

The user chose the short manual Tauri check and reported “That test passed.”
Accepted: staged native multiline REPL paste; Enter produces3/7 once; Copy
round-trips both forms to a host scratchpad; explicit `clipboard-smoke.lisp`
write/has-text/read verification passes; the host receives the known multiline
`wdos-g6-safe-test`/🙂 sample. No previous clipboard content was read to restore it.

Evidence is human-reported for the existing Ubuntu/Tauri practical profile.
Exact app/engine version, session type and isolation details were not separately
recorded. Additional browser/API permission and gesture outcomes, platforms,
formats, shortcuts, empty clear and wider isolation/IME checks below remain
unobserved, not requirements to repeat the accepted short card. No physical SVG
or master-volume listening acceptance follows from this report.

No real read/write/paste has been authorized or performed by the implementation
agent. Injected backend/unit/worker tests are not OS acceptance.

## Before any real test

Obtain **explicit human consent separately** to:

1. Read shared OS clipboard text (which may contain sensitive data).
2. Overwrite shared OS clipboard text, including an explicit empty clear.
3. Observe physical paste ingress into a fresh isolated test target.

Without consent: stop. Never inspect existing content, use xclip/wl-paste/native
clipboard tools, or secretly read old content to restore it. The person may save
their own prior content manually. No production home/profile/Tauri launches by an
agent; establish independently isolated app identity/data/single-instance scope
before any native launch. No OS configuration, permissions bypass or sandbox
changes to make a test pass.

## Fake-only developer fixture (does not require OS consent)

Serve the repository's `tools/browser/g6-clipboard.html` from a fresh loopback
origin. It injects in-memory text, never navigator.clipboard. Queue a request:
backend counts stay zero. Click its separate genuine action: the API is called
directly in that handler. Cancel refuses without access. This proves relay
timing, not actual permission/OS access.

## Human test after consent, in a fresh isolated instance

- Record OS/engine/version/display/session type (X11/Wayland), native app identity
  and permission outcome. Use only non-sensitive text chosen by the person.
- Tauri: `(require 'clipboard)` is quiet, capability is true without Enable or a
  dialog. Explicit read/write use native permissions automatically.
- Browser: verify secure context/capability, separate pending action/Cancel,
  genuine gesture permission, denied permission as an error, no fake activation.
- Person supplies multiline CRLF/non-BMP/combining text. Read once; verify copied
  scalar data without consumption/clear and without assuming CP437 display.
  Note any OS format line-ending conversion honestly.
- Explicit write of agreed text; paste into a separate human-owned target.
  Repeat, then explicit empty clear only if consent covers it.
- Check/read are raced snapshots, not a lock. No automatic background access,
  startup access, cached fallback or old-content restoration.
- Interrupt a pending operation; continue joins once, abort cancels unissued
  actions. An issued write may still finish: this is not rollback.
- Existing TEXT-proxy Ctrl+V/Meta+V/Shift+Insert inserts once; modal/editor values
  survive external focus recovery. Ordinary application shortcuts/Host+C are
  unchanged. Other platforms/engines need their own observations.

- REPL: paste the finite manual2 counter block at an idle prompt. Nothing runs
  before Enter; afterwards `(list paste-count _)` is `(1 5)`. Test CRLF and an
  incomplete multiline form; trailing forms must never answer a program read.
  Verify Unicode scalar data separately from font display. Escape cancels,
  Home/End reach a long block's ends, and oversized/control-character text visibly
  refuses without changing the draft. Explicit Copy exports only the editable
  block, not canvas output; empty Copy must not clear shared content.
  Application/debugger/external-control focus must not inherit REPL paste.

Record exact observations and remaining gaps. Do not mark universal certification
from one profile, injected tests or the fake fixture.
