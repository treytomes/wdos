# Databases

The desktop app keeps SQLite databases behind **`/dev/sql`**. The `sql`
library turns the device's files into a few calls: open a database by name,
run a statement with its parameters, and read its rows as Lisp vectors. This
chapter builds a small table of notes, then covers values, errors,
transactions, locks and the files underneath.

## What you need

Use the **Tauri desktop app and its default compiled Lisp evaluator**. The
browser/PWA does not mount `/dev/sql`, as it does not mount `/dev/net`; for
records that work in both shells, use `/dev/db` (chapter 3). The JavaScript
reference evaluator cannot hold a connection, which needs
`open-input-output-file`.

```lisp
(require 'sql)
```

Requiring the library defines its procedures; it opens nothing. The examples
below continue from one another, as one session: save them in a file and use
`(run-file "/home/database-demo.lisp")`, or type their forms at the prompt.

## A first table

A database is a **name, not a path**. `(sql-open "notes")` opens `notes.db`
in the app's own data folder, creating it the first time; nothing else on the
computer can be reached this way. A name is 1 to 64 letters, digits, `-` and
`_`, and is folded to lower case, so `"Notes"` is the same database.

```lisp
;; database-example: first
(require 'sql)
(define db (sql-open "notes"))
(sql-run db "create table if not exists notes (id integer primary key, body text, stars integer)")
(sql-run db "insert into notes (body, stars) values (?, ?)" "Buy milk" 2)
(sql-run db "insert into notes (body, stars) values (?, ?)" "Call Ada" 5)
(define r (sql-run db "select id, body, stars from notes order by id"))
(display (sql-result-columns r))
(newline)
(for-each (lambda (row) (write row) (newline)) (sql-result-rows r))
```

prints:

```text
(id body stars)
#(1 "Buy milk" 2)
#(2 "Call Ada" 5)
```

`sql-run` takes the connection, one SQL statement and then its
**parameters**, one for each `?` in the statement, in order. A parameter is
bound, never pasted into the SQL, so a string holding a quote or a semicolon
is only ever a string. A statement holds one statement: SQL after the first,
beyond spaces and comments, is an error, so a script of statements is a loop
of `sql-run` calls.

The **result** holds:

| Procedure | Answers |
| --- | --- |
| `sql-result-columns` | the column names, a list of strings; `()` for a statement with none |
| `sql-result-rows` | the rows, a list of vectors, each one's values in column order |
| `sql-result-changes` | how many rows the statement inserted, updated or deleted |
| `sql-result-rowid` | the connection's last inserted row id |

`sql-result?` and `sql-connection?` tell a result and a connection from other
values, and `sql-connection-name` answers a connection's database name.

## Reading rows

A row is a vector, so `vector-ref` takes a value by its column's position:

```lisp
;; database-example: fields
(for-each (lambda (row)
            (display (vector-ref row 0))
            (display ": ")
            (display (make-string (vector-ref row 1) #\*))
            (newline))
          (sql-result-rows
           (sql-run db "select body, stars from notes where stars >= ? order by stars desc" 2)))
```

prints:

```text
Call Ada: *****
Buy milk: **
```

`sql-run` reads every row before it answers, so a query that may match many
rows should say how many it wants with `limit`, and walk further with
`limit` and `offset`, or with `where id > ?`.

## Changing rows

```lisp
;; database-example: changes
(define bumped (sql-run db "update notes set stars = stars + 1 where stars < ?" 5))
(display (list "changed" (sql-result-changes bumped)))
(newline)
(define added (sql-run db "insert into notes (body, stars) values (?, ?)" "Water plants" '()))
(display (list "new row" (sql-result-rowid added)))
(newline)
```

prints:

```text
(changed 1)
(new row 3)
```

## Values

Values cross in both directions as Lisp data:

| SQLite | Lisp |
| --- | --- |
| `INTEGER` | an exact integer, up to 64 bits |
| `REAL` | a float |
| `TEXT` | a string |
| `NULL` | `()` |
| `BLOB` | a vector of byte values, `#(1 2 255)` |

As parameters, `#t` and `#f` bind as 1 and 0, which is how SQLite keeps a
boolean, and read back as those integers. A bytevector binds as a BLOB, as a
vector of integers from 0 to 255 does. Any other value, a symbol, a list, a
character or a ratio, is refused rather than turned into text.

```lisp
;; database-example: values
(sql-run db "create table if not exists files (name text, bytes blob)")
(sql-run db "insert into files values (?, ?)" "tiny" (bytevector 1 2 255))
(write (sql-result-rows (sql-run db "select name, bytes, null, 0.5 from files")))
(newline)
```

prints:

```text
(#("tiny" #(1 2 255) () 0.5))
```

## When a statement fails

A statement that fails is an **error**, in SQLite's own words, and the
connection goes on: the next statement runs as usual.

