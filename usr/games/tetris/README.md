# Console Tetris for wdos

An original falling-block game: a **10×20** well, all seven tetrominoes, colored
two-character blocks, a ghost landing marker, next-piece preview, scoring and
increasing gravity. No hold, T-spin/combo bonuses or Guideline
certification are included in this first version.

## Run

Use the compiled wdos console; shared support is packaged in `/usr/games/common/`:

```scheme
(run-file "/usr/games/tetris")
```

The directory executes `init.lisp`. `load`/`require` only install definitions;
the `main-module?` guard calls `tetris-run!` on explicit execution. Start the match with Enter
or Space. The minimum console is **44 columns × 25 rows**.
Tetris now uses one `console-ui` application/event loop and restoring screen
scope. Start, pause, settings and game-over screens have framed, themed menus;
the existing board renderer and pure game rules are retained.

## Controls

| Action | Keys |
| --- | --- |
| Move left/right | Left/Right or A/D |
| Rotate clockwise | Up or X |
| Rotate counterclockwise | Z |
| Soft drop | Down or S |
| Hard drop and lock | Space |
| Pause/resume | P |
| Start/replay | Enter (Space also works on ready/game-over screens) |
| New match | N |
| Settings / back | F1 |
| Controls help | F2 |
| Menu bar | F10 / Alt+G,O,H |
| Quit | Escape or Q |

Tab/Shift+Tab or Up/Down navigate menu buttons; Enter/Space activate the focused
action. Mouse clicks also select actions. Gameplay's sidebar has Pause and
Settings buttons. Escape goes back from Settings; elsewhere Escape/Q retain Quit.
Settings provides a Sound checkbox for **this run only**. It never enables an
audio context, queues refused effects or changes another game's default.
Opening Settings from play pauses; Back returns to the pause menu, not automatic
play. Use Resume or P when ready.

The EDIT-inspired **Game / Options / Help** bar uses Left/Right to switch
pull-downs, Up/Down/Home/End to navigate, and Enter/Space to select. Mouse clicks
open/select; hover changes only the selected rows. Disabled actions cannot run.
Escape/F10 closes a pull-down; Escape/Enter or Close dismisses Controls help.
The game is temporarily frozen (without changing its pause state) while the
bar/help owns input, and old sounds stop. Closing resets catch-up, never restarts
old voices or sends a queued drop to the board. Controls help is read-only and
uses the same loop, not a nested reader. The bar owns row0; the well is unchanged.

Left/right uses the keyboard's native repeat. Soft drop uses a fixed held-key
interval, and rotations/hard drop/pause ignore repeats. Controls and help labels
come from one Common binding table. Focus loss pauses; recovery discards stale
not-yet-applied commands. The one UI owner selects key/pointer/wheel/resize plus
recovery; unused pointer motion draws nothing. Menu transitions discard the old
already-read batch tail, and held movement/drop keys must be released before
being used after returning to play.

## Rules

- Pieces come from a seeded **seven-bag**: each bag contains one of every kind.
- Rotations try SRS-style wall/floor kick offsets, with separate I-piece kicks.
  O does not change orientation.
- Contact with the floor/stack starts a **450 ms lock delay**. Successful
  grounded moves/rotations reset it at most ten times per piece. After those
  resets are spent, leaving/re-entering a ledge preserves the remaining timer.
- Hard drop locks immediately. Soft drop scores **1 point/cell**; hard drop
  scores **2 points/cell**.
- Single/double/triple/four-row clears award **100/300/500/800 × current level**.
  Clearing ten total lines raises the level; gravity has a lower interval cap.
- The board has two hidden buffer rows above the visible well. A blocked spawn,
  or locking any block in those hidden rows, ends the match.
- Game over freezes the simulation. Enter/Space replays; N returns to ready.

Physics advances in fixed 16 ms steps, with bounded catch-up. A lock/spawn ends
the current catch-up pass so a fresh piece cannot instantly fall. Pause and
screen re-centering do not accumulate missed simulation time.

Larger consoles center the same fixed well; resizing above the minimum preserves
the match. Smaller consoles raise an error. Exit/errors restore console colors,
cursor settings and input ownership, then call `(clear)`. A normal exit prints
the score/line summary at the top of the clean screen.
Paused/settings/ready/game-over time never accumulates gravity or lock delay;
resuming and resizing reset catch-up rather than letting a fresh piece fall.

Tuning and pure rules are in `tetris-core.lisp`; colors, input and console
rendering are in `init.lisp`. Shared grid/box/control helpers come from Common.

## Lisp unit tests

Sound cues: successful rotation, piece lock, line clear, a stronger four-line
clear and game over. Lateral movement/gravity stay silent.
See [shared sounds](https://github.com/treytomes/wdos/blob/main/assets/sounds/README.md).

From the wdos checkout:

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp tetris
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp
npm run paces -- --module games
```

The suite covers shapes, bag fairness, rotation/kicks, collision, gravity,
drop scoring, row compaction, lock delay/reset limits, top-out and replay.
Tests use packaged sources without a games home mount.
Native CLI tests do not prove rendering or physical keyboard behavior.

### Manual gameplay checks

- Check colored blocks, ghost alignment, next preview and the double-line well.
- Move/rotate along both walls and the floor; try quick taps and held arrows.
- Soft/hard drop, clear one through four lines, and verify scores/level updates.
- Pause/focus away, resize, top out, replay, restart and quit back to a normal console.
- Holding Space or a rotation key must not repeatedly drop/rotate new pieces.
