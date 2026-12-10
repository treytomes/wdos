---
name: lisp-driven-shell-goal
description: Owner's goal — the wdos command line is driven entirely by Lisp, and cog-lisp's dialect ends up the only dialect
metadata:
  type: project
---

The owner wants the wdos virtual-OS command line to be **completely driven by Lisp**,
explicitly aiming to duplicate the effort that went into `~/projects/cog-lisp`
(a near-R7RS Scheme, self-hosted, compiling to Pharo bytecode). Stated 2026-12-10.

On 2026-12-10 they added: **when Track E is done, the cog-lisp dialect is the only
dialect.** The older lexicon-derived Lisp (`src/lisp/`, `src/lisp/compile.js`, the
Rust kernel's `eval.rs`/`reader.rs`/`library.rs`) is to be retired, not kept beside it.

**Why:** cog-lisp proved out a full language (hygienic macros, tail calls, conditions
and restarts, libraries, a REPL with a break loop, docs generated from the image);
wdos should feel like that language at its prompt, not like a DOS shell with Lisp on top.

**How to apply:** when choosing what to build next in wdos's Lisp (evaluator, compiler,
`/bin`, `/etc/init.lisp`), prefer cog-lisp's semantics, names and error wording over
inventing new ones, and look in cog-lisp for a portable Lisp source (reader,
`syntax-rules`, `format`, `test`, `pretty`) before writing one from scratch. Don't
extend the old dialect except to keep it working until its replacement lands. See
[[cog-lisp-reuse]].
