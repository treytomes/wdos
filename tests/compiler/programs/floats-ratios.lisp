;;; Ratios and floats, as the reference evaluator has them: exact arithmetic
;;; stays exact until a float joins it, floats print in their shortest digits
;;; and read back correctly rounded. Each program runs as core.lisp's do.

;;; ratios are kept in lowest terms, and a whole one is an integer
(write (list (/ 1 3) (/ 6 4) (/ -6 4) (/ 6 -4) (/ 8 4) (+ 1/2 1/3) (- 1/2 1/2) (* 2/3 3/2)
             (/ 1/2 1/4) (/ 7) (/ -7) 10/4 -0/5 (numerator 6/4) (denominator 6/4)
             (/ (expt 10 30) (expt 6 20)) (* 1/3 (expt 2 70))))

;;; ratios compare, round and take roots exactly
(write (list (< 1/3 0.34 1/2) (= 1/2 0.5) (= 1/3 0.3333333333333333) (max 1/2 1/3) (min 1/2 1/3)
             (floor 7/2) (ceiling 7/2) (truncate -7/2) (round 7/2) (round 5/2) (round -5/2)
             (floor -7/2) (ceiling -7/2) (abs -3/4) (sqrt 9/16) (sqrt 1/2) (expt 2/3 3) (expt 2/3 -2)
             (expt 4 1/2) (expt 8/27 2/3) (expt 2 1/2) (exact->inexact 1/3)))

;;; floats print in their shortest digits, plain or with an exponent
(for-each (lambda (x) (write x) (display " "))
          (list 0.0 -0.0 1.0 -1.5 0.1 0.2 (+ 0.1 0.2) 1e21 1e22 123456.5 999999.0 1000000.0
                1234567.5 0.0001 0.00001 1.5e-7 (/ 1.0 3) (/ 2.0 3) 100.0 1e100 1.7976931348623157e308
                5e-324 2.2250738585072014e-308 2.225073858507201e-308 9007199254740993.0
                (exact->inexact (expt 2 70)) (sqrt 2) (* 4 (atan 1)) 0.3 3.14 -273.15))
(newline)
(let loop ((i 0) (x 0.1))
  (if (< i 60)
      (begin (write x) (display " ") (loop (+ i 1) (* x 3.7)))))
(newline)
(let loop ((i 1))
  (if (< i 40)
      (begin (write (/ i 7.0)) (display " ") (write (/ 1.0 i)) (display " ") (loop (+ i 1)))))

;;; floats across the whole range print, convert and read back as they are
(define seed 12345)
(define (draw!) (set! seed (modulo (+ (* seed 1103515245) 12345) 2147483648)) seed)
(let loop ((i 0))
  (if (< i 250)
      (let* ((m (+ (* (modulo (draw!) 67108864) 67108864) (modulo (draw!) 67108864)))
             (e (- (modulo (quotient (draw!) 1024) 2150) 1100))
             (x (exact->inexact (* (+ (expt 2 52) m) (expt 2 (- e 52)))))
             (x (if (even? i) x (- x))))
        (write x)
        ;; Every float but the infinities is an exact number, and -0.0's is 0.
        (display (if (and (eqv? x (string->number (number->string x)))
                          (or (zero? x) (not (finite? x)) (eqv? x (exact->inexact (exact x)))))
                     " "
                     " MISMATCH "))
        (loop (+ i 1)))))
(newline)
(let loop ((i 0))
  (if (< i 60)
      (let ((x (* (+ (modulo (draw!) 4194304) (* (modulo (quotient (draw!) 64) 1024) 4194304)) 5e-324)))
        (write x)
        (display (if (and (eqv? x (string->number (number->string x))) (eqv? x (exact->inexact (exact x))))
                     " "
                     " MISMATCH "))
        (loop (+ i 1)))))

;;; infinities and NaN
(write (list (/ 1.0 0) (/ -1.0 0) (/ 0.0 0) (- (/ 0. 0.)) +inf.0 -inf.0 +nan.0 (* 1e200 1e200)
             (nan? (/ 0. 0.)) (infinite? -inf.0) (finite? 1e308) (finite? +inf.0)
             (= +nan.0 +nan.0) (< 1 +nan.0) (<= 1 +nan.0) (>= +nan.0 1) (max 1 +nan.0) (min +nan.0 2)))

