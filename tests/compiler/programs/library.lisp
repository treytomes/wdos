;;; The runtime's lists, characters, strings and vectors, with the reference
;;; evaluator's checks and words. Each program runs as core.lisp's do.

;;; the c[ad]r names carry their own name into their errors
(write (list (caddr '(1 2 3)) (cdadr '(1 (2 3))) (cadddr '(1 2 3 4))))
(guard (e (#t (display (condition-report e)))) (caddr '(1 2)))

;;; a list argument is checked whole, and an index is an index
(guard (e (#t (display (condition-report e)) (newline))) (map car '((1) . 2)))
(guard (e (#t (display (condition-report e)) (newline))) (length '(1 2 . 3)))
(guard (e (#t (display (condition-report e)) (newline))) (list-ref '(a b) 2))
(guard (e (#t (display (condition-report e)))) (list-tail '(a b) -1))

;;; an optional argument too many is an arity error
(guard (e (#t (display (condition-report e)))) (delete 1 '(1 2) eq? 'extra))

;;; SRFI 1's procedures, over one list and several
(define (pair-up a b c) (cons (list a b) c))
(write (list (filter odd? '(1 2 3 4 5)) (remove odd? '(1 2 3)) (delete 'b '(a b c b))
             (delete-duplicates '(a b a c)) (alist-delete 'a '((a . 1) (b . 2) (a . 3)))
             (fold pair-up '() '(a b c) '(1 2 3)) (reduce + 0 '(1 2 3)) (find even? '(1 4 5))
             (any (lambda (x y) (and (> x y) x)) '(1 5 2) '(2 3 4))
             (every < '(1 2) '(2 3)) (iota 4 1 2) (append-map list '(1 2)) (filter-map (lambda (x) (and (odd? x) (* x x))) '(1 2 3))))

;;; sort is stable, over a list or a vector
(write (sort '((b . 1) (a . 2) (b . 0) (a . 1)) (lambda (x y) (string<? (symbol->string (car x)) (symbol->string (car y))))))
(write (sort (vector 3 1 2) <))

;;; characters: comparison, case and classes
(write (list (char<? #\a #\b #\c) (char-ci=? #\a #\A) (char-upcase #\ä) (char-downcase #\Λ)
             (char-alphabetic? #\é) (char-numeric? #\7) (char-whitespace? #\tab) (digit-value #\8)))

;;; strings: ranges, searches and splits
(write (list (substring "hello" 1 3) (string-copy "hello" 2) (string->list "abc" 1)
             (string-index "hello" #\l) (string-search "hello" "lo") (string-prefix? "he" "hello")
             (string-suffix? "lo" "hello") (string-trim "  x y  ") (string-join '("a" "b") ", ")
             (string-split "a,b,,c" #\,) (string-split "  a  b ") (string-upcase "grüße")
             (string<? "abc" "abd" "b") (string=? "a" "a" "b") (number->string 255 16)))
(guard (e (#t (display (condition-report e)))) (substring "hello" 2 9))

;;; string->symbol interns: the symbol the program names, or one made once
(write (list (eq? (string->symbol "hello") 'hello) (eq? (string->symbol "fresh") (string->symbol "fresh"))))

;;; literals are immutable, as in the reference evaluator; copies are not
(guard (e (#t (display (condition-report e)) (newline))) (vector-set! #(1 2) 0 9))
(guard (e (#t (display (condition-report e)) (newline))) (string-set! "ab" 0 #\x))
(guard (e (#t (display (condition-report e)) (newline))) (string-set! (symbol->string 'abc) 0 #\x))
(define v (vector-copy #(1 2 3)))
(vector-fill! v 0 1)
(define s (string-copy "abc"))
(string-set! s 0 #\λ)
(write (list v s (make-vector 2)))

;;; vectors: ranges, append, map
(write (list (vector->list #(1 2 3 4) 1 3) (subvector #(1 2 3) 1 2) (vector-append #(1) #(2 3))
             (vector-map (lambda (x) (* x x)) #(1 2 3)) (list->array '(1 2))))
(guard (e (#t (display (condition-report e)))) (vector-ref #(1 2) 2))

;;; characters of one code are eq?, wherever each was made
(define h (make-hash-table eq?))
(hash-table-set! h (string-ref "a/" 1) 'slash)
(write (list (eq? (string-ref "a/" 1) #\/) (eq? #\a (integer->char 97))
             (eq? (string-ref "x" 0) (string-ref "x" 0)) (eq? #\a #\b)
             (memq #\b (string->list "abc")) (assq #\c '((#\a . 1) (#\c . 3)))
             (hash-table-ref/default h #\/ 'missing)))
