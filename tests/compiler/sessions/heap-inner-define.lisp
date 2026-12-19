; Internal definitions and mutable let bindings retain their saved values on
; heap-frame rewind. Keep each form on one line for the session harness.

;;; inner definitions and mutable bindings survive heap-frame rewind
(define (inner-zero k) (let loop ((acc 0)) (define (add x) (+ acc x)) (if (= k 0) (add 1) (add (inner-zero (- k 1))))))
(define (inner-capture k) (let loop ((acc 1)) (define (add x) (+ acc x)) (if (= k 0) (add 0) (add (inner-capture (- k 1))))))
(define (inner-value k) (let loop ((acc 0)) (define value 7) (let ((rest (if (= k 0) 0 (inner-value (- k 1))))) (+ value rest))))
(define (mutable-let k) (let ((value 0)) (set! value 3) (let ((rest (if (= k 0) 0 (mutable-let (- k 1))))) (+ value rest))))
(define (inner-mutual k) (let loop ((acc 1)) (define (left n) (if (= n 0) acc (right (- n 1)))) (define (right n) (if (= n 0) acc (left (- n 1)))) (let ((rest (if (= k 0) 0 (inner-mutual (- k 1))))) (+ (left 3) rest))))
(define (inner-recursive k) (let loop ((acc 1)) (define (add n) (if (= n 0) acc (+ 1 (add (- n 1))))) (let ((rest (if (= k 0) 0 (inner-recursive (- k 1))))) (+ (add 2) rest))))
(display (list (inner-zero 10) (inner-capture 10) (inner-value 10) (mutable-let 10) (inner-mutual 10) (inner-recursive 10)))
(display (list (inner-zero 2000) (inner-capture 2000) (inner-value 2000) (mutable-let 2000) (inner-mutual 2000) (inner-recursive 2000)))
(display (list (inner-zero 2000) (inner-capture 10) (mutable-let 2000)))
