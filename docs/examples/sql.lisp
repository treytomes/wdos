;;; sql.lisp -- a small SQLite database, with (require 'sql)
;;;
;;; The desktop app only: the browser has no /dev/sql (records-db.lisp keeps
;;; values in both shells). Load it at the prompt with
;;; (run-file "/usr/examples/sql.lisp"). It keeps its table in the database
;;; "example-books", in the app's own data folder, and drops the table at the
;;; end, so it can run again. Chapter 16 of the manual covers the library;
;;; docs/fs.md, "The database device", the files it is made of.

(require 'sql)

;; call-with-sql-connection closes the connection however the procedure ends.
(call-with-sql-connection "example-books"
  (lambda (db)
    (sql-run db "drop table if exists books")
    (sql-run db "create table books (title text, year integer, read integer)")

    ;; Each ? is bound to a value in turn, never pasted into the SQL, so a
    ;; quote in a title is only a quote. Inside sql-transaction the three
    ;; inserts are kept together, or not at all.
    (sql-transaction db
      (lambda ()
        (for-each (lambda (book)
                    (apply sql-run (append (list db "insert into books values (?, ?, ?)") book)))
                  '(("Structure and Interpretation" 1985 #t)
                    ("The Little Schemer" 1974 #f)
                    ("Lisp in Small Pieces" 1996 #t)))))

    ;; A result's rows are vectors, in the order of its columns.
    (let ((r (sql-run db "select title, year from books where read = ? order by year" #t)))
      (display (sql-result-columns r)) (newline)
      (for-each (lambda (row)
                  (display (vector-ref row 1)) (display "  ") (display (vector-ref row 0)) (newline))
                (sql-result-rows r)))

    ;; A statement that changes rows says how many.
    (display (list 'marked-read
                   (sql-result-changes (sql-run db "update books set read = 1 where read = 0"))))
    (newline)

    ;; A failed statement is an error in SQLite's words; the connection goes on.
    (display (guard (e ((error-object? e) (error-object-message e)))
               (sql-run db "select pages from books")))
    (newline)

    (sql-run db "drop table books")))

;;; It prints:
;;;
;;;   (title year)
;;;   1985  Structure and Interpretation
;;;   1996  Lisp in Small Pieces
;;;   (marked-read 1)
;;;   sql-run: no such column: pages
