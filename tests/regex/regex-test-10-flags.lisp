;;; regex-test-10-flags.lisp -- TODO-REGEX.md, the next stage, task 10: (?-i)
;;; and (?s)
;;;
;;; (?i) ignores case from where it stands to the end of its group, and (?-i)
;;; turns that back off inside it, so one pattern can be case-blind in one part
;;; and case-true in the next. (?s) lets . cross a newline, for a pattern that
;;; reads a whole file; a set's . is still a dot, and \S and the sets keep their
;;; own meaning.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-10-flags.lisp")
;;;   (run-tests)

(require 'regex)

;; The character a pattern crosses only with the dot-all flag.
(define (nl) (string #\newline))

;;; ---------------------------------------------------------------------------
;;; Case goes back on inside a case-blind pattern

(define-test case-goes-back-off
  (check-true (regexp-matches? (regexp "(?i)abc") "AbC"))
  (check-true (regexp-matches? (regexp "(?i)abc(?-i)def") "ABCdef"))
  (check-true (regexp-matches? (regexp "(?i)abc(?-i)def") "abcdef"))
  (check-false (regexp-matches? (regexp "(?i)abc(?-i)def") "ABCDEF"))
  (check-false (regexp-matches? (regexp "(?i)abc(?-i)def") "abcDEF"))
  (check-true (regexp-matches? (regexp "(?-i)abc") "abc"))
  (check-false (regexp-matches? (regexp "(?-i)abc") "ABC")))

(define-test case-goes-back-off-in-a-group
  (check-true (regexp-matches? (regexp "(?i:(?-i:a))") "a"))
  (check-false (regexp-matches? (regexp "(?i:(?-i:a))") "A"))
  (check-true (regexp-matches? (regexp "(?i)a(?-i:b)") "Ab"))
  (check-false (regexp-matches? (regexp "(?i)a(?-i:b)") "AB"))
  ;; The inner flag holds to the end of the inner group only.
  (check-true (regexp-matches? (regexp "(?i:(?-i:a)b)") "aB"))
  (check-false (regexp-matches? (regexp "(?i:(?-i:a)b)") "Ab")))

(define-test a-search-finds-the-case-true-part
  (check (rx-match-string (regexp-search (regexp "(?i)ab(?-i)cd") "xxABcdyy")) "ABcd")
  (check (rx-match-string (regexp-search (regexp "(?i)ab(?-i)cd") "abcd")) "abcd")
  (check-false (regexp-search (regexp "(?i)ab(?-i)cd") "ABCD"))
  (check-false (regexp-search (regexp "(?i)ab(?-i)cd") "abCD")))

;;; ---------------------------------------------------------------------------
;;; The dot takes a newline only where (?s) says so

(define-test dot-crosses-a-newline
  (check-false (regexp-matches? (regexp "a.b") (string-append "a" (nl) "b")))
  (check-true (regexp-matches? (regexp "(?s)a.b") (string-append "a" (nl) "b")))
  (check-true (regexp-matches? (regexp "(?s).") (nl)))
  (check-false (regexp-matches? (regexp ".") (nl)))
  (check-true (regexp-matches? (regexp "(?s:.)") (nl)))
  (check-true (regexp-matches? (regexp "(?s:a.b)") (string-append "a" (nl) "b")))
  (check-true (regexp-matches? (regexp "(?s)(?<x>.)") (nl)))
  (check (rx-match-string (regexp-search (regexp "(?s)a.+b") (string-append "a" (nl) (nl) "b")))
         (string-append "a" (nl) (nl) "b")))

(define-test the-flag-changes-the-dot-only
  (check-false (regexp-matches? (regexp "(?s)\\S") (nl)))
  (check-true (regexp-matches? (regexp "(?s)[^a]") (nl)))
  (check-true (regexp-matches? (regexp "(?s)[.]") "."))
  (check-false (regexp-matches? (regexp "(?s)[.]") (nl)))
  (check-true (regexp-matches? (regexp "(?s)\\s") (nl))))

(define-test the-flag-holds-to-the-end-of-its-group
  (check-true (regexp-matches? (regexp "(?s:.)(?s:.)") (string-append (nl) (nl))))
  (check-false (regexp-matches? (regexp "(?s:(.))a.b") (string-append (nl) "a" (nl) "b")))
  (check-true (regexp-matches? (regexp "(?s:(.)).") (string-append (nl) "a"))))

(define-test both-flags-in-one-pattern
  (check-true (regexp-matches? (regexp "(?i:A(?s).)") (string-append "a" (nl))))
  ;; The dot still takes one character, a newline or not.
  (check-false (regexp-matches? (regexp "(?s).") (string-append (nl) (nl))))
  (check-true (regexp-matches? (regexp "(?s)(?i)AB(?-i)cd") "abcd"))
  (check-false (regexp-matches? (regexp "(?s)(?i)AB(?-i)cd") "abCD")))

;;; ---------------------------------------------------------------------------
;;; The printer writes the flags back, and reading them again gives the pattern

(define-test prints-the-flags-back
  (check (regexp->string (regexp "(?i)abc(?-i)def")) "(?i:abc(?-i:def))")
  (check (regexp->string (regexp "(?s).")) "(?s:.)")
  (check (regexp->string (regexp "(?s:a.b)")) "(?s:a.b)")
  (check (regexp->string (regexp "(?i:(?-i:a))")) "(?i:(?-i:a))")
  (check (regexp->string (regexp (regexp->string (regexp "(?i:a(?s:.)(?-i:b))"))))
         "(?i:a(?s:.)(?-i:b))")
  (check-true (regexp-matches? (regexp (regexp->string (regexp "(?s)."))) (nl)))
  (check-false (regexp-matches? (regexp (regexp->string (regexp "a.b")))
                                (string-append "a" (nl) "b"))))

;;; ---------------------------------------------------------------------------
;;; A flag the reader does not have is an error that says so

(define-test bad-flags-say-so
  (check-error (regexp "(?q)a") "unsupported group syntax")
  (check-error (regexp "(?-q)a") "unsupported group syntax")
  ;; (?-s) has no meaning here, so it is not read as one.
  (check-error (regexp "(?-s)a") "unsupported group syntax")
  (check-error (regexp "(?i") "unsupported group syntax")
  (check-error (regexp "(?s") "unsupported group syntax"))
