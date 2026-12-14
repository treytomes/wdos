;;; regex-test-11-plain.lisp -- TODO-REGEX.md, the next stage, task 11: the
;;; plainest text for a pattern
;;;
;;; regexp->string writes a pattern so that reading it back gives the same
;;; tree. It should write the plainest text that does: a character gets a
;;; backslash only where the reader would otherwise take it as syntax, so a
;;; date prints as 2026-12-13 rather than 2026\\-12\\-13.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-11-plain.lisp")
;;;   (run-tests)

(require 'regex)

;; A pattern from its printed text, and that text.
(define (printed text) (regexp->string (regexp text)))

;; ---------------------------------------------------------------------------
;; The characters that need no escape print as they stand

(define-test a-dash-is-a-character-outside-a-set
  (check (printed "a-b") "a-b")
  (check (printed "2026-12-13") "2026-12-13")
  (check (printed "a-b-c-") "a-b-c-")
  (check-true (regexp-matches? (regexp (printed "a-b")) "a-b"))
  (check-false (regexp-matches? (regexp (printed "a-b")) "ab"))
  (check-false (regexp-matches? (regexp (printed "a-b")) "a"))
  ;; Outside a set it is not a range: the pattern has three characters.
  (check (string-length (printed "a-b")) 3))

(define-test the-rest-of-the-ordinary-marks-print-plain
  (check (printed "a#b") "a#b")
  (check (printed "a]b") "a]b")
  (check (printed "a}b") "a}b")
  (check (printed "a#b]c}d") "a#b]c}d")
  (check (printed "a:b=c!<d>e") "a:b=c!<d>e")
  (check (printed "50% & more") "50% & more"))

;; Every punctuation mark that needs no escape, one at a time: the text comes
;; back, and the pattern still matches only that character.
(define-test every-plain-mark-round-trips
  (for-each
   (lambda (c)
     (let* ((text (string c))
            (text-of (regexp->string (regexp (regexp-quote text)))))
       (check text-of text)
       (check-true (regexp-matches? (regexp text-of) text))
       (check-false (regexp-matches? (regexp text-of) "z"))))
   (string->list "!#%&',-/:;<=>@_`~]}")))

;;; ---------------------------------------------------------------------------
;;; The characters the reader takes as syntax keep their backslash

(define-test the-syntax-characters-stay-escaped
  (for-each
   (lambda (c)
     (let* ((text (string c))
            (text-of (regexp->string (regexp (regexp-quote text)))))
       ;; Two characters: the backslash and the character itself.
       (check (string-length text-of) 2)
       (check-true (regexp-matches? (regexp text-of) text))
       (check-false (regexp-matches? (regexp text-of) "z"))))
   (string->list ".*+?()[{|^$\\")))

(define-test the-escaped-forms-print-as-they-read
  (check (printed "a\\.b") "a\\.b")
  (check (printed "a\\*b") "a\\*b")
  (check (printed "a\\+b") "a\\+b")
  (check (printed "a\\?b") "a\\?b")
  (check (printed "a\\(b\\)") "a\\(b\\)")
  (check (printed "a\\[b") "a\\[b")
  (check (printed "a\\{b") "a\\{b")
  (check (printed "a\\|b") "a\\|b")
  (check (printed "a\\^b") "a\\^b")
  (check (printed "a\\$b") "a\\$b")
  (check (printed "a\\\\b") "a\\\\b"))

;;; ---------------------------------------------------------------------------
;;; A set keeps the escapes its own rules need, and a range prints as a range

(define-test sets-keep-their-own-escapes
  (check (printed "[\\-]") "[\\-]")
  (check (printed "[]]") "[\\]]")
  (check (printed "[a-z]") "[a-z]")
  (check (printed "[^a-z]") "[^a-z]")
  (check (printed "[\\^]") "[\\^]")
  (check-true (regexp-matches? (regexp (printed "[\\-]")) "-"))
  (check-false (regexp-matches? (regexp (printed "[\\-]")) "a"))
  (check-true (regexp-matches? (regexp (printed "[]]")) "]"))
  (check-true (regexp-matches? (regexp (printed "[a-c]")) "b"))
  (check-false (regexp-matches? (regexp (printed "[a-c]")) "d")))

;;; ---------------------------------------------------------------------------
;;; The patterns the library is for print plainly, and read back to themselves

(define-test a-date-prints-without-its-dashes-escaped
  (check (printed "(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})")
         "(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})")
  (let* ((re (regexp "(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})"))
         (again (regexp (regexp->string re))))
    (check-true (regexp-matches? again "2026-12-14"))
    (check (rx-match-string (regexp-search again "2026-12-14") 'month) "12")))

(define-test quoting-then-printing-gives-the-plain-text
  (check (regexp->string (regexp (regexp-quote "a-b#c]d"))) "a-b#c]d")
  (check (regexp->string (regexp (regexp-quote "a.b"))) "a\\.b")
  (check (regexp->string (regexp (regexp-quote "2026-12-14"))) "2026-12-14")
  (check-true (regexp-matches? (regexp (regexp->string (regexp (regexp-quote "2026-12-14"))))
                               "2026-12-14")))

;; Printing a pattern and reading it back does not change the printing: the
;; printer has one answer for each tree.
(define-test printing-twice-changes-nothing
  (for-each
   (lambda (text)
     (check (printed (printed text)) (printed text)))
   '("a-b" "a\\.b" "a\\\\b" "(ab)+|c" "[a-z]\\d{2}" "(?<x>a)-(?<y>b)"
     "(?i)a(?-i)b" "(?s)." "[[:alpha:]]" "a{2,3}?" "\\bfoo\\b")))
