---
name: editing-lisp-sources-safely
description: Edit Lisp/JS sources full of backslashes and #\ characters through Write-created Python scripts with unique-match asserts, not heredocs, sed or node -e
metadata:
  type: feedback
---

For multi-place edits to `lib/compiler/*.lisp` and the JS around them, write a Python
script with the Write tool and run it.

- The script reads and writes with `io.open(..., encoding='utf-8', newline='')`.
- Its `edit(old, new)` helper asserts that each `old` occurs exactly once.
- For one-spot changes, the Edit tool is fine.

**Why:** Bash heredocs (unquoted ones, and Python embedded in them), `node -e` and
`sed` mangle backslashes. That breaks `#\a` character literals, `\n` in strings and
regexes. A rerun of a script that half-failed can also apply its earlier edits twice.
Both happened during Track E work (2026-12).

**How to apply:**
- Keep the scripts in the session scratchpad.
- If a script fails partway, check the file for doubled edits before rerunning it.
- Commit messages go through a scratchpad file and `git commit -F`.
