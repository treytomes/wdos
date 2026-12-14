# 10. Hash tables: many values under one key

A *hash table* holds values, each under a key. You put a value in with its key,
and ask for it again by that key. The table finds the key at once, however many
keys it holds, so it stays quick when a list of pairs would grow long.

Use a table when you look things up by name or by number: a count for each word,
a record for each name, a setting for each key. A list of pairs does the same
job, and `assoc` reads it, but `assoc` compares the keys one pair at a time. A
table finds the key directly.

## The procedures

A table is made with `make-hash-table` and then filled. These are the procedures
that work on it; each has its own entry in
[the glossary](08-glossary.md#hash-tables).

| Procedure | What it does |
| --- | --- |
| `(make-hash-table [equality])` | A new, empty table. Keys are compared with `equal?` unless you name another equality |
| `(hash-table-set! table key value)` | Puts `value` in the table under `key`, replacing what was there |
| `(hash-table-ref table key [missing [found]])` | The value of `key`, given to `found` if you gave one. With no value for it, calls `missing` if you gave one, and otherwise raises an error |
| `(hash-table-ref/default table key default)` | The value of `key`, or `default` when there is none |
| `(hash-table-update! table key proc [missing])` | Replaces the value of `key` with `(proc value)` |
| `(hash-table-update!/default table key proc default)` | The same, with `default` as the value when `key` is missing |
| `(hash-table-contains? table key)` | `#t` if the table has a value for `key` |
| `(hash-table-delete! table key)` | Removes `key` and its value |
| `(hash-table-clear! table)` | Removes every key |
| `(hash-table-count table)` | How many keys the table holds |
| `(hash-table-keys table)` | The keys, as a list, in the order they were added |
| `(hash-table-values table)` | The values, as a list, in the order of their keys |
| `(hash-table-walk table proc)` | Calls `proc` on each key and its value, in order |
| `(hash-table-copy table)` | A new table with the same keys and values |
| `(alist->hash-table alist [equality])` | A new table of the pairs of a list of `(key . value)` pairs |
| `(hash-table->alist table)` | The table as a list of `(key . value)` pairs |
| `(hash-table? x)` | `#t` if `x` is a hash table |

## An example

`/usr/examples/hash-tables.lisp` counts the words of a line. Load it to run it:

```lisp
> (load "/usr/examples/hash-tables.lisp")
6
4
0
and 1
cat 2
dog 2
run 1
saw 2
the 4
("the" . 4)
(blue red)
#f
"/usr/examples/hash-tables.lisp"
```

The file holds these parts:

- **One table, one count for each word.** The line is split into words, and
  each word goes to `hash-table-update!/default`, which calls its procedure with
  the current count and the starting value `0`:

  ```lisp
  (define counts (make-hash-table))
  (for-each (lambda (word) (hash-table-update!/default counts word (lambda (n) (+ n 1)) 0))
            (string-split text #\space))
  ```

  A word seen for the first time has no value yet, so the procedure is called on
  `0` and the table gets `1`. A word already in the table is counted up: `(the
  cat saw the dog and the dog saw the cat run)` has 6 different words, and `the`
  appears 4 times. Those are the first two lines of output.

- **A missing key is not an error when you give a default.** The third line asks
  for `bird`, which the text does not hold, and gets the default `0`. With no
  default, `hash-table-ref` raises an error instead, which is what you want when
  a missing key means a mistake.
  `(guard (e (#t (condition-report e))) (hash-table-ref counts "bird"))` shows
  it: `"hash-table-ref: no key: \"bird\""`.

- **The keys come in the order they were added.** The table lists its words in
  the order they first appeared, which is no use in a report, so the file sorts
  the keys with `string<?` and prints each count:

  ```lisp
  (for-each (lambda (word)
              (display word) (display " ") (display (hash-table-ref counts word)) (newline))
            (sort (hash-table-keys counts) string<?))
  ```

- **A walk looks at every key and its value.** The file finds the most common
  word by keeping the best pair seen so far and comparing each count with it.
  The answer is `("the" . 4)`: a pair, not a record, because two values is all
  it needs.

- **A table and a list of pairs convert into each other.** `alist->hash-table`
  makes a table from `'((red . "#f00") (green . "#0f0"))`, then the file sets
  `blue` and deletes `green`. `(hash-table-contains? colours 'green)` is `#f`,
  and sorting what `hash-table->alist` answers gives `(blue red)`.

## How keys are compared

`make-hash-table` compares keys with `equal?`, which reads a string's letters,
so two strings with the same letters are one key:

```lisp
> (define counts (make-hash-table))
> (hash-table-set! counts "the" 1)
> (hash-table-ref/default counts "the" 0)
1
```

A key that is not there is an error when you give no default, and the error says
which procedure and which key:

```lisp
> (guard (e (#t (condition-report e))) (hash-table-ref counts "other"))
"hash-table-ref: no key: \"other\""
```

Name another equality to compare keys differently. `eq?` compares two objects,
so it treats two strings with the same letters as two keys:

```lisp
> (define others (make-hash-table eq?))
> (hash-table-set! others "the" 1)
> (hash-table-ref/default others "the" 0)
0
```

`eqv?` does the same as `eq?`, but it also matches numbers of the same value.

- **`equal?` is the one you want** for strings, lists and records as keys.
- **Use `eq?` only for keys you know are the same object.** A symbol is one
  object, so symbols work with `eq?`; two strings with the same letters do not.
- **`eqv?` compares two numbers by value,** so `2` and `2` are one key to it,
  though they are two objects.
- **Use one equality for the whole table.** It is chosen when the table is made
  and cannot be changed after that.

A table keys a record by identity when it compares with `equal?`, so a record
that holds itself is still a fine key ([Chapter 9](09-records.md)).

## A table is one value

A table goes where any value goes: in a variable, in a list, in another table,
or as an argument. Two variables that hold the same table see each other's
changes, and `hash-table-copy` is how you get a second table you may change on
its own.

An image carries a table and everything in it, as it carries a list or a
vector, so a table filled in one session is full again after a restore
([Chapter 5](05-images.md)).

## Old names

Two procedures have an older spelling, which still works:

| Old name | Use instead |
| --- | --- |
| `(hash-table-size table)` | `hash-table-count` |
| `(hash-table-exists? table key)` | `hash-table-contains?` |

## What a table cannot do

- **There is no way to find the key for a value.** The table maps keys to
  values, never the other way. Walk it, or keep a second table keyed the other
  way.
- **The keys are not sorted.** They come in the order they were added. Putting
  a key that is already there keeps its place, and a key removed and put back
  goes to the end. Sort the keys with `sort`, as the example does, when the
  order matters.
- **A table is not a record.** It holds no fixed fields, so nothing checks which
  keys are there. When a value has a known set of fields, a record says so
  ([Chapter 9](09-records.md)).

## Where to read more

`(documentation 'make-hash-table)` gives any of these procedures its glossary
entry, and `(documentation-category 'hash-table-ref)` says which section it is
in. The machine's `/usr/examples` holds the other example programs, one topic
each, and `(ls "/usr/examples")` lists them.
