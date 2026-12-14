;;; control.lisp -- loops, several values at once, and parameters
;;;
;;; Load it at the prompt with (load "/usr/examples/control.lisp").

;; A named let is a loop: the name is a procedure that starts the next turn.
;; A call in tail position uses no stack, so this runs a million turns.
(write (let loop ((i 0) (sum 0))
         (if (= i 1000000) sum (loop (+ i 1) (+ sum i)))))
(newline)

;; do is the same loop written with its steps beside its variables.
(write (do ((i 0 (+ i 1)) (acc '() (cons (* i i) acc)))
           ((= i 5) (reverse acc))))
(newline)

;; A procedure can answer several values; let-values takes them apart.
(define (min-max xs)
  (values (apply min xs) (apply max xs)))
(let-values (((low high) (min-max '(4 8 1 9 3))))
  (write (list low high)) (newline))

;; call-with-values hands them to a procedure, here list.
(write (call-with-values (lambda () (floor/ 7 2)) list)) (newline)

;; A parameter is a setting that parameterize changes for the duration of
;; its body only, and puts back however the body is left.
(define indent (make-parameter 0))
(define (say text)
  (display (make-string (indent) #\space)) (display text) (newline))
(say "top")
(parameterize ((indent 4))
  (say "inside")
  (parameterize ((indent (+ (indent) 4))) (say "deeper")))
(say "top again")

;; dynamic-wind runs its last procedure however its middle one is left, even
;; by an error; here guard catches the error after the clean-up has run.
(guard (e (#t (display "caught: ") (display (condition-report e)) (newline)))
  (dynamic-wind
   (lambda () (display "open") (newline))
   (lambda () (error "something broke"))
   (lambda () (display "closed") (newline))))

;;; It prints:
;;;
;;;   499999500000
;;;   (0 1 4 9 16)
;;;   (1 9)
;;;   (3 1)
;;;   top
;;;       inside
;;;           deeper
;;;   top again
;;;   open
;;;   closed
;;;   caught: something broke
