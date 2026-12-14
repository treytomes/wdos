;;; regex-test-6-errors.lisp -- TODO-REGEX.md, section 6: errors, and patterns
;;; that must not run away
;;;
;;; A bad pattern is an error when it is compiled, and its words say what was
;;; wrong and where. A procedure that is handed the wrong kind of value says
;;; so. And a pattern that would make a backtracking engine run for hours
;;; answers at once here.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-6-errors.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; A bad pattern says what and where

(require 'regex)

(define-test errors
  (check-error (regexp "a**") "nothing to repeat at position 2")
  (check-error (regexp "*a") "nothing to repeat at position 0")
  (check-error (regexp "(ab") "unclosed group at position 0")
  (check-error (regexp "ab)") "unmatched ) at position 2")
  (check-error (regexp "[abc") "unclosed [ at position 0")
  (check-error (regexp "[z-a]") "bad range at position 2")
  (check-error (regexp "a{2,1}") "bad repetition at position 1")
  (check-error (regexp "\\") "trailing backslash")
  (check-error (regexp "\\x{zz}") "bad character code"))

;;; ---------------------------------------------------------------------------
;;; What the first version does not do says so, rather than reading it as
;;; something else

(define-test unsupported-syntax
  (check-error (regexp "(?=a)") "unsupported")
  (check-error (regexp "(?!a)") "unsupported")
  (check-error (regexp "(?<=a)") "unsupported")
  (check-error (regexp "(?>a)") "unsupported")
  (check-error (regexp "(a)\\1") "unsupported")
  (check-error (regexp "\\p{L}") "unsupported"))

;;; ---------------------------------------------------------------------------
;;; An rx form that cannot be built says so too

(define-test errors-in-rx
  (check-error (rx (between 5 2 digit)) "bad repetition")
  (check-error (rx (between -1 2 digit)) "bad repetition")
  (check-error (rx (lazy "a")) "bad repetition"))

;;; ---------------------------------------------------------------------------
;;; A procedure that is given the wrong kind of value says which one, and so
;;; does a match accessor given something that is not a match

(define-test wrong-arguments
  (check-error (regexp-matches? "abc" "abc") "not a regexp")
  (check-error (regexp-search "abc" "abc") "not a regexp")
  (check-error (regexp-replace "a" "-" "a") "not a regexp")
  (check-error (regexp-matches? (regexp "a") 5) "not a string")
  (check-error (regexp-replace (regexp "a") 5 "a") "not a string")
  (check-error (rx-match-start "not a match") "not a match")
  (check-error (rx-match-string #f) "not a match")
  (check-error (rx-match-count (regexp "a")) "not a match")
  (check-error (rx-match-end #f) "not a match")
  ;; Every other public procedure says which value was wrong.
  (check-error (regexp-search-all "abc" "abc") "not a regexp")
  (check-error (regexp-search-all (regexp "a") 5) "not a string")
  (check-error (regexp-search-all (regexp "a") "abc" 9) "past the end")
  (check-error (regexp-replace-all "a" "-" "a") "not a regexp")
  (check-error (regexp-replace-all (regexp "a") 5 "a") "not a string")
  (check-error (regexp-split "a" "a") "not a regexp")
  (check-error (regexp-split (regexp "a") 5) "not a string")
  (check-error (regexp-fold car 0 "a" "a") "not a regexp")
  (check-error (regexp->string "abc") "not a regexp")
  (check-error (regexp-quote 5) "not a string"))

;;; ---------------------------------------------------------------------------
;;; The engine keeps one thread per position, so these patterns cost one pass
;;; over the text. A backtracking engine takes longer than a person will wait
;;; for the first two, and a test that hangs is a test that fails.

(define-test no-backtracking
  (check-false (regexp-matches? (regexp "(a*)*b") (make-string 40 #\a)))
  (check-false (regexp-search (regexp "(a|aa)+$") (string-append (make-string 30 #\a) "b")))
  (check (rx-match-start (regexp-search (regexp "a+")
                                        (string-append (make-string 2000 #\b) "a")))
         2000)
  (check (string-length (rx-match-string (regexp-search (regexp "a{1000}")
                                                        (make-string 1000 #\a))))
         1000)
  ;; The walk drops a thread that has fewer characters left than the rest of
  ;; the program needs. It must keep one that just fits, and refuse one that
  ;; does not, at the ends as well as in the middle.
  (check-true (regexp-matches? (regexp "a{1000}") (make-string 1000 #\a)))
  (check-false (regexp-matches? (regexp "a{1000}") (make-string 999 #\a)))
  (check (rx-match-start (regexp-search (regexp "a{10}")
                                        (string-append (make-string 5 #\b)
                                                       (make-string 10 #\a))))
         5)
  (check-false (regexp-search (regexp "a{10}") (make-string 9 #\a))))
