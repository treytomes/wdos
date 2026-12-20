# Deterministic finite synthesis contract (v1 core, v2 extended kernels)

Explicitly `(require 'audio-synth)`. This is pure Lisp, not a device API.
It does not open sound, use time/random, yield for activation, or play.
“bfxr-style” means small game effects, not bfxr/sfxr algorithm or preset-file
compatibility. Import/export is deliberately out of scope; no compatibility
promise is made.

## Frozen extended oscillator definitions (version 2)

`(audio-synth-waveforms)` returns a fresh availability/version alist, in order:
`((square . 1) (saw . 1) (sine . 1) (triangle . 1) (white . 2)
(breaker . 2) (tan . 2) (whistle . 2) (voice . 2) (bitnoise . 2)
(rasp . 2) (fmsyn . 2))`. Consumers must query it, not infer support from labels.
Versions identify oscillator definitions, not a sound-device or image ABI.
The v1 core, existing parameter alists/defaults, presets, randomization and
mutation are unchanged; no new parameter fields or implicit random draws.
All eight extended kernels use the existing amplitude/envelope/filter pipeline.

Let `p` be the current wrapped phase, `a=2*pi*p`, `d` the validated duty,
and `n=2*u-1` the current seeded sample draw:

| Symbol / label | Frozen v2 oscillator (before separate noise blend) |
| --- | --- |
| white / White | `n`, independent of pitch and duty. |
| breaker / Breaker | Below duty: `1-2*(p/d)^2`; otherwise `-1+2*((p-d)/(1-d))^2`. A continuous asymmetric quadratic cycle with derivative corners at duty and wrap; duty 0.01–0.99 bounds division. |
| tan / Tan | `sin(a)/(8*signed-max(abs(cos(a)),1/8))`, clamped [-1,1]. Signed-max keeps the sign of cosine. Exactly p=1/4 or 3/4 returns zero; neighboring samples are bounded with a discontinuous sign reversal. Never evaluates an unbounded tangent or divides by a pole. |
| whistle / Whistle | `0.8*sin(a)+0.2*sin(4*a)`: fixed fundamental/fourth harmonic, not a physical whistle model. |
| voice / Voice | `0.5*sin(a)+0.3*sin(3*a)+0.2*sin(5*a)`: fixed harmonic-formant weights (1/3/5 times pitch), not vowel/phoneme or fixed-Hz vocal tract synthesis. |
| bitnoise / Bitnoise | On i=0,8,16,... latch +1 if n>=0, else -1; hold for eight samples. Fixed one-bit sample-and-hold noise, independent of pitch. |
| rasp / Rasp | `0.6*(2*p-1)+0.4*h*q`, where h latches n at i=0,4,8,... and q is +1 when the fractional part of 2*p is below 1/2, else -1. Four-sample held noise ring-modulates a twice-pitch square carrier. |
| fmsyn / FMSyn | `sin(a+2*sin(2*a))`: fixed 2:1 phase modulator, index 2 radians; no feedback or audio-clock scheduling. |

Hold periods are **samples**, thus their time/spectral character changes with
rate (eight samples = 1 ms at 8000 Hz). Every sample still advances Park–Miller
once, including held samples. Intrinsic and separate blend noise share that
sample's draw, intentionally correlated: `x=(1-noise)*osc+noise*n`.
White therefore equals v1 noise=1 for any blend; no second stream is created.
Bitnoise/Rasp latch before evaluating sample zero and at each hold boundary.
Duty affects Square and Breaker only; other controls retain their documented
meaning. Harmonics, tangent discontinuities and modulation can alias: pitch
clamping to Nyquist is not band-limiting higher partials. No oversampling,
anti-aliasing, sfxr/bfxr algorithm/file fidelity or perceptual equivalence claim.
All kernels are finite and bounded before filtering, O(count), with constant
work per sample (at most three sine evaluations for an oscillator, plus the
existing vibrato sine). No growing harmonic sums, feedback, resources or host
callbacks. On2026-12-18 the user confirmed all eight low-gain auditions and native
Bfxr selection/preview/Play/Stop passed; [the H7 sign-off card](../tools/browser/h7-acceptance.md)
records that scoped result. This does not certify other targets, measured latency
or another Bfxr implementation's algorithm/file compatibility.

## API and bounds

* `(audio-synth-parameters overrides)` returns a fresh complete alist.
  Overrides must be a proper alist of unique known symbol keys and dotted
  key/value pairs. Empty overrides select defaults. No input is mutated.
* `(audio-synth-waveforms)` returns fresh supported symbol/version pairs as
  specified above. All twelve listed symbols are implemented; none is a stub.
* `(audio-synth-samples parameters rate duration seed)` returns a fresh finite
  floating sample vector. Parameters are validated/canonicalized first.
* `(audio-synthesize parameters rate duration seed)` explicitly quantizes that
  vector and returns an immutable `audio-clip`.
* `(audio-synth-preset name seed)` returns parameters for `pickup`, `jump`,
  `laser`, `hit`, or `explosion`, reproducibly varied by the explicit seed.
* `(audio-synth-randomize seed)` returns bounded random parameters.
* `(audio-synth-mutate parameters seed amount)` returns fresh parameters,
  changing numeric fields by at most `amount * field-range`, clamped to bounds.
  `amount` is finite 0–1; waveform is unchanged. Zero preserves values.
* `(audio-float->signed16 sample)` rejects nonfinite/non-real input, clamps
  to [-1,1], multiplies by 32768, rounds nearest with ties away from zero,
  and saturates to [-32768,32767]. This intentionally preserves the existing
  strict integer-only `audio-clip` constructor.
