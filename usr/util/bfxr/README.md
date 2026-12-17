# Bfxr-style console workbench

The **Bfxr tab only**, adapted to wdos's console: seven base sounds, waveform
buttons, scrolling sliders, parameter locks, a PCM waveform preview, Play/Stop,
sound volume, play-on-change and data-only effect Save/Load. The beige panels echo the
reference UI. This is an original workbench using wdos synthesis—not bfxr
algorithm, preset-file or WAV-export compatibility.

## Run

This optional utility is packaged by wdos at **`/usr/util/bfxr`** with private
support files. It does not depend on a lisp-wdos or games/common home mount.
In the compiled wdos console:

```scheme
(run-file "/usr/util/bfxr")
```

The minimum console is **80 × 28** cells. Larger windows center an 80-column
panel up to 38 rows tall. `load`/`require` install definitions quietly.
The UI is wdos's optional `(require 'console-ui)` library, with source under
`/lib/console-ui`; no sibling `ui/` folder is needed. Bundled defaults are in
read-only `/usr/sounds`. Bfxr is the first consumer of the
[console application runtime](https://github.com/treytomes/wdos/blob/main/docs/console-ui.md).
It uses one bounded event
loop, focus/capture routing and the new wdos `with-console-screen` boundary.
A current wdos build is required. Other games keep their existing loops.
The reference evaluator supports the model/authoring tests, but the full
interactive workbench exceeds its bounded datum-replay budget; use the compiled
console for the UI.

`load`/`require` of `/usr/util/bfxr/init.lisp` install definitions quietly.
`run-file` selects the directory's `init.lisp` and invokes **`bfxr-run!`**.
The utility does not define a global `bfxr` procedure, auto-start at boot, or add
a `/bin` command. A home can opt into its own lazy launcher:

```lisp
;; In /home/init.lisp:
(define (bfxr) (run-file "/usr/util/bfxr"))
```

The lisp-wdos home uses this form. Loading the utility never replaces it.
Other homes stay unchanged. Private helpers use `bfxr-support-*` names rather
than overwriting another application's `game-*` procedures.

## Mouse controls

- Click **Pickup/Coin, Laser/Shoot, Explosion, Powerup, Hit/Hurt, Jump,
  Blip/Select** to generate a fresh seeded family variant. Pitch, slide,
  envelope, amplitude and appropriate waveform/noise/filter settings vary;
  these are not just small pitch shifts of a fixed sound.
- Click a waveform button. **All twelve labels are implemented**: Triangle,
  Sin, Square, Saw (unchanged v1), and Breaker, Tan, Whistle, White, Voice,
  Bitnoise, Rasp, FMSyn (original v2 definitions). Enablement queries
  `audio-synth-waveforms`; an unavailable label stays disabled, never faked.
- Click/drag a slider. Dragging stays attached to the original parameter even
  when the pointer crosses another row; release/cancel ends the gesture.
- Click a parameter's **dot/star** at the left to lock/unlock it. Right-clicking
  a parameter slider also toggles its lock. The separate checkbox locks waveform.
- Wheel over the parameter viewport or its scrollbar to scroll; the scrollbar
  is draggable. The viewport shows seven/eight of the twelve sliders even in
  tall windows, so scrolling remains useful rather than being a no-op.
  Scroll redraws only the changed parameter rows, range label and old/new thumb;
  fixed headings, help, wave buttons, preview and sound-volume control stay put.
  Wheel direction changes rows, without pretending native pixels/lines/pages
  have interchangeable magnitudes.
- Click **Randomize, Mutate, Revert, Play, Stop**, or **On change**.
- Click **Save F2** or **Load F3** to enter a filename; Enter on an empty line cancels.
- The separate **sound volume** slider adjusts gain, including an active voice.

Locks preserve parameters through presets/randomization/mutation, not deliberate
slider edits or Revert. Seeds may still advance. Revert restores the last
generated preset. New resets sound/locks but keeps gain and the autoplay choice.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Space / Enter | Play latest settings |
| S | Stop |
| F2 / F3 | Save / Load a `.sfx` recipe |
| R | Randomize |
| M | Mutate |
| L | Lock/unlock all parameters |
| A | Toggle play-on-change |
| U | Revert |
| N | New sound |
| Up / Down | Scroll parameters |
| Escape / Q | Quit |

Tab/Shift+Tab focus visible controls (target shown in the footer).
Enter/Space activate focused buttons/checkboxes; Left/Right adjust a focused
slider. With no focused button, Space/Enter retain Play. Escape cancels a
filename dialog rather than quitting the workbench.

There are no native file dialogs, clipboard actions, multi-sound library,
WAV export controls or other synth tabs.

## Save, load and use effects from Lisp

**F2 / Save** asks for a new filename, for example `/home/sounds/jump.sfx`.
Create the parent directory beforehand. Paths are ordinary wdos paths, relative
to the current directory unless absolute; no extension is added automatically.
Existing files are refused, not overwritten. Writes are not atomic or protected
against concurrent external changes; an I/O failure can leave a partial new file.
Choose a new filename for each revision.
`/usr/sounds` contains system defaults, not writable user storage. Load a
bundled file such as `/usr/sounds/paddle.sfx`, then save your edited version to
`/home/sounds/paddle-custom.sfx` (create that parent directory beforehand).
The hand-tuned bundled power-on recipe uses a 10 Hz initial pitch and independent
duration; it plays through `sfx` but is outside this editor's current slider/
envelope bounds, so Load correctly refuses it rather than silently changing it.

**F3 / Load** validates the entire recipe before replacing settings, including
the gain and seed. A successful load clears locks/dragging, resets scroll and
Revert's baseline, and **turns On change off**. Both actions stop the local voice
and discard pending playback. Cancelling or rejecting a load preserves settings.
The filename editor is a modal **inside the same event loop**, not `read-line`
or a nested input owner. Left/Right/Home/End/Backspace/Delete edit up to 512
scalar characters. Save and Load use double-line framed windows with a contrasting
title bar and a separator above the filename field and buttons.
Tab moves between filename, accept and cancel. Enter accepts,
Escape cancels, and buttons accept clicks. Resize reflows it; recovery cancels it.
This first slice is key-driven CP437 presentation, not native paste/IME/G4 text.
Generation/audition pause while it is open. The UI redraws when the dialog closes;
loading never auditions a sound.

The `.sfx` file is one **unquoted `wdos-sfx` list**, not a Lisp program or session
image. It contains dotted alist fields `format`, `synth-version`,
`waveform-version`, `parameters`, `rate`, `duration`, `seed`, `gain`, and `sustain`.
Format and synthesis-pipeline versions are 1; waveform versions come from
`audio-synth-waveforms`. Complete parameters freeze defaults; duration/rate/seed
reproduce the rendered PCM, gain stays separate from the clip, and sustain
preserves editor settings even when the minimum duration is clamped.
No native handles, voices, autoplay, locks or executable expressions are stored.
This is our wdos recipe format, **not upstream Bfxr preset-file compatibility**.

Other programs only need wdos's standard `/lib/sfx.lisp`, not the editor or Common:

```scheme
(require 'sfx)
(define jump-effect (sfx-load "/home/sounds/jump.sfx")) ; your saved effect
(define jump-clip (sfx->clip jump-effect))
;; Playback is explicit, after genuine sound activation:
(when (audio-ready?)
  (audio-play! jump-clip (sfx-ref jump-effect 'gain)))
```

`sfx-load` returns a validated ordinary list. Access its alist directly
with `(cdr (assq 'seed (cdr jump-effect)))`, or use `sfx-ref`.
`sfx->clip` is pure synthesis; callers can render once and reuse the clip.
For explicit one-shot playback, `(sfx-play! "/usr/sounds/pickup.sfx")` uses its
stored gain; `sfx-play-voice!` returns a locally owned tracked voice.
These procedures never activate sound or queue refusals. Use a current wdos build
with `(require 'sfx)`. The old Bfxr reader names remain compatibility aliases.
`bfxr-save-sfx path effect`, `bfxr-sfx-validate`, `bfxr-sfx->string` and
`bfxr-string->sfx` support programmatic generation and transport. These authoring
helpers remain here; read/render validation delegates to wdos. None plays audio.
From a cleanly exited editor, save its last settings with:

```scheme
(bfxr-save-sfx "/home/sounds/jump.sfx" (bfxr-state->sfx bfxr-last-state))
```

Files are bounded to 4096 ASCII recipe characters, nesting to 16, and contain
exactly one datum. Unknown/duplicate/missing fields, incomplete parameters,
unsupported versions, reader extensions, trailing data and invalid numeric values
are refused. Consumer rendering supports synth rates 8000–48000 and durations
up to five seconds; UI loading additionally requires its 8000 Hz rate,
slider ranges and matching bounded envelope duration, rather than silently
clamping an externally edited recipe.

## Synthesis and playback

Actual sliders cover attack, sustain, decay, amplitude, frequency/slide,
vibrato depth/rate, square duty, noise blend, low-pass and high-pass. Decay maps
to `audio-synth`'s release; total duration is attack+sustain+decay, bounded to
0.03–2 seconds. Advanced bfxr parameters such as punch, compression, harmonics,
pitch jumps and delta slide are not presented as fake working controls.

The eight new definitions are deliberately bounded, not bfxr algorithms:
White uses seeded sample noise; Breaker is a duty-shaped quadratic cycle;
Tan is pole-floored/clamped with exact quarter-cycle poles zero; Whistle mixes
fundamental/fourth harmonic; Voice mixes fixed harmonic formants 1/3/5;
Bitnoise holds one-bit noise eight samples; Rasp ring-modulates four-sample held
noise with a twice-pitch square plus saw; FMSyn uses 2:1 phase modulation,
index 2 radians. No new sliders or opaque state. Duty affects Square/Breaker;
intrinsic noise shares the existing one-draw/sample stream with Noise mix.
Harmonics/discontinuities/modulation can alias, especially at the 8 kHz editor
rate; Voice is not a vowel model. The wdos manual chapter14 and
`docs/audio-synthesis.md` freeze the exact arithmetic and numerical limits.
Preset families, seeds, locks, old random wave choices and mutation remain
unchanged; choose a new label explicitly rather than changing old presets.

Clips are signed16 mono at **8000 Hz**. The editor starts quietly at **gain 0.02**,
with a gain limit of 0.1; zero requests mute/stop. The initial waveform is
generated without playing, even when On change is checked.

Changes are synthesized at a throttled rate, and automatic audition is limited
to four starts per second. Explicit Play synthesizes current settings first.
One editor-owned tracked voice is used; old playback is stopped before new
playback, and cleanup does not stop other owners' voices. Refusals are shown,
not silently accepted. Stop cannot erase already-buffered physical output.

Tauri normally enables sound at startup. In browsers, use the real toolbar
**Enable sound** action. This workbench never enables audio, queues refused
requests for later activation, or resumes old audio on focus return.
Focus loss/recovery/cancel/resize clears dragging and pending auditions and
stops the editor voice. Parameters survive resizing.
Exit releases the editor voice and restores screen/style/input, then calls
`(clear)` for an entered application. A refused screen acquisition does not clear
the caller's transcript/header. The short summary prints on the clean screen.

Last cleanly exited settings remain as ordinary data in `bfxr-last-state`:

```scheme
(define effect (bfxr-render-clip bfxr-last-state))
;; After checking readiness:
(audio-play! effect 0.02)
```

There is no automatic disk persistence. Clips/settings are image-compatible
data; tracked voice tokens are kept local and never returned or stored globally.
Quit and run the directory again after updating. The UI refreshes an older
cached core interface automatically, preserving the last cleanly saved settings.
An explicit reload of `/usr/util/bfxr/bfxr-core.lisp` also preserves those settings.
This revision requires wdos's extended `audio-synth-waveforms` API. After
upgrading wdos's library itself, start a fresh VM/reboot: `require` intentionally
caches library definitions and UI core refresh does not replace a cached synth.

## Tests

```sh
npm run paces -- --module bfxr
# Fresh consumer with no editor/Common imports:
node bin/wdos.mjs tests/bfxr/sfx-test.lisp
```

From the wdos checkout, run `npm run paces -- --module console-ui` for the
shared library's tests. Bfxr's model, authoring and adapter tests live in
`tests/bfxr/` and run against only the packaged files, without a consumer checkout.

```sh
node bin/wdos.mjs --timeout 120000 tests/bfxr/test.lisp
npm run paces -- --module examples --check "packaged Bfxr"
```

Pure tests cover presets, supported/disabled waves, ranges, locks, deterministic
generation, widget geometry, scrolling/capture/cancel, and clip/preview data.
Recipe tests cover all twelve waveform roundtrips and PCM equality, malformed
input/version/bounds rejection, real file reads/writes, overwrite refusal and
transactional editor conversion.
They do not acquire a sound device or prove hardware/audio behavior. The compiled
host launch/quit check exercises the actual directory entry, UI ownership and
input restoration. Separate checks prove boot/quiet load do not define a system
`bfxr`, private helpers do not replace game procedures, `/usr/util` remains
read-only, and a home launcher retains identity across repeated launches.

### Manual checks

- Check layout, scrolling and precise pointer-to-cell alignment after resizing/zoom.
- Drag across rows/outside the page; release/cancel must not leave a stuck thumb.
- Lock parameters, generate/mutate, then Revert; verify preserved settings.
- Check quiet startup, explicit Play/Stop, gain changes and On change behavior.
- Disable/block sound: editing must work, refusals must not queue later playback.
- Focus away, resize and quit: no stale gesture/audition or exposed voice token.
- Save to a new `.sfx`, change sliders/wave/gain, then Load: settings/preview
  must return with On change off and no playback. Check empty-line cancellation,
  missing/malformed files, existing-file refusal, and resize during the prompt.
  Quit and render the saved effect from a separate Lisp program; explicitly Play
  only after checking readiness. These physical UI checks remain manual.
- Human comparison of **each new label remains pending**. Lower system volume,
  turn On change off, retain gain0.02, select one wave and explicitly Play;
  compare fixed pitch/seed, then Noise mix and Breaker duty. Test Stop/quit
  without assuming equal loudness or bfxr fidelity. Do not enable sound by code.
  The wdos `audio-extended.lisp` is a device-free CLI check; quietly load
  `/usr/examples/audio-extended-play.lisp`, then explicitly call
  `(audition-extended-wave 'whistle 42)` for one bounded readiness-guarded tone.
  Headless checks are not native rendering/listening or H5 OS certification.
