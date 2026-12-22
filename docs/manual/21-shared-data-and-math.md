# Shared data and math libraries

These optional libraries provide reusable data loading and pure calculations.
Imports are quiet: none searches personal files, changes the environment, plays
sound or starts a simulation. Use explicit paths inside the WDOS VFS; `/home`
and `/tmp` are not native host paths.

## UTF-8 and bounded file input

```lisp
(require 'utf8)
(utf8->string (bytevector 195 169))
(string->utf8 "hello")
```

`utf8->string bytes [start [end]]` strictly decodes a bytevector range, at most
4 MiB. `string->utf8 text` returns fresh bytes from at most 1,048,576 scalars.
Overlong/truncated encodings, surrogate scalars and values beyond Unicode refuse.
NUL, BOM and line endings are preserved; there are no replacement characters.

`(require 'file-data)` supplies:

- `file-read-bytes path byte-limit [on-close-fault]`: copied complete bytes.
- `file-read-utf8 path byte-limit [on-close-fault]`: complete strict UTF-8 text.
- `file-data-local-path path`: validate canonical absolute non-device paths,
  expanding leading `~/`. No I/O; controls, empty components and `.`/`..` refuse.

Byte limits are exact 0..4,194,304. Overflow refuses, never truncates.
Ports close on return/unwind; the optional zero-argument callback reports a close
refusal before it propagates. There is no shared failure latch: applications own
quarantine policy. Low-level readers accept explicitly provided VFS paths,
including devices if deliberately supplied; the path validator excludes devices.
None grants permissions, attests a regular/symlink-free file, or creates a snapshot.

## Generic dotenv data

```lisp
(require 'dotenv)
(define settings (dotenv-read "NAME='pet'\nCOUNT=3\nEMPTY=\nREF=$NAME\n"))
(hash-table-ref settings "COUNT")
(hash-table-ref settings "REF")
```

Values remain strings: these expressions return `"3"` and `"$NAME"`.
`dotenv-load "/home/settings.env"` reads an explicitly selected canonical local
file. There is no automatic `.env` lookup, OS-environment access or mutation.

`dotenv-read text [selected-keys]` returns a fresh string-key/string-value map:

- At most 65,536 characters, 1,024 entries, 128 characters per key and 4,096
  characters per value; file loading also caps encoded input at 65,536 bytes.
- Keys use ASCII letters/underscore followed by letters/digits/underscore.
- Empty and Unicode values are allowed. Duplicate parsed keys refuse.
- Optional `export `, CRLF, an initial BOM and blank/comment lines are supported.
- Single quotes are literal. Double quotes support `\n`, `\r`, `\t`, `\\`, `\"`.
  Multiline quoted values and unknown escapes refuse.
- Unquoted `#` begins a comment only at the start or after space/tab. Quoted `#`
  stays text. A comment may follow a closing quote.
- `$`, backticks and command-looking text are **literal**, never expanded/run.

With a selected-key list, unrelated assignments and malformed unrelated lines
are ignored. Without it, every noncomment line must be a valid assignment.
Selection permits adapters to retain credential policy; this is not a credential
validator. Do not print secret values. NUL input refuses.

## One `.sexp` datum

```lisp
(require 'sexp)
(sexp-read "((seed . 42) (traits . #(1 2 3)))")
(sexp-read "(+ 1 2)")
```

The second expression returns the list `(+ 1 2)`, **not** `3`.
`sexp-load "/home/state.sexp"` uses strict UTF-8 and reads exactly one datum.
It is not `load` or `run-file`, and never evaluates forms.

Supported data includes lists/dotted pairs, vectors, finite numbers, symbols,
strings, characters, booleans, quotation as list data, and native line/block/datum
comments. Labels/cycles and bracket syntax deliberately refuse. Empty input,
extra datums and malformed syntax refuse.

Limits: 65,536 source characters (65,536 bytes for files), reader/data depth 64,
32,768 data nodes/tokens, and 256 characters per bare token. Decimal exact
exponents are bounded to magnitude 4,096. Reader recursion is preflighted before
the native reader runs. NUL source refuses. Files use canonical local paths
through `file-data-local-path`; there is no discovery or writing.

## GRFON

