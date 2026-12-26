# 11. Regular expressions: finding a shape in text

A *regular expression*, or a *pattern*, describes a set of texts: every date, every
word, every line that starts with a number. You give the pattern a text, and it
finds the part of the text that has that shape, tells you where it is, and
takes it apart by its parts.

Use a pattern when a shape matters and the exact text does not: a date in a log
line, the name and the address in a record, the words of a line. `string-split`
needs to be told one separator; a pattern can name a whole shape.

The library is not loaded when wdos starts. Load it first:

```lisp
> (require 'regex)
```

## A pattern, two ways

A pattern is text, and `regexp` reads it:

```lisp
> (define date (regexp "(\\d{4})-(\\d{2})-(\\d{2})"))
> (rx-match-string (regexp-search date "due on 2026-12-13, please"))
"2026-12-13"
```

The same pattern is data, and `rx` builds it, form by form:

```lisp
> (regexp->string (rx (seq (group 'year (between 4 digit)) "-" (group 'month (between 2 digit)))))
"(?<year>\\d{4})-(?<month>\\d{2})"
```

Both answer one compiled pattern, and `regexp->string` prints a pattern as text
that `regexp` reads back to the same pattern. A program that builds its pattern
from what it finds uses `rx`; a person who knows the text form writes that.

## The procedures

| Procedure | What it does |
| --- | --- |
| `(require 'regex)` | Loads the library, once |
| `(regexp text)` | The compiled pattern for a pattern written as text |
| `(rx form ...)` | The compiled pattern for a pattern written as data |
| `(regexp-compile tree)` | The compiled pattern for a pattern tree, as either reader builds it |
| `(regexp-preflight source [limits])` | Validate text or quoted `rx` forms and return metadata without compiling |
| `(regexp-bounded source [limits])` | Preflight the declaration,then compile an ordinary pattern |
| `(regexp-metadata re)` | Copied capture count,names and instruction count; no matching |
| `(regexp? x)` | `#t` if `x` is a compiled pattern |
| `(regexp->string re)` | The pattern's text, which `regexp` reads back |
| `(regexp-quote text)` | `text` as a pattern that matches only that text |
| `(regexp-matches? re text)` | `#t` when the whole of `text` matches |
| `(regexp-search re text [start])` | The first match at or after `start`, as a match, or `#f` |
| `(regexp-search-all re text [start])` | Every match from `start` on, in order, as a list of matches |
| `(regexp-fold kons seed re text [start])` | `(kons match acc)` for every match, answering the last `acc` |
| `(regexp-replace re replacement string)` | `string` with its first match replaced |
| `(regexp-replace-all re replacement string)` | `string` with every match replaced |
| `(regexp-split re string)` | The pieces between the matches, the empty ones at the ends kept |
| `(rx-match? x)` | `#t` when `x` is a match, `#f` for anything else |
| `(rx-match-string m [group])` | The text of the match, or of a group, or `#f` |
| `(rx-match-start m [group])` | The index where the match or the group starts, or `#f` |
| `(rx-match-end m [group])` | The index where it ends, or `#f` |
| `(rx-match-count m)` | How many groups the pattern has |

A group is a number, counting the opening brackets from 1, or the name the
pattern gave it.

## The words of a pattern

This is most of the text form. Each of these has a form in `rx` too; the table
below the first one shows the commonest.