* `(audio-floats->clip samples rate)` validates the whole finite vector before
  allocating converted samples; the same clip bounds apply.
* `(audio-normalize-samples samples peak)` returns a fresh vector scaled by
  its maximum absolute sample to finite `peak` in 0–1. Silence stays silence.
  This is separate and never implicit; vectors have 1–1179647 finite samples.

Rate is an exact integer 8000–48000 Hz. Duration is finite real seconds,
duration > 0. Count is floor(rate*duration), at least 1 and at most 1179647.
There is no independent duration ceiling. The sample cap derives from the
existing Host media budget: floor((16777216 - 65537*4)/14), covering PCM,
decoded/native storage, scratch and mixer curve. Pure Lisp vectors still consume
VM memory separately; playback capacity depends on current media occupancy.
Huge durations are refused before allocation or overflowing multiplication.
Actual clip duration is count/rate. Seed is an exact
integer 0–2147483646, including zero.

| Key | Default | Range / units |
| --- | --- | --- |
| waveform | square | square, saw, sine, triangle (v1); white, breaker, tan, whistle, voice, bitnoise, rasp, fmsyn (v2) |
| amplitude | 0.5 | 0–1 |
| attack | 0.01 | 0–5 seconds |
| release | 0.1 | 0–5 seconds |
| frequency | 440 | 0–20000 Hz |
| slide | 0 | -20000–20000 Hz/second |
| vibrato-depth | 0 | 0–2000 Hz |
| vibrato-rate | 0 | 0–100 Hz |
| duty | 0.5 | 0.01–0.99 cycle fraction, Square/Breaker only |
| noise | 0 | 0–1 blend fraction |
| low-pass | 1 | 0–1 one-pole coefficient; 1 bypass, 0 silence |
| high-pass | 0 | 0–1 subtraction coefficient; 0 bypass |

Attack/release may overlap: envelope is the minimum of 1, t/attack (if
nonzero), and (count-1-i)/(rate*release) (if nonzero). Nonzero release makes
the final sample zero. Zero attack/release disable their ramps.

Preset overrides (all other fields use defaults), before seeded frequency
factor 0.9+0.2*u:

| Preset | Overrides |
| --- | --- |
| pickup | frequency1000, slide1600, attack0, release0.08 |
| jump | triangle, frequency300, slide900, release0.12 |
| laser | saw, frequency1400, slide−3000, release0.15, low-pass0.6 |
| hit | frequency180, slide−600, noise0.7, attack0, release0.1 |
| explosion | frequency80, noise1, low-pass0.08, release0.4 |

Presets do not supply duration or rate; callers choose them explicitly.

## Arithmetic and order

The PRNG is Park–Miller: state starts 1+(seed modulo 2147483646), then
state = (state*48271) modulo 2147483647, using exact integers.
One draw maps to u=(state-1)/2147483646 in [0,1); noise is 2*u-1.
Seeds zero and 2147483646 intentionally alias; the zero PRNG state is avoided.
Each sample consumes one draw, even when noise is zero. Presets consume one
draw for frequency variation (factor 0.9+0.2*u); randomize/mutate consume
one draw per numeric field in table order.

Phase starts zero. At sample i, t=i/rate; frequency is clamped to
[0,rate/2] after linear slide and sine vibrato. Wave is evaluated at the
current phase before adding frequency/rate and wrapping by floor.
Square is +1 below duty, -1 otherwise; saw is 2*phase-1; sine is
sin(2*pi*phase); triangle is 1-4*abs(phase-0.5).
pi is the literal 3.141592653589793.
Blend wave/noise, apply low-pass `L += low-pass*(x-L)`, then
high-pass `H += high-pass*(L-H); y=L-H`, then amplitude/envelope.
Both filter states start zero. Final amplitude/envelope output is explicitly
clamped to [-1,1] (high-pass subtraction can overshoot), never normalized.
No oversampling or anti-aliasing compatibility is claimed.

Identical inputs/seeds are deterministic in each evaluator. Exact PRNG
states and non-transcendental quantization examples must match exactly.
Cross-evaluator floating samples allow absolute error 1e-9; converted
signed16 samples allow 1 integer unit near rounding boundaries. These are
offline numerical tolerances, unrelated to backend interpolation/listening.
All validation precedes sample allocation. Work is O(count), with bounded
vectors; the maximum is a sanity test, not a real-time latency promise.

## Quiet examples and pending human audition

`node bin/wdos.mjs docs/examples/audio-extended.lisp` checks repeated clips and
prints twelve `(symbol version 800 1/10)` summaries, with no sound backend.
At the console: `(run-file "/usr/examples/audio-extended.lisp")`.
Load `/usr/examples/audio-extended-play.lisp` quietly, then explicitly call
`(audition-extended-wave 'white 42)` (or another supported symbol).
The guarded `run-file` defaults to Breaker; each call produces one 0.2-second
mono clip, gain 0.02, tracked token local, at most 24 frame waits and cleanup.
Neither file enables sound or retains a token in `_`; frame waits are not proof
of audio completion. Check readiness, lower system volume and choose one wave
at a time. Compare all eight v2 labels at fixed rate/pitch/seed, then noise mix
and duty (Breaker only). Listen for distinct character, harsh corners/aliasing,
Stop and cleanup; do not assume equal perceived loudness. No human comparison
has yet been recorded. H5's tested Ubuntu/Tauri and Linux Chromium152 lifecycle
scope remains unchanged; these numerical examples do not certify speakers,
native UI alignment, other OSs or measured latency.