;;; decimals read as the nearest float, ties to even, at every scale
(for-each (lambda (s) (write (string->number s)) (display " "))
          '("9007199254740993.0" "9007199254740995.0" "0.1e1" "1e-400" "-1e-400" "1e400" "-1e400"
            "2.4703282292062327e-324" "2.4703282292062328e-324" "4.9406564584124654e-324"
            "1.7976931348623158e308" "1.7976931348623157e308" "0.000000000000000000000000001"
            "123456789012345678901234567890.0" "1." ".5" "-.5e2" "1e0005" "#i1/3" "#e1.1"
            "#e-1.5e-3" "#e1e3" "#i5" "#x1/A" "#b-101/11" "1/0" "#e+inf.0" "+inf.0" "-nan.0"))

;;; exactness: conversions both ways, and what each predicate says
(write (list (exact 0.1) (exact -2.5) (exact 1e20) (exact 5e-324) (inexact->exact 0.75)
             (inexact 1/3) (exact->inexact (expt 10 400)) (exact->inexact (/ (expt 10 400) (+ (expt 10 399) 1)))
             (exact->inexact (/ 1 (expt 10 400))) (exact->inexact (- (expt 2 53) 1)) (exact->inexact (+ (expt 2 53) 1))
             (exact? 1/2) (inexact? 1.0) (integer? 2.0) (integer? 2.5) (rational? 1.5) (rational? +inf.0)
             (real? 1/2) (exact-rational? 1/2) (exact-integer? 2.0) (number? 1.5)))

;;; mixed arithmetic is inexact once a float joins it
(write (list (+ 1/2 0.5) (* 2 1.5) (- 1 0.25) (/ 1 4.0) (+ 1 (expt 2 70) 0.0) (* 1/3 3.0)
             (quotient 7.0 2) (remainder -7.0 2) (modulo -7.0 2) (gcd 12.0 18) (lcm 4 6.0)
             (even? 4.0) (odd? -3.0) (floor 2.5) (ceiling -2.5) (round 2.5) (round 3.5) (round -0.5)
             (truncate -2.7) (abs -0.0) (square 1.5) (numerator 0.75) (denominator 0.75)))

;;; the math functions, as JavaScript's Math has them
(write (list (exp 0) (exp 1) (log 1) (log 100 10) (log 8 2) (sin 0) (cos 0) (tan 0.5)
             (asin 1) (acos 0.5) (atan 1) (atan 1 -1) (atan -1 -1) (sqrt 2.25) (sqrt 3)
             (expt 2.0 10) (expt 2 -0.5) (expt 0.5 2) (expt 1.1 100) (exact-integer-sqrt 17)))

;;; rationalize finds the simplest rational in range
(write (list (rationalize 3/10 1/10) (rationalize (exact 0.3) 1/10) (rationalize 0.3 1/10)
             (rationalize -3/10 1/10) (rationalize 1/4 1/4) (rationalize 22/7 0)))

;;; number->string and string->number round trip, in each radix
(write (list (number->string 1/3) (number->string -255/16 16) (number->string 2.5)
             (number->string 1e-7) (string->number "1/3") (string->number "ff/10" 16)
             (string->number (number->string 0.1)) (string->number "abc")))

;;; eqv? and eq? on floats and ratios, and float keys in tables
(write (list (eqv? 1.0 1.0) (eqv? 0.0 -0.0) (eqv? +nan.0 +nan.0) (eqv? 1/2 1/2) (eqv? 1/2 0.5)
             (eq? 1.5 1.5) (eq? 0.0 -0.0) (equal? 1/3 (/ 2 6)) (memv 0.5 '(1 0.5 2))
             (memq 2.5 (list 1 2.5)) (assv 1/2 '((1/3 . a) (1/2 . b))) (member 1/2 '(0.5 1/2))))
(define h (make-hash-table))
(hash-table-set! h 1.5 'a)
(hash-table-set! h 1/2 'b)
(hash-table-set! h 0.0 'c)
(write (list (hash-table-ref/default h 1.5 #f) (hash-table-ref/default h (/ 2 4) #f)
             (hash-table-ref/default h -0.0 #f) (hash-table-ref/default h 0.5 #f)))

;;; the errors say what the reference's say
(define (report thunk) (guard (e (#t (display (condition-report e)) (newline))) (thunk)))
(report (lambda () (/ 1 0)))
(report (lambda () (/ 1/2 0)))
(report (lambda () (quotient 1.0 0)))
(report (lambda () (modulo 5 0)))
(report (lambda () (expt 0 -1)))
(report (lambda () (exact +inf.0)))
(report (lambda () (inexact->exact +nan.0)))
(report (lambda () (sqrt -4)))
(report (lambda () (expt -8 1/3)))
(report (lambda () (even? 1.5)))
(report (lambda () (numerator +inf.0)))
(report (lambda () (number->string 1.5 2)))
(report (lambda () (< 1 'a)))
(report (lambda () (floor "x")))
