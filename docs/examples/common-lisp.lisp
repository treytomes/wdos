;;; common-lisp.lisp -- Common Lisp's names, with (require 'cl)
;;;
;;; Load it at the prompt with (load "/usr/examples/common-lisp.lisp"). The
;;; language is a Scheme underneath; (require 'cl) adds Common Lisp's names on
;;; top, for working through a Common Lisp book. The top of lib/cl.lisp lists
;;; what works differently: there is one namespace, so a function is passed
;;; as f where Common Lisp writes #'f, and nil is () but is not false.

(require 'cl)

(defun average (numbers)
  (/ (reduce + 0 numbers) (length numbers)))
(format t "~a~%" (average '(1 2 3 4)))

;; dolist and dotimes, and setf on a place.
(defvar *totals* (make-hash-table))
(dolist (word '(a b a c a))
  (setf (gethash word *totals*) (1+ (hash-table-ref/default *totals* word 0))))
(format t "~a~%" (gethash 'a *totals*))

(let ((squares '()))
  (dotimes (i 4) (push (* i i) squares))
  (format t "~a~%" (reverse squares)))

;; mapcar and funcall take the function itself.
(format t "~a~%" (mapcar 1+ '(1 2 3)))
(format t "~a~%" (funcall (lambda (x) (* x 10)) 5))

;; handler-case catches an error by its type.
(format t "~a~%"
        (handler-case (car 5)
          (error (e) (list 'caught (error-object-message e)))))

;; Test a list with null, not with a plain if: () is true here.
(format t "~a ~a~%" (null '()) (if '() 'true 'false))

;;; It prints:
;;;
;;;   5/2
;;;   3
;;;   (0 1 4 9)
;;;   (2 3 4)
;;;   50
;;;   (caught car: not a pair: 5)
;;;   #t true
