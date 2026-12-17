# Shared console-game support

A small set of reusable helpers, not a game engine. Import only what you need,
or `(require "../common/init.lisp")` from a sibling game's file.
All names use the `game-` prefix; wdos libraries share global names.
Importing does not draw, acquire input, run a loop or start a game.

| Module | Procedures |
| --- | --- |
| `math.lisp` | `game-clamp`, `game-round-cell`, `game-random-next` |
| `grid.lisp` | `game-cell-index`, `game-cell-position`, `game-centered-view` |
| `physics.lisp` | `game-wall-step`, `game-motion`, `game-paddle-step` |
| `controls.lisp` | `game-control`, `game-controls`, action/key/label lookup and hints |
| `console.lisp` | Box plans/drawing, six double-line glyph constants, `game-with-console-state` |
| `ui.lisp` | Pure rectangles, hit testing, slider fractions/thumbs and bounded scrolling |

## Math and grid

`game-cell-index width column row` encodes row-major cells. It deliberately
permits out-of-board coordinates for collision candidates; callers supply an
exact positive width and exact coordinates. `game-cell-position width cell`
decodes a nonnegative index to `(column row)`.

`game-centered-view size min-width min-height max-width max-height` returns
`#(width height offset-x offset-y)` in **cells**, validates minimum dimensions,
and caps/centers the board. It has no DOM, pointer or DPR assumptions.

`game-random-next` is the shared deterministic LCG, returning a new exact seed.
There is no global random state; each game keeps its own seed.

## Physics

```scheme
(define motion (game-motion 0.05 0.52 0.95 0.002 0.35 0.55))
(game-paddle-step 8 0.4 1 3 23 motion)
```

Motion settings are acceleration, maximum speed, retained friction, stopping
threshold, wall spring and restitution. A step returns `#(position velocity)`.
`game-wall-step position velocity low high spring restitution` handles wall
compression/reflection alone.

Pong and Breakout delegate to these helpers while retaining their own tuning
values, bounds, return angles and scoring. Nibbles and JezzBall keep their distinct
collision rules.

## Bindings and help from the same data

```scheme
(define controls
  (game-controls
    (list (game-control 'rotate '(r tab))
          (game-control 'restart '(n)))))
(game-control-action controls 'r)             ; rotate
(game-control-hint controls 'rotate "rotate") ; "R:rotate"
```

Actions and stable key symbols are validated as owned data; duplicate keys or
actions are rejected. The first key is the displayed key, so changing a binding
changes both dispatch and help. Key lists returned by accessors are copied.
Tables are ordinary tagged vectors/lists, not immutable records or callbacks;
treat them as data and rebuild them when changing bindings.

This slice handles key identity only, not modifier chords or native key
availability. Games still choose actions by mode and own event subscriptions,
repeat policy, recovery and mouse controls. JezzBall uses the table for dispatch,
quit matching and footer hints.

## Double-line boxes

`game-box-cells column row width height` returns `(column row glyph)` triples
for a CP437 double-line perimeter, including corners. Dimensions are at least
2×2; coordinates are signed 32-bit exact integers; perimeter plans are bounded
to at most 4092 cells. No drawing is performed.

`game-draw-box! column row width height foreground background` validates the
whole plan and colors, then submits raw console cells without moving the caret
or changing style. Native drawing requires the browser/desktop console.
Nibbles and JezzBall use it for their field borders.

`game-with-console-state thunk` is the apps' shared presentation/exit scope.
It runs the thunk inside `with-console-state`, then calls `(clear)` **after**
restoring console style, on normal return or Lisp unwinding. Failed initial
snapshot acquisition does not clear a console the app never entered. Pending
reference replay is suspension, not exit; wdos's `dynamic-wind` skips cleanup
until the scope really leaves. Native engine traps can skip Lisp after-thunks.
Clearing deliberately resets the caret to the top-left rather than restoring
its old position, so an app's final summary prints on a clean screen.

`sound.lisp` is optional interactive-game support: `game-with-audio-console`
wraps that console scope with a local pre-rendered sound bank and bounded owned
voices. `game-sound-event` is a pure prioritized rules-transition plan;
`game-with-sounds game thunk` provides only that owned audio scope, without a
console or input scope. Tetris uses it around its `console-ui` application so
screen acquisition/refusal and restoration remain owned by the UI runtime.
`game-sound-transition!` delivers it only inside a live sound scope.
`game-sound-frame!` cancels/suppresses audio on input recovery/resize.
`game-sound-enabled` is a getter-only parameter: use `parameterize` for scoped
defaults, not a one-argument call. Tetris's settings keep mute local to its app
and parameterize individual sound deliveries; no setting is written to disk.
It requires wdos's standard `sfx` library directly, not Bfxr's authoring code.
Imports do not open audio, play, or read asset files; startup preloads only
the selected game's cues from `/usr/sounds/`, independent of the mounted home
and current working directory. See
[the palette and playback policy](https://github.com/treytomes/wdos/blob/main/assets/sounds/README.md).

## Tests and packaging

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp common
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp pong breakout
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp
npm run paces -- --module games
```

Run these commands from the wdos checkout. The central Lisp runner accepts suite
names and raises an error if the report fails. Tests and runtime are independent:
sources live read-only under `/usr/games`, tests under `tests/games/`.
No home game/common files are required. Neither games nor helpers load at boot.

Shared pure helpers/box plans are unit-tested; rendering, keyboard and mouse
behavior remain manual gameplay checks. Timing, event queues, generic flood
fills and a shared session loop are deliberately deferred.
