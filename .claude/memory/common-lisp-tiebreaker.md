---
name: common-lisp-tiebreaker
description: Owner's rule — settle any open design question that "what would Common Lisp do?" answers by taking Common Lisp's answer
metadata:
  type: feedback
---

When a wdos design question is open and "what would Common Lisp do?" answers it,
take Common Lisp's answer. Stated 2026-12-10.

**Why:** the whole effort started from Paul Graham's *ANSI Common Lisp*. cog-lisp was
built to run what the book teaches, and wdos is the next iteration of the same effort,
so the book's language (ANSI CL, and its REPL and debugger conventions) is the
reference point for the environment's behavior.

**How to apply:**
- Before writing up options or asking the owner about an open question (TODO.md's
  "Open questions", or a new one), check whether CL settles it. If it does, decide,
  record the decision with "as Common Lisp does" as the reason, and move on.
- Examples of what CL settles: the break loop is a nested REPL on the live stack with
  the restarts on offer (no replay); an interrupt enters the debugger with a
  `continue` restart, and there is no step budget; `exit` ends the Lisp.
- It does not override the dialect: the prompt's language is still cog-lisp's
  (Scheme-shaped, Lisp-1, see [[lisp-driven-shell-goal]]). Use CL for environment
  and behavior questions, not to turn the dialect into CL.
- Only ask when CL gives no answer, or its answer conflicts with something the owner
  has already decided.
- **Where sources disagree, the ANSI standard (the CLHS) wins** (owner, 2026-12-11):
  over cog-lisp's behavior, an implementation's habit (SBCL's), and TODO.md's own
  wording. Look up what the standard text says and follow it. Implementations are
  evidence only where the standard leaves the behavior open. First case: `(abort)` at a
  break. CLHS says `abort` invokes the most recently established abort restart, and the
  ABORT restart returns to the innermost command level. So a form typed at a break has
  a visible abort back to that level's reader. Hiding it so `(abort)` climbed a level
  was rejected.
- **No departures from the standard yet** (owner, 2026-12-11): keeping to it makes the
  language easier to pick up. Live with the standard for a while after it is fully
  built before deciding where to change it. Don't propose "improvements" on the
  standard's behavior in the meantime. Note a rough edge in TODO.md's open questions,
  for later.
