;;; Records, from define-record-type (docs/runtime.md, "Records"): a type of
;;; their own in both evaluators, which print, compare and refuse alike. Each
;;; program runs as core.lisp's do.

;;; a record has its fields, and its own type
(define-record-type <point> (make-point x y) point? (x point-x set-point-x!) (y point-y))
(define p (make-point 1 2))
(write (list p <point> (point? p) (point? 5) (point? (vector 1 2)) (vector? p) (pair? p) (procedure? p)))
(write (list (point-x p) (point-y p) make-point point-x set-point-x!))

;;; a modifier sets a field, and the constructor's order is its own
(define-record-type span (make-span end start) span? (start span-start set-span-start!) (end span-end) (note span-note))
(define s (make-span 10 3))
(write (list (span-start s) (span-end s) (span-note s)))
(set-span-start! s 4)
(write (list (span-start s) s))

;;; an accessor or modifier given something else says which and what
(define-record-type <point> (make-point x y) point? (x point-x set-point-x!) (y point-y))
(define-record-type span (make-span start) span? (start span-start))
(write (guard (e (#t (condition-report e))) (point-x 5)))
(write (guard (e (#t (condition-report e))) (point-x (make-span 1))))
(write (guard (e (#t (condition-report e))) (set-point-x! (vector 1 2) 0)))
(write (guard (e (#t (condition-report e))) (make-point 1)))

;;; records compare by identity, and key a table by it
(define-record-type box (make-box v) box? (v box-v))
(define a (make-box 1))
(define h (make-hash-table equal?))
(hash-table-set! h a 'first)
(write (list (equal? a (make-box 1)) (equal? a a) (eqv? a a) (equal? (list a) (list a))
             (hash-table-ref/default h a #f) (hash-table-ref/default h (make-box 1) #f)))

;;; two definitions of one name are two types
(define-record-type thing (make-thing) thing?)
(define old (make-thing))
(define-record-type thing (make-thing) thing?)
(write (list (thing? old) (thing? (make-thing))))

;;; a body may define a record type, and a record may hold itself
(define (ring n)
  (define-record-type node (make-node value next) node? (value node-value) (next node-next set-node-next!))
  (let ((first (make-node 0 #f)))
    (let loop ((i 1) (last first))
      (if (< i n)
          (let ((next (make-node i #f))) (set-node-next! last next) (loop (+ i 1) next))
          (set-node-next! last first)))
    (let walk ((x first) (k 0) (out '()))
      (if (= k (* 2 n)) (reverse out) (walk (node-next x) (+ k 1) (cons (node-value x) out))))))
(write (ring 3))