| Text | Means |
| --- | --- |
| `abc`, `λ` | Those characters, literally |
| `.` | Any character but a newline |
| `[abc]`, `[^abc]`, `[a-z]` | A set of characters, its complement, a range |
| `\d \D` | A digit, and a character that is not one |
| `\w \W` | A word character (a letter, a digit or `_`), and one that is not |
| `\s \S` | White space, and a character that is not |
| `*` `+` `?` | Zero or more, one or more, zero or one, as many as the rest allows |
| `*?` `+?` `??` | The same, taking as few as the rest allows |
| `{4}` `{2,}` `{2,4}` | Exactly four, two or more, two to four |
| `(p)` `(?:p)` | A group that a match answers to, and one it does not |
| `(?<year>p)` | A group named `year`: a letter or `_`, then letters, digits and `_` |
| `p\|q` | Either side, the left one first |
| `^` `$` | The start and the end of a line |
| `\A` `\z` | The start and the end of the string, always |
| `\b` `\B` | A word boundary, and not one |
| `(?i)` `(?i:p)` | Ignore case from here, or inside the group |
| `(?-i)` `(?-i:p)` | Keep case again, inside an `(?i)` part |
| `(?s)` `(?s:p)` | Let `.` take a newline too |
| `[[:alpha:]]` | A POSIX class in a set: `alnum`, `alpha`, `blank`, `cntrl`, `digit`, `graph`, `lower`, `print`, `punct`, `space`, `upper`, `xdigit` |
| `\n \t \r` | A newline, a tab, a return |
| `\xHH` `\x{H...}` | A character by its code, in hexadecimal |
| `\c` | The character `c` itself, for any other `c` |

The data form names the same things as words: `(seq p ...)`, `(alt p ...)`,
`(* p)`, `(+ p)`, `(? p)`, `(between 4 p)`, `(char #\a)`, `(range #\a #\z)`,
`(not p)`, `(group p)`, `(group 'year p)`, `(nocase p)`, and the classes and
anchors `digit`, `alpha`, `space`, `word`, `any`, `bos`, `eos`, `bol`, `eol`,
`wordb` and `nwordb`. A string in the data form is its characters in turn, and
`#\c` is one character.

## An example

`/usr/examples/regex.lisp` reads a date out of a line, prints its parts, puts
them back in another order, and shows what a bad pattern says. Load it to run
it:

```lisp
> (load "/usr/examples/regex.lisp")
"2026-12-13"
("2026" "12" "13")
(7 17 3)
(#f "b")
"13/12/2026 and 02/01/2027"
("ada" "alan" "grace")
#t
("Fox" "fox")
"(?<year>\\d{4})-(?<month>\\d{2})"
"regexp: nothing to repeat at position 2 in \"a**\""
"/usr/examples/regex.lisp"
```

The file holds these parts:

- **A search finds the leftmost match, and the match answers its parts.** The
  text `due on 2026-12-13, please` holds the date at index 7, and the match
  covers indexes 7 to 17. Group 1 is the year, group 2 the month and group 3
  the day: `("2026" "12" "13")`. `rx-match-count` says how many groups the
  pattern has: 3.

- **A group that did not take part answers `#f`.** The pattern `(a)|(b)` matches
  `b` with its second group only, so group 1 is `#f` and group 2 is `"b"`.
  `#f` is not `""`: an empty text is a match, and `#f` is no match.

- **A replacement names the parts.** In a replacement, `&` is the whole match,
  `\1` to `\9` are the groups, `\k<year>` is a named group, `\&` is a literal
  `&` and `\\` is a literal backslash. `\3/\2/\1` writes each date the other
  way round, and `regexp-replace-all` does it to every date.

- **A separator is a pattern, so it may have spaces around it.** The pattern
  `\s*,\s*` takes the spaces with the comma. `regexp-split` answers
  `("ada" "alan" "grace")`, and nothing else.

- **`regexp-matches?` asks for the whole text, not a part of it.**
  `regexp-quote` makes a text a pattern that matches only that text, so `1+1=2`
  is found and not read as a repetition.

- **A flag belongs to its group.** `(?i)` ignores case to the end of the group it
  is in, or to the end of the pattern, so `(?i)fox` finds `Fox` and `fox`, and
  `regexp-search-all` answers them in the order they come.

- **A bad pattern is an error at once, and says where it stopped.** `a**` has
  nothing for the second `*` to repeat, so the error says `nothing to repeat at
  position 2`: the index in the pattern's text, counting from 0. A pattern is
  read and compiled before any text is searched with it.

## A match is not a string

