;;; regex-test-13-digit-and-space.lisp -- TODO-REGEX.md, task 14: Unicode's
;;; digits and spaces
;;;
;;; `digit` and `\d` are the decimal digits of every script, and `space` and
;;; `\s` are the white space the reference evaluator calls one, since the
;;; classes ask `char-numeric?` and `char-whitespace?`, whose answers now cover
;;; every code point in both evaluators. A pattern's `[0-9]` stays the ASCII
;;; ten, and `[:blank:]` stays space and tab.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-13-digit-and-space.lisp")
;;;   (run-tests)

(require 'regex)

(define (ch code) (integer->char code))
(define (text-of . codes) (list->string (map integer->char codes)))
(define (matches? pattern text) (regexp-matches? (regexp pattern) text))

;;; ---------------------------------------------------------------------------
;;; The decimal digits of every script

(define-test the-digit-class-reaches-every-script
  ;; ٤ Arabic-Indic (1636), ४ Devanagari (2412), ๔ Thai (3668), ４ fullwidth
  ;; (65300), ৪ Bengali (2536).
  (check-true (matches? "^\\d$" (text-of 1636)))
  (check-true (matches? "^\\d$" (text-of 2412)))
  (check-true (matches? "^\\d$" (text-of 3668)))
  (check-true (matches? "^\\d$" (text-of 65300)))
  (check-true (matches? "^\\d$" (text-of 2536)))
  (check-true (matches? "^[[:digit:]]$" (text-of 1636)))
  (check-true (matches? "^[[:digit:]]$" (text-of 65300)))
  (check-true (matches? "^\\d$" "4"))
  (check-false (matches? "^\\d$" "a"))
  (check-false (matches? "^\\d$" (text-of 8555))))

(define-test the-ascii-ten-stay-the-ascii-ten
  (check-true (matches? "^[0-9]+$" "2026"))
  (check-false (matches? "^[0-9]+$" (text-of 1636)))
  (check-false (matches? "^[0-9]+$" (text-of 65300))))

(define-test a-count-of-two-digits-counts-any-script
  (check-true (matches? "^\\d{2}-\\d{2}$" (text-of 1636 1637 45 1638 1639)))
  (check-true (matches? "^\\d{2}$" (text-of 2412 2413)))
  (check-false (matches? "^\\d{2}$" (text-of 2412))))

(define-test a-negated-digit-class-leaves-the-digits-out
  (check-false (matches? "^[^\\d]$" (text-of 1636)))
  (check-true (matches? "^[^\\d]$" "a"))
  (check-false (matches? "^[^[:digit:]]$" (text-of 65300))))

(define-test the-alnum-and-word-classes-take-them
  (check-true (matches? "^[[:alnum:]]$" (text-of 1636)))
  (check-true (matches? "^(\\w)$" (text-of 2412)))
  (check-false (matches? "^(\\w)$" (text-of 8555))))

(define-test the-character-procedures-answer-for-them
  (check-true (char-numeric? (ch 1636)))
  (check-true (char-numeric? (ch 65300)))
  (check-false (char-numeric? (ch 8555)))
  (check-false (char-numeric? #\a))
  ;; digit-value answers for the ASCII ten alone, in both evaluators.
  (check (digit-value #\7) 7)
  (check-false (digit-value (ch 1636))))

;;; ---------------------------------------------------------------------------
;;; Every white space JavaScript calls one

(define-test the-space-class-reaches-every-white-space
  ;; No-break space (160), em space (8195), line separator (8232),
  ;; ideographic space (12288) and a zero width no-break space (65279).
  (check-true (matches? "^\\s$" (text-of 160)))
  (check-true (matches? "^\\s$" (text-of 8195)))
  (check-true (matches? "^\\s$" (text-of 8232)))
  (check-true (matches? "^\\s$" (text-of 12288)))
  (check-true (matches? "^\\s$" (text-of 65279)))
  (check-true (matches? "^[[:space:]]$" (text-of 160)))
  (check-true (matches? "^[[:space:]]$" (text-of 12288)))
  (check-true (matches? "^\\s$" " "))
  (check-true (matches? "^\\s$" (string #\tab))))

(define-test a-zero-width-space-is-not-white-space
  ;; 8203 is zero width space, which is a format character, not a space.
  (check-false (matches? "^\\s$" (text-of 8203)))
  (check-true (matches? "^\\S$" (text-of 8203)))
  (check-false (matches? "^\\S$" (text-of 160))))

(define-test a-blank-is-still-space-and-tab
  (check-true (matches? "^[[:blank:]]$" " "))
  (check-true (matches? "^[[:blank:]]$" (string #\tab)))
  (check-false (matches? "^[[:blank:]]$" (text-of 160)))
  (check-false (matches? "^[[:blank:]]$" (text-of 8195))))

(define-test a-space-is-neither-punctuation-nor-a-graph
  (check-false (matches? "^[[:punct:]]$" (text-of 160)))
  (check-false (matches? "^[[:graph:]]$" (text-of 160)))
  (check-true (matches? "^[[:graph:]]$" (text-of 1636)))
  (check-true (matches? "^[[:punct:]]$" "-")))

(define-test the-character-procedures-answer-for-white-space
  (check-true (char-whitespace? (ch 160)))
  (check-true (char-whitespace? (ch 12288)))
  (check-false (char-whitespace? (ch 8203)))
  (check-false (char-whitespace? (ch 1636))))

(define-test a-line-of-a-file-splits-on-any-white-space
  ;; The runtime trims and splits by the same class.
  (check-true (matches? "^\\s+$" (text-of 160 8195 12288)))
  (check-false (matches? "^\\s+$" (text-of 160 8203 12288))))

(define-test printing-keeps-the-classes-as-they-are
  (check (regexp->string (regexp "^\\d+\\s*$")) "^\\d+\\s*$")
  ;; A set of one class prints as the class's short form.
  (check (regexp->string (regexp "^[[:digit:]]+$")) "^[\\d]+$")
  (check (regexp->string (regexp "^[[:space:]]$")) "^[\\s]$"))
