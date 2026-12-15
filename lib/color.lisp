;;; color.lisp -- the standard library's immutable RGBA record
;;;
;;; Loaded at boot, like format and json, so every console and graphics library
;;; uses one type. No library declaration: these are built-in names, and the
;;; palette's color: names are explicit symbols, not namespace abbreviations.

;; Keep the type name lexical, so <color> is not a public global. Keep the type
;; itself in a private global as well: saved images refer to that canonical boot
;; object instead of restoring a different type that color? would reject.
(define %color-procedures
  (let ()
    (define-record-type <color>
      (%make red green blue alpha)
      %is-color?
      (red %red)
      (green %green)
      (blue %blue)
      (alpha %alpha))
    (vector <color> %make %is-color? %red %green %blue %alpha)))

(define %color-type (vector-ref %color-procedures 0))
(define %make-color (vector-ref %color-procedures 1))
(define %color? (vector-ref %color-procedures 2))
(define %color-red (vector-ref %color-procedures 3))
(define %color-green (vector-ref %color-procedures 4))
(define %color-blue (vector-ref %color-procedures 5))
(define %color-alpha (vector-ref %color-procedures 6))

(define (%color-channel name value)
  (if (not (and (integer? value) (exact? value) (<= 0 value 255)))
      (error (string-append "color: " name " must be an exact integer from 0 to 255") value))
  value)

(define (color red green blue . alpha)
  "(color red green blue [alpha])
An immutable RGBA record. Channels are exact integers from 0 to 255; alpha defaults to 255."
  (if (and (pair? alpha) (pair? (cdr alpha)))
      (error "color: expected 3 or 4 arguments"))
  (%make-color (%color-channel "red" red)
               (%color-channel "green" green)
               (%color-channel "blue" blue)
               (%color-channel "alpha" (if (null? alpha) 255 (car alpha)))))

(define (color? value)
  "(color? value)
#t if value is a color record."
  (%color? value))

(define (%color who value)
  (if (not (%color? value)) (error (string-append who ": not a color") value))
  value)

(define (color-red value)
  "(color-red color)
The color's red channel, an exact integer from 0 to 255."
  (%color-red (%color "color-red" value)))

(define (color-green value)
  "(color-green color)
The color's green channel, an exact integer from 0 to 255."
  (%color-green (%color "color-green" value)))

(define (color-blue value)
  "(color-blue color)
The color's blue channel, an exact integer from 0 to 255."
  (%color-blue (%color "color-blue" value)))

(define (color-alpha value)
  "(color-alpha color)
The color's alpha channel, from 0 (transparent) to 255 (opaque)."
  (%color-alpha (%color "color-alpha" value)))

(define (color=? first second)
  "(color=? first second)
#t if two color records have the same four channels. Ordinary record equality still compares identity."
  (let ((first (%color "color=?" first)) (second (%color "color=?" second)))
    (and (= (%color-red first) (%color-red second))
         (= (%color-green first) (%color-green second))
         (= (%color-blue first) (%color-blue second))
         (= (%color-alpha first) (%color-alpha second)))))

;; The DOS/CGA sixteen, matching src/display/color.js, and transparent black.
(define color:black         (color 0 0 0))
(define color:blue          (color 0 0 170))
(define color:green         (color 0 170 0))
(define color:cyan          (color 0 170 170))
(define color:red           (color 170 0 0))
(define color:magenta       (color 170 0 170))
(define color:brown         (color 170 85 0))
(define color:light-gray    (color 170 170 170))
(define color:dark-gray     (color 85 85 85))
(define color:light-blue    (color 85 85 255))
(define color:light-green   (color 85 255 85))
(define color:light-cyan    (color 85 255 255))
(define color:light-red     (color 255 85 85))
(define color:light-magenta (color 255 85 255))
(define color:yellow        (color 255 255 85))
(define color:white         (color 255 255 255))
(define color:transparent   (color 0 0 0 0))
