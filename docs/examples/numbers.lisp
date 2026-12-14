;;; numbers.lisp -- exact integers of any size, fractions, and floats
;;;
;;; Load it at the prompt with (load "/usr/examples/numbers.lisp"). An integer is
;;; exact however large it grows, and dividing two integers gives an exact
;;; fraction rather than rounding. A number with a decimal point is a float.

(define (factorial n)
  (if (= n 0) 1 (* n (factorial (- n 1)))))
(write (factorial 30)) (newline)
(write (expt 2 100)) (newline)

;; Fractions stay exact, in lowest terms.
(write (+ 1/3 1/6)) (newline)
(write (/ 10 4)) (newline)
(write (list (numerator 6/4) (denominator 6/4))) (newline)

;; exact->inexact gives the float nearest a fraction; floats print with a
;; decimal point, so 2.0 is never mistaken for the integer 2.
(write (exact->inexact 1/3)) (newline)
(write (* 1.0 2)) (newline)

;; Integer division, in its two kinds of rounding.
(write (list (quotient 17 5) (remainder 17 5) (modulo -17 5))) (newline)
(call-with-values (lambda () (floor/ 17 5))
  (lambda (q r) (write (list q r)) (newline)))

;; Rounding a float, and making it exact again.
(write (list (round 2.5) (round 3.5) (exact (floor 2.7)))) (newline)

;; Common functions.
(write (list (gcd 12 18) (lcm 4 6) (sqrt 16))) (newline)
(write (list (max 3 9 4) (abs -7) (square 12))) (newline)

;;; It prints:
;;;
;;;   265252859812191058636308480000000
;;;   1267650600228229401496703205376
;;;   1/2
;;;   5/2
;;;   (3 2)
;;;   0.3333333333333333
;;;   2.0
;;;   (3 2 3)
;;;   (3 2)
;;;   (2.0 4.0 2)
;;;   (6 12 4)
;;;   (9 7 144)
