# Console JezzBall for wdos

Trap bouncing balls by building walls and claiming empty regions. Capture
**75%** of the field to clear a level. Five levels, increasingly many/faster
balls, lives, scoring and a final win screen keep this version bounded.
This is an original console-grid adaptation, not a pixel-perfect port.

## Run

Use the **compiled** wdos console; no game files are needed in your home:

```scheme
(run-file "/usr/games/jezzball")
```

The directory selects `init.lisp`. `load`/`require` only install definitions;
the `main-module?` guard calls `jezzball-run!` on explicit execution.
Shared support is packaged read-only in `/usr/games/common/`.

## Controls

| Action | Control |
| --- | --- |
| Aim | Move the mouse over the field |
| Build | Left click, or L at the current mouse aim |
| Rotate the next wall | Right click, R, or Tab |
| Select orientation directly | V: vertical, H: horizontal |
| Start / next level / replay | Enter (or left click on an ending screen) |
| Pause / resume | Space or P |
| Restart the match | N |
| Quit | Escape or Q |

The mouse must be over the drawable canvas, not the toolbar. A click starts
two independent construction arms; holding or dragging never starts repeated
walls. Aiming marks a console cell, not an assumed pixel/font coordinate.
The footer's **VERT/HORZ** label shows the current wall orientation. L needs a
mouse aim inside the field; without one, the footer asks you to move the mouse.
R only rotates—it never resets your score, lives or field.
The key-action table `jezzball-controls` drives both dispatch and footer hints
through `/usr/games/common/controls.lisp`; changing a binding changes its help label.

## Rules

- Each arm grows until it meets a permanent wall or the field boundary.
- Balls bounce off the field, completed walls and each other.
- A ball hitting an unfinished arm destroys that arm and costs a life.
  A shared-origin hit can destroy both arms but costs only one life that step.
  The other arm may still finish; already completed parts stay permanent.
- When an arm finishes, every open component without a ball is filled in.
  Components containing balls are all retained, even if separated.
- Permanent wall cells and filled cells count toward the 75% target and score
  ten points per newly claimed cell.
- You start with three lives; clearing a level adds one, capped at five.
  Levels start with two through six balls. Losing all lives ends the match.
- Level/end screens freeze the simulation. Enter advances or starts a new match.
  Space starts a ready field, but pauses/resumes an active one.

Pink cells are unfinished construction; blue cells are completed walls;
dark teal regions are claimed. Ball markers always remain visible over the aim.

## Pointer API and console implementation

This follows wdos's `pointer-console-draw.lisp` example:
`with-input-events '(key pointer resize)`, canonical pointer actions/buttons,
and **`input-position->console-cell`** for measured current CSS-to-cell mapping.
It never guesses an 8×12 font, multiplies by DPR or clamps captured outside
positions back onto the field. Pointer cancel/recovery clears the aiming state;
blur pauses. Construction is a game entity, not a latched drag gesture, and
remains paused until explicitly resumed.

Rendering uses only `console-*`, raw CP437 cells, colors and `wait-frame`.
Physics uses fixed 16 ms steps with bounded catch-up. Swept construction contact
and bounded flood fills prevent tunneling and keep work finite.

The minimum console is **40 × 20**. Larger windows center a field up to **72 × 26**.
Changes to the logical field size restart the match; changing only the margins
recenters it. Exit/errors restore console style, cursor and input ownership,
then call `(clear)`; the normal exit summary prints at the top of the clean screen.
Tuning is at the top of `jezzball-core.lisp`; colors and bindings are in `init.lisp`.
Grid/random helpers and double-line boxes are shared through `/usr/games/common/`.

## Tests

Sound cues: wall-build start, area capture, failed-wall/lost life, level clear,
victory and game over. Ball-wall chatter stays silent.
See [shared sounds](https://github.com/treytomes/wdos/blob/main/assets/sounds/README.md).

From the wdos checkout:

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp jezzball
npm run paces -- --module games
```

The Lisp suite covers wall/ball contact, independent arms, flood-fill components,
75% progression, lives, pause/recovery and a bounded stress run.
The central runner tests packaged sources without a games home mount.
The CLI has no native pointer or console geometry, so these are rule/controller
unit tests—not a claim that mouse interaction has been exercised in a browser.

### Manual gameplay checks

- Check that aiming matches cells after zoom/resize, including centered margins.
- Left click/L to build, right click/R/Tab to rotate; dragging must not create extra walls.
- Hit unfinished walls, finish one arm after the other fails, and claim empty regions.
- Clear levels, pause/focus away, replay, restart, and quit back to a normal console.
- Verify outside releases/cancel clear aiming without creating unintended cuts.
