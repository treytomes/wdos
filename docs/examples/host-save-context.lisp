;;; Isolated memory-home compiled console ONLY; not a keyboard interceptor.
;;; Loading is quiet. run-file installs harmless, image-safe test data/prompt.
;;; It writes no files and changes no colors, input ownership or persistent config.
(define demo-host-save-value '(g5-host-save 26 "harmless"))
(define demo-host-save-original-prompt #f)
(define demo-host-save-installed? #f)
(define (demo-host-save-setup)
  (unless demo-host-save-installed?
    (set! demo-host-save-original-prompt (prompt-settings))
    (set! demo-host-save-installed? #t))
  (set-prompt! (list (prompt-segment "image-test" color:light-green)) "! ")
  (console-flush))
(define (demo-host-save-cleanup)
  ; Synchronous restoration, not a scoped reference replay guarantee.
  (when demo-host-save-installed?
    (if demo-host-save-original-prompt
        (set-prompt! (car demo-host-save-original-prompt)
                     (cadr demo-host-save-original-prompt))
        (reset-prompt!))
    (set! demo-host-save-installed? #f)
    (set! demo-host-save-original-prompt #f)
    (console-flush)))
(when (main-module?)
  (demo-host-save-setup)
  (display "Host Save context ready; cleanup: (demo-host-save-cleanup)")
  (newline))
