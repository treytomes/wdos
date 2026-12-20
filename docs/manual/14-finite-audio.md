# 14. Audio: finite clips and PCM streams

wdos plays bounded mono PCM clips through its own `/dev/snd/default` device,
not the computer's ALSA nodes. Mono PCM streaming is also available below.
No microphone, stereo, automatic looping,
encoded-file decoder or bfxr file compatibility is implemented. These core names need
no `require`.

## Continuous PCM streaming

Streaming lets you generate speech/music progressively without constructing one
whole clip. It is **mono signed16 PCM**, not a TTS/music synthesizer or encoded
file decoder. Use the compiled headed VM for ongoing producers; the reference
VM exposes the same operations under its unchanged small datum/replay limits.

| Procedure | Result |
| --- | --- |
| `(audio-open-stream rate capacity [gain])` | Local stream token; exact8000..48000Hz, capacity1920..48000 samples, finite gain0..1 (default1). Requires ready audio. |
| `(audio-stream? value)` | Canonical stream token predicate, including stopped/stale tokens. |
| `(audio-stream-write! stream samples)` | Copy a complete vector of1..1912 exact signed16 samples: `#t` accepted, `#f` full with **zero consumed**; other refusals raise errors. |
| `(audio-stream-start! stream)` | Start a nonempty prefilled queue; repeated active start is harmless. |
| `(audio-stream-status stream)` | Fresh alist: state, queued-samples, free-samples, underruns, played-samples, queued-chunks. |
| `(audio-stream-finish! stream)` | End input and drain asynchronously; starts a primed queue if necessary. |
| `(audio-stream-stop! stream)` | Discard this stream's remaining audio; terminal stop is harmless. |

Open is silent. Prefill several chunks, then Start; the initial schedule has20ms
lead. Keep feeding ahead of the **audio clock**, independent of frames. Capacity
counts whole unfinished chunks (maximum64), so tiny writes can fill the chunk
limit even with free samples. When Write returns `#f`, keep and retry **that same
chunk** after yielding—do not regenerate/drop it. `wait-frame` yields the worker;
it does not advance an assumed number of audio samples.

`audio-capabilities` adds `streaming?`, `maximum-stream-samples`,
`maximum-stream-write-samples` and `maximum-stream-chunks`. These are support/
limit snapshots, not free capacity or a promise of audibility.

States are `priming`, `playing`, `draining`, `completed`, `stopped` and `cancelled`.
An underrun inserts silence and counts one episode per starvation gap; new input
resumes ahead of the current audio clock without replaying old audio. Priming
and intentional final drain do not count as underruns. `played-samples` counts
whole completed chunks, not hardware output position; counters saturate at
4294967295. Empty Finish completes immediately; no writes after Finish.

Streams share the existing eight voices,16MiB Host media budget and master
volume. Stop affects only this stream; `audio-stop-all!` also stops the private
owner's streams. Suspension/hide/sleep, halt/reboot/accepted restore cancel and
never restart old queues. Keep every token local with `dynamic-wind` cleanup:
even stopped/stale tokens prevent images. No physical latency, hard real-time,
gaplessness under arbitrary stalls or instantaneous hardware silence is promised.

After normal sound activation:

```lisp
(run-file "/usr/examples/audio-stream.lisp")
(run-file "/usr/examples/audio-stream-underrun.lisp")
```

The first incrementally generates a quiet three-second tone, prefills, retries
bounded chunks and drains; it reports the actual underrun count. The second
deliberately leaves a silence gap and resumes fresh input. Both load quietly,
never activate sound or write files, and clean up on exit/Abort. Their source
shows the full producer pattern; [the streaming design](../audio-streaming.md)
records the limits and validation boundary. Automated recording/native-like
checks are not speaker or new Tauri streaming listening certification.

## Master volume

These built-in controls affect every current/future voice in the same VM Host:

