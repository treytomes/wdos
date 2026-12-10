;;; Sessions: each line is compiled into a module of its own, linked against
;;; the runtime's module and the lines before it, and run, as the prompt will
;;; run them (TODO.md, E7). The output is compared with the reference
;;; evaluator's, evaluating the same lines one by one. Every line of a session
;;; is one prompt line.

;;; definitions cross from line to line
(define x 41)
(define (inc n) (+ n 1))
(write (inc x))
(set! x 1)
(write x)

;;; a macro defined on one line is used on the next
(define-syntax swap! (syntax-rules () ((_ a b) (let ((t a)) (set! a b) (set! b t)))))
(define a 1)
(define b 2)
(swap! a b)
(write (list a b))
(define-macro (twice e) `(begin ,e ,e))
(twice (display "x"))

;;; symbols are the runtime's: a line's quoted symbol is eq? to one made
(write (eq? 'sym (string->symbol "sym")))
(define s 'later)
(write (eq? s (string->symbol "later")))
(write (eq? (read (open-input-string "later")) s))

;;; an error ends its line, and the next line goes on
(car '())
zork
(write 'after)
(error "custom" 1 2)
(write (guard (e (#t (condition-report e))) (raise 'oops)))

;;; a redefined runtime name is the session's, and the runtime keeps its own
(define (car p) 'mine)
(write (car '(1 2)))
(write (cadr '(1 2)))
(write (list 1 2))

;;; a variable defined after a procedure that uses it
(define (later-user) later-defined)
(later-user)
(define later-defined 'now)
(write (later-user))

;;; a restart offered on one line is gone on the next
(write (restart-case (invoke-restart 'use-value 5) (use-value (v) (* v 2))))
(write (compute-restarts))

;;; parameters, ports and hash tables keep their state between lines
(define p (make-parameter 1))
(write (parameterize ((p 2)) (p)))
(write (p))
(define port (open-output-string))
(write 'one port)
(write 'two port)
(write (get-output-string port))
(define t (make-hash-table))
(hash-table-set! t 'k 1)
(hash-table-update! t 'k (lambda (v) (+ v 1)))
(write (hash-table->alist t))

;;; a line that does not compile is an error when it runs, and the session goes on
(let ((x)) x)
(write 'still-here)

;;; closures made on one line are called on another
(define (counter) (let ((n 0)) (lambda () (set! n (+ n 1)) n)))
(define c (counter))
(c)
(write (list (c) (c)))
