;;; Regular expressions, through lib/regex.lisp: both readers, the engine, the
;;; matches, replacing, splitting and the errors. Each program runs as
;;; core.lisp's do, and prints what the reference evaluator prints.
;;;
;;; A section starts with (require 'regex) because each one is a program of its
;;; own: the compiler puts the library's forms in place, as it does for a load
;;; of a literal path.

;;; the two readers build one pattern, and it prints back as text
(require 'regex)
(define date-text (regexp "(\\d{4})-(\\d{2})-(\\d{2})"))
(write (list (regexp? date-text) (regexp? "(\\d+)") (regexp? 'date)
             (regexp->string date-text)
             (regexp->string (rx (seq (group (between 4 digit)) "-"
                                      (group (between 2 digit)) "-"
                                      (group (between 2 digit)))))
             (regexp->string (regexp "a.b*c[d-f]"))))

;;; a whole string matches, or it does not
(require 'regex)
(define word (regexp "\\b\\w+\\b"))
(write (list (regexp-matches? word "hello") (regexp-matches? word "a hello b")
             (regexp-matches? (regexp "a*") "") (regexp-matches? (regexp "a+") "")
             (regexp-matches? (regexp "(?i)hello") "HeLLo")
             (regexp-matches? (regexp "λ+") "λλ")))

;;; search answers the leftmost match, with its groups and their indexes
(require 'regex)
(define date (regexp "(\\d{4})-(\\d{2})-(\\d{2})"))
(define found (regexp-search date (string-append "due on " "2026-12-13.")))
(write (list (rx-match? found) (rx-match-string found) found))
(write (list (rx-match-start found) (rx-match-end found) (rx-match-count found)
             (map (lambda (n) (rx-match-string found n)) '(1 2 3))
             (rx-match-start found 2) (rx-match-end found 3)))
(write (list (regexp-search date "no date here")
             (regexp-search date "2026-12-13" 1)
             (rx-match-string (regexp-search (regexp "a|ab") "ab"))
             (rx-match-string (regexp-search (regexp "(a)|(b)") "b") 1)
             (rx-match-string (regexp-search (regexp "(a)|(b)") "b") 2)))

;;; every match, and a fold over them, empty matches included
(require 'regex)
(define number (regexp "\\d+"))
(define text "1 plus 22 plus 333")
(write (map rx-match-string (regexp-search-all number text)))
(write (regexp-fold (lambda (m acc) (cons (rx-match-start m) acc)) '() number text))
(write (map rx-match-string (regexp-search-all (regexp "a*") "bab")))
(write (map (lambda (m) (list (rx-match-start m) (rx-match-end m)))
            (regexp-search-all (regexp "a*") "bab")))

;;; replace, replace all, and split
(require 'regex)
(define date (regexp "(\\d{4})-(\\d{2})-(\\d{2})"))
(define lines "on 2026-12-13 and on 2027-01-02")
(write (list (regexp-replace date "\\3/\\2/\\1" lines)
             (regexp-replace-all date "\\3/\\2/\\1" lines)
             (regexp-replace-all date "[&]" lines)
             (regexp-replace-all (regexp "\\s+") " " "  a \t b  ")))
(write (list (regexp-split (regexp ",") "a,b,,c") (regexp-split (regexp " ") "  a  b ")
             (regexp-split (regexp "a*") "bab")))

;;; a quoted text matches only itself, and a filter reads lines with a pattern
(require 'regex)
(define (grep re lines) (filter (lambda (line) (regexp-search re line)) lines))
(define lines '("the cat sat" "a dog barked" "cat and dog" "a.b" "axb"))
(write (grep (regexp "\\bcat\\b") lines))
(write (grep (regexp (regexp-quote "a.b")) lines))
(write (list (regexp-quote "a.b*c") (regexp->string (regexp (regexp-quote "a.b*c")))))

;;; a pattern that could take hours answers at once, and a mistake says why
(require 'regex)
(write (regexp-matches? (regexp "(a*)*b") (make-string 2000 #\a)))
(write (regexp-matches? (regexp "(a|aa)+$") (string-append (make-string 500 #\a) "b")))
(guard (e (#t (display (condition-report e)) (newline))) (regexp "a**"))
(guard (e (#t (display (condition-report e)) (newline))) (regexp "(a"))
(guard (e (#t (display (condition-report e)) (newline))) (regexp "[z-a]"))
(guard (e (#t (display (condition-report e)) (newline))) (regexp "a{5000}"))
(guard (e (#t (display (condition-report e)) (newline))) (regexp-search "not a pattern" "x"))
(guard (e (#t (display (condition-report e)) (newline))) (rx-match-string 42))
