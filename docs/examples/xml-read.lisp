;;; xml-read.lisp -- a small XML document read as SXML, with (require 'xml)
;;;
;;; Load it at the prompt with (load "/usr/examples/xml-read.lisp"). xml-read
;;; answers ordinary lists: an element is (name (@ attributes) child ...).
;;; Mapping the SVG namespace names its elements svg:..., whatever prefix the
;;; file used, and 'trim drops the whitespace between them.

(require 'xml)

(define tile
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'>
     <rect id='grass' width='16' height='16' fill='#4a2'/>
     <circle id='slime' cx='8' cy='10' r='4' fill='#3c6'/>
   </svg>")

(define doc (xml-read tile '((svg . "http://www.w3.org/2000/svg")) 'trim))
(define root (xml-root doc))

(write (xml-name root)) (newline)
(write (xml-attribute root 'viewBox)) (newline)
(for-each (lambda (shape)
            (write (list (xml-name shape) (xml-attribute shape 'id)))
            (newline))
          (xml-children root))
(write (xml-children root 'svg:circle)) (newline)

;;; It prints:
;;;
;;;   svg:svg
;;;   "0 0 16 16"
;;;   (svg:rect "grass")
;;;   (svg:circle "slime")
;;;   ((svg:circle (@ (id "slime") (cx "8") (cy "10") (r "4") (fill "#3c6"))))
