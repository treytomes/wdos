;;; sql.lisp -- SQLite databases, through /dev/sql's connection folders
;;;
;;; Load with (require 'sql). The desktop app only: the browser has no
;;; /dev/sql. Compiled REPL only, as net is, since a connection is held by a
;;; port that both reads and writes (open-input-output-file).
;;;
;;; A connection is a folder of files (docs/fs.md, "The database device:
;;; `/dev/sql`"): opening /dev/sql/clone makes one and reads its number, a
;;; `database` line written to it names the database, a statement is written
;;; to query and its parameters to params, and opening data runs it and reads
;;; its rows. This library does those steps and nothing else, so a program can
;;; always do the same by hand:
;;;
;;;   (define db (sql-open "notes"))
;;;   (sql-run db "create table if not exists people (name text, age integer)")
;;;   (sql-run db "insert into people (name, age) values (?, ?)" "ada" 36)
;;;   (define r (sql-run db "select name, age from people"))
;;;   (sql-result-columns r)   ; ("name" "age")
;;;   (sql-result-rows r)      ; (#("ada" 36))
;;;   (sql-close db)
;;;
;;; A database is a name, not a path: "notes" is notes.db in the app's own
;;; data folder. One connection keeps its database open between statements,
;;; so a transaction spans them; closing it rolls back one left open. A
;;; connection and a result are records; a row is a vector of its values in
;;; column order: an integer, a float, a string, () for NULL, and a vector of
;;; byte values for a BLOB. A parameter is any of those, or #t, #f or a
;;; bytevector, and is bound, never pasted into the SQL.

(library sql
  (export sql-open sql-close call-with-sql-connection sql-run sql-transaction sql-timeout
          sql-connection? sql-connection-name sql-result? sql-result-columns sql-result-rows
          sql-result-changes sql-result-rowid))

(define sql-timeout
  ;; How long a statement waits for another connection's lock, as the
  ;; device's own default is.
  (make-parameter 5000))

(define-record-type <sql-connection>
  (%make-sql-connection name folder ctl open)
  %sql-connection?
  (name %sql-connection-name)
  (folder %sql-connection-folder)
  (ctl %sql-connection-ctl)
  (open %sql-connection-open %set-sql-connection-open!))

(define-record-type <sql-result>
  (%make-sql-result columns rows changes rowid)
  %sql-result?
  (columns %sql-result-columns)
  (rows %sql-result-rows)
  (changes %sql-result-changes)
  (rowid %sql-result-rowid))

(define (%sql-name? name)
  ;; 1 to 64 letters, digits, - and _: the device's rule, said here first so
  ;; a wrong name is an error in sql-open's words.
  (and (string? name)
       (<= 1 (string-length name) 64)
       (let loop ((chars (string->list name)))
         (or (null? chars)
             (let ((c (char->integer (car chars))))
               (and (or (<= 48 c 57) (<= 65 c 90) (<= 97 c 122) (= c 45) (= c 95))
                    (loop (cdr chars))))))))

(define (%sql-text path)
  ;; The whole of a small file, as a string.
  (call-with-input-file path
    (lambda (in)
      (let loop ((parts '()))
        (let ((part (read-string 4096 in)))
          (if (eof-object? part)
              (string-join (reverse parts) "")
              (loop (cons part parts))))))))

(define (%sql-connection who db)
  (if (not (%sql-connection? db)) (error (string-append who ": not a connection") db))
  (if (not (%sql-connection-open db)) (error (string-append who ": the connection is closed") db))
  db)

(define (%sql-param value)
  ;; A bytevector is sent as the vector of its bytes, the notation the device
  ;; binds as a BLOB; everything else is written as it is, and the device
  ;; refuses what it cannot bind, saying why.
  (if (bytevector? value)
      (let ((v (make-vector (bytevector-length value))))
        (do ((i 0 (+ i 1))) ((= i (bytevector-length value)) v)
          (vector-set! v i (bytevector-u8-ref value i))))
      value))

(define (%sql-why folder)
  ;; status's words for a statement that failed, without its "error ".
  (guard (e ((error-object? e) #f))
    (let ((line (%sql-text (string-append folder "status"))))
      (if (and (>= (string-length line) 6) (string=? (substring line 0 6) "error "))
          (substring line 6 (string-length line))
          line))))

(define (%sql-counts folder)
  ;; status reads "ok <changes> <rowid>": the two numbers.
  (let ((parts (string-split (%sql-text (string-append folder "status")) #\space)))
    (if (and (= (length parts) 3) (string=? (car parts) "ok"))
        (cons (string->number (cadr parts)) (string->number (caddr parts)))
        (cons 0 0))))

(define (%sql-rows in)
  (let loop ((rows '()))
    (let ((row (read in)))
      (if (eof-object? row) (reverse rows) (loop (cons row rows))))))

(define (sql-open name)
  "(sql-open name)
Opens a connection to the database name names, \"notes\" being notes.db in the
app's own data folder, and answers it. The database is opened with the first
statement. Close the connection with sql-close when done; a transaction left
open is rolled back."
  (if (not (%sql-name? name))
      (error "sql-open: a database's name is 1 to 64 letters, digits, - and _" name))
  (let* ((ctl (open-input-output-file "/dev/sql/clone"))
         (number (read ctl))
         (folder (string-append "/dev/sql/" (number->string number) "/")))
    (guard (e (#t (close-port ctl) (raise e)))
      (write-string (string-append "database " name "\n") ctl))
    (%make-sql-connection (string-downcase name) folder ctl #t)))

(define (sql-close db)
  "(sql-close connection)
Closes the connection. A transaction it left open is rolled back. Closing a
closed connection does nothing."
  (if (not (%sql-connection? db)) (error "sql-close: not a connection" db))
  (when (%sql-connection-open db)
    (%set-sql-connection-open! db #f)
    (close-port (%sql-connection-ctl db))))

(define (call-with-sql-connection name proc)
  "(call-with-sql-connection name proc)
Opens a connection to the database name names, calls proc with it, and closes
it however proc ends, answering what proc answered."
  (let ((db (sql-open name)))
    (dynamic-wind
      (lambda () #f)
      (lambda () (proc db))
      (lambda () (sql-close db)))))

(define (sql-run db sql . params)
  "(sql-run connection sql param ...)
Runs one SQL statement on the connection, with each ? in it bound to a param in
turn, and answers a result: its rows, a list of vectors, and its columns, a
list of strings, with the rows it changed and the last inserted row id. A param
is an integer, a float, a string, () for NULL, #t or #f, or a bytevector or a
vector of bytes for a BLOB. A statement that fails is an error in SQLite's
words; the connection goes on. A lock held past (sql-timeout) milliseconds is
an error too, and the statement may be run again."
  (%sql-connection "sql-run" db)
  (if (not (string? sql)) (error "sql-run: the statement must be a string" sql))
  (let ((timeout (sql-timeout)))
    (if (not (and (exact-integer? timeout) (<= 0 timeout 86400000)))
        (error "sql-run: sql-timeout must be a whole number of milliseconds from 0 to 86400000" timeout))
    (write-string (string-append "timeout " (number->string timeout) "\n") (%sql-connection-ctl db)))
  (let ((folder (%sql-connection-folder db)))
    (call-with-output-file (string-append folder "query")
      (lambda (out) (write-string sql out)))
    (if (pair? params)
        (call-with-output-file (string-append folder "params")
          (lambda (out)
            (for-each (lambda (p) (write (%sql-param p) out) (write-char #\space out)) params))))
    (let ((data (guard (e ((error-object? e)
                           (let ((why (%sql-why folder)))
                             (if why (error (string-append "sql-run: " why) sql) (raise e)))))
                  (open-input-file (string-append folder "data")))))
      (let ((rows (dynamic-wind
                    (lambda () #f)
                    (lambda ()
                      (guard (e ((error-object? e)
                                 (let ((why (%sql-why folder)))
                                   (if why (error (string-append "sql-run: " why) sql) (raise e)))))
                        (%sql-rows data)))
                    (lambda () (close-port data)))))
        (let ((columns (vector->list (call-with-input-file (string-append folder "columns") read)))
              (counts (%sql-counts folder)))
          (%make-sql-result columns rows (car counts) (cdr counts)))))))

(define (sql-transaction db thunk)
  "(sql-transaction connection thunk)
Calls thunk inside a transaction on the connection: BEGIN before it, COMMIT
once it returns, and ROLLBACK when it leaves any other way, an error that was
aborted included. Answers what thunk answered."
  (%sql-connection "sql-transaction" db)
  (sql-run db "begin")
  (let ((done #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (let ((answer (thunk)))
          (sql-run db "commit")
          (set! done #t)
          answer))
      (lambda ()
        (unless done
          (set! done #t)
          (if (%sql-connection-open db)
              (guard (e ((error-object? e) #f)) (sql-run db "rollback"))))))))

(define (sql-connection? x)
  "(sql-connection? x)
#t if x is a connection sql-open answered."
  (%sql-connection? x))

(define (sql-connection-name db)
  "(sql-connection-name connection)
The name of the connection's database, in lower case."
  (if (not (%sql-connection? db)) (error "sql-connection-name: not a connection" db))
  (%sql-connection-name db))

(define (sql-result? x)
  "(sql-result? x)
#t if x is a result sql-run answered."
  (%sql-result? x))

(define (%sql-result who r)
  (if (not (%sql-result? r)) (error (string-append who ": not a result") r))
  r)

(define (sql-result-columns r)
  "(sql-result-columns result)
The statement's column names, a list of strings; () for a statement with none."
  (%sql-result-columns (%sql-result "sql-result-columns" r)))

(define (sql-result-rows r)
  "(sql-result-rows result)
The statement's rows, a list of vectors, each its values in column order."
  (%sql-result-rows (%sql-result "sql-result-rows" r)))

(define (sql-result-changes r)
  "(sql-result-changes result)
How many rows the statement and its triggers inserted, updated or deleted."
  (%sql-result-changes (%sql-result "sql-result-changes" r)))

(define (sql-result-rowid r)
  "(sql-result-rowid result)
The connection's last inserted row id, once the statement ran."
  (%sql-result-rowid (%sql-result "sql-result-rowid" r)))