```lisp
(audio-master-volume)           ; initially 2 (twice unity gain)
(set-audio-master-volume! 4)    ; four-times digital gain, not an OS volume setting
(set-audio-master-volume! 0)    ; mute; voices still run/end normally
(set-audio-master-volume! 2)    ; restore the app default
(set-audio-master-volume! 1)    ; unity gain (the previous, quieter default)
```

Gain is a finite real **0..16**, default **2** for all finite and streamed sounds.
This doubles unclipped sample amplitude (about+6dB), not perceived loudness.
Values above1 boost quiet effects before the
existing output clamp; start with2 or4, not16, and reduce it if sound clips or
distorts. For example the bundled power-on recipe stores a deliberately quiet
gain0.02; master gain does not rewrite that recipe, PCM, per-voice gain or timing.
It cannot fix the wrong output device or exceed the hardware's maximum level.

To configure a mounted folder, put an explicit call in its `init.lisp`:

```lisp
(set-audio-master-volume! 4)
```

This configures gain without activating a context, starting sound or restarting
old voices. Browser activation below is still required; Tauri keeps its automatic
startup policy. The query never creates a writable owner or native audio source.
The setter returns unspecified, leaving `_` unchanged. Unsupported backends
refuse instead of claiming success. Gain survives mixer disposal between clips;
reboot/accepted image restore resets it to2. Startup `init.lisp` reapplies it on
boot; it is not a new `.wdos.json` key or automatically persisted image setting.

## Sound activation

In the **Tauri desktop app**, sound is automatically enabled at startup, before
user initialization. This creates/resumes the context but plays **no test tone**
and never queues or restarts old clips. A native refusal or two-second timeout
shows **Enable sound** and an error status for manual retry. In normal Tauri
operation, neither the button nor a sound-status label appears; successful
manual recovery removes both again.
The platform must actually report a running context before activation succeeds.

In a **browser/PWA**, click **Enable sound**, or focus that button and activate it with the keyboard.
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

## Playing `.sfx` files

The optional standard library `(require 'sfx)` reads and plays **wdos `.sfx`
recipes**. It does not depend on Bfxr, a UI, a games checkout, or an authoring
library. Requiring it, reading a recipe and rendering a clip never play or
activate sound.

```lisp
(require 'sfx)
;; Explicit playback after genuine sound activation:
(when (audio-ready?) (sfx-play! "/usr/sounds/power-on.sfx"))
```

| Procedure | Result |
| --- | --- |
| `(sfx-load path)` | Validated recipe as ordinary list data; input closes on return/unwind. |
| `(string->sfx text)` | Parse and validate exactly one data recipe, never execute it. |
| `(sfx-validate effect)` | Fresh complete validated recipe; no input mutation. |
| `(sfx-ref effect key)` | A known field from validated recipe data. |
| `(sfx->clip effect)` | Pure immutable clip synthesis; gain remains separate. |
| `(sfx-play! source [gain])` | Load a filename or validate a recipe, render and explicitly play; unspecified result. |
| `(sfx-play-voice! source [gain])` | Same operation, returning a tracked voice for caller-owned cleanup. |

Playback uses the recipe's stored gain unless explicitly overridden by a finite
value in **0–1**. It never enables sound, waits for readiness, retries, steals
another voice, or queues refused playback for later activation. Refusals raise
the ordinary audio error. A tracked voice must be kept local and released with
`audio-stop!`; reachable tokens still prevent images.

For frequent effects, load/render once rather than reading or synthesizing in
a game loop:

```lisp
(define effect (sfx-load "/usr/sounds/pickup.sfx"))
(define pickup (sfx->clip effect))
;; On a later, explicit application event:
(when (audio-ready?) (audio-play! pickup (sfx-ref effect 'gain)))
```

