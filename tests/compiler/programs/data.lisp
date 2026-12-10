;;; Data the runtime prints and compares as the reference evaluator does: wide
;;; strings, cycles, and a program's own definitions of the runtime's names.
;;; Each program runs as core.lisp's do.

;;; a string with a character past 255 is widened, and prints as UTF-8
(define s (string #\a (integer->char 955) #\b))
(write (list s (string-length s) (string-ref s 1) (string-append "ab" "λ" "€" "😀")))
(display "λ€😀")

;;; a wide character written into a string port
(write (with-output-to-string (lambda () (display "x→y") (write #\λ))))

;;; a circular list and a vector that holds itself print with labels
(define (last-pair l) (if (pair? (cdr l)) (last-pair (cdr l)) l))
(define (circular . xs) (let ((l (apply list xs))) (set-cdr! (last-pair l) l) l))
(write (circular 1 2))
(define v (vector 1 2))
(vector-set! v 0 v)
(write v)
(define l (list 1 2))
(set-car! (cdr l) l)
(write l)

;;; shared structure that is not a cycle has no labels
(define shared (list 1 2))
(write (list shared shared (vector shared)))

;;; equal? ends on cycles
(write (list (equal? (circular 1 2) (circular 1 2)) (equal? (circular 1 2) (circular 1 3))
             (equal? (list 1 (vector 2 "x")) (list 1 (vector 2 "x")))))

;;; a program that redefines car leaves the runtime's own alone
(define (car x) 'mine)
(write (car '(1 2)))
(write (list 1 2))
(guard (e (#t (display (condition-report e)))) (cdr 5))

;;; a program's %-names are its own
(define %equal? equal?)
(define (%print x) 'not-the-printer)
(write (list (%equal? '(1) '(1)) "printed"))

;;; set! of a place follows a redefined getter's setter
(define q (list 1 2))
(set! (car q) 'a)
(write q)
