;;; regex-test-1-tree.lisp -- TODO-REGEX.md, section 1: the pattern tree, and
;;; reading it
;;;
;;; Nothing here searches a text. This part asks one question: do the two
;;; readers build one tree, and does the printer read back to the same tree?
;;; When these checks pass, the rest of the library has something to compile.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-1-tree.lisp")
;;;   (run-tests)

(require 'regex)

(define-test pattern-is-a-value
  (check-true (regexp? (regexp "abc")))
  (check-true (regexp? (regexp "")))
  (check-false (regexp? "abc"))
  (check-false (regexp? #f)))

;;; ---------------------------------------------------------------------------
;;; Every form in the text table reads. A form that the reader does not know is
;;; an error, so a form that reads at all is a form the reader knows.
;;;
;;; Each pattern is checked by a form built for it, so it reports one line of
;;; its own and the line names the pattern. A pattern that raises fails its own
;;; line, and the patterns after it still run.

(define (check-reads text)
  (eval (list 'check
              (list 'guard '(e (#t 'raised))
                    (list 'regexp? (list 'regexp text)))
              #t)))

(define-test reads-every-text-form
  (for-each
   check-reads
   '("abc" "λ" "." "[abc]" "[^abc]" "[a-z]" "[α-ω]" "[]]" "[a-]"
     "\\d" "\\D" "\\w" "\\W" "\\s" "\\S"
     "a*" "a+" "a?" "a{3}" "a{2,}" "a{0,2}" "a*?" "a+?" "a??" "a{2,3}?"
     "a|b" "(ab)" "(?:ab)" "^a$" "\\A a \\z" "\\bfoo\\B"
     "(?i)abc" "(?i:ab)c" "\\n" "\\t" "\\r" "\\x41" "\\x{3bb}" "a\\.b" "a\\\\b")))

;;; ---------------------------------------------------------------------------
;;; The printer is the reader's other half: printing a pattern and reading it
;;; back must not change the pattern, whatever order the printer chose.

(define (printed-twice text)
  (regexp->string (regexp (regexp->string (regexp text)))))

(define (check-round-trip text)
  (eval (list 'check
              (list 'guard '(e (#t 'raised))
                    (list 'equal? (list 'printed-twice text)
                          (list 'regexp->string (list 'regexp text))))
              #t)))

(define-test printed-form-reads-back
  (for-each
   check-round-trip
   '("abc" "λ" "a|b" "a*" "a+?" "[a-z]" "[^abc]" "\\d" "(ab)+" "(?:ab)+"
     "\\bfoo\\b" "\\x41" "a\\.b" "a\\\\b")))

;;; ---------------------------------------------------------------------------
;;; Quoting: the text becomes a pattern that matches only that text

(define-test quote
  (check (regexp-quote "a.b*c") "a\\.b\\*c")
  (check (regexp-quote "a b") "a b")
  (check (regexp-quote "") "")
  (check-true (regexp? (regexp (regexp-quote "a.b*c")))))

;;; ---------------------------------------------------------------------------
;;; A pattern is small on purpose: a repetition counts at most 1000 times,
;;; because the compiler copies the program that many times.

(define-test repetition-cap
  (check-true (regexp? (regexp "a{1000}")))
  (check-error (regexp "a{1001}") "at most 1000")
  (check-error (regexp "a{1001,}") "at most 1000"))