Format1 is an **unquoted `wdos-sfx` list** with exactly these dotted fields:
`format`, `synth-version`, `waveform-version`, `parameters`, `rate`, `duration`,
`seed`, `gain`, `sustain`. Format and synthesis-pipeline versions are 1;
waveform versions come from `audio-synth-waveforms`. All synthesis parameters
must be present, preserving defaults across edits. Rate is exact 8000–48000,
duration is **1/rate–5 seconds**, seed exact 0–2147483646, stored gain 0–0.1,
and sustain 0–0.75. Sustain preserves editor metadata; rendering uses the
explicit duration, not a derived envelope length.

Files contain at most 4096 ASCII recipe characters, nesting at most16 and exactly
one datum. Reader extensions, executable forms, unknown/duplicate/missing fields,
unsupported versions and invalid values are refused. Paths follow ordinary
filesystem rules. This text-format limit is not a hostile-file sandbox guarantee:
reference text ports may obtain their underlying file eagerly.

There is no save/edit API in this library, no WAV decoder, and no upstream Bfxr
file compatibility. Authoring and game-specific voice banks remain separate.

### Bundled sounds

Every normal browser/PWA, Tauri and headless CLI session ships 15 data recipes
under **read-only `/usr/sounds`**, independent of `/home` and the current directory.
The VS Code runtime packages the same assets for loading/rendering, not physical
audio. Merely seeding the palette never plays a sound.

| File | Intended cue |
| --- | --- |
| `wall.sfx`, `paddle.sfx` | Ball bounce/return |
| `brick.sfx` | Brick destruction |
| `score.sfx`, `pickup.sfx` | Point scored/number collected |
| `crash.sfx` | Lost ball/life or failed wall |
| `build.sfx`, `capture.sfx` | Wall construction and area capture |
| `lock.sfx`, `rotate.sfx` | Piece placement/rotation |
| `line-clear.sfx`, `level-up.sfx` | Line/level/arena completion |
| `victory.sfx`, `game-over.sfx` | Final outcome |
| `power-on.sfx` | Optional hand-tuned startup sweep |

Stored gain is 0.02. The latest power-on recipe is one second long, starts at
10 Hz and slides at400 Hz/s; its duration and sustain metadata are deliberately
independent. It is not an upstream machine emulation and may fall outside a
particular editor's slider limits. Other palette clips are at most0.55 seconds.

