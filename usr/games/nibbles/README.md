# Nibbles for wdos

A QBasic-inspired snake game starring **Sammy** and optional **Jake**: numbered
food, growing CP437-block snakes, five arenas, lives and separate player scores.
The game-world box uses CP437 double-line edges and matching ╔ ╗ ╚ ╝ corners.
This is an original, bounded homage, not a port of `NIBBLES.BAS`.

## Run

Use the compiled wdos console; no game files are needed in your home:

```scheme
(run-file "/usr/games/nibbles")
```

For two players:

```scheme
(load "/usr/games/nibbles")
(nibbles-run! 2)
```

wdos selects `/usr/games/nibbles/init.lisp` automatically from any directory.
Shared support is packaged read-only in `/usr/games/common/`.
Shared helpers supply cell indexing, seeded randomness, centered views and
double-line box drawing. `load` only defines
the game; the `main-module?` guard starts a one-player game on explicit
`run-file`. `require` remains file-only: import `"/usr/games/nibbles/init.lisp"`.
No changes to startup files or wdos are needed.

## Controls

| Action | Keys |
| --- | --- |
| One player: Sammy | Arrows or WASD |
| Two players: Sammy | WASD |
| Two players: Jake | Arrows |
| Start/retry/replay | Enter or any fresh key |
| Pause/resume | Space or P |
| Restart the match | R |
| Quit | Escape or Q |

Steering is grid-based, not acceleration-based. Immediate reversals are ignored;
two legal turns can be buffered, with at most one consumed per movement step.
Holding a direction does not make the snake move faster. Repeat events don't
dismiss ready/end screens or toggle pause.

## Rules

- Eat **1 through 9** in order. Each number adds that many body cells and awards
  **100 × number** points to the snake that ate it.
- Eating 9 clears the arena. The next arena starts with short snakes and harder
  walls; scores/lives carry over. Clear all **five arenas** to win.
- Each snake starts with **three lives**. A wall, body, head-on collision or
  head swap costs a life to each crashing snake. The round stops and both snakes
  reset; the current food number and all scores are preserved.
- In two-player mode, movement/collisions are resolved simultaneously. This is
  cooperative arena progression with competitive scores. Either snake running
  out of lives ends the match.
- Moving into a tail cell is legal only when that tail actually vacates this
  step. Eating/growing tails remain solid.
- Food is selected from empty cells reachable from at least one head. Filling
  all reachable space also clears the arena.
- Movement speeds up through each arena, with a lower speed-interval limit.

Focus loss pauses and clears buffered turns; overflow/recovery drops stale
turns before processing later input. Resizing restarts the current round,
preserving scores, lives, arena and number. Large windows use a centered board
up to **100 × 32** cells; the minimum window is **40 × 20**.

All tuning values are at the top of `nibbles-core.lisp`; colors/glyphs are in
`init.lisp`. No persistent high-score storage is implemented.
Exit/errors restore console style and input ownership, then call `(clear)`.
The normal exit summary prints at the top of the clean screen.

## Tests

Sound cues: number pickup, collision/lost life, arena advance, victory and game
over. Movement stays silent. See [shared sounds](https://github.com/treytomes/wdos/blob/main/assets/sounds/README.md).

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp nibbles
npm run paces -- --module games
```

The standard unit-test framework exercises pure game rules without starting the
game or exiting the REPL. Importing the suite only registers its tests.
Run these commands from the wdos checkout. Tests use packaged sources;
see `../common/README.md`.

### Manual gameplay checks

Lisp unit tests cover the rules; presentation and input are checked by playing
in the browser/desktop compiled console:

- Try one and two players: steering, buffered turns, numbered food and growth.
- Check the double-line corners, arena changes, collisions/lives, pause and replay.
- Resize and change focus, then quit and check that normal console input/style return.
- Check simultaneous WASD/arrow input on the actual keyboard; key rollover varies.
