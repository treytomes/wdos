# Long-form finite audio: manual listening card

Status: **user-reported practical acceptance on2026-12-20**: "Those tests pass,"
in response to the supplied completion, Stop, background and optional supported
sleep commands. Exact app/engine/output-device versions and individual optional
groups were not specified. This closes the agreed finite-audio practical scope,
not a platform-wide or numerical latency certification.
Automated compiled-worker and recording/mock-backend checks remain separate evidence.
This is a musical test signal, not synthesized speech or a streaming test.

## Setup

Use a fresh **compiled** wdos session with the current build. Save any existing
work before closing/restarting your personal app. No need to mount a home folder,
edit init/settings, save/restore an image or grant microphone permissions.
Lower the system output volume first. The fixture uses signed16 amplitude6000
and per-voice gain0.1; existing master gain remains unchanged.

From the **wdos repository** in a host terminal:

```sh
npm run paces -- --module audio --check long-form
npm run typecheck
npm run atlas
npm run shell
npm run site
npm run tauri:dev
```

Do not open a second personal Tauri instance while one is already running.
Alternatively use your usual browser/PWA with the rebuilt site; click its real
**Enable sound** button first. Tauri retains its existing automatic activation.
No automated tools launch the personal app or access physical audio for this card.

At the **wdos Lisp prompt**:

```lisp
(audio-state)
(load "/usr/examples/audio-longform.lisp")
```

Expect `ready` before playback. Load must be quiet and must not play anything.
Each explicit test renders a 15-second phrase (progress rows first), then owns
one local voice. It leaves no voice token in `_`. Escape stops during playback;
Host+C interrupts during preparation/playback and enters the normal debugger.
Do not use ordinary Ctrl+C as an interruption chord.

## A — Natural completion

```lisp
(audio-longform-test 'complete)
```

- Hear changing notes for about15 seconds, clearly beyond five seconds.
- Notes have intentional short ramps; there should be no unexplained truncation,
  repeated prefix, prolonged gap, or extra restart.
- Expect `(observed completed)`, then the prompt and silence.

## B — Stop and fresh playback

```lisp
(audio-longform-test 'stop)
```

- Expect playback to stop about3 seconds after it starts, not after preparation.
- Expect `(automatic-stop stopped)`.
- Run `complete` again and press Escape during playback: expect `(escape stopped)`.
- Run `complete` once more: fresh playback should work normally.

Record audible stop delay perceptually; this is not a numerical latency measurement.

## C — Background cancellation

```lisp
(audio-longform-test 'background)
```

- While audible, minimize Tauri or switch away from the browser tab so its page is
  actually hidden. Merely focusing another visible window is not sufficient.
- Audio must stop. Return: old audio must not resume.
- Expect `(observed cancelled)` after the app can process frames again.
- Explicitly run `complete` again: fresh playback should work.

## D — System sleep (supported Linux/Tauri only)

Only if you consent to a system suspend test and have saved unrelated work:

```lisp
(audio-longform-test 'sleep)
```

- Suspend the computer while the phrase is audible, preferably in its first
  few seconds, then wake it.
- Old audio must remain silent; expect `(observed cancelled)`.
- No system-sleep warning should appear.
- Explicitly run `complete` again: fresh playback should work.

An unsupported browser/OS sleep integration is **not** a failed supported-Tauri
test or a passing test. Record the actual platform and any warning.

## E — Preparation interruption (optional debugger check)

```lisp
(audio-longform-test 'complete)
```

During progress rows press Host+C. At the debugger choose one:

- `abort`: preparation must end without starting audio.
- `continue`: preparation should finish and play the phrase once; Escape can stop it.

No need to test halt/reboot/restore in your personal session: automated isolated
checks cover those lifecycle cases.

## Results

Record date, wdos build/revision, OS, app/engine version, output device, existing
master gain and groups actually observed. Report statuses and audible behavior,
not just “sound works.” A–D close the chosen practical listening scope, not every
device, platform, streaming case or physical timing guarantee.

```text
Date/build:
OS/app/engine:
Output device/master gain:
A completion:
B stop/Escape/fresh playback:
C hidden/return/fresh playback:
D supported system sleep (or not tested):
E optional preparation Abort/Continue:
Warnings or unexpected behavior:
```
