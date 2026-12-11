;;; Sessions with lib/compiler/ itself compiled and linked into the session:
;;; each line is typed at the runtime's REPL, which compiles it with that
;;; compiler, and eval compiles its datum the same way (TODO.md, E7). The
;;; output is compared with the reference evaluator's, evaluating the same
;;; lines one by one.

;;; eval of a datum made at run time
(write (eval (list '+ 1 2 3)))
(define (sq x) (* x x))
(write (eval (list 'sq 12)))
(write (map (lambda (e) (eval e)) '((car '(a b)) (sq 3) (string-append "a" "b"))))

;;; eval defines globals that later lines and evals see
(eval '(define counter 10))
(eval '(set! counter (+ counter 1)))
(write counter)
(eval '(define (bump!) (set! counter (* counter 2)) counter))
(write (list (bump!) (eval '(bump!))))

;;; eval of a macro definition, then of its use
(eval '(define-syntax unless2 (syntax-rules () ((_ c e) (if c #f e)))))
(write (eval '(unless2 #f 'ran)))
(define-macro (square-of x) (list '* x x))
(write (list (square-of 7) (eval '(square-of 8))))

;;; an error in an eval is the program's to guard
(write (guard (e (#t (condition-report e))) (eval '(vector-ref (vector 1 2) 5))))
(write (guard (e (#t (condition-report e))) (eval '(undefined-procedure 1))))
(eval '(car 5))
(write 'after)

;;; eval nests, and takes an environment argument, as the reference evaluator's does
(write (eval '(eval '(eval '(* 6 7)))))
(write (eval '(+ 1 1) 'environment))

;;; bignums and the compiler's own hash tables
(write (eval (list '* (expt 2 40) (expt 3 30))))
(define h (make-hash-table))
(hash-table-set! h (list 67108864 'k) 'v)
(write (hash-table-ref/default h (list 67108864 'k) #f))
