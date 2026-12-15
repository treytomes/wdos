# Deterministic finite synthesis contract (version 1)

Explicitly `(require 'audio-synth)`. This is pure Lisp, not a device API.
It does not open sound, use time/random, yield for activation, or play.
“bfxr-style” means small game effects, not bfxr/sfxr algorithm or preset-file
compatibility. Import/export is deliberately out of scope; no compatibility
promise is made.

## API and bounds

* `(audio-synth-parameters overrides)` returns a fresh complete alist.
  Overrides must be a proper alist of unique known symbol keys and dotted
  key/value pairs. Empty overrides select defaults. No input is mutated.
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
  This is separate and never implicit; vectors have 1–240000 finite samples.

Rate is an exact integer 8000–48000 Hz. Duration is finite real seconds,
0 < duration <= 5. Count is floor(rate*duration), at least 1, at most 240000
and at most 5*rate. Actual clip duration is count/rate. Seed is an exact
integer 0–2147483646, including zero.

| Key | Default | Range / units |
| --- | --- | --- |
| waveform | square | square, saw, sine, triangle |
| amplitude | 0.5 | 0–1 |
| attack | 0.01 | 0–5 seconds |
| release | 0.1 | 0–5 seconds |
| frequency | 440 | 0–20000 Hz |
| slide | 0 | -20000–20000 Hz/second |
| vibrato-depth | 0 | 0–2000 Hz |
| vibrato-rate | 0 | 0–100 Hz |
| duty | 0.5 | 0.01–0.99 cycle fraction |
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
