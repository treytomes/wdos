;;; testing.lisp -- unit tests with (require 'test)
;;;
;;; Load it at the prompt with (load "/usr/examples/testing.lisp"). define-test
;;; names a group of checks; run-tests/report runs every group defined so far,
;;; prints a line for each check and how many passed, and gives back the
;;; numbers. run-tests does the same and then ends the program, with a status
;;; that says whether every check passed: it is for a test file run on its own,
;;; not for the prompt.

(require 'test)

(define (word-count text)
  (length (string-split text #\space)))

(define-test word-count
  (check (word-count "one two three") 3)
  (check (word-count "single") 1)
  (check-true (> (word-count "a b") 1)))

(define-test errors
  ;; check-error passes when the form signals an error whose report holds
  ;; the text.
  (check-error (car 5) "not a pair")
  (check-false (string->number "five")))

(run-tests/report)

;;; It prints:
;;;
;;;     PASS  word-count: (word-count "one two three")
;;;     PASS  word-count: (word-count "single")
;;;     PASS  word-count: (> (word-count "a b") 1)
;;;     PASS  errors: (car 5)
;;;     PASS  errors: (string->number "five")
;;;
;;;   == RESULT: 5/5 checks passed ==