```lisp
;; database-example: errors
(define (try thunk)
  (guard (e ((error-object? e) (display (error-object-message e)) (newline) #f))
    (thunk)))
(try (lambda () (sql-run db "selec * from notes")))
(try (lambda () (sql-run db "select * from nowhere")))
(try (lambda () (sql-run db "select ?" 'stars)))
```

prints:

```text
sql-run: near "selec": syntax error
sql-run: no such table: nowhere
sql-run: a parameter is an integer, a float, a string, (), #t, #f or a vector of bytes: stars
```

A broken constraint (`UNIQUE`, `NOT NULL`, a foreign key) is an error the same
way. A name `sql-open` cannot take is an error before anything is opened.

## Transactions

One connection is one SQLite connection, kept open between statements, so a
transaction spans them. `sql-transaction` runs a procedure inside one: it
commits when the procedure returns, and rolls back when it leaves any other
way, through an error or an abort at the break loop. It answers what the
procedure answered.

```lisp
;; database-example: transaction
(sql-transaction db
  (lambda ()
    (sql-run db "insert into notes (body, stars) values (?, ?)" "Pay rent" 4)
    (sql-run db "insert into notes (body, stars) values (?, ?)" "File taxes" 4)))
(try (lambda ()
       (sql-transaction db
         (lambda ()
           (sql-run db "delete from notes")
           (error "changed my mind")))))
(write (sql-result-rows (sql-run db "select count(*) from notes")))
(newline)
```

prints:

```text
changed my mind
(#(5))
```

Both inserts were kept, and the delete was undone. `BEGIN`, `COMMIT` and
`ROLLBACK` may also be run by hand with `sql-run`. A transaction still open
when its connection closes is rolled back.

## Locks and waiting

Two connections to one database are two SQLite connections. A reader never
waits for a writer, but a second writer waits for the first to finish, up to
**`sql-timeout`** milliseconds, five seconds unless parameterized, and is then
an error. That error means "try again later", not that the statement is wrong.

```lisp
;; database-example: locks
(define writer (sql-open "notes"))
(define other (sql-open "notes"))
(sql-run writer "begin immediate")
(sql-run writer "insert into notes (body, stars) values (?, ?)" "Draft" 1)
(parameterize ((sql-timeout 0))
  (try (lambda () (sql-run other "insert into notes (body, stars) values (?, ?)" "Clash" 1))))
(write (sql-result-rows (sql-run other "select count(*) from notes")))
(newline)
(sql-run writer "commit")
(write (sql-result-rows (sql-run other "select count(*) from notes")))
(newline)
(sql-close writer)
(sql-close other)
```

prints:

```text
sql-run: database is locked
(#(5))
(#(6))
```

While `writer`'s transaction was open, `other` read the table as it was
before it; once `writer` committed, it read the new row.

## Closing

`sql-close` closes a connection; closing one twice does nothing, and a closed
connection refuses statements. `call-with-sql-connection` opens one, calls a
procedure with it and closes it however the procedure ends, so nothing is
left open after an error:

```lisp
;; database-example: closing
(sql-close db)
(call-with-sql-connection "notes"
  (lambda (db)
    (display (vector-ref (car (sql-result-rows
                                (sql-run db "select body from notes where id = ?" 4)))
                         0))
    (newline)))
```

prints:

```text
Pay rent
```

At most **sixteen** connections may be open at once.

## The files underneath

The library is made only of `/dev/sql`'s files (docs/fs.md, "The database
device"), so a program can do the same by hand. Opening `/dev/sql/clone`
makes a connection folder and reads its number; a `database` line written to
it names the database; `query` takes the statement and `params` its
parameters, written as Lisp data; opening `data` runs the statement and reads
its rows, one vector a line; `columns` and `status` say what it did.

```lisp
;; database-example: by-hand
(define ctl (open-input-output-file "/dev/sql/clone"))
(define dir (string-append "/dev/sql/" (number->string (read ctl)) "/"))
(write-string "database notes\n" ctl)
(call-with-output-file (string-append dir "query")
  (lambda (out) (write-string "select body from notes where stars = ?" out)))
(call-with-output-file (string-append dir "params")
  (lambda (out) (write 5 out)))
(call-with-input-file (string-append dir "data")
  (lambda (in) (write (read in)) (newline)))
(display (call-with-input-file (string-append dir "status") read-line))
(newline)
(close-port ctl)
```

prints:

```text
#("Call Ada")
ok 0 0
```

`status` reads `ok`, the rows changed and the last inserted row id, or
`error` and SQLite's words. The connection lives while any of its files is
open, and closing `ctl` here lets it go.

## Limits and what is not here

- A statement's SQL, its parameters and any one row are each at most **4 MiB**.
- A database is a name in the app's data folder; a `.db` file elsewhere, such
  as under `/mnt/host`, cannot be opened.
- One statement per `sql-run`; there is no script runner.
- Rows are read whole into the result; there is no cursor that reads a row at
  a time, except `data` itself, by hand.
- A restored image has no connections: open them again after `restore`.
