;;; The condition protocol, compiled: handlers called where the raise happened,
;;; guard, restarts, dynamic-wind and string ports. Each program runs as
;;; core.lisp's do, against the reference evaluator.

;;; guard catches an error and reports it
(display (guard (e (#t (condition-report e))) (error "bad thing:" 42 "x" 'y)))

;;; guard's clauses: a test, =>, a test alone, and else
(define (try thunk)
  (guard (e ((symbol? e) (list 'symbol e))
            ((and (pair? e) (assq 'code e)) => cdr)
            ((string? e))
            (else (list 'other e)))
    (thunk)))
(write (list (try (lambda () (raise 'boom)))
             (try (lambda () (raise '((code . 7)))))
             (try (lambda () (raise "text")))
             (try (lambda () (raise 12)))
             (try (lambda () 'fine))))

;;; a guard with no matching clause lets the raise go outward
(display (guard (outer (#t (list 'outer outer)))
  (guard (inner ((string? inner) 'inner))
    (raise 'sym))))

;;; error objects: message, irritants, predicates
(guard (e (#t (write (list (error-object? e) (condition? e) (error-object-message e)
                           (error-object-irritants e)))))
  (error "message" 1 '(2 3) "four"))

;;; an error raised by the runtime carries its words in the message
(guard (e (#t (write (list (error-object-message e) (error-object-irritants e)))))
  (vector-ref (vector 1 2) 5))

;;; a raise of a non-condition, uncaught, at the top level
(display "before")
(raise (list 1 2))

;;; with-exception-handler and raise-continuable
(display (with-exception-handler
          (lambda (c) (* c 10))
          (lambda () (+ 1 (raise-continuable 4)))))

;;; a handler returning from a non-continuable raise is an error
(display (guard (e (#t (condition-report e)))
  (with-exception-handler (lambda (c) 'ignored) (lambda () (raise 'oops)))))

;;; a handler runs where the raise happened, with itself removed
(display (guard (e (#t (list 'outer-saw e)))
  (with-exception-handler
   (lambda (c) (raise (list 'wrapped c)))
   (lambda () (raise 'inner)))))

;;; dynamic-wind runs its after on a normal return and on an unwinding
(define trail '())
(define (note x) (set! trail (cons x trail)))
(dynamic-wind (lambda () (note 'in)) (lambda () (note 'body)) (lambda () (note 'out)))
(guard (e (#t (note (list 'caught e))))
  (dynamic-wind (lambda () (note 'in2))
                (lambda () (raise 'escape))
                (lambda () (note 'out2))))
(write (reverse trail))

;;; dynamic-wind's after runs before an uncaught error is reported
(dynamic-wind (lambda () #f)
              (lambda () (car '()))
              (lambda () (display "cleanup") (newline)))

;;; restart-case and invoke-restart
(define (risky x)
  (restart-case (if (< x 0) (error "negative:" x) x)
    (use-zero () 0)
    (use-other (v) (* v 2))))
(write (list (risky 5)
             (with-exception-handler (lambda (c) (invoke-restart 'use-zero)) (lambda () (risky -1)))
             (with-exception-handler (lambda (c) (invoke-restart 'use-other 21)) (lambda () (risky -1)))))

;;; compute-restarts lists the innermost first, and restarts end with their case
(define seen
  (restart-case
   (restart-case (map restart-name (compute-restarts))
     (inner () 1))
   (outer () 2)))
(write (list seen (compute-restarts) (find-restart 'inner)))

;;; an unbound variable offers use-value and store-value
(write (with-exception-handler (lambda (c) (use-value 99)) (lambda () (+ 1 no-such-variable))))
(write (with-exception-handler (lambda (c) (store-value 5)) (lambda () (* 2 later-defined))))
(write later-defined)

;;; an unbound variable's condition has its kind
(write (guard (e (#t (list (%condition-kind? e 'LispUnboundError) (%condition-kind? e 'LispArityError)
                           (error-object-message e))))
  undefined-thing))

;;; an arity error's condition has its kind
(define (two a b) a)
(write (guard (e (#t (list (%condition-kind? e 'LispArityError) (error-object-message e))))
  (two 1)))

;;; invoking a restart that is not active is an error
(define saved-restart #f)
(restart-case (set! saved-restart (find-restart 'later)) (later () 'x))
(invoke-restart saved-restart)

;;; with no restart named so, use-value is an error
(use-value 3)

;;; restart-name and printing restarts and conditions
(restart-case (begin (write (car (compute-restarts))) (display (restart-name (car (compute-restarts)))))
  (my-restart () #f))
(guard (e (#t (write e))) (error "printed condition" 1))

;;; abort with no abort restart ends the run
(display "start")
(abort)
(display "never")

;;; exit ends the run, after dynamic-wind's afters
(dynamic-wind (lambda () #f) (lambda () (display "running") (exit 3)) (lambda () (display " after")))
(display "never")

;;; with-output-to-string and string ports
(define s (with-output-to-string (lambda () (display "a") (write "b") (display 12) (newline))))
(write s)
(define p (open-output-string))
(write 'sym p)
(display " and " p)
(write #\c p)
(write (get-output-string p))
(write (list (current-output-port) p))

;;; a string port grows past its first buffer
(define long (with-output-to-string (lambda () (let loop ((i 0)) (if (< i 100) (begin (display i) (loop (+ i 1))))))))
(write (string-length long))

;;; output resumes on the console after an error inside with-output-to-string
(write (guard (e (#t 'caught)) (with-output-to-string (lambda () (display "lost") (car 1)))))
(display " visible")

;;; a long irritant is cut at 60 characters in a runtime error
(car (make-vector 40 'abc))

;;; error with a non-string message displays it
(error 'my-proc "something" 1)
