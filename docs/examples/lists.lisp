;;; lists.lisp -- lists, and association lists as small tables
;;;
;;; Load it at the prompt with (load "/usr/examples/lists.lisp"). A list is the
;;; language's everyday sequence: built with cons and list, taken apart with
;;; car and cdr, and walked with map, filter and fold.

(define primes '(2 3 5 7 11 13))

;; map makes a new list from each element; filter keeps the ones that pass.
(write (map (lambda (p) (* p p)) primes)) (newline)
(write (filter odd? primes)) (newline)

;; fold carries a value along the list: here, a running sum.
(write (fold + 0 primes)) (newline)

;; Building a list from the back, then turning it around, is the usual way to
;; collect results in a loop.
(define (countdown n)
  (let loop ((i 1) (acc '()))
    (if (> i n) acc (loop (+ i 1) (cons i acc)))))
(write (countdown 5)) (newline)
(write (reverse (countdown 5))) (newline)

;; sort takes the list and a test that says which comes first.
(write (sort '(31 4 15 9 26) <)) (newline)
(write (sort '("pear" "fig" "apple") string<?)) (newline)

;; An association list is a list of pairs, (key . value). assoc finds the
;; first pair whose key is equal?; assq compares with eq?, for symbols.
(define stock '((apples . 12) (pears . 0) (figs . 7)))
(write (assq 'figs stock)) (newline)
(write (cdr (assq 'apples stock))) (newline)
(write (assq 'plums stock)) (newline)

;; Pairs whose value matters, kept by filter, their keys by map.
(write (map car (filter (lambda (entry) (> (cdr entry) 0)) stock))) (newline)

;; any and every ask a question of the whole list.
(write (list (any zero? '(3 0 4)) (every positive? '(3 0 4)))) (newline)

;;; It prints:
;;;
;;;   (4 9 25 49 121 169)
;;;   (3 5 7 11 13)
;;;   41
;;;   (5 4 3 2 1)
;;;   (1 2 3 4 5)
;;;   (4 9 15 26 31)
;;;   ("apple" "fig" "pear")
;;;   (figs . 7)
;;;   12
;;;   #f
;;;   (apples figs)
;;;   (#t #f)
