;;; Core programs the compiler (lib/compiler/compile.lisp) must run as the reference
;;; evaluator runs them. tools/paces-wasm.mjs compiles each one with the
;;; runtime, runs the module, and compares what it prints, an unhandled error
;;; included, with the reference evaluator's output for the same text.
;;;
;;; Each program starts at a line ";;; <name>" and runs to the next one. A
;;; name followed by [gap: <reason>] is a known difference: the pace reports
;;; it as skipped, with the reason, until the compiler closes it.

;;; a counter closes over a variable it assigns
(define (make-counter) (let ((n 0)) (lambda () (set! n (+ n 1)) n)))
(define c (make-counter))
(c) (c)
(display (c)) (newline)

;;; a self tail call, a million deep
(define (loop n acc) (if (= n 0) acc (loop (- n 1) (+ acc 1))))
(display (loop 1000000 0))

;;; a mutual tail call, a million deep
(define (ev? n) (if (= n 0) #t (od? (- n 1))))
(define (od? n) (if (= n 0) #f (ev? (- n 1))))
(display (ev? 1000001))

;;; a tail call through apply, a million deep
(define (down n) (if (= n 0) 'done (apply down (list (- n 1)))))
(display (down 1000000))

;;; a tail call through a closure, a million deep
(define (make-loop k) (lambda (n) (if (= n 0) k ((make-loop k) (- n 1)))))
(display ((make-loop 'finished) 1000000))

;;; a named let, a million deep
(display (let count ((i 0)) (if (= i 1000000) i (count (+ i 1)))))

;;; write prints every kind of value this slice has
(write (list 1 "two" #\a 'sym (vector 1 2) '(a . b) (if #f #f) car (lambda (x) x)))

;;; rest parameters, short and past the fourth argument
(define (f a . rest) (list a rest))
(write (f 1))
(write (f 1 2 3 4 5 6 7))

;;; apply spreads a list into the four parameters and the vector
(write (apply + '(2 3)))
(write (apply + '(1 2 3 4 5 6 7 8 9 10)))

;;; map and for-each over one list
(write (map (lambda (x) (* x x)) '(1 2 3)))
(for-each (lambda (x) (display (+ x 1))) '(1 2))

;;; map over two lists is an arity error, as in cog-lisp
(map (lambda (x y) (* x y)) '(1 2 3) '(4 5 6))

;;; when inside a named let
(let loop ((i 0)) (when (< i 3) (display i) (loop (+ i 1))))

;;; quasiquote with unquote, splicing and nesting
(define x 10)
(write `(1 ,x ,@(list 2 3) (nested ,(+ x 1))))

;;; strings are appended and the smallest fixnum prints
(write (string-append "ab" "cd" (number->string -1073741824)))

;;; car of a number is an error
(write (car 5))

;;; output before an unbound variable is kept
(display "before") (newline)
(undefined-thing)

;;; an anonymous procedure called with too few arguments
((lambda (x) x))

;;; a named procedure called with too many
(define (g x) x)
(g 1 2)

;;; error with irritants of several kinds
(error "bad thing:" 1 "two" 'three)

;;; case and do
(write (case 3 ((1 2) 'low) ((3 4) 'mid) (else 'high)))
(write (do ((i 0 (+ i 1)) (acc '() (cons i acc))) ((= i 5) acc)))

;;; a procedure of rest arguments only, and one of six parameters
(define (count . xs) (length xs))
(write (count 1 2 3 4 5 6 7 8))
(define (h a b c d e f) (list f e d c b a))
(write (h 1 2 3 4 5 6))

;;; let*, letrec and internal definitions
(write (let* ((a 1) (b (+ a 1)))
         (letrec ((ev? (lambda (n) (if (= n 0) #t (od? (- n 1)))))
                  (od? (lambda (n) (if (= n 0) #f (ev? (- n 1))))))
           (list a b (ev? 10)))))
(define (inner) (define a 1) (define (g) (+ a 1)) (g))
(write (inner))

;;; a sum past the fixnum range
(write (+ 1073741823 1))

;;; a product past the fixnum range
(write (* 32768 32768))

;;; equal? on lists, vectors and strings
(write (equal? '(1 (2 #(3 "x"))) (list 1 (list 2 (vector 3 "x")))))

;;; association and membership
(write (assq 'b '((a 1) (b 2))))
(define lst '(3 1 2))
(write (list (length lst) (list-ref lst 2) (list-tail lst 1) (memq 'c '(a b c d)) (member "b" '("a" "b"))))
(write (cond ((assv 2 '((1 . a) (2 . b))) => cdr) (else 'none)))

;;; write escapes a string, and names characters
(write "a\nb\t\"q\" \\")
(write (list #\space #\newline #\x1 #\é))
(display (list "é" #\é))

;;; index errors
(write (vector-ref (vector 1) 5))

;;; string-ref
(write (string-ref "abc" 1))

;;; division by zero
(write (quotient 7 0))

;;; the signs of modulo, remainder and quotient
(write (list (modulo -7 2) (remainder -7 2) (modulo 7 -2) (quotient -7 2)))

;;; adding a string
(write (+ 1 "a"))

;;; reverse, and a generalized set!
(write (reverse '(1 2 3)))
(define v (vector 1 2 3))
(set! (vector-ref v 0) 'z)
(write v)

;;; identity and truth
(write (list (eq? 'a 'a) (eqv? #\a #\a) (eq? '() '()) (not 3)))

;;; lexical scope
(write (let ((x 'outer)) (let ((f (lambda () x))) (let ((x 'inner)) (f)))))
(define (compose f g) (lambda (x) (f (g x))))
(write ((compose car cdr) '(1 2 3)))

;;; comparisons chain
(write (list (< 1 2 3) (< 1 3 2) (>= 3 3 1) (= 2 2 2) (max 1 5 3) (min 4 2 8) (abs -5)))

;;; strings, characters and symbols convert
(write (list->string (list #\a #\b)))
(write (string->list "abc"))
(write (symbol->string 'hello))
(write (vector->list (make-vector 3 'x)))

;;; negation, and a product at the edge of the range
(write (- 5))
(write (* 32767 32767))

;;; pairs are mutable
(write (let ((p (cons 1 2))) (set-car! p 10) (set-cdr! p 20) p))

;;; length of an improper list
(write (length '(1 2 . 3)))

;;; a keyword evaluates to itself, as the standard has it, and is a symbol
(write (list :a (eq? :a ':a) (symbol? :b) (let-syntax ((k (syntax-rules () ((_) :c)))) (k))))

;;; a keyword cannot be defined
(define :x 1)

;;; a keyword cannot be set, even inside a procedure
(define (f) (set! :x 1))
(f)

;;; a keyword cannot be an internal definition
(define (g) (define :y 2) :y)
