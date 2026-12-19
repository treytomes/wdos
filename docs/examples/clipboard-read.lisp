;;; Quiet load. Explicit run reads shared OS state, possibly sensitive.
;;; Consent first and put non-sensitive text there yourself.
(require 'clipboard)
(define (demo-clipboard-read)
  (let ((text (clipboard-read-text)))
    ;; Do not print, execute or load clipboard content.
    (display "Copied snapshot length: ") (display (string-length text)) (newline)))
(when (main-module?) (demo-clipboard-read))
