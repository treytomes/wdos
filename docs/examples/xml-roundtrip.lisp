;;; xml-roundtrip.lisp -- read a document, change an attribute, write it back
;;;
;;; Load it at the prompt with (load "/usr/examples/xml-roundtrip.lisp").
;;; xml-read gives lists, so a change is ordinary list building; xml-write
;;; writes the lists back as XML, the SVG namespace as the default again.

(require 'xml)

(define ns '((svg . "http://www.w3.org/2000/svg")))

(define tile
  (xml-read "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle id='slime' r='4' fill='#3c6'/></svg>"
            ns))

;; The same element with one attribute's value replaced.
(define (with-attribute element name value)
  (cons (xml-name element)
        (cons (cons '@ (map (lambda (a) (if (eq? (car a) name) (list name value) a))
                            (xml-attributes element)))
              (xml-children element))))

(define (recolor node)
  (if (and (pair? node) (eq? (xml-name node) 'svg:circle))
      (with-attribute node 'fill "#c33")
      node))

(define root (xml-root tile))
(define angry
  (cons (xml-name root)
        (cons (cons '@ (xml-attributes root))
              (map recolor (xml-children root)))))

(xml-write angry ns) (newline)
(write (equal? angry (xml-root (xml-read (with-output-to-string (lambda () (xml-write angry ns))) ns))))
(newline)

;;; It prints:
;;;
;;;   <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle id="slime" r="4" fill="#c33"/></svg>
;;;   #t
