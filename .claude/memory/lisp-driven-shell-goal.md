---
name: lisp-driven-shell-goal
description: Owner's goal — the wdos command line is driven entirely by Lisp, aiming to reproduce what cog-lisp achieved
metadata:
  type: project
---

The owner wants the wdos virtual-OS command line to be **completely driven by Lisp**,
explicitly aiming to duplicate the effort that went into `~/projects/cog-lisp`
(a near-R7RS Scheme, self-hosted, compiling to Pharo bytecode). Stated 2026-12-10.

**Why:** cog-lisp proved out a full language (hygienic macros, tail calls, conditions
and restarts, libraries, a REPL with a break loop, docs generated from the image);
wdos should feel like that language at its prompt, not like a DOS shell with Lisp on top.

**How to apply:** when choosing what to build next in wdos's Lisp (evaluator, compiler,
`/bin`, `/etc/init.lisp`), prefer cog-lisp's semantics, names and error wording over
inventing new ones, and look in cog-lisp for a portable Lisp source (reader,
`syntax-rules`, `format`, `test`, `pretty`) before writing one from scratch. See
[[cog-lisp-reuse]].
