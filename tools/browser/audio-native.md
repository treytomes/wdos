# Finite audio native fixture (developer-only)

Serve this checkout's root and open `/tools/browser/audio-native.html`.
This direct adapter fixture does not use the compiled worker and needs no
cross-origin-isolation headers.

1. A fresh load makes no context/sound. Play before Enable refuses, not queues.
2. Genuinely click/keyboard-activate **Enable sound**. Creation/resume is inside
   the event, with no test tone. Synthetic dispatch is not evidence.
3. Explicitly request one 0.2-second clip, gain 0.1. Check context rate/state,
   refresh the resource snapshot after completion, and listen.
4. Explicitly overlap eight clips (gain 0.02 each), then stop.
5. Hide/return during playback: cancellation needs no frame; returning/Enable
   never restarts old sources. Ordinary blur should continue playback.

Record OS, browser/WebView version, activation action, context state/rate,
output route/mute/volume, visibility transition and observed listening result.
Neither this fixture nor its native-shape mock proves physical audibility.
No native browser controls were exposed to this subagent, so no genuine
activation/listening was performed here.

Also test the actual site's worker/reference API with the Lisp-only
`docs/examples/audio-*.lisp` programs. This fixture is intentionally not a user
example, seed or offline asset.
