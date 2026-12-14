;;; conditions.lisp -- errors, guard, and restarts
;;;
;;; Load it at the prompt with (load "/usr/examples/conditions.lisp"). Chapter 6
;;; of the manual shows the break loop, where an error you did not catch
;;; stops; this shows a program catching its own.

;; guard catches a condition raised in its body. Its clauses are like cond's:
;; the first whose test is true answers for the whole guard.
(define (safe-divide a b)
  (guard (e ((error-object? e)
             (display "refused: ") (display (error-object-message e)) (newline)
             #f))
    (if (= b 0) (error "cannot divide by zero" a) (/ a b))))
(write (safe-divide 10 4)) (newline)
(write (safe-divide 1 0)) (newline)

;; condition-report is the whole message, irritants included, as the prompt
;; would print it.
(write (guard (e (#t (condition-report e))) (car '()))) (newline)
(write (guard (e (#t (condition-report e))) (vector-ref (vector 1 2) 5))) (newline)

;; raise can raise any value, not only an error; guard sees it as it was.
(write (guard (e ((symbol? e) (list 'got e))) (raise 'stop))) (newline)

;; A restart is a way to carry on that the code raising the error offers,
;; and the code handling it chooses. Here a parser offers use-value, and the
;; handler takes it, so a bad entry becomes 0 instead of ending the run.
(define (parse-entry text)
  (restart-case
   (or (string->number text) (error "not a number:" text))
   (use-value (v) v)))

(define (parse-all texts)
  (with-exception-handler
   (lambda (e) (invoke-restart (find-restart 'use-value) 0))
   (lambda () (map parse-entry texts))))
(write (parse-all '("12" "x" "30"))) (newline)

;;; It prints:
;;;
;;;   5/2
;;;   refused: cannot divide by zero
;;;   #f
;;;   "car: not a pair: ()"
;;;   "vector-ref: index 5 out of range for a vector of length 2"
;;;   (got stop)
;;;   (12 0 30)
