# 14. Finite audio

wdos plays bounded mono PCM clips through its own `/dev/snd/default` device,
not the computer's ALSA nodes. No microphone, stereo, streaming, looping,
encoded-file decoder or bfxr presets are implemented. These core names need
no `require`.

## Enable sound deliberately

Click **Enable sound**, or focus that button and activate it with the keyboard.
Context creation/resume happens in that genuine event, with **no test tone**.
Prompt keys, Lisp calls, synthetic events, settings and loading a file never
unlock sound. A failed activation is shown in the toolbar; try a new genuine
activation, not a queued playback request.

`(audio-state)` returns `unavailable` (missing/closed backend), `blocked`
(not yet enabled), `suspended` (enabled but not running or page hidden), or
`ready` (eligible/visible, running backend). `(audio-ready?)` is true exactly
for a ready snapshot, **not** a capacity or audibility promise. Mute, volume,
disconnected output, WebView policy or later interruption can prevent sound.
The headless recording backend proves acceptance, not speakers.

## Pure immutable clips

`(audio-clip samples rate [channels])` validates the **whole vector** and owns
a copy. Samples are exact integers **−32768 through 32767**. Rate is explicit
and exact, **8000–48000 Hz**. Channels defaults to **1**, the only supported
value. There must be **1–240000** mono samples and no more than **5 seconds**
(`count <= 5*rate`); both limits apply. Floats, implicit clipping, rounding,
normalization and downmixing are not accepted.

| Procedure | Result |
| --- | --- |
| `(audio-clip? value)` | Whether a canonical clip. |
| `(audio-clip-samples clip)` | Fresh sample vector copy. |
| `(audio-clip-sample clip index)` | Exact sample; exact zero-based index within the clip. |
| `(audio-clip-sample-rate clip)` | Declared rate. |
| `(audio-clip-channels clip)` | 1. |
| `(audio-clip-sample-count clip)` | Exact sample count. |
| `(audio-clip-duration clip)` | Exact rational `count/rate` seconds. |

Pure operations work without a device and do not flush drawing:

```lisp
(define clip (audio-clip #(0 12000 0 -12000) 8000))
(audio-clip-duration clip)          ; 1/2000
```

That tiny clip is useful as data, not a listening test. After Enable sound, run
the [finite sine example](../examples/audio-tone.lisp):

```lisp
(run-file "/usr/examples/audio-tone.lisp")
```

It explicitly converts finite sine samples to signed16, produces 0.2 seconds
and uses gain 0.1. `load`/`require` install definitions without starting sound.

## Playback and cleanup

`(audio-play! clip [gain])` validates first, flushes prior console/graphics
delivery errors, uploads raw binary PCM and accepts one finite voice. Gain is
a finite real **0–1**, default **1**. Success returns **unspecified**, preserving
`_`; refusal raises an ordinary error, never silent success. Transport can
yield, but it never waits for activation/completion. There are no per-sample
worker calls.

Each Host allows **8 active voices**, with no stealing or queueing. A ninth
refuses without disturbing earlier voices. Gain zero still occupies a voice.
The mixer scales each voice, sums, then explicitly clamps to `[-1,1]`; it does
not normalize/compress overlaps. Native clamp interpolation has tolerance
below 1/4096 near its knees. Browser resampling preserves declared clip rate
but is not bit-exact synthesis.

`(audio-stop-all!)` idempotently stops only the Lisp convenience owner's voices
and returns unspecified. Other fds/Hosts remain independent. Stop/gain changes
can click and cannot erase already-buffered physical output.

## Tracked voices

| Procedure | Result and contract |
| --- | --- |
| `(audio-play-voice! clip [gain])` | Same finite playback as `audio-play!`, but returns a canonical transient `#<audio-voice>` record. Gain defaults to **1** and must be a finite real **0–1**. |
| `(audio-voice? value)` | Pure canonical predicate, true for completed and stale tokens too. |
| `(audio-voice-state voice)` | Snapshot: `playing`, `completed`, `stopped`, `cancelled` or `stale`. |
| `(audio-stop! voice)` | Stops a known active voice; known finished voices are no-ops. Unknown/stale tokens raise an error. Returns unspecified. |
| `(set-audio-voice-gain! voice gain)` | Finite real **0–1**, known active voice only. Completed/stopped/cancelled/stale tokens raise an error. Returns unspecified. |

These operations select the token's original voice and private owner, never
the most recent clip or another fd/Host. Tokens expose no constructor, IDs,
device handles, sample data or native nodes. Wrong argument counts/types and
nonfinite/out-of-range gains refuse before effects. Complex numbers are not
built in; booleans and nonnumeric values are not gains.

Queries are snapshots, not waits or callbacks. A voice can finish between a
`playing` query and a gain change; handle that refusal without recreating it.
Natural completion follows actual backend audio progress, not frame counts or
guessed elapsed milliseconds. Hidden/context suspension yields `cancelled`;
returning visible never restarts it. The first terminal transition wins.
Up to **64 terminal descriptors per Host** are retained; eviction or owner close
makes old tokens `stale`. A stale query does not create a new owner.

