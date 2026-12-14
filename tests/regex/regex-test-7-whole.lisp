;;; regex-test-7-whole.lisp -- TODO-REGEX.md, section 7: the whole system
;;;
;;; The other six parts test one stage each. This part uses the library the way
;;; a program does: a filter for the shell, a numbered grep, a date parser, a
;;; tokenizer and one pattern that uses several features at once. When this
;;; part passes with the rest, the library is ready to move into wdos.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-7-whole.lisp")
;;;   (run-tests)

;;; The two procedures a shell command is built from: the lines a pattern
;;; finds, and those lines with their numbers.

(require 'regex)

(define (lines-matching re text)
  (filter (lambda (line) (regexp-search re line))
          (string-split text #\newline)))

(define (grep-lines re text)
  (let loop ((lines (string-split text #\newline)) (n 1) (out '()))
    (cond ((null? lines) (reverse out))
          ((regexp-search re (car lines))
           (loop (cdr lines) (+ n 1) (cons (cons n (car lines)) out)))
          (else (loop (cdr lines) (+ n 1) out)))))

(define (match-strings re text)
  (map (lambda (m) (rx-match-string m)) (regexp-search-all re text)))

(define-test shell-filter
  (check (lines-matching (regexp "^#") "# a\ncode\n# b") '("# a" "# b"))
  (check (length (lines-matching (regexp "\\.lisp$") "a.lisp\nb.txt\nc.lisp")) 2)
  (check (lines-matching (regexp "\\bTODO\\b") "TODO x\nTODOS\nx TODO") '("TODO x" "x TODO"))
  (check (lines-matching (regexp "(?i)error") "Error: x\nok\nERROR 2") '("Error: x" "ERROR 2")))

(define-test grep-with-line-numbers
  (check (grep-lines (regexp "TODO") "a\nTODO b\nc\nTODO d")
         '((2 . "TODO b") (4 . "TODO d")))
  (check (grep-lines (regexp "z") "a\nb") '())
  (check (match-strings (regexp "\\w+") "a bb ccc") '("a" "bb" "ccc"))
  (check (match-strings (regexp "\\d+") "none") '()))

;;; A date, read with groups

(define (date-parts text)
  (let ((m (regexp-search
            (rx (seq bos (group (between 4 digit)) "-"
                     (group (between 2 digit)) "-"
                     (group (between 2 digit)) eos))
            text)))
    (if m
        (list (rx-match-string m 1) (rx-match-string m 2) (rx-match-string m 3))
        #f)))

(define-test date-parser
  (check (date-parts "2026-12-13") '("2026" "12" "13"))
  (check (date-parts "2026-12-13 ") #f)
  (check (date-parts "13-12-2026") #f)
  (check (date-parts "2026-1-3") #f))

;;; The words, numbers and signs of a small language, in order

(define-test tokenizer
  (check (reverse (regexp-fold (lambda (m acc) (cons (rx-match-string m) acc))
                               '() (regexp "[a-z]+|[0-9]+|[-+*/]") "x1+ 2y"))
         '("x" "1" "+" "2" "y"))
  (check (map (lambda (m) (rx-match-string m))
              (regexp-search-all (regexp "[a-z]+|[0-9]+") "a1 b22"))
         '("a" "1" "b" "22")))

;;; One pattern that uses several features at once, and a rewrite of what it
;;; finds

(define-test whole-pattern
  (let ((re (regexp "(?i)^\\s*(\\w+)@([\\w.-]+)\\s*$")))
    (let ((m (regexp-search re "  Ann@Example.COM  ")))
      (check (rx-match-count m) 2)
      (check (rx-match-string m 1) "Ann")
      (check (rx-match-string m 2) "Example.COM")
      (check (rx-match-string m) "  Ann@Example.COM  ")))
  (check (regexp-replace-all (regexp "(\\w+)=(\\w+)") "\\2=\\1" "a=b c=d") "b=a d=c")
  (check (regexp-split (regexp "\\s*[;,]\\s*") " a ; b,c ") '(" a" "b" "c ")))
