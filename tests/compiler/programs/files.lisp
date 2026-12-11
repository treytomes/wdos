;;; Reading files, as the reference evaluator reads them: whole, into a string
;;; input port. Each program runs as core.lisp's do; a relative path is
;;; relative to the repository's root.

;;; call-with-input-file reads a file line by line
(call-with-input-file "tests/compiler/files/greeting.txt"
  (lambda (port)
    (let loop ((line (read-line port)))
      (if (not (eof-object? line))
          (begin (write line) (newline) (loop (read-line port)))))))

;;; open-input-file gives a port that read and read-char work on
(define p (open-input-file "tests/compiler/files/greeting.txt"))
(write (list (read p) (read p) (read p) (read-char p) (read-line p) (read p) (eof-object? (read p))))

;;; with-input-from-file reads through the current input port, then restores it
(write (with-input-from-file "tests/compiler/files/greeting.txt"
         (lambda () (list (read-line) (read) (read-char) (read-line)))))
(write (eof-object? (read-char)))

;;; file-exists? answers for files and folders, there or not
(write (list (file-exists? "tests/compiler/files/greeting.txt") (file-exists? "tests/compiler/files")
             (file-exists? "tests/compiler/files/nope.txt")))

;;; a file that is not there is a file error in the reference evaluator's words
(for-each (lambda (open)
            (guard (e (#t (write (list (error-object-message e) (file-error? e))) (newline)))
              (open "tests/compiler/files/nope.txt")))
          (list open-input-file
                (lambda (path) (call-with-input-file path read))
                (lambda (path) (with-input-from-file path read))))

;;; a loaded file's relative paths are relative to its folder
(load "tests/compiler/files/nearby.lisp")
(write (list nearby-first-line nearby-exists (file-exists? "greeting.txt")))

;;; a load of a file that is not there fails when it runs
(display "before")
(newline)
(load "tests/compiler/files/nope.lisp")
(display "not reached")

;;; a file is read as UTF-8
(define s (call-with-input-file "tests/compiler/files/utf8.txt" read-line))
(write (list s (string-length s) (map char->integer (string->list (substring s 0 3)))))
