# Bundled wdos sound palette

These 15 **data-only `.sfx` recipes** are the canonical system palette.
Browser/PWA, Tauri, CLI and the packaged editor runtime seed the same inventory
at **`/usr/sounds`**, read-only to Lisp programs. No home mount, Bfxr import or
game checkout is needed. Seeding does not play or activate sound.

| Cue | Character / use |
| --- | --- |
| `wall` | Short falling sine tap; ball-wall bounce |
| `paddle` | Triangle ping; paddle return |
| `brick` | Breaker pop; brick destruction |
| `score` | Rising Whistle; point scored |
| `pickup` | Rising sine; number collected |
| `crash` | Noisy Rasp impact; lost ball/life/failed wall |
| `build` | Bitnoise tick; construction begins |
| `capture` | Rising FM shimmer; area claimed |
| `lock` | Triangle thud; piece locks without line clear |
| `rotate` | Sine flick; successful rotation |
| `line-clear` | Whistle sparkle; one to three lines cleared |
| `level-up` | Rising FM; arena/level/four-line clear |
| `victory` | Rising harmonic Voice; game won |
| `game-over` | Falling filtered saw; final loss |
| `power-on` | Hand-tuned low-to-high square startup sweep |

All use 8000 Hz mono and quiet stored gain **0.02**. The latest `power-on.sfx`
is preserved exactly: initial pitch10 Hz, slide400 Hz/s, duration1 second,
release0.12 and sustain metadata0.5. Other clips are at most0.55 seconds.
This is original arcade synthesis, not upstream Bfxr files or a specific
computer's startup melody. Perceived loudness/listening balance remain manual.

## Use and edit

```lisp
(require 'sfx)
(when (audio-ready?) (sfx-play! "/usr/sounds/power-on.sfx"))

;; Pre-render frequent effects instead of reading/synthesizing in a game loop:
(define effect (sfx-load "/usr/sounds/pickup.sfx"))
(define clip (sfx->clip effect))
(when (audio-ready?) (audio-play! clip (sfx-ref effect 'gain)))
```

Browsers need the real toolbar **Enable sound** action; Tauri normally activates
its context at startup. No file loader or game enables audio. A user init may
explicitly play the ready-only startup cue; blocked events are never queued.

Run `(run-file "/usr/util/bfxr")`, or your home-only `(bfxr)` launcher. Use
**F3** to load `/usr/sounds/paddle.sfx`. Save edits with
**F2 to a new file** such as `/home/sounds/paddle-custom.sfx` after creating the
parent directory. System files cannot be overwritten. The power-on recipe uses
independent duration and an initial pitch below the current editor's20 Hz lower
limit: standard `sfx` plays it, but that editor correctly refuses an incompatible
load. Personal variants remain personal files, not alternate system defaults.

Game-specific pre-rendered banks/three-owned-voice policy remain in lisp-wdos's
`games/common/sound.lisp`, now using `/usr/sounds/` directly. Editing UI, game
loops, locks and automatic audition are not part of the system assets.

## Source, generation and tests

`src/cog/sounds.js` owns the shared source/virtual-path inventory. Page boot
fetches these files; CLI and editor hosts read their bundled copies. The site
includes `assets/sounds`, and the service worker precaches every recipe.

The **maintainer** builder is `tools/sounds/make-sounds.lisp`. It uses only the
standard `sfx`/synthesis APIs and writes a new directory, never existing assets:

```sh
node bin/wdos.mjs --writable-home tools/sounds/make-sounds.lisp
```

Default output is `tools/sounds/generated-sounds/` (ignored). Review/diff any
generated changes before deliberately replacing canonical files. An optional
directory argument selects another new writable destination inside the CLI's
scoped home. The generator preserves the later hand-tuned power-on metadata.

```sh
npm run paces -- --module sfx
node bin/wdos.mjs tests/sounds/cli.lisp
```

`tests/sounds/test.lisp` is run by the pacing harness in both actual evaluators:
all recipes match the generator, render non-silent deterministic clips, stay
read-only and reject overwrite attempts. The CLI check runs with a home mount
containing no sound assets. Packaging tests cover page/offline/site/editor
inventory; pure checks are not evidence of physical speakers or OS interruption
behavior. The manual's finite-audio chapter documents public runtime usage.
