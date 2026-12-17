# Text Breakout for wdos

Clear five rows of colored bricks with a gold ASCII `O` ball and a cyan,
CP437-block paddle. Each brick row has an empty row below it, and neighboring
bricks have a one-cell gap. **Clearing the board wins the game.**

## Run

Use the compiled wdos console; no game files are needed in your home:

```scheme
(run-file "/usr/games/breakout")
```

wdos selects `/usr/games/breakout/init.lisp` automatically, from any directory.
Motion helpers are packaged read-only in `/usr/games/common/`.
`load` only defines the game; the `main-module?` guard starts it on explicit
execution. To import it with `require`, name `"/usr/games/breakout/init.lisp"` rather
than the directory. You can also load the directory and call `(breakout-run!)`.

## Controls and rules

- **Left/Right** accelerates the horizontal paddle; releasing coasts with friction.
- **Space** pauses/resumes; losing window focus also pauses.
- **Any new key** launches the initial ball or the next ball after a miss.
- **Escape/Q** quits at any time.
- You have **three lives**. A miss costs one life; bricks and score survive.
- Clear the board to win, or lose all lives for game over. A new key starts and
  launches a fresh game from either ending screen.

Held keys/repeats don't dismiss launch/end screens or toggle pause.
Higher brick rows score more points. Brick hits and paddle returns gradually
speed up the ball, with a cap; a lost life resets ball speed.

## Physics

Like Pong, this uses continuous positions, paddle acceleration/momentum,
friction, proportional spring recoil at walls, and angled returns with paddle
spin. Center hits send the ball mostly upward; edge hits send it diagonally.
Swept brick/paddle collisions catch impacts between rendered cells.

Physics advances in fixed 16 ms steps with at most four catch-up steps per page
frame. Only moving objects and removed bricks are repainted during play.
All tuning constants and colors are at the top of `init.lisp`. The spring and
paddle-step implementations are shared with Pong through `/usr/games/common/physics.lisp`.

The game does not import or change Pong; it depends only on shared helpers.

The minimum console size is **40 columns × 22 rows**. Resizing reflows the same
logical bricks, preserving cleared bricks, score and lives. An active rally
returns to the launch screen; pause/end screens remain paused/finished.
Exit or errors restore console colors, cursor settings and input ownership,
then call `(clear)`. A normal exit prints the score summary at the top of the
clean screen.

## Tests

Sound cues: wall/paddle taps, brick pop, lost-ball impact, victory and game over.
See [shared sounds](https://github.com/treytomes/wdos/blob/main/assets/sounds/README.md).

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp breakout
npm run paces -- --module games
```

The standard unit-test framework reports physics, brick collisions, scoring,
lives, win/game-over, rematches and resize checks without exiting the REPL.
Loading or requiring the suite only registers its tests.
Run these commands from the wdos checkout. Tests use packaged sources;
see `../common/README.md`.

### Manual gameplay checks

Lisp unit tests cover the rules; presentation and input are checked by playing
in the browser/desktop compiled console:

- Check colored/spaced bricks, paddle acceleration/coasting, returns and brick removal.
- Lose lives, clear the board, pause and start a fresh game from each ending screen.
- Resize and change focus, then quit and check that normal console input/style return.
