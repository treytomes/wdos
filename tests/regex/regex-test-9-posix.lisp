;;; regex-test-9-posix.lisp -- TODO-REGEX.md, the next stage, task 9: POSIX
;;; classes in brackets
;;;
;;; A set can hold a POSIX class, as another tool's pattern writes one:
;;; [[:alpha:]], [[:digit:]], [[:space:]] and the rest, negated with [^...],
;;; and beside a range or a character. A class is a named class the engine
;;; already knows, so the engine does not change; the reader and the printer do.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-9-posix.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; Each class matches the characters POSIX says it does, and no others

(require 'regex)

;; The two characters a single line cannot hold in a string literal here.
(define (tab) (string #\tab))
(define (nl) (string #\newline))

(define-test alpha-and-alnum
  (check-true (regexp-matches? (regexp "[[:alpha:]]") "a"))
  (check-true (regexp-matches? (regexp "[[:alpha:]]") "λ"))
  (check-false (regexp-matches? (regexp "[[:alpha:]]") "7"))
  (check-false (regexp-matches? (regexp "[[:alpha:]]") " "))
  (check-true (regexp-matches? (regexp "[[:alnum:]]") "7"))
  (check-true (regexp-matches? (regexp "[[:alnum:]]") "a"))
  (check-false (regexp-matches? (regexp "[[:alnum:]]") "-")))

(define-test digit
  (check-true (regexp-matches? (regexp "[[:digit:]]") "7"))
  (check-false (regexp-matches? (regexp "[[:digit:]]") "a"))
  (check-false (regexp-matches? (regexp "[[:digit:]]") " ")))

(define-test upper-and-lower
  (check-true (regexp-matches? (regexp "[[:upper:]]") "A"))
  (check-false (regexp-matches? (regexp "[[:upper:]]") "a"))
  (check-false (regexp-matches? (regexp "[[:upper:]]") "1"))
  (check-true (regexp-matches? (regexp "[[:lower:]]") "a"))
  (check-false (regexp-matches? (regexp "[[:lower:]]") "A")))

(define-test space-blank-and-cntrl
  (check-true (regexp-matches? (regexp "[[:space:]]") " "))
  (check-true (regexp-matches? (regexp "[[:space:]]") (tab)))
  (check-true (regexp-matches? (regexp "[[:space:]]") (nl)))
  (check-false (regexp-matches? (regexp "[[:space:]]") "a"))
  (check-true (regexp-matches? (regexp "[[:blank:]]") " "))
  (check-true (regexp-matches? (regexp "[[:blank:]]") (tab)))
  (check-false (regexp-matches? (regexp "[[:blank:]]") (nl)))
  (check-true (regexp-matches? (regexp "[[:cntrl:]]") (tab)))
  (check-true (regexp-matches? (regexp "[[:cntrl:]]") (nl)))
  (check-false (regexp-matches? (regexp "[[:cntrl:]]") "a")))

(define-test punct-graph-print-and-xdigit
  (check-true (regexp-matches? (regexp "[[:punct:]]") "!"))
  (check-false (regexp-matches? (regexp "[[:punct:]]") "a"))
  (check-false (regexp-matches? (regexp "[[:punct:]]") " "))
  (check-true (regexp-matches? (regexp "[[:graph:]]") "!"))
  (check-false (regexp-matches? (regexp "[[:graph:]]") " "))
  (check-true (regexp-matches? (regexp "[[:print:]]") " "))
  (check-false (regexp-matches? (regexp "[[:print:]]") (tab)))
  (check-true (regexp-matches? (regexp "[[:xdigit:]]") "f"))
  (check-true (regexp-matches? (regexp "[[:xdigit:]]") "F"))
  (check-true (regexp-matches? (regexp "[[:xdigit:]]") "0"))
  (check-false (regexp-matches? (regexp "[[:xdigit:]]") "g")))

;;; ---------------------------------------------------------------------------
;;; A class beside the rest of a set, and a set that takes one back

(define-test negated-and-beside-other-items
  (check-true (regexp-matches? (regexp "[^[:alpha:]]") "7"))
  (check-false (regexp-matches? (regexp "[^[:alpha:]]") "a"))
  (check-true (regexp-matches? (regexp "[[:digit:]a-f]") "3"))
  (check-true (regexp-matches? (regexp "[[:digit:]a-f]") "c"))
  (check-false (regexp-matches? (regexp "[[:digit:]a-f]") "g"))
  (check-true (regexp-matches? (regexp "[[:alpha:]_]") "_"))
  (check-true (regexp-matches? (regexp "[[:alpha:][:digit:]]") "7"))
  (check-false (regexp-matches? (regexp "[[:alpha:][:digit:]]") "-"))
  ;; In a pattern, a class is one character, as any other set is.
  (check-true (regexp-matches? (regexp "[[:alpha:]][[:digit:]]") "a1"))
  (check-false (regexp-matches? (regexp "[[:alpha:]][[:digit:]]") "1a"))
  (check (rx-match-string (regexp-search (regexp "(?<word>[[:alpha:]]+)") "ab 12") 'word)
         "ab"))

(define-test a-literal-bracket-still-reads
  (check-true (regexp-matches? (regexp "[[a]") "["))
  (check-true (regexp-matches? (regexp "[[a]") "a"))
  (check-false (regexp-matches? (regexp "[[a]") "b")))

;;; ---------------------------------------------------------------------------
;;; The printer writes a class back as a class, so a pattern reads back the same

(define-test prints-a-class-back
  (check (regexp->string (regexp "[[:alpha:]]")) "[[:alpha:]]")
  (check (regexp->string (regexp "[[:alnum:]_]")) "[[:alnum:]_]")
  (check (regexp->string (regexp "a[[:alpha:]]b")) "a[[:alpha:]]b")
  (check (regexp->string (regexp "[^[:alpha:]]")) "[^[:alpha:]]")
  ;; The short escapes keep their short form, and read back to the same class.
  (check (regexp->string (regexp "[[:digit:]]")) "[\\d]")
  (check (regexp->string (regexp (regexp->string (regexp "[[:alpha:]]"))))
         "[[:alpha:]]")
  (check-true (regexp-matches? (regexp (regexp->string (regexp "[[:digit:]]"))) "5"))
  (check-true (regexp-matches? (regexp (regexp->string (regexp "[[:punct:]]"))) "!")))

;;; ---------------------------------------------------------------------------
;;; A class the library does not have, or one that is not closed, is an error

(define-test bad-classes-say-why
  (check-error (regexp "[[:foo:]]") "unknown class \"foo\"")
  (check-error (regexp "[[:x9:]]") "unknown class")
  (check-error (regexp "[[:alpha]]") "bad class")
  (check-error (regexp "[[:]]") "bad class")
  (check-error (regexp "[[:alpha:]") "unclosed [")
  (check-error (regexp "[[:alpha") "unclosed class"))
