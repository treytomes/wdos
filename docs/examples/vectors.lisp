;;; vectors.lisp -- vectors: fixed-size sequences, reached by index
;;;
;;; Load it at the prompt with (load "/usr/examples/vectors.lisp"). A vector is
;;; what to use when you want the nth element at once, rather than walking a
;;; list to it.

(define v (vector 10 20 30 40))
(write (list (vector-length v) (vector-ref v 2))) (newline)

;; vector-set! changes one place. So does set! on vector-ref, because
;; vector-ref has a setter.
(vector-set! v 0 11)
(set! (vector-ref v 3) 44)
(write v) (newline)

;; vector-map makes a new vector; vector-for-each visits each element.
(write (vector-map (lambda (x) (* x 2)) v)) (newline)
(vector-for-each (lambda (x) (display x) (display " ")) v)
(newline)

;; A part of a vector, and two vectors joined.
(write (subvector v 1 3)) (newline)
(write (vector-append #(1 2) #(3))) (newline)

;; A table of counts by index: how many times each die face came up.
(define faces (make-vector 7 0))
(for-each (lambda (roll) (vector-set! faces roll (+ 1 (vector-ref faces roll))))
          '(3 6 1 3 3 6 2))
(write (subvector faces 1 7)) (newline)

;; Converting both ways.
(write (vector->list #(a b c))) (newline)
(write (list->vector '(1 2 3))) (newline)

;;; It prints:
;;;
;;;   (4 30)
;;;   #(11 20 30 44)
;;;   #(22 40 60 88)
;;;   11 20 30 44
;;;   #(20 30)
;;;   #(1 2 3)
;;;   #(1 1 3 0 0 2)
;;;   (a b c)
;;;   #(1 2 3)
