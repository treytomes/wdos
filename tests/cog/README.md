# tests/cog — cog-lisp's own suites, run by wdos

Suites from cog-lisp's `tests/lisp/`, at commit
`f919499a0e3db6bfc0d775f9174ee488ee60c197` (MIT licence, same owner). They are how
wdos measures how close its Lisp is to cog-lisp's (TODO.md, Track E, E1):
`node tools/cog-suites.mjs` runs each one and prints `passed/total`, and
`tools/paces-cog.mjs` holds a floor for each so a count can rise and never fall.

Chosen because they make no Smalltalk call, or only in a check or two. A check
that cannot mean anything without Smalltalk is replaced by `(check #t #t)` under a
`; wdos:` comment, so the check count still matches upstream; every other line is
as cog-lisp has it.

| Suite | Edits |
| --- | --- |
| `phase-7.7-conditions.lisp` | AC-2's Smalltalk send (`[3 frobnicate]`) and AC-10 (Smalltalk's `on:do:` and `ensure:`) replaced; AC-5 reads `"(1 2"` with `read` from a string port instead of `LispReader` |
| `phase-7.8-native-data.lisp` | the two AC-11 checks that send Smalltalk messages replaced |
| `phase-9.3-derived-forms.lisp` | AC-3 asks `%global-macro?` instead of `LispEnvironment` |
| the other sixteen | none |

`format.lisp`, `format-lisp-expert.lisp`, `format-params-lisp-expert.lisp`,
`format-parse-lisp-expert.lisp`, `json.lisp` and `pretty.lisp` test
[lib/](../../lib/README.md)'s libraries of those names. cog-lisp builds
`format` and `json` in, so their suites do not load them, and they pass only a
check or two until wdos loads them at boot (TODO.md, E2). With the libraries
loaded first, each passes every check but its `documentation` one.

`phase-9.2-new-number-type.lisp` was left out: its number type is built through
interop (`examples/dual.lisp`).