There is no completion-wait, pause/resume, scheduling, callback or master-volume
API. Transport may yield for acceptance, never for activation/completion.
Successful stop/gain returns unspecified and preserves `_`. The returned token
from tracked play **can replace `_`**. Gain zero still occupies a voice.
Stop/gain apply at the backend processing opportunity, may click, and cannot
erase already-rendered output. Acceptance is not physical audibility.

**Every reachable tracked token refuses images—even completed, stopped,
cancelled or stale tokens. Stopping is not enough.** Remove all token references
from globals, containers, closures and `_` before saving. Prefer `audio-play!`
when tracking is unnecessary; its unspecified result does not erase an older
token already in `_`. Keep temporary tokens local and return ordinary summaries.
Incoming images containing canonical tokens are rejected before file application
or sound reset; a user record merely named `audio-voice` is not banned.
Images are supported by the compiled prompt, not the reference prompt; tracked
voice operations themselves are available in both.

Try [tracked gain/stop](../examples/audio-voice-control.lisp) and
[bounded completion polling](../examples/audio-voice-completion.lisp):

```lisp
(run-file "/usr/examples/audio-voice-control.lisp")
(run-file "/usr/examples/audio-voice-completion.lisp")
```

Both produce finite 0.2-second clips at gain 0.02 only after readiness, keep
tokens local, and return state summaries. The second yields to at most 24 frames,
then stops if still playing; frames do not guarantee native completion. Loading
or requiring either file is quiet and never enables sound.

Also try [two finite overlapping clips](../examples/audio-overlap.lisp) and
[status/capabilities and stop-all](../examples/audio-status.lisp). All use a
top-level `main-module?` guard: loading never plays, explicit `run-file` does.

## Capabilities, bounds and errors

`(audio-capabilities)` returns a fresh alist with `state`, `format` (`s16-le`),
`channels` (fresh `(1)`), `minimum-rate`, `maximum-rate`,
`maximum-duration-ms`, `maximum-samples`, `maximum-pcm-bytes`,
`maximum-voices`, `maximum-writable-handles`, `maximum-read-only-handles`,
`maximum-media-bytes`, `charged-media-bytes`, `maximum-write-bytes`,
`maximum-in-flight`, `context-sample-rate` (`#f` before known) and
`active-voices`. An unwired host gives unavailable, zero limits, empty channels
and false format/context rate. Queries never activate sound.

There are **8 writable owners** including the private convenience owner, plus
**8 read-only query/directory handles** per Host. Application-owned media has
a **16 MiB** reservation budget: staging/committed PCM, decoded/native planes,
old buffers retained by voices, scratch and fixed clamp curve. Conservative
adapter accounting may reserve a native plane even when it shares data.
Replacement can refuse while old voices retain buffers. This is **not browser
RSS**; hidden engine/resampling/output buffers are opaque and unmeasured.

Writes are at most **3840 bytes**: a maximum clip uses **125 raw writes**.
The convenience API retains one canonical clip/generation cache. Repeating
the exact same immutable clip can reuse its acknowledged generation; a fresh
clip object is a cold upload. Reference ordinals record that first cold/cached
choice, complete clip and gain before effects: a changed cache during pending
replay never changes the earlier plan.

Its conservative cold reservation is **writes + 20 slots** (145 at maximum),
including acquisition, drawing barriers, diagnostics and cleanup. Cached starts
reserve 20. Unused slots return; receipts live only until completion/actual abort.
The reference evaluator reserves its complete operation in the existing
**256-call/1-MiB reply journal** before effects. Two uncached maximum plays in
one datum can exceed it; use separate datums. Pending replay returns original
acceptance/query snapshots, not later completion state. Divergence or exhausted
capacity after sound refuses safely, never truncates/reinterprets its receipt.
Exactly-once **acceptance** is not exactly-once physical audibility.
Generic reference fd uploads cannot assume the optimized encoder: BEGIN
reserves the worst-case one-sample writes and can refuse before staging even
when the native clip would fit. Use the bounded `audio-clip`/`audio-play!` path
for maximum clips. There is no unsafe low-level escape around replay capacity.

Errors name the procedure and audio reason, e.g. `audio-play!: audio blocked`,
`full`, `media-limit`, `malformed`, `unsupported`, `stale` or `transport-busy`.
Argument errors happen before I/O. Device-entry creation/deletion is forbidden;
a sound fd grants only that owner, not privileged startup handles or ALSA access.

## Background and images

Ordinary blur/focus changes continue audio. Hidden/pagehide/observed context
suspension immediately cancels voices without frame ticks. Returning visible
or enabling never replays old sound. Completion follows backend audio progress/
end notification, not guessed VM milliseconds.

Owner close releases its media and voices; halt/reboot cleans this Host.
Refused restore leaves sound unchanged. Successful restore starts silently
with fresh resource ownership. Images can contain pure canonical clips/sample
data, not private fds, caches, native contexts, sources or receipts. Save does not stop
untracked sound. All reachable tracked tokens are refused by the image writer
and reader; successful restore invalidates old ownership, with no resource
restart. Refused save/restore leaves existing sound unchanged.

The current core has headless playback/resource checks and native Chromium
checks for activation, finite completion, overlap and stop. Physical listening,
background/OS interruptions and WebKit/Tauri validation remain incomplete;
running-context status alone is not evidence that sound reached speakers.
