;;; files.lisp -- writing and reading files, and ports
;;;
;;; Load it at the prompt with (load "/usr/examples/files.lisp"). It writes under
;;; /tmp, which is gone when the page reloads; chapter 3 of the manual says
;;; where files last. A port is what a program reads from or writes to: a
;;; file, a string, or the console.

;; call-with-output-file opens a file for writing, hands the port to the
;; procedure, and closes it however the procedure ends.
(call-with-output-file "/tmp/scores.txt"
  (lambda (out)
    (for-each (lambda (entry)
                (display (car entry) out) (display " " out)
                (display (cdr entry) out) (newline out))
              '(("ada" . 36) ("grace" . 41) ("alan" . 29)))))

;; Reading it back a line at a time, until read-line answers the end of file.
(call-with-input-file "/tmp/scores.txt"
  (lambda (in)
    (let loop ((line (read-line in)) (n 1))
      (unless (eof-object? line)
        (display n) (display ": ") (display line) (newline)
        (loop (read-line in) (+ n 1))))))

;; write and read round-trip Lisp data: what write puts in a file, read
;; takes back as the same data.
(call-with-output-file "/tmp/data.lisp"
  (lambda (out) (write '(settings (volume . 7) (name . "wdos") (tags "a" "b")) out)))
(define settings (call-with-input-file "/tmp/data.lisp" read))
(write (cdr (assq 'volume (cdr settings)))) (newline)

;; A string port reads from or writes to a string as if it were a file.
(define in (open-input-string "12 apples (and more)"))
(write (list (read in) (read in) (read in) (eof-object? (read in)))) (newline)

(define out (open-output-string))
(write 'symbol out) (display " and " out) (write "a string" out)
(write (get-output-string out)) (newline)

;; Files and directories.
(write (file-exists? "/tmp/scores.txt")) (newline)
(delete-file "/tmp/scores.txt")
(write (file-exists? "/tmp/scores.txt")) (newline)
(make-directory "/tmp/notes")
(call-with-output-file "/tmp/notes/one.txt" (lambda (out) (display "1" out)))
(write (directory-list "/tmp/notes")) (newline)

;;; It prints:
;;;
;;;   1: ada 36
;;;   2: grace 41
;;;   3: alan 29
;;;   7
;;;   (12 apples (and more) #t)
;;;   "symbol and \"a string\""
;;;   #t
;;;   #f
;;;   ("one.txt")
