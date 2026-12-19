;;; Quiet load. Explicit run replaces shared OS clipboard text.
;;; Use only after consenting to overwrite the clipboard; no previous read.
(require 'clipboard)
(define (demo-clipboard-copy)
  (clipboard-write-text! (string-append "wdos clipboard example\r\nUnicode: "
    (string (integer->char 129418) #\space #\e (integer->char 769))))
  (display "Copied example text.") (newline))
(when (main-module?) (demo-clipboard-copy))
