;;; using-a-library.lisp -- requiring a library of your own
;;;
;;; Load it at the prompt with (load "/usr/examples/using-a-library.lisp"). It
;;; requires shapes.lisp, beside it: a string names a file relative to the
;;; file being loaded, and a symbol, as in (require 'pretty), names one in
;;; /lib. A second require of the same file does nothing.

(require "shapes.lisp")

(define shapes (list (make-circle 1) (make-square 3) (make-circle 2)))

(for-each (lambda (s) (display (describe s)) (newline)) shapes)

;; Sort them by area, largest first.
(define by-area (sort shapes (lambda (a b) (> (area a) (area b)))))
(write (map (lambda (s) (round (area s))) by-area)) (newline)

;; The library's documentation strings answer documentation, as a built-in's do.
(display (documentation 'area)) (newline)

;;; It prints:
;;;
;;;   a circle of size 1
;;;   a square of size 3
;;;   a circle of size 2
;;;   (13.0 9 3.0)
;;;   (area shape)
;;;   The shape's area.
