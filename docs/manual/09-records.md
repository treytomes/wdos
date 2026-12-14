# 9. Records: a type of your own

A *record* is a value with named fields and a type of its own. You say what the
type is called and which fields it has, once, and wdos makes the procedures that
build one and read a field. A record is not a vector and not a list, so a
procedure that expects a vector or a list refuses it, and an accessor given
anything else says so.

Use a record when several values belong together and their positions would
otherwise be a guess. A list `("ada" 120)` says nothing about which of the two
numbers is the balance, and a vector of three slots makes you remember that slot
2 is the history. A record names all three.

## The form

`define-record-type` is R7RS's. It names four things: the type, a constructor, a
predicate, and for each field an accessor and, if the field may change, a
modifier.

```lisp
(define-record-type <account>                ; the type
  (make-account owner balance)               ; its constructor, and the fields it takes
  account?                                   ; the predicate
  (owner account-owner)                      ; field, accessor
  (balance account-balance set-account-balance!)   ; field, accessor, modifier
  (history account-history set-account-history!))
```

This one form defines eight names:

| Name | What it is |
| --- | --- |
| `<account>` | The type. A record of it prints as `#<account>`: the name without the angle brackets |
| `(make-account owner balance)` | The constructor. It takes the fields it names, in that order |
| `(account? x)` | The predicate: `#t` only for records of this type |
| `(account-owner a)` | An accessor: the field's value |
| `(account-balance a)` | Another accessor |
| `(set-account-balance! a 50)` | A modifier: sets the field to the value you give it |
| `(account-history a)` | An accessor |
| `(set-account-history! a value)` | The matching modifier |

- **A field with no modifier cannot be set.** `owner` above has an accessor and
  nothing else, so it is fixed when the record is made. Add a name to give it a
  modifier.
- **A field the constructor does not name starts as `#f`.** `make-account` takes
  `owner` and `balance`, so a new record's `history` is `#f` until something sets
  it.
- **The form may stand anywhere a `define` may.** At the prompt, at the top of a
  file, or inside a procedure's body, where the type belongs to that body alone.

## An example

`/usr/examples/records.lisp` is a whole program about one record type. Load it to
run it:

```lisp
> (load "/usr/examples/records.lisp")
("ada" 120 (-30 50))
#<account>
(#t #f #f)
#f
"account-balance: not a record of type account: \"ada\""
("ada" "alan" "grace")
"/usr/examples/records.lisp"
```

The file holds the form above, and then these parts:

- **A procedure that changes the record.** `deposit!` sets two fields, one after
  the other: the balance, and the history, which is a list of the amounts with
  the newest first.

  ```lisp
  (define (deposit! account amount)
    (set-account-balance! account (+ (account-balance account) amount))
    (set-account-history! account (cons amount (or (account-history account) '()))))
  ```

  The `or` supplies `'()` the first time, because the history starts as `#f`.
  The first line of output is a new record of `ada` after `100`, `+50` and
  `-30`: her name, her balance of 120, and the history `(-30 50)`.

- **A record prints as its type.** `(write ada)` prints `#<account>`, not the
  fields. Ask for a field with its accessor when you want what it holds.

- **The predicate knows its own type.** `(account? ada)` is `#t`. A string is
  not an account and neither is a vector: `(account? "ada")` and `(vector? ada)`
  are both `#f`, which is the third line of output.

- **Two records are `equal?` only when they are the same record.** Two calls to
  `make-account` with the same name and balance answer `#f` to `equal?`, because
  they are two different records. Set one field of a record and every variable
  that holds it sees the change: a record is one value, not a copy.

- **An accessor refuses the wrong kind of value.** `(account-balance "ada")`
  raises an error that says which accessor was called and what it was given:
  `account-balance: not a record of type account: "ada"`. The file catches it
  with `guard` to print that report on one line
  ([Chapter 6](06-errors-and-the-break-loop.md)).

- **A record is an ordinary value.** The last line puts three accounts in a list,
  sorts them by balance with `sort`, and takes each one's owner with `map`:
  `("ada" "alan" "grace")`. A record goes in a list, a vector or a table, and a
  procedure takes one as an argument like any other value.

## Redefining a type

Each `define-record-type` makes a new type, even when the name is one you used
before. A record built before the second definition belongs to the first type,
and the new predicate refuses it. A file loaded a second time defines its types
again, so records made before the second load are of the old type. Change the
form, then make new records.

## What a record cannot do

- **There is no `record?`.** Test a value with the type's own predicate,
  `account?`.
- **There is no way to ask a record for its fields at run time.** The names in
  the form are for your program, not for the record: an accessor is the only way
  to a field, and `(write record)` shows only the type's name.
- **A procedure the form makes has no documentation string.** `documentation`
  finds nothing for `make-account`. A library that documents its procedures
  keeps the record's type private, and writes documented procedures that call
  the accessors, as `/lib/net.lisp` does for its response.

## Where to read more

`(documentation 'define-record-type)` gives the form's own entry in
[the glossary](08-glossary.md#derived-forms). The machine's `/usr/examples`
holds the other example programs, one topic each, and `(ls "/usr/examples")`
lists them.
