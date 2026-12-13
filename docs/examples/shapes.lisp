;;; shapes.lisp -- a library: the file that using-a-library.lisp requires
;;;
;;; A library is a file whose first form is (library name (export ...)). Only
;;; the names it exports are brought in by require; the rest, like the helper
;;; %pi-times below, stay the library's own. Loading this file prints nothing.

(library shapes
  (export make-circle make-square shape? area describe))

(define-record-type shape
  (%make-shape kind size)
  shape?
  (kind shape-kind)
  (size shape-size))

(define (make-circle radius) (%make-shape 'circle radius))
(define (make-square side) (%make-shape 'square side))

(define (%pi-times x) (* 3.141592653589793 x))

(define (area s)
  "(area shape)
The shape's area."
  (case (shape-kind s)
    ((circle) (%pi-times (square (shape-size s))))
    ((square) (square (shape-size s)))))

(define (describe s)
  "(describe shape)
A line of text saying what the shape is."
  (string-append "a " (symbol->string (shape-kind s))
                 " of size " (number->string (shape-size s))))
