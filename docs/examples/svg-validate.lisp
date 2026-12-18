;;; svg-validate.lisp -- an SVG tile validated into list data, with (require 'svg)
;;;
;;; Load it at the prompt with (load "/usr/examples/svg-validate.lisp").
;;; string->svg reads the text and validates it: the path's relative commands
;;; come back absolute, the style attribute and the fill attribute are merged
;;; into one style list, and the colors are color records. A file outside the
;;; subset is refused, and the message names the element.

(require 'svg)

(define tile
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'>
     <rect id='grass' width='16' height='16' fill='#4a2'/>
     <path id='slime' d='m 3,14 c 0,-6 10,-6 10,0 z'
           style='fill:#3c6;stroke:#163;stroke-width:1'/>
   </svg>")

;; Colors print as #<color>; this shows them as the call that makes them.
(define (show value)
  (cond ((color? value)
         (list 'color (color-red value) (color-green value) (color-blue value)))
        ((pair? value) (cons (show (car value)) (show (cdr value))))
        (else value)))

(for-each (lambda (part) (write (show part)) (newline))
          (string->svg tile))

(write (guard (e (#t (error-object-message e)))
         (string->svg "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8'>
                         <text id='title'>Slime</text>
                       </svg>")))
(newline)

;;; It prints:
;;;
;;;   wdos-svg
;;;   (format . 1)
;;;   (view-box 0 0 16 16)
;;;   (preserve-aspect-ratio x-mid y-mid meet)
;;;   (rect ((id . "grass") (x . 0) (y . 0) (width . 16) (height . 16) (style (fill color 68 170 34))))
;;;   (path ((id . "slime") (d (M 3 14) (C 3 8 13 8 13 14) (Z)) (style (fill color 51 204 102) (stroke color 17 102 51) (stroke-width . 1))))
;;;   "svg-validate: text is not in the subset (text \"title\")"
