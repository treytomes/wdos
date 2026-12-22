# Bounded regex declarations

Phase31 prerequisite,2026-12-21. Existing `regexp`, `rx` and
`regexp-compile` keep their semantics and limits. This adds explicit bounded
entry points for callers installing authored declarations; no matching algorithm,
backreferences,lookaround,global cache or built-in/runtime change.

## API

- `(regexp-preflight source [limits])` parses/validates **without emitting a
  program** and returns copied plain metadata.
- `(regexp-bounded source [limits])` performs the same preflight before compiling
  once,and returns an ordinary regexp record.
- `(regexp-metadata re)` returns a fresh alist of `captures`, `names` and
  `instructions`,without matching or exposing private record fields.

`source` is either pattern text or a proper list of quoted `rx` forms,for example
`'((seq bos (alt "hi" "hello" "howdy") eos))`. Data is interpreted as pattern
declarations,never passed to eval or a Lisp reader. Normal regex syntax and
first-alternative,greedy/lazy,scalar-index and absent-capture semantics remain.

`limits` is a partial proper alist of exact integer budgets. Duplicate/unknown
keys,wrong types and values outside these ranges refuse.

| Key | Default | Supported range |
| --- | ---: | ---: |
| `source-scalars` | 2048 | 0..65536 |
| `source-nodes` | 4096 | 1..65536 |
| `depth` | 32 | 1..64 |
| `instructions` | 4096 | 1..65536 |
| `captures` | 32 | 0..256 |

Source scalars count text characters or the sum of data strings,symbol spellings
and character values. Data source nodes count list cells,terminal empty lists and
leaf values; a text source is one node. Copying checks source depth and budgets
before using the data reader,and terminates dotted/cyclic/unsupported data.
Reader recursion is bounded while parsing text or data,including scoped/spread
flags. Normalized semantic tree depth is also checked,with its root at1.
These depth measures can differ; the same budget applies to each independently.

Metadata from preflight contains `captures`, `names` (name . one-based index),
`instructions` (including the final match instruction),semantic `depth`,
`source-scalars` and `source-nodes`. It contains no compiled pattern/tree/cache
or authority. Duplicate names and syntax errors refuse before program emission.

## Expanded instruction accounting

Count on the normalized tree **before** materializing repetition copies:

- Literal,class,negated class or anchor:1 instruction.
- Sequence:sum of child costs.
- Alternative:sum plus2 for each branch except the last.
- Capturing group:body plus2 saves.
- Scoped flags:body cost.
- Exact repeat:count × body.
- Finite repeat:minimum × body + (maximum − minimum) × (body +1).
- Unbounded repeat:minimum × body + body +2.
- Whole program:add1 match.

Arithmetic saturates at the instruction budget plus1; nested counted repeats do
not first allocate an expanded program. Source/capture/depth budgets are separate
from instruction cost: a group in a zero-count repeat still occupies a capture.
Invalid class/negation forms must also refuse at preflight,not merely compile.

This bounds declarations and compilation allocation,not engine RSS,time in
milliseconds or arbitrary input text. Match work remains proportional to input
length and program size with capture/thread overhead. Callers must bound input,
number of rules and aggregate program/capture costs separately.

## Compatibility and evidence

Both existing and bounded APIs create the same regexp type and match answers.
Metadata is owned; caller mutation cannot alter a pattern or later query.
The bounded reader guard is scoped and restored on every success/failure.
Tests must observe the real emitter boundary,not merely a labeled error:
rejected preflight and bounded compile must emit zero instructions.
The whole existing regex suite still runs in both evaluators.
