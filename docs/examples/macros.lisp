;;; macros.lisp -- new syntax, with define-syntax and define-macro
;;;
;;; Load it at the prompt with (load "/usr/examples/macros.lisp"). A macro turns
;;; a form into another before it runs, so it can do what a procedure cannot:
;;; decide which of its arguments to evaluate, and when.

;; syntax-rules matches the form against patterns. Its names cannot clash with
;; the program's: the tmp below is the macro's own, even next to a tmp of yours.
(define-syntax swap!
  (syntax-rules ()
    ((_ a b) (let ((tmp a)) (set! a b) (set! b tmp)))))

(define tmp 1)
(define other 2)
(swap! tmp other)
(write (list tmp other)) (newline)

;; A loop the language does not have: while, which evaluates its test again
;; on every turn, as a procedure's argument would not be.
(define-syntax while
  (syntax-rules ()
    ((_ test body ...) (let loop () (when test body ... (loop))))))

(define n 3)
(while (> n 0)
  (display n) (display " ")
  (set! n (- n 1)))
(newline)

;; ... matches any number of forms, here clauses to test in turn.
(define-syntax my-or
  (syntax-rules ()
    ((_) #f)
    ((_ e) e)
    ((_ e rest ...) (let ((t e)) (if t t (my-or rest ...))))))
(write (my-or #f #f 7)) (newline)

;; define-macro is the older kind: a procedure from the form's parts to a new
;; form, built with quasiquote. Its names are not protected, so it uses
;; gensym for a temporary.
(define-macro (repeat count . body)
  (let ((i (gensym)))
    `(do ((,i 0 (+ ,i 1))) ((= ,i ,count)) ,@body)))
(repeat 3 (display "hi "))
(newline)

;; macroexpand-1 shows what one use becomes.
(write (macroexpand-1 '(swap! x y))) (newline)

;;; It prints:
;;;
;;;   (2 1)
;;;   3 2 1
;;;   7
;;;   hi hi hi
;;;   (let ((tmp x)) (set! x y) (set! y tmp))
