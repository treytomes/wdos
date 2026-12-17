# Packaged-game tests

The original Lisp assertions for common support, Breakout, JezzBall, Nibbles,
Pong and Tetris live here. They import read-only `/usr/games` runtime sources,
not `/home/games` or a sibling checkout.

From the wdos checkout:

```sh
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp
node bin/wdos.mjs --timeout 120000 tests/games/test.lisp common pong breakout
npm run paces -- --module games
npm run paces -- --module examples --check "packaged game"
```

The central runner accepts the six suite names, runs all when omitted, and
raises an error on invalid selectors, empty reports or failed assertions.
Loading/requiring individual suites only registers tests; their main guards
report without halting a console. Direct per-game native test files now work
because runtime dependencies are packaged, not sibling home files.

`paces-games.mjs` runs the original suites in both actual VMs, plus quiet loads,
read-only source refusal, absent-home/common independence and home launcher
identity/option forwarding. `home-launchers.lisp` mirrors the lazy games section
of lisp-wdos's customized init; it does not import that home or its other settings.
`launchers-test.lisp` injects only the interactive scope/entry boundary.

The examples wrapper uses the actual compiled machine and keyboard to launch,
start and quit each game from another cwd, and verifies input restoration plus
owned voice cleanup using an injected recording audio backend. Pure/injected
tests are not hardware/OS evidence. Full reference interactive replay remains
bounded; no limits were increased. See `usr/games/*/README.md` for manual play.
