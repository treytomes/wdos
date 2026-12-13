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
`format` and `json` in, so their suites do not load them; wdos loads them at
boot too. All 751 checks across the nineteen suites pass (`node tools/cog-suites.mjs`);
the `documentation` checks the suites used to fail now read `lib/documentation.lisp`.

`phase-9.2-new-number-type.lisp` was left out: its number type is built through
interop (`examples/dual.lisp`).

## examples/

The four examples cog-lisp's conditions spec lands with
(`specs/10-phase-7.7-conditions-restarts.md`, section 9), from its
`examples/`, at the same commit, each with the `.expected` output its runner
checks. `tools/paces-cog-kernel.mjs` loads each at E3's prompt and at the
compiled REPL, on a machine holding the page's `lib/` at `/lib`, and wants
that output. A Smalltalk send is replaced under a `; wdos:` comment, with
what gives the same output where there is one:

| Example | Edits |
| --- | --- |
| `conditions-basics` | `[x sqrt]` is `(sqrt x)`. `[42 frobnicate]`, a message 42 does not understand, is `(42 'frobnicate)`, calling 42; its expected line is wdos's words for that, `object is not applicable: 42`, where cog-lisp's are `42 does not understand #frobnicate` |
| `restarts`, `conditions-cl` | `[s asInteger]` and `(smalltalk-nil? n)` are `(string->number s)` and `(not n)`; `[... size]` is `string-length` |
| `conditions-cl` | `handler-case`'s `ZeroDivide` clause, a Smalltalk exception class, is folded into its `error` clause, which answers `infinity` for `division by zero` |
| `conditions-handlers` | none |

## transcripts/

Sessions typed into cog-lisp's own REPL, with what it printed committed beside
each (`node tools/cog-transcripts.mjs --capture`). Both of wdos's prompts are
paced to print the same. `round-trips` is the reader spec's round trip
(`specs/00-phase-1-reader-printer.md`, AC-22 and AC-23): every kind of datum
the reader makes, written and read back `equal?`, and floats `eqv?`.
`printed-forms` covers what `printing` does not: `display` beside `write`,
string escapes, characters by name and by code, the unspecified value, end
of file, ports, a condition's report, restarts, multiple values, procedures,
hash tables and cycles. Three of its lines were left out, as they write a
condition object, which cog-lisp prints as Pharo's own (`LispError: boom`).
`deep` recurses a million deep, and only the compiled REPL runs it.
