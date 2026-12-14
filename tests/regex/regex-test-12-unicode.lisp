;;; regex-test-12-unicode.lisp -- TODO-REGEX.md, the next stage, task 12: case
;;; folding past Latin-1
;;;
;;; A pattern's (?i) folds a character by its two cases, and the case
;;; procedures now answer for every code point, so a fold reaches every script:
;;; Armenian, Georgian, Coptic, Cherokee, Glagolitic, Latin Extended-B and the
;;; Greek of the polytonic block, beside the Latin-1, Greek and Cyrillic that
;;; were here before. A character whose capital is two, such as ß's SS, cannot
;;; fold to two, and `string-upcase` is where that one is made.
;;;
;;; The parts agree in both evaluators: the reference folds by JavaScript's
;;; Unicode tables, and the compiled runtime by the tables
;;; `tools/unicode-case.mjs` writes from the same data.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-12-unicode.lisp")
;;;   (run-tests)

(require 'regex)

;; A character from its code, and a string from a list of codes.
(define (ch code) (integer->char code))
(define (text-of . codes) (list->string (map integer->char codes)))

;; The pattern a code makes, with and without the case ignored.
(define (plain code) (string (ch code)))
(define (folded code) (string-append "(?i)" (string (ch code))))

(define (matches? pattern text) (regexp-matches? (regexp pattern) text))

;;; ---------------------------------------------------------------------------
;;; The fold reaches every script

(define-test armenian-letters-fold
  ;; ա (1377) and Ա (1329).
  (check-true (matches? (folded 1377) (plain 1329)))
  (check-true (matches? (folded 1329) (plain 1377)))
  (check-false (matches? (plain 1377) (plain 1329)))
  (check-true (matches? (folded 1377) (plain 1377))))

(define-test coptic-letters-fold
  ;; ⲁ (11393) and Ⲁ (11392).
  (check-true (matches? (folded 11393) (plain 11392)))
  (check-true (matches? (folded 11392) (plain 11393)))
  (check-false (matches? (plain 11392) (plain 11393))))

(define-test cherokee-letters-fold-across-blocks
  ;; Ꭰ (5024), a capital, and its small letter ꭰ (43888), in another block.
  (check-true (matches? (folded 5024) (plain 43888)))
  (check-true (matches? (folded 43888) (plain 5024)))
  (check-false (matches? (plain 43888) (plain 5024))))

(define-test glagolitic-letters-fold
  ;; Ⰱ (11265) and ⰱ (11313).
  (check-true (matches? (folded 11265) (plain 11313)))
  (check-true (matches? (folded 11313) (plain 11265))))

(define-test latin-extended-b-folds-a-titlecase-letter
  ;; Ǆ (452), ǅ (453) and ǆ (454): the two cases of the digraph and its
  ;; titlecase. A character's pattern folds by its own two cases, so the
  ;; titlecase letter, whose cases are Ǆ and ǆ, matches both, and ǆ matches
  ;; Ǆ and ǅ; Ǆ and ǆ are not each other's case, and a fold between them is
  ;; not this stage's.
  (check-true (matches? (folded 454) (plain 452)))
  (check-true (matches? (folded 454) (plain 453)))
  (check-true (matches? (folded 452) (plain 454)))
  (check-true (matches? (folded 453) (plain 453)))
  (check-false (matches? (folded 453) (plain 452)))
  (check-false (matches? (folded 453) (plain 454))))

(define-test greek-polytonic-letters-fold
  ;; ἀ (7936) and Ἀ (7944).
  (check-true (matches? (folded 7936) (plain 7944)))
  (check-true (matches? (folded 7944) (plain 7936))))

(define-test latin-1-greek-and-cyrillic-still-fold
  (check-true (matches? (folded 233) (plain 201)))
  (check-true (matches? "(?i)σ" "Σ"))
  (check-true (matches? "(?i)я" "Я"))
  ;; σ and ς are not each other's case: the fold is the two cases of the
  ;; character the pattern holds, as Scheme's case procedures have them.
  (check-false (matches? "(?i)σ" "ς"))
  (check-false (matches? "(?i)ς" "σ"))
  (check-true (matches? "(?i)ς" "ς")))

;;; ---------------------------------------------------------------------------
;;; The line the stage changes: a character with a case folds, letter or not

(define-test a-roman-numeral-folds
  ;; ⅰ (8560) and Ⅰ (8544) have a case and are not letters, so the fold used to
  ;; stop before them.
  (check-false (char-alphabetic? (ch 8560)))
  (check-true (matches? (folded 8560) (plain 8544)))
  (check-true (matches? (folded 8544) (plain 8560)))
  (check-false (matches? (plain 8560) (plain 8544))))

(define-test a-character-with-no-case-still-matches-only-itself
  ;; × (215) and the Hebrew maqaf (1470) have one case.
  (check-true (matches? (folded 215) (plain 215)))
  (check-false (matches? (folded 215) "X"))
  (check-false (matches? (folded 215) "x"))
  (check-true (matches? (folded 1470) (plain 1470)))
  (check-false (matches? (folded 1470) (plain 1488))))

(define-test a-capital-of-two-does-not-fold
  ;; ß's capital is SS, which one character cannot match.
  (check-true (matches? "(?i)ß" "ß"))
  (check-false (matches? "(?i)ß" "SS"))
  (check-false (matches? "(?i)ß" "ss"))
  (check-false (matches? "(?i)ss" "ß")))

;;; ---------------------------------------------------------------------------
;;; The classes follow the tables

(define-test the-letter-class-reaches-every-script
  (check-true (matches? "^[[:alpha:]]+$" (text-of 1377 1380 1396)))
  (check-true (matches? "^[[:alpha:]]+$" (text-of 11393)))
  (check-true (matches? "^[[:alpha:]]+$" (text-of 43888)))
  (check-false (matches? "^[[:alpha:]]+$" (text-of 1377 32 1380)))
  (check-false (matches? "^[[:alpha:]]+$" (text-of 1470))))

(define-test a-set-folds-a-range-in-any-script
  ;; ա to զ (1377 to 1386), and the capital that belongs there.
  (check-true (matches? "(?i)[ա-զ]" (plain 1329)))
  (check-false (matches? "(?i)[ա-զ]" (plain 1396)))
  (check-false (matches? "[ա-զ]" (plain 1329))))

(define-test the-fold-holds-inside-a-group-and-stops-where-it-says
  (check-true (matches? "(?i:ա)(?-i:Ա)" (text-of 1329 1329)))
  (check-true (matches? "(?i:ա)(?-i:Ա)" (text-of 1377 1329)))
  (check-false (matches? "(?i:ա)(?-i:Ա)" (text-of 1377 1377)))
  (check-true (matches? "(?i:Ա)" (plain 1377))))

(define-test a-named-group-over-another-script-folds
  (let* ((pattern "(?i)(?<letter>ա)(?<rest>.*)")
         (match (regexp-search (regexp pattern) (text-of 1329 32 1380))))
    (check (rx-match-string match 'letter) (plain 1329))
    (check (rx-match-string match 'rest) (text-of 32 1380))))

;;; ---------------------------------------------------------------------------
;;; The case procedures are where the fold gets its answers

(define-test the-case-procedures-answer-for-every-script
  (check (char->integer (char-upcase (ch 1377))) 1329)
  (check (char->integer (char-downcase (ch 1329))) 1377)
  (check (char->integer (char-upcase (ch 11393))) 11392)
  (check (char->integer (char-downcase (ch 5024))) 43888)
  (check (char->integer (char-upcase (ch 43888))) 5024)
  (check (char->integer (char-downcase (ch 8560))) 8560)
  (check (char->integer (char-upcase (ch 8560))) 8544)
  (check (char->integer (char-downcase (ch 215))) 215))

(define-test the-letter-test-answers-for-every-script
  (check-true (char-alphabetic? (ch 1377)))
  (check-true (char-alphabetic? (ch 11393)))
  (check-true (char-alphabetic? (ch 43888)))
  (check-true (char-alphabetic? (ch 1488)))
  (check-false (char-alphabetic? (ch 1470)))
  (check-false (char-alphabetic? (ch 8560))))

;;; ---------------------------------------------------------------------------
;;; Printing keeps another script as it is

(define-test printing-another-script-writes-it-back
  (check (regexp->string (regexp (folded 1377))) (string-append "(?i:" (plain 1377) ")"))
  (check (regexp->string (regexp "(?i)[ա-զ]")) "(?i:[ա-զ])")
  (check-true (matches? (regexp->string (regexp (folded 1329))) (plain 1377))))