A match holds the text it was found in and the indexes of every group. That is
why `rx-match-string` answers `#f` for a group that did not take part: the
match knows the group is there and that it matched nothing. A match prints as
`#<regexp-match>`, and a compiled pattern as `#<regexp>`.

Indexes count characters, as `string-ref` does, so a match that starts on `λ`
answers the index of `λ` and not of its first byte.

## Bounded authored patterns

When a program installs patterns supplied as declarations,use the opt-in bounded
API. `source` is pattern text or a proper list of quoted `rx` forms; these forms
are pattern data,not executed Lisp.

```lisp
> (define greeting (regexp-bounded "\\A(?<greeting>hi|hello|howdy)\\z"))
> (cdr (assq 'names (regexp-metadata greeting)))
((greeting . 1))
> (regexp-matches? greeting "hello")
#t
> (regexp-matches? (regexp-bounded '((seq bos (alt "hi" "hello" "howdy") eos))) "howdy")
#t
```

`regexp-preflight` returns a fresh alist with `captures`, `names`,
`instructions`,semantic tree `depth`, `source-scalars` and `source-nodes`.
It parses and validates,but does not emit a program. Named reply references can
therefore be checked before installation,without inspecting private records.
`regexp-metadata` queries a compiled pattern without rematching or recompiling it.

Default budgets are2048 source scalars,4096 source nodes,depth32,4096 expanded
instructions and32 captures. A partial limits alist overrides them:

```lisp
> (regexp-matches? (regexp-bounded "a" '((instructions . 2) (captures . 0))) "a")
#t
```

Source/node/instruction maxima are65536,depth64 and captures256. Limits must be
exact integers; source scalars/captures may be zero,the others must be positive.
Unknown/duplicate keys and malformed or cyclic data refuse. Text is one source
node; data counts list cells,empty-list tails and values. Data scalars include
string characters,symbol spellings and character values. Source,reader and
semantic-tree depth are checked separately.

Nested counted repetitions are accounted for before expanding them:
`(?:a{1000}){1000}` exceeds the default instruction budget even though each repeat
is within1000. Neither rejected bounded compilation nor preflight acquires an
instruction emitter. Existing `regexp`, `rx` and `regexp-compile` are unchanged.

These budgets bound declarations and compilation,not match latency or engine
memory. A caller must still limit input length,the number of patterns and their
aggregate cost. Compile accepted hot patterns once,not at every turn or paint.

## What a pattern cannot do

The engine walks the pattern once over the text and never backtracks, so a
search costs time in proportion to the text's length times the pattern's size,
and never more than that. That is the reason for the next three rules.

- **No back-references.** `\1` in a pattern is an error, not a silent
  misreading. A match cannot be made to repeat an earlier group.
- **No lookaround.** `(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)` and `(?>…)` are
  errors that say `unsupported group syntax`, and `\p{…}` and `\P{…}` say
  `unsupported class escape`.
- **The leftmost match, and the first alternative.** A search takes the match
  that starts furthest left, and the first alternative that works there, as Perl
  and JavaScript do. It does not take the longest match, as POSIX tools do:
  `a|ab` finds `a` in `ab`.

Two more numbers and rules:

- **A repetition is capped at 1000.** `a{5000}` is an error that says `at most
  1000`, rather than a pattern that runs out of memory.
- **`digit` and `space` follow Unicode's own sets**, so `\d` finds `４` and
  `\s` finds a non-breaking space. `[0-9]` stays the ten ASCII digits, and
  `[:blank:]` the space and the tab, as POSIX tools mean them.

A pattern compiled once costs nothing after the first call. Compile it outside
a loop with `define`, as the example does, and do not write `(regexp "…")` in
the loop.

## Where to read more

The library is `lib/regex.lisp` in the repository, and its own comments say how
each part works. Its suite is `tests/regex/`, one file per part, and the paces
run it in both the reference evaluator and the compiled runtime. The
[glossary](08-glossary.md) has no entries for these names yet: `documentation`
answers for the built-in forms, and the patterns and procedures here are the
library's own.
