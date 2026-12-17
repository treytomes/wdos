# Text Pong for wdos

A human-vs-CPU game with cyan/pink CP437 block paddles, a gold ASCII `O` ball,
a dotted center line, and a navy court. **First to 7 wins.**

## Run

Use the **compiled** wdos console; no game files are needed in your home:

```scheme
(run-file "/usr/games/pong") ; start menu, normal difficulty preselected
```

wdos selects the thin `/usr/games/pong/init.lisp` entry automatically; it imports
the implementation from `pong.lisp`, independently of the current directory.
The `(main-module?)` entry guard starts the game only through `run-file`.
`load` and `require` define its procedures without starting the game or printing
a startup banner. To select a difficulty explicitly:

```scheme
(load "/usr/games/pong")
(pong-run! 'easy)       ; or 'normal, 'hard
```

The read-only shared motion helpers live in `/usr/games/common/`.
`require` is file-only: use `"/usr/games/pong/init.lisp"` when importing definitions.
An optional home-only `(pong . options)` launcher can forward to `pong-run!`.

## Controls

Pong now uses one `console-ui` loop and the same reusable framed menu helpers
as Tetris. Start, pause, point/serve, match results, settings and difficulty
selection all use keyboard focus or primary mouse clicks.
Tab/Shift+Tab or Up/Down navigate; Enter/Space activate the focused action.
F1 opens Settings (pausing an active rally); Escape backs out of Settings/
Difficulty and otherwise retains Quit. N starts a new match.

Difficulty choices apply to the **next new match**, not the current rally.
The home `(pong 'easy)`/`'normal`/`'hard` options preselect the start-menu choice.
Settings' sound checkbox is local to this run: no audio activation, deferred
playback, persistent setting, or change to another game's default.

An EDIT-inspired **Game / Options / Help** bar is always available with F10 or
Alt+G/O/H. Left/Right switch menus; Up/Down/Home/End navigate enabled actions;
Enter/Space or primary clicks select. Mouse hover repaints only changed rows.
Escape/F10 closes a pull-down without quitting. **F2** shows Controls help;
Escape/Enter or Close dismisses it. Simulation temporarily freezes and owned
sounds stop while the bar/help owns input; closing resets catch-up and never
resumes old voices. Everything stays inside the one application loop.
The bar occupies row0, scores row1 and the upper court line row2; physical
collision boundaries and all rules remain unchanged.

- Hold **Up/Down** to accelerate the left **HUMAN** paddle.
- Release the arrows to coast and slow down through friction. Opposing arrows
  cancel acceleration, not existing momentum.
- **Space** pauses/resumes a rally. Window focus loss also pauses automatically.
- After a point, select **Serve** with Enter/Space or a mouse click.
- After a match, the winner and scores are shown; select **Rematch** to play
  with the selected next-match difficulty.
- **Escape/Q** quits from any game state, clearing the court and printing scores.

Held keys and automatic repeats don't dismiss serve/winner screens or toggle
pause. Menu transitions discard the old already-read input tail; held paddle
arrows must be released before they accelerate after returning to play.

## Physics and difficulty

Both paddles have acceleration, momentum, speed limits and friction. Wall
contacts reflect attempted compression and apply proportional spring recoil;
paddle rebounds lose energy, while the ball stays elastic and speed-limited.
Positions are continuous and only rounded for display.

Paddle-center hits return the ball mostly sideways. Edge hits angle it up/down,
and a moving paddle adds some spin. Each return speeds up the rally, up to a
cap. A point resets ball speed, stops paddle momentum, and centers the ball.

The CPU chases the current ball position, not a predicted intercept:

| Difficulty | Acceleration | Max speed | Rest every | Aiming dead zone |
| --- | ---: | ---: | ---: | ---: |
| Easy | 0.024 | 0.28 | 3 steps | 1.5 cells |
| Normal | 0.038 | 0.38 | 5 steps | 1 cell |
| Hard | 0.052 | 0.50 | 9 steps | 0.5 cells |

Speeds are cells per 16 ms physics step. All gameplay/physics constants, CPU
profiles, and colors are at the top of `pong.lisp`.

Physics uses elapsed time and fixed 16 ms steps, with at most four catch-up steps
per frame so a stalled window cannot teleport objects across the court.
`wait-frame` delivers drawing; stationary frames aren't redrawn, and movement
updates repaint just the ball/paddle cells.

The court follows console size (minimum **32 columns × 12 rows**). A resize
centers a fresh ball and paddles while preserving scores and pause/match state.
Shrinking below the minimum raises an error. Input uses the general `input-*`
API through its one UI owner, with recovery handling and no competing readers.
The original continuous physics/rules/constants remain unchanged. Menus never
accumulate simulation time, and resize/resume reset catch-up.

Normal exit and errors restore console colors, inverse setting, cursor settings
and input ownership, then call `(clear)`. The final score summary prints at the
top of the clean screen. Ctrl+C uses the compiled debugger as usual; aborting
unwinds the scopes and clears the console.

## Tests

Sound cues: wall/paddle taps, human point chirp, lost-point impact, and distinct
human win/CPU win endings. See [shared sounds](https://github.com/treytomes/wdos/blob/main/assets/sounds/README.md).

From the wdos checkout, run the authoritative Lisp suite:

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp pong
npm run paces -- --module games
```

`test.lisp` loads Pong and uses the standard `(require 'test)` framework:
named `define-test` cases, individual assertions, expected-error checks, and
a passed/total summary. It covers physics and match rules, including a
1500-step bounds test. `run-tests/report` leaves the REPL running.
Loading or requiring the suite only registers its tests.
The tests use packaged sources rather than sibling home imports.
See `../common/README.md` for shared helper APIs.

### Manual gameplay checks

Lisp unit tests cover the rules; presentation and input are checked by playing
in the browser/desktop compiled console:

- Try all difficulties, paddle acceleration/coasting, angled returns and wall bounces.
- Check scoring, the between-point serve pause, Space pause, winner and rematch.
- Resize and change focus, then quit and check that normal console input/style return.