```lisp
(require 'grfon)
(define data (grfon-read "name: pet; traits: {1; 2; 3}"))
(grfon-write data)
```

`grfon-read text` and `grfon-write value` operate on data, not Expert declarations
or executable Lisp. Maps have string keys; values may be maps, vectors, text,
finite numbers and null `()`. Duplicate/mixed keyed collections refuse.
Input/output is limited to 65,536 characters, depth 32 and 32,768 nodes.
Copying also bounds aggregate scalar text to 262,144 characters.

The existing subset is preserved: `{one}` is scalar text, `{one;}` a one-element
vector, and `{}` an empty map. Empty vectors are ambiguous with maps.
`true`/`false` are text; booleans must be explicit 1/0 data when writing.
Empty text is unrepresentable and refuses. Numeric-prefix interpretation is
intentional: `1/0` reads as `1`, while escaped `\1/0` stays text.
Expert schemas, fragments, providers and credentials are separate consumers.

## Explicit-state PRNG

```lisp
(require 'random)
(define state (prng-seed 42))
(define draw (prng-integer state 10))
(vector-ref draw 0)
(set! state (vector-ref draw 1))
```

Park–Miller v1 uses multiplier 48,271 and modulus 2,147,483,647.
`prng-seed seed` accepts exact 0..2147483646 and maps to
`1 + (seed modulo 2147483646)`; endpoints intentionally alias.
State is an exact integer 1..2147483646, suitable for ordinary data persistence.

`prng-next state` returns the next state without mutation. Schrage arithmetic
avoids large intermediate products without changing the sequence.
`prng-unit state` maps an existing state to `(state-1)/2147483646.0` in `[0,1)`;
it does not draw.
`prng-integer state bound` returns `#(value next-state)`, value `0..bound-1`,
bound 1..2147483646. Rejection sampling avoids modulo bias and refuses after 128
unsuccessful draws.

There is no hidden stream, clock seed or cryptographic-security promise.
Applications must freeze algorithm/seed mapping/draw order for reproducibility.
Villager's legacy affine generator is different and is not changed.

## Vector math

`(require 'vector-math)` provides:

| Call | Meaning |
| --- | --- |
| `(vector-dot a b)` | Left-to-right product sum; equal-length numeric vectors, empty sum 0. |
| `(vector-norm a)` | Euclidean norm of a finite real vector. |
| `(vector-cosine a b)` | Signed cosine in `[-1,1]`; zero vectors refuse. |
| `(sparse-vector-dot a b)` | Finite real hash-table vectors; absent keys mean 0. |
| `(sparse-vector-norm a)` | Sparse Euclidean norm. |
| `(sparse-vector-cosine a b)` | Signed sparse cosine; zero vectors refuse. |

Vectors/maps are capped at 1,048,576 entries. Exact dot products remain exact;
norm/cosine operations refuse nonfinite results. These functions do not tokenize,
sort coordinates, normalize keys or impose nonnegative NLP-count semantics.

## Tables and SHA-256

```lisp
(require 'data-table)
(print-table '("Name" "Count") '(("apple" 2) ("pear" 3)))
```

`table-string headers rows [minimum-widths]` returns the same CP437 presentation.
Rows are lists/vectors matching the nonempty headers. Cells are single-line,
control-free text. Limits: 256 columns, 4,096 rows, 65,536 header/data cells,
4,096 characters per cell/minimum width and 1 MiB estimated output.
Tables are not clipped to screen width or interactive UI controls.

```lisp
(require 'sha256)
(define digest (sha256-begin))
(sha256-update! digest "abc")
(sha256-finish! digest)
```

`sha256-begin` creates pure incremental state; `sha256-update!` accepts ASCII,
`sha256-update-bytes!` exact octets, and `sha256-finish!` finalizes once to lowercase
hex. `sha256-ascii text` is the scoped convenience operation, not UTF-8 hashing.
`sha256-file path [byte-limit]` streams a file, default 64 MiB.

`call-with-sha256 procedure` explicitly uses scoped host acceleration when
available, otherwise portable state. Errors after acquiring host resources
propagate; they never silently substitute a partial digest. Keep scoped states
inside their callback, not in saved images.

[Manual index](README.md)
