---
name: todo-is-the-dashboard
description: TODO.md is how the owner monitors wdos; keep it organized, with every box's state true
metadata:
  type: feedback
---

`TODO.md` is the owner's primary way of monitoring wdos (said 2026-12-11). Keep it organized: every finished piece of work ticks or updates its box in the same commit, and nothing is left looking open or done when it isn't.

**Why:** they read the file, not the commit log, to see where the project stands. A stale box or a total that is out of date misleads them.

**How to apply:**
- When work lands, update the item it finishes: tick it, give the current counts, and correct any text it makes stale.
- When work is deferred, move it somewhere explicit, such as a "Deferred from …" section or `TODO-TAURI.md`. Don't leave it as a half-open box or a prose aside.
- Before calling a track done, check that no open box remains before its closing step (see E10's "No open box is left before E10").
- Related: [[lisp-driven-shell-goal]].
