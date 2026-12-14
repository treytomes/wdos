# Example programs

Short, complete programs for the language and its libraries, each one a topic.
Each is on the machine too: wdos copies this folder to `/usr/examples` every
time it starts, so you can run any of them at the prompt:

```lisp
(load "/usr/examples/lists.lisp")
```

Each file ends with an `It prints:` comment holding the exact output, and the
paces (`tools/paces-examples.mjs`) load every example at the compiled prompt and
hold it to that output. If you change an example, change its comment too.

To change one on the machine, copy it somewhere it will be kept, such as
`(cp "/usr/examples/lists.lisp" "/home/lists.lisp")`, and load that copy.
`/usr/examples` is in memory and is written again at each start, so edits made
there are lost.

## The language

| Example | What it shows | More in the manual |
| --- | --- | --- |
| [lists.lisp](lists.lisp) | `map`, `filter`, `fold`, `sort`, association lists, `any` and `every` | [Glossary](../manual/08-glossary.md) |
| [strings.lisp](strings.lisp) | case, splitting and joining, searching, numbers to and from text, characters | [Glossary](../manual/08-glossary.md) |
| [vectors.lisp](vectors.lisp) | changing a place, `vector-map`, `subvector` and a table of counts | [Glossary](../manual/08-glossary.md) |
| [numbers.lisp](numbers.lisp) | big integers, exact fractions, rounding and division | [Glossary](../manual/08-glossary.md) |
| [hash-tables.lisp](hash-tables.lisp) | a word count: counting, sorting the keys, walking a table | [Hash tables](../manual/10-hash-tables.md) |
| [records.lisp](records.lisp) | `define-record-type`: a type with its own fields and setters | [Records](../manual/09-records.md) |
| [control.lisp](control.lisp) | named `let`, `do`, several values, `parameterize` and `dynamic-wind` | [The prompt](../manual/02-the-prompt.md) |
| [conditions.lisp](conditions.lisp) | `guard`, `error`, `raise` and reading an error's report | [Errors and the break loop](../manual/06-errors-and-the-break-loop.md) |
| [macros.lisp](macros.lisp) | `define-syntax` with `syntax-rules`, and `macroexpand-1` | [Glossary](../manual/08-glossary.md) |
| [format.lisp](format.lisp) | `format` and its directives | [Glossary](../manual/08-glossary.md) |
| [json.lisp](json.lisp) | `json-read` and `json-write` | [Glossary](../manual/08-glossary.md) |
| [regex.lisp](regex.lisp) | `(require 'regex)`: a search, its groups, replacing, splitting and a bad pattern | [Regular expressions](../manual/11-regular-expressions.md) |

## Files, libraries and the machine

| Example | What it shows | More in the manual |
| --- | --- | --- |
| [files.lisp](files.lisp) | writing a file, reading it a line and a datum at a time, listing a folder | [Files and directories](../manual/03-files-and-directories.md) |
| [shapes.lisp](shapes.lisp) | a library: `(library name (export ...))` and the names it keeps private | [Source files](../manual/04-source-files.md) |
| [using-a-library.lisp](using-a-library.lisp) | `require`-ing shapes.lisp, and the documentation it brings | [Source files](../manual/04-source-files.md) |
| [testing.lisp](testing.lisp) | `(require 'test)`: `define-test`, the checks, and a report | [Source files](../manual/04-source-files.md) |
| [pretty.lisp](pretty.lisp) | `(require 'pretty)`: data printed as indented text | [Source files](../manual/04-source-files.md) |
| [common-lisp.lisp](common-lisp.lisp) | `(require 'cl)`: Common Lisp's names, and where they differ | [Source files](../manual/04-source-files.md) |
| [records-db.lisp](records-db.lisp) | `/dev/db`: keeping a value between visits | [Files and directories](../manual/03-files-and-directories.md) |
| [net.lisp](net.lisp) | `(require 'net)`: asking a model on this computer, reading the reply as it comes (the desktop app only) | [Files and directories](../manual/03-files-and-directories.md) |

`net.lisp` needs the desktop app and a model server such as Ollama. The paces run
it against a stand-in server, so the words in its `It prints:` comment are the
stand-in's. A real model answers in its own words.
