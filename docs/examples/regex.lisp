;;; regex.lisp -- regular expressions: a pattern, a match and its groups
;;;
;;; Load it at the prompt with (load "/usr/examples/regex.lisp"). A pattern is
;;; text, as "(\\d{4})-(\\d{2})" reads it, or the same pattern as data, as
;;; (rx (seq ...)) builds it. A search finds the leftmost match, and the match
;;; answers the text it matched, and each group by its number or its name.
;;; The manual's chapter 11 says how the parts fit.

(require 'regex)

;; A pattern, and a search for it in a line of text.
(define date (regexp "(\\d{4})-(\\d{2})-(\\d{2})"))
(define found (regexp-search date "due on 2026-12-13, please"))

(write (rx-match-string found)) (newline)
(write (list (rx-match-string found 1) (rx-match-string found 2) (rx-match-string found 3))) (newline)
(write (list (rx-match-start found) (rx-match-end found) (rx-match-count found))) (newline)

;; A group that did not take part answers #f, which is not the empty text.
(define either (regexp "(a)|(b)"))
(write (list (rx-match-string (regexp-search either "b") 1)
             (rx-match-string (regexp-search either "b") 2))) (newline)

;; Replacing: & is the whole match, and \1 to \9 are the groups.
(write (regexp-replace-all date "\\3/\\2/\\1" "2026-12-13 and 2027-01-02")) (newline)

;; Splitting on a separator, and quoting text that holds pattern characters.
(write (regexp-split (regexp "\\s*,\\s*") "ada, alan , grace")) (newline)
(write (regexp-matches? (regexp (regexp-quote "1+1=2")) "1+1=2")) (newline)

;; A flag turns case off for its part, and every match is found in turn.
(write (map rx-match-string (regexp-search-all (regexp "(?i)fox") "Fox and fox"))) (newline)

;; The data form builds the same pattern the text form reads, and it prints back.
(write (regexp->string (rx (seq (group 'year (between 4 digit)) "-"
                                (group 'month (between 2 digit)))))) (newline)

;; A bad pattern is an error that says what is wrong and where it stopped.
(write (guard (e (#t (condition-report e))) (regexp "a**"))) (newline)

;;; It prints:
;;;
;;;   "2026-12-13"
;;;   ("2026" "12" "13")
;;;   (7 17 3)
;;;   (#f "b")
;;;   "13/12/2026 and 02/01/2027"
;;;   ("ada" "alan" "grace")
;;;   #t
;;;   ("Fox" "fox")
;;;   "(?<year>\\d{4})-(?<month>\\d{2})"
;;;   "regexp: nothing to repeat at position 2 in \"a**\""
