# Packaged wdos games

Breakout, JezzBall, Nibbles, Pong, Tetris and their shared support now live in the
wdos checkout's `usr/games/`. No game/common files are needed in this home.
In a current compiled wdos console:

```lisp
(run-file "/usr/games/breakout")
(run-file "/usr/games/jezzball")
(run-file "/usr/games/nibbles")
(run-file "/usr/games/pong")
(run-file "/usr/games/tetris")
(run-file "/usr/util/bfxr")
```

The lisp-wdos example home's `init.lisp` opts into lazy `(breakout)`, `(jezzball)`, `(nibbles)`,
`(pong)` and `(tetris)` launchers, alongside the existing `(bfxr)`.
`(pong 'easy)`/`'normal`/`'hard` and `(nibbles 2)` forward options to distinct
packaged `*-run!` entries. Loading system definitions never replaces the home
launchers. There is no automatic game loading or system `/bin` command.

Tetris and Pong now use one `console-ui` application loop for their start/pause/settings/
game-over screens and existing board painter; its pure rules, scoring and fixed
physics steps are unchanged. Their menu layout/routing/painters are shared library
helpers. The other three games retain their original loops.
Sound defaults remain read-only `/usr/sounds`; Bfxr also uses `console-ui`.

## Tests

All original game/shared-support Lisp assertions moved to wdos `tests/games/`.
Run from that checkout:

```sh
npm run paces -- --module games
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp pong breakout
npm run paces -- --module examples --check "packaged game"
```

Tests use packaged sources without a home game/common dependency. Interactive
play uses the compiled console; reference tests cover the models only.
Injected/headless checks do not certify physical keyboard, pointer, sound or OS
behavior. See each packaged game's README for manual gameplay checks.

The collection index is shipped read-only at `/usr/games/README.md`.
