;;; format.lisp -- format, with Common Lisp's directives
;;;
;;; Load it at the prompt with (load "/usr/examples/format.lisp"). format fills a
;;; control string's ~ directives from its arguments. With #t it writes to the
;;; current output; with #f it answers the text as a string.

(format #t "Hello, ~a!~%" "world")

;; ~a displays a value, ~s writes it as you would type it.
(format #t "~a and ~s~%" "text" "text")

;; Numbers: ~d an integer, with : grouping its digits; ~x hexadecimal;
;; ~,2f a float with two decimals.
(format #t "~:d people, ~x in hex, ~,2f per cent~%" 1234567 255 12.3456)

;; A column width pads on the right; @ pads on the left.
(format #t "[~10a][~10@a]~%" "left" "right")

;; ~p adds an s when the number is not one.
(format #t "~d file~:p, ~d file~:p~%" 1 3)

;; ~{ ~} repeats over a list; ~^ stops before the separator on the last one.
(format #t "~{~a~^, ~}~%" '(red green blue))

;; ~:[ ~; ~] chooses between two texts by whether the argument is false.
(format #t "the door is ~:[closed~;open~]~%" #t)

;; ~( ~) changes case: ~:( capitalizes each word.
(format #t "~:(~a~)~%" "the quick brown fox")

;; With #f, the text comes back as a string.
(write (format #f "~a-~a" 'wdos 1)) (newline)

;;; It prints:
;;;
;;;   Hello, world!
;;;   text and "text"
;;;   1,234,567 people, FF in hex, 12.35 per cent
;;;   [left      ][     right]
;;;   1 file, 3 files
;;;   red, green, blue
;;;   the door is open
;;;   The Quick Brown Fox
;;;   "wdos-1"
