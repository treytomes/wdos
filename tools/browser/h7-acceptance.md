# H7 extended-waveform listening sign-off

## Recorded result — 2026-12-18

**Passed, user-confirmed:** all eight auditions, and native Bfxr waveform selection,
PCM preview updates and Play/Stop. The user explicitly confirmed both groups.
This closes H7 for the reported setup; exact app version/output route were not
separately recorded. No broader engine/platform, numerical latency or bfxr
algorithm/file-compatibility claim is made.

The protocol below remains reusable; completed H5 lifecycle groups were not repeated.

The oscillator code, availability-driven workbench controls and automated
cross-evaluator checks are complete. This card records the **human**
listening/native-workbench observations and reusable protocol; it is not new H5 certification.

Use the already-tested Tauri setup, an idle prompt and a comfortable low output
volume. No microphone, recording, personal files or clipboard access is needed.
The helper does not enable sound; if `(audio-ready?)` is false, resolve that first
and do not count “nothing played” as an audition.

```lisp
(load "/usr/examples/audio-extended-play.lisp")
(audition-extended-wave 'white 42)
(audition-extended-wave 'breaker 42)
(audition-extended-wave 'tan 42)
(audition-extended-wave 'whistle 42)
(audition-extended-wave 'voice 42)
(audition-extended-wave 'bitnoise 42)
(audition-extended-wave 'rasp 42)
(audition-extended-wave 'fmsyn 42)
```

Run one call at a time; repeat a short audition if useful. All calls use the same
seed/pitch/envelope and gain0.02, with bounded playback and voice cleanup. These
are original kernels, not a claim to reproduce another Bfxr application's sound.
Some are noisy or harmonic rather than a pure tone. Compare them qualitatively:
audible, finite, no unexpected refusal or stuck playback; not exact pitch/latency
measurements or a requirement that every pair sound dramatically different.

| Label | Heard without error | Comparison/notes |
| --- | --- | --- |
| White | passed | User-confirmed |
| Breaker | passed | User-confirmed |
| Tan | passed | User-confirmed |
| Whistle | passed | User-confirmed |
| Voice | passed | User-confirmed |
| Bitnoise | passed | User-confirmed |
| Rasp | passed | User-confirmed |
| FMSyn | passed | User-confirmed |

Then explicitly run the native workbench:

```lisp
(run-file "/usr/util/bfxr")
```

Turn **On change** off and set **Sound volume** low before auditioning there.
For each of the eight labels, verify that the enabled button selects the real
generator and its PCM preview updates. Play/Stop should work without an error
or stuck voice. Avoid Save/Load: this check requires no personal filesystem edits.
Quit normally when finished.

Record the app/build, OS/output route and any failed label. An “all eight passed”
report plus successful native preview/Play/Stop is sufficient for this scoped
sign-off; do not repeat the already-accepted H5 sleep/minimize groups.
Leave other engines/routes/platforms and physical latency unverified.