The compiled [JRPG demo](../examples/jrpg-scene.lisp) reuses `wall`, `pickup`
and `rotate` for quiet step/bump, sign-touch and UI cues. It pre-renders clips
once, gates each event on readiness, owns one tracked voice and provides
View/Sound effects or M to mute. It never activates sound or replays skipped
cues; see [chapter 20](20-svg-graphics.md#optional-sound-feedback).

Load bundled defaults freely; save personal edits under `/home/sounds` or another
writable home path, never over `/usr/sounds`. Missing assets are not silently
replaced from an old home folder. Startup playback remains an explicit user-init
choice, guarded by real readiness; no default activation or deferred playback.

## Pure immutable clips

`(audio-clip samples rate [channels])` validates the **whole vector** and owns
a copy. Samples are exact integers **−32768 through 32767**. Rate is explicit
and exact, **8000–48000 Hz**. Channels defaults to **1**, the only supported
value. There must be **1–1179647** mono samples, with **no independent duration
ceiling**. Floats, implicit clipping, rounding,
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

The sample cap is derived from the existing **16 MiB per-Host media budget**:
`floor((16777216 - 65537*4)/14)`. Fourteen bytes per sample conservatively cover
PCM, decoded/native storage and decode scratch; the mixer curve is reserved too.
This permits about **147.46 seconds at 8000 Hz**, **73.73 at 16000 Hz** and
**24.58 at 48000 Hz**. Occupied resources can still cause a playback refusal.
This is larger finite audio, not streaming or gapless sequencing.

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

## Deterministic synthesis without a device

Explicitly `(require 'audio-synth)` installs a separate pure library, quietly
and once. It never opens sound, uses the wall clock or implicit randomness,
changes input ownership, or plays. Parameters, sample vectors and resulting
clips are ordinary image-compatible data (compiled images only).
After require, `(documentation 'audio-synthesize)` reads its shipped docstring;
like other loaded procedures its `documentation-category` is `#f` (the glossary
groups it under Audio).
“bfxr-style” describes small game effects, **not** bit-exact bfxr/sfxr algorithms
or preset files. Upstream preset-file import/export is out of scope; wdos's own
data-only `.sfx` playback is the separate library described above.

| Procedure | Result |
| --- | --- |
| `(audio-synth-parameters overrides)` | Fresh complete validated alist. |
| `(audio-synth-waveforms)` | Fresh supported waveform/version alist; use this for consumer enablement. |
| `(audio-synth-samples parameters rate duration seed)` | Fresh floating samples, explicitly clamped to [-1,1]. |
| `(audio-synthesize parameters rate duration seed)` | Explicitly quantized immutable signed16 mono clip. |
| `(audio-synth-preset name seed)` | Fresh `pickup`, `jump`, `laser`, `hit` or `explosion` parameters. |
| `(audio-synth-randomize seed)` | Fresh bounded random numeric parameters, square waveform. |
| `(audio-synth-mutate parameters seed amount)` | Fresh bounded variation; source and waveform unchanged. |
| `(audio-float->signed16 sample)` | Explicit lossy exact signed16 conversion. |
| `(audio-floats->clip samples rate)` | Whole-vector validation then conversion to clip. |
| `(audio-normalize-samples samples peak)` | Separate explicit scaling of fresh samples to peak 0–1. Silence stays silence. |

Overrides/parameters are proper alists with unique known symbol keys and
dotted values. Empty overrides select defaults; partial parameters are allowed.
All numeric values must be finite real numbers.

| Parameter | Default | Allowed range and units |
| --- | --- | --- |
| waveform | square | square, saw, sine, triangle (v1); white, breaker, tan, whistle, voice, bitnoise, rasp, fmsyn (v2) |
| amplitude | 0.5 | 0–1 |
| attack, release | 0.01, 0.1 | 0–5 seconds each |
| frequency | 440 | 0–20000 Hz |
| slide | 0 | −20000–20000 Hz/second |
| vibrato-depth, vibrato-rate | 0, 0 | 0–2000 Hz, 0–100 Hz |
| duty | 0.5 | 0.01–0.99 cycle fraction (Square/Breaker only) |
| noise | 0 | 0–1 wave/noise blend |
| low-pass | 1 | 0–1 one-pole coefficient; 1 bypass, 0 silence |
| high-pass | 0 | 0–1 subtraction coefficient; 0 bypass |

Rate is an exact integer **8000–48000 Hz** and duration finite real seconds,
**duration > 0**. Count is `floor(rate*duration)`, at least 1 and at most
1179647. Actual clip duration is `count/rate`; there is no separate five-second cap.
All bounds/parameters are checked before sample allocation.

Seed is an exact integer **0–2147483646**. Park–Miller state starts
`1+(seed modulo 2147483646)`; each step is exact
`(state*48271) modulo 2147483647`. Seeds 0 and 2147483646 intentionally alias.
The draw is `(state-1)/2147483646`, noise `2*draw-1`; each sample consumes one
draw even with zero noise. Presets use one draw to vary base frequency by
`0.9+0.2*draw`. Randomization/mutation use one draw per numeric field in the
table order (attack before release, depth before rate).
Mutation's finite amount 0–1 limits each change to amount times field range,
clamps to bounds and preserves exact values at amount zero.

Phase starts zero; sample `i` uses `t=i/rate`. Pitch is frequency plus slide*t
plus depth*sin(2*pi*vibrato-rate*t), clamped to 0–rate/2. Evaluate the wave
before advancing/wrapping phase by pitch/rate. Square is +1 below duty,
−1 otherwise; saw is `2*phase-1`, sine `sin(2*pi*phase)`, triangle
`1-4*abs(phase-0.5)`, with pi=3.141592653589793.
After wave/noise blending, filter states start zero and update
`L += low-pass*(x-L)`, `H += high-pass*(L-H)`; output is `L-H`.
Multiply by amplitude and envelope, then clamp [-1,1]; subtraction can overshoot.
Envelope is the minimum of 1, t/attack and `(count-1-i)/(rate*release)`;
a zero ramp is disabled. Overlapping ramps use the same minimum.
Nonzero release makes the last sample zero. No oversampling/anti-aliasing
or real-time latency promise is made.

Float conversion rejects nonfinite/non-real samples first, clamps [-1,1],
multiplies by 32768, rounds nearest **ties away from zero**, and saturates to
[-32768,32767]. This differs deliberately from strict `audio-clip`, which
never converts floats. Normalization is never implicit; it divides by the
maximum absolute sample before multiplying by peak, without mutating input.
Vector helpers require 1–1179647 finite samples; conversion also enforces rate.
Huge durations are rejected before sample allocation or overflowing multiplication.

Identical inputs/seeds repeat within each evaluator. Exact PRNG and exact
quantization cases match exactly; cross-evaluator floating samples have absolute
tolerance **1e-9**, converted integers **1 unit** near rounding boundaries.
These are offline synthesis tolerances, not backend/listening certification.

```lisp
(require 'audio-synth)
(define pickup-parameters (audio-synth-preset 'pickup 42))
(define pickup-clip (audio-synthesize pickup-parameters 8000 0.1 42))
(audio-clip-sample-count pickup-clip) ; 800
```

The [headless seeded example](../examples/audio-seeded.lisp) only prints
`(8000 800 1/10)` when explicitly run:

```sh
node bin/wdos.mjs docs/examples/audio-seeded.lisp
```

At the console use `(run-file "/usr/examples/audio-seeded.lisp")`.
The separate [seeded laser playback](../examples/audio-seeded-play.lisp)
checks readiness and plays one finite 0.2-second clip at gain 0.02:
`(run-file "/usr/examples/audio-seeded-play.lisp")`.
Both files contain reusable definitions and a top-level `main-module?` guard;
`load`/`require` never prints or plays. Neither enables sound.

### Extended waveforms: original version 2 definitions

`(audio-synth-waveforms)` returns
`((square . 1) (saw . 1) (sine . 1) (triangle . 1) (white . 2)
(breaker . 2) (tan . 2) (whistle . 2) (voice . 2) (bitnoise . 2)
(rasp . 2) (fmsyn . 2))`. All twelve are genuine generators. Versions freeze
oscillator mathematics, not a new device/image ABI or bfxr algorithm.
Existing v1 samples, defaults, preset families, PRNG draws and
randomize/mutate behavior remain unchanged. There are no new parameter keys.

With current phase `p`, `a=2*pi*p`, duty `d`, and current noise draw `n=2*u-1`:

| Symbol / workbench label | v2 definition before Noise mix |
| --- | --- |
| `white` / White | `n`, independent of pitch. |
| `breaker` / Breaker | Below duty `1-2*(p/d)^2`; otherwise `-1+2*((p-d)/(1-d))^2`. Continuous quadratic cycle, derivative corners at duty/wrap. |
| `tan` / Tan | Sine divided by eight times cosine, preserving cosine sign but flooring its magnitude at 1/8; clamp [-1,1]. Exactly p=1/4 or 3/4 gives zero. Neighboring poles reverse sign discontinuously, never divide by zero. |
| `whistle` / Whistle | `0.8*sin(a)+0.2*sin(4*a)`. |
| `voice` / Voice | `0.5*sin(a)+0.3*sin(3*a)+0.2*sin(5*a)`. Fixed harmonic-formant weights, not vowels or fixed-Hz vocal tract modeling. |
| `bitnoise` / Bitnoise | Latch +1 if n>=0, else -1 at i=0,8,16,...; hold eight samples. |
| `rasp` / Rasp | `0.6*(2*p-1)+0.4*h*q`: h latches n at i=0,4,8,...; q=+1 below half-cycle of wrapped 2*p, else -1. |
| `fmsyn` / FMSyn | `sin(a+2*sin(2*a))`, fixed 2:1 phase modulator and index 2 radians, no feedback. |

Holds are in **samples**, not seconds (eight samples = 1 ms at 8000 Hz).
Latch before evaluating sample zero and each boundary. Every sample advances
the same PRNG once, even during a hold. Intrinsic noise shares, and is
intentionally correlated with, the separate Noise mix draw:
`x=(1-noise)*osc+noise*n`. White equals v1 noise=1 at every blend value.
The same filters/envelope/clamp/explicit quantization follow. Higher harmonics,
modulation and discontinuities can alias even with pitch clamped to Nyquist.
No oversampling or anti-aliasing is supplied. Each oscillator has constant
bounded work, at most three sine evaluations plus the existing vibrato sine;
generation remains O(sample count), at most1179647 samples.

The [extended device-free example](../examples/audio-extended.lisp) checks
repeatability and prints twelve `(symbol version 800 1/10)` summaries:

```sh
node bin/wdos.mjs docs/examples/audio-extended.lisp
```

For a **manual** audition, lower system volume first. Quietly load the
[single-wave example](../examples/audio-extended-play.lisp), check readiness,
then choose **one** label explicitly:

```lisp
(load "/usr/examples/audio-extended-play.lisp")
(audition-extended-wave 'whistle 42)
```

It uses a local tracked voice, gain0.02, 16000 Hz, 0.2 seconds, at most24 frame
waits and cleanup. `run-file` defaults to Breaker; load/require never plays.
It never enables sound and never returns a token into `_`. Frames do not
guarantee completion. Compare all eight new labels with fixed pitch/rate/seed,
then Noise mix and Breaker duty. Equal gain need not mean equal loudness.
**Human comparisons and workbench native rendering/listening remain pending.**
Pure/recording tests do not extend H5's stated Ubuntu/Tauri and Linux
Chromium152 lifecycle acceptance to speakers, other OSs or measured latency.
Streaming, stereo, scheduling and file-format compatibility remain separate.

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

### Long-form finite listening fixture

The compiled-only [long-form example](../examples/audio-longform.lisp) renders one
original15-second musical phrase, not speech or a streaming demonstration.
Loading is quiet; explicit calls preserve master gain, check readiness, own one
local voice and restore input. They never activate sound, write files, retain a
voice token globally or restart cancelled audio.

```lisp
(load "/usr/examples/audio-longform.lisp")
(audio-longform-test 'complete)   ; expect (observed completed)
(audio-longform-test 'stop)       ; automatic stop after ~3s of playback
(audio-longform-test 'background) ; hide, return: expect (observed cancelled)
(audio-longform-test 'sleep)      ; consented supported Linux/Tauri suspend test
```

Lower system volume first; gain is0.1 with signed16 amplitude6000. Escape stops
during playback. Host+C during preparation/playback uses the normal debugger:
Abort unwinds owned resources; Continue resumes without replaying accepted sound.
Rendering yields at one-second sample boundaries; the completed clip plays as
one buffer. A25-second observed playback deadline stops an unfinished voice;
only backend `completed` certifies natural completion. Use a fresh compiled
session and see `tools/browser/audio-longform-acceptance.md` in the source checkout
for the physical test card. Human long-form listening results remain pending.

## Capabilities, bounds and errors

`(audio-capabilities)` returns a fresh alist with `state`, `format` (`s16-le`),
`channels` (fresh `(1)`), `minimum-rate`, `maximum-rate`,
`maximum-duration-ms`, `maximum-samples`, `maximum-pcm-bytes`,
`maximum-voices`, `maximum-writable-handles`, `maximum-read-only-handles`,
`maximum-media-bytes`, `charged-media-bytes`, `maximum-write-bytes`,
`maximum-in-flight`, `context-sample-rate` (`#f` before known) and
`active-voices`. An unwired host gives unavailable, zero limits, empty channels
and false format/context rate. Queries never activate sound.
`maximum-duration-ms` is the informational longest duration at `minimum-rate`;
at another rate, use `maximum-samples/rate`. It is not an independent duration
validation limit or a promise that current media occupancy permits playback.

There are **8 writable owners** including the private convenience owner, plus
**8 read-only query/directory handles** per Host. Application-owned media has
a **16 MiB** reservation budget: staging/committed PCM, decoded/native planes,
old buffers retained by voices, scratch and fixed clamp curve. Conservative
adapter accounting may reserve a native plane even when it shares data.
Replacement can refuse while old voices retain buffers. This is **not browser
RSS**; hidden engine/resampling/output buffers are opaque and unmeasured.

Writes are at most **3840 bytes**: a maximum clip uses **615 raw writes**.
The convenience API retains one canonical clip/generation cache. Repeating
the exact same immutable clip can reuse its acknowledged generation; a fresh
clip object is a cold upload. Reference ordinals record that first cold/cached
choice, complete clip and gain before effects: a changed cache during pending
replay never changes the earlier plan.

Its conservative cold reservation is **writes + 20 slots** (635 at maximum),
including acquisition, drawing barriers, diagnostics and cleanup. Cached starts
reserve 20. Unused slots return; receipts live only until completion/actual abort.
The reference evaluator reserves its complete operation in the existing
**256-call/1-MiB reply journal** before effects. Two uncached legacy
240000-sample plays in one datum can exceed it; use separate datums for those.
A cold maximum clip now exceeds the reference journal even alone and refuses
before device effects; use the compiled
evaluator for that size. Shorter over-five-second clips can fit, depending on rate
and remaining journal capacity. Pending replay returns original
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
checks for activation, finite completion, overlap and stop. A human listening
run of the direct native fixture on Linux Chromium152 also passed finite tone,
eight-voice overlap, Stop and tab hide/return without restarting old sound.
The user also successfully ran `audio-overlap.lisp` in Tauri and confirmed
automatic startup activation. The user also passed `audio-voice-control.lisp`
and `audio-voice-completion.lisp` in the native wdos window, followed by
minimize/restore cancellation, no restart on return, active-voice cleanup and
fresh overlap playback. Numerical latency and broader WebKit/Tauri acceptance
remain unmeasured/untested.
On Ubuntu with built-in laptop speakers, a user reported no noticeable Stop
delay, but system suspend paused the old tone and wake resumed it. This is a
historical failed cancellation/no-restart check, distinct from successful minimize
recovery. Linux Tauri now adds systemd-logind notifications with its own `sleep`
delay inhibitor. The console cancels sources before acknowledging the exact
sleep generation. The shell releases its own inhibitor on ACK or at most
750ms (also capped to half logind's delay maximum); unresponsive pages cannot
indefinitely block sleep. Wake never rebuilds/replays sources and requires a new
play call. A hidden console stays suspended independently of system-sleep state.

The listener is installed before native startup activation, without changing
browser/PWA activation, security settings or Lisp APIs. Bus/logind/inhibitor
failure and ACK timeouts appear in a **System-sleep audio** diagnostic; failure
is not coverage. Other native OSs report unsupported. Losing native notification
during known sleep leaves playback conservatively suspended until valid wake
or a fresh session.

ACK proves stop/disconnect issuance, not physical output silence by itself.
After the bridge fix, the user retested the five-second tone through real Ubuntu
system sleep/wake: the old tone stayed silent, fresh overlap playback worked,
and no system-sleep warning appeared. This is scoped human listening evidence;
the user also confirmed that `(audio-capabilities)` showed zero active voices
after wake before fresh playback. H5 acceptance is complete for the tested
Ubuntu/Tauri and Linux Chromium152 setup. Headless checks separately cover cancelled/stale tracked tokens
and independent visibility. Other platforms/engines and numerical latency are
not certified. The original failed result remains historical evidence.
Running-context status alone is not evidence
that sound reached speakers.
