;;; Quiet load; run-file explicitly posts three internal, noninteractive toasts.
(require 'toast)
(define (demo-system-toasts)
  (toast! "Information from Lisp." 'info 2000)
  (toast! "A warning, without changing input." 'warning 3000)
  (toast! "An error message, not a modal dialog." 'error 4000))
(when (main-module?) (demo-system-toasts))
