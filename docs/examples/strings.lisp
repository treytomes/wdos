;;; strings.lisp -- strings and characters
;;;
;;; Load it at the prompt with (load "/usr/examples/strings.lisp"). display shows
;;; a string's text; write shows it as you would type it, quotes and all.

(define line "  the quick brown fox  ")

(write (string-trim line)) (newline)
(write (string-upcase (string-trim line))) (newline)

;; Splitting on a character, and joining back with another string.
(define words (string-split (string-trim line) #\space))
(write words) (newline)
(display (string-join (reverse words) " ")) (newline)

;; Finding text: string-index answers where a character is, string-search
;; where a pattern is in a string (the string first), and both answer #f when
;; it is not there.
(write (list (string-index "wdos" #\o) (string-search "the quick brown fox" "fox")
             (string-search "the quick brown fox" "cat")))
(newline)
(write (list (string-prefix? "the" "the fox") (string-suffix? "fox" "the fox"))) (newline)

;; Numbers to text and back.
(write (string->number "42")) (newline)
(write (string-append "answer: " (number->string 42))) (newline)
(write (string->number "forty-two")) (newline)

;; A string is a sequence of characters.
(write (string->list "abc")) (newline)
(write (map char-upcase (string->list "abc"))) (newline)
(write (list (char-alphabetic? #\a) (char-numeric? #\7) (char->integer #\A))) (newline)

;; with-output-to-string gathers whatever its procedure displays into one
;; string, which is often easier than appending pieces.
(define (row name score)
  (with-output-to-string
    (lambda () (display name) (display ": ") (display score))))
(write (row "ada" 36)) (newline)

;;; It prints:
;;;
;;;   "the quick brown fox"
;;;   "THE QUICK BROWN FOX"
;;;   ("the" "quick" "brown" "fox")
;;;   fox brown quick the
;;;   (2 16 #f)
;;;   (#t #t)
;;;   42
;;;   "answer: 42"
;;;   #f
;;;   (#\a #\b #\c)
;;;   (#\A #\B #\C)
;;;   (#t #t 65)
;;;   "ada: 36"
