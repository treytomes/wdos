;;; pretty.lisp -- data printed readably, with (require 'pretty)
;;;
;;; Load it at the prompt with (load "/usr/examples/pretty.lisp"). pretty-string
;;; answers a value as indented text, one element a line with a comma between
;;; them, where write would put it all on one line.

(require 'pretty)

(define config
  '((window (width . 640) (height . 480))
    (fonts "cp437" "unicode")
    (start . "/etc/init.lisp")))

(display (pretty-string config)) (newline)

;;; It prints:
;;;
;;;   (
;;;     (
;;;       window,
;;;       (width . 640),
;;;       (height . 480)
;;;     ),
;;;     (
;;;       fonts,
;;;       "cp437",
;;;       "unicode"
;;;     ),
;;;     (start . "/etc/init.lisp")
;;;   )
