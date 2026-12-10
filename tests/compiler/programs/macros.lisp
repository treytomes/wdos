;;; Macros, compiled: syntax-rules through the shared expander
;;; (lib/compiler/syntax-rules.lisp), hygienic as the reference evaluator's
;;; are, and define-macro. Each program runs as core.lisp's do.

;;; a swap! macro does not capture the user's tmp
(define-syntax swap!
  (syntax-rules () ((_ a b) (let ((tmp a)) (set! a b) (set! b tmp)))))
(define tmp 1)
(define other 2)
(swap! tmp other)
(write (list tmp other))

;;; a macro's if is the global if, even where if is bound
(define-syntax my-or2
  (syntax-rules () ((_ a b) (let ((t a)) (if t t b)))))
(write (let ((if list) (t 5)) (my-or2 #f t)))

;;; derived forms are not captured by local bindings of their keywords
(write (let ((if list) (let 3) (lambda 4)) (and 1 (or #f 2))))

;;; a literal, and the reference evaluator's shadowed-cond test
(define-syntax my-max
  (syntax-rules () ((_ a b) (let ((x a) (y b)) (cond ((> x y) x) (else y))))))
(write (let ((x 1) (y 2) (cond 'shadowed)) (my-max y x)))

;;; ellipses, nested ellipses and a tail after the ellipsis
(define-syntax my-let*
  (syntax-rules ()
    ((_ () body ...) (let () body ...))
    ((_ ((n v) rest ...) body ...) (let ((n v)) (my-let* (rest ...) body ...)))))
(write (my-let* ((a 1) (b (+ a 1)) (c (* b 3))) (list a b c)))
(define-syntax flat
  (syntax-rules () ((_ (a ...) ...) '(a ... ...))))
(write (flat (1 2) (3) (4 5 6)))
(define-syntax last-of
  (syntax-rules () ((_ x ... y) 'y)))
(write (last-of 1 2 3 4))

;;; literals match by meaning: else and => in a user macro
(define-syntax my-if
  (syntax-rules (then else)
    ((_ c then t else e) (if c t e))))
(write (list (my-if #t then 'yes else 'no) (my-if #f then 'yes else 'no)))

;;; a recursive macro and a vector pattern
(define-syntax my-list
  (syntax-rules ()
    ((_) '())
    ((_ x rest ...) (cons x (my-list rest ...)))))
(define-syntax vec-first
  (syntax-rules () ((_ #(a b ...)) 'a)))
(write (list (my-list 1 2 3) (vec-first #(x y z))))

;;; a macro that expands to definitions, at the top level and in a body
(define-syntax define-two
  (syntax-rules () ((_ a b v) (begin (define a v) (define b v)))))
(define-two p q 7)
(define (f)
  (define-two r s 8)
  (+ r s))
(write (list p q (f)))

;;; a macro defined in a body is local to it
(define (g x)
  (define-syntax twice (syntax-rules () ((_ e) (begin e e))))
  (define n 0)
  (twice (set! n (+ n x)))
  n)
(write (g 5))

;;; a macro that defines a macro
(define-syntax define-constant-macro
  (syntax-rules ()
    ((_ name value) (define-syntax name (syntax-rules () ((_) value))))))
(define-constant-macro forty-two 42)
(write (forty-two))

;;; a custom ellipsis
(define-syntax my-list2
  (syntax-rules ::: () ((_ x :::) (list x :::))))
(write (my-list2 1 2 3))

;;; quote in a template gives back symbols, not aliases
(define-syntax quoted
  (syntax-rules () ((_ x) '(x is quoted with tmp))))
(write (quoted hello))

;;; a template with a quasiquote
(define-syntax qq
  (syntax-rules () ((_ x) `(x ,x ,@(list x x)))))
(write (let ((y 3)) (qq y)))

;;; set! of a place through a macro uses the global setter
(define-syntax set-first!
  (syntax-rules () ((_ l v) (set! (car l) v))))
(write (let ((q (list 1 2)))
         (set-first! q 7)
         (let ((car cdr)) (set-first! q 8))
         q))

;;; define-macro builds its expansion with quasiquote
(define-macro (my-unless c . body) `(if ,c #f (begin ,@body)))
(write (list (my-unless #f 1 2) (my-unless #t 1)))

;;; define-macro is not hygienic
(define-macro (with-it e . body) `(let ((it ,e)) ,@body))
(write (with-it (* 6 7) (list it it)))

;;; a define-macro that defines a define-macro
(define-macro (defmac name params . body) `(begin (define-macro (,name . ,params) ,@body) ',name))
(write (defmac add1 (x) `(+ ,x 1)))
(write (add1 41))

;;; guard and restart-case work inside macro templates
(define-syntax safely
  (syntax-rules () ((_ e) (guard (c (#t (list 'failed (condition-report c)))) e))))
(write (let ((guard 1) (list 2)) (safely (car 5))))

;;; a macro used as a variable is an error when the form runs
(define-syntax m0 (syntax-rules () ((_) 0)))
(display "before")
(display m0)
