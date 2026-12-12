---
name: console-bottom-row-truncation
description: A typed line that starts on the console's last row loses what runs past column 80; the REPL then waits forever for a balanced form
metadata:
  type: project
---

In the worker REPL harness (`workerPrompt` in `tools/paces-cog-kernel.mjs`, 80x20 console), a line typed when the prompt is on the screen's last row is cut at column 80. The cut does not happen when the line starts higher up, where it wraps. The REPL receives an unbalanced form and waits for the rest. From then on it answers with an empty write and asks for another line, and every later line is appended to that same form. It looks exactly like a hung computation: no output, no CPU. Found 2026-12-11; it was not fixed then, as it is outside E11.

**Why:** it cost a long detour while checking E11's spills, blamed first on the spill. Whether the page's own console does the same was not checked.

**How to apply:** in worker paces, keep every typed line under about 77 characters with its prompt, or keep the screen from filling. If a worker line "hangs" with an empty write, look at the screen for a cut-off line before suspecting the runtime. Related: [[bench-noise]].
