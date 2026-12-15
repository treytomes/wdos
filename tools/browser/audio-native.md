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
   Use the explicit three-second tone at gain0.05 for Stop and hide/return,
   giving time to act before natural completion. Refresh after each transition.

Record OS, browser/WebView version, activation action, context state/rate,
output route/mute/volume, visibility transition and observed listening result.
Neither this fixture nor its native-shape mock proves physical audibility.
The initial implementation subagent had no native browser controls; its
headless results were not activation/listening evidence.

Also test the actual site's worker/reference API with the Lisp-only
`docs/examples/audio-*.lisp` programs. This fixture is intentionally not a user
example, seed or offline asset.

## Human listening acceptance — 2026-12-15

The user performed the fixture tests in the attached Linux x86_64
Chrome/152.0.7977.167 browser and reported that all succeeded:
genuine Enable sound, the single finite tone, eight-voice overlap, the
three-second tone with Stop, and tab hide/return without restarting old sound.
The instruction to refresh and check active0 after completion was included.
This is user-reported audible acceptance, not an automated listening claim.

Output route/system volume and numerical latency were not recorded. OS-level
interruptions, other engines and WebKit/Tauri remain open. This direct fixture
does not certify the compiled Lisp worker path; its headless integration checks
and native end-to-end acceptance are separate evidence.
