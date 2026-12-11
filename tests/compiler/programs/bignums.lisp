;;; Exact integers of any size, as the reference evaluator has them: a result
;;; past the fixnum range is a bignum, and one back inside it is a fixnum
;;; again. Each program runs as core.lisp's do.

;;; results cross the fixnum range both ways, at both ends
(for-each (lambda (x) (write x) (newline))
          (list (+ 1073741823 1) (- -1073741824 1) (- -1073741824) (* 1073741823 1073741823)
                (* 32768 32768) (- (* 32768 32768) 1) (+ (* 32768 32768) -1073741824)
                (- (expt 2 30) 1) (- (expt 2 30)) (- 0 (expt 2 30))))

;;; factorials print in full
(define (fact n) (if (= n 0) 1 (* n (fact (- n 1)))))
(write (list (fact 20) (fact 30) (fact 50)))

;;; division truncates or floors, by small and large divisors, in every sign
(define (fact n) (if (= n 0) 1 (* n (fact (- n 1)))))
(for-each (lambda (x) (write x) (newline))
          (list (quotient (fact 30) (fact 28)) (remainder (fact 30) 1000000007)
                (modulo (- (fact 25)) 1000000007)
                (quotient (fact 40) (fact 20)) (remainder (fact 40) (+ (fact 20) 12345))
                (quotient (- (fact 40)) (fact 20)) (remainder (- (fact 40)) (+ (fact 20) 1))
                (modulo (fact 40) (- (+ (fact 21) 7)))
                (quotient (expt 2 100) (+ (expt 2 50) 1)) (remainder (expt 2 100) (+ (expt 2 50) 1))
                (quotient (- (expt 32768 4) 1) (- (expt 32768 2) 1))
                (quotient (* (expt 32768 3) 16384) (+ (* 16384 32768) 1))
                (quotient (* 99999999999999999999 99999999999999999999) 99999999999999999999)))
(write (call-with-values (lambda () (floor/ (- (expt 10 25)) 7)) list))
(write (call-with-values (lambda () (truncate/ (- (expt 10 25)) 7)) list))

;;; expt, gcd, lcm, roots and the rest
(write (list (expt 2 64) (expt -3 41) (expt 7 0) (expt 1 -5) (expt -1 -3)
             (gcd (expt 6 30) (expt 2 100)) (lcm (expt 2 40) (expt 3 20))
             (abs (- (expt 10 30))) (min (expt 2 40) 3) (max (expt 2 40) 3)
             (sqrt (expt 3 80)) (square (expt 2 31))
             (even? (expt 2 50)) (odd? (+ (expt 2 50) 1)) (zero? (- (expt 2 50) (expt 2 50)))
             (negative? (- (expt 2 50))) (positive? (expt 2 50))))
(write (call-with-values (lambda () (exact-integer-sqrt (+ (expt 10 40) 17))) list))

;;; big constants are read, written and compared
(write (list 9223372036854775808 -9223372036854775809 #xFFFFFFFFFFFFFFFF
             '(1 . 100000000000000000000) (vector (expt 2 64))
             (= (expt 2 64) 18446744073709551616) (< (expt 2 64) (expt 2 65))
             (> (- (expt 2 64)) 0) (< -5 (expt 2 40) (expt 2 41))))

;;; number->string and string->number in every radix
(write (list (number->string (expt 2 70) 16) (number->string (- (expt 3 50)) 2)
             (number->string (expt 8 30) 8) (string->number "123456789012345678901234567890")
             (string->number "-ffffffffffffffffffff" 16) (read (open-input-string "#b1000000000000000000000000000000000000000"))))

;;; bignums of one value are eqv?, eq? and equal?, and one key in a table
(define h (make-hash-table eqv?))
(hash-table-set! h (expt 2 70) 'big)
(write (list (eqv? (expt 2 64) (expt 2 64)) (eq? (expt 2 64) (expt 2 64))
             (equal? (list (expt 10 20)) (list (expt 10 20))) (eqv? (expt 2 64) (expt 2 65))
             (hash-table-ref/default h (* (expt 2 35) (expt 2 35)) 'missing)
             (memv (expt 2 40) (list 1 (expt 2 40) 2)) (memq (expt 2 40) (list 1 (expt 2 40) 2))
             (assq (expt 2 40) (list (cons (expt 2 40) 'a)))))

;;; a bignum is a number and an exact integer
(write (map (lambda (p) (p (expt 2 80))) (list number? integer? exact? exact-integer? rational? real?)))
