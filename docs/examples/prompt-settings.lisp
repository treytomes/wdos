;;; (run-file "/usr/examples/prompt-settings.lisp") previews temporary settings.
;;; Safe recipe: does NOT write /home/init.lisp or .wdos.json, nor clear text.
;;; Only use with the normal solid-color layer 7. Existing settings restore.
(define (demo-prompt-settings)
  (unless (eq? (display-mode 7) 'solid-color)
    (error "demo-prompt-settings: layer 7 must be solid-color"))
  (let ((present (hash-table-contains? *env* 'tab-width))
        (tab (hash-table-ref/default *env* 'tab-width #f))
        (prompt (prompt-settings))
        (backdrop (display-color (display-layer 7)))
        (alpha (display-alpha (display-layer 7))))
    (with-console-state
      (lambda ()
        (dynamic-wind
          (lambda () #f)
          (lambda ()
            (hash-table-set! *env* 'tab-width 4)
            (set-display-color! (display-layer 7) (color 24 36 56))
            (set-display-alpha! (display-layer 7) 1)
            (set-console-colors! color:white color:transparent)
            (set-console-inverse! #f)
            (set-prompt!
              (list (prompt-segment "lisp-wdos:" color:light-green)
                    (prompt-segment 'home-relative-directory color:light-blue))
              "$ ")
            (console-write-at! 0 0 "tab\t4")
            ; Keep this settings transaction synchronous: reference pending-datum
            ; replay cannot snapshot the original arbitrary *env* edits again.
            (console-flush)
            (list (console-tab-width) (cadr (prompt-settings))
                  (color=? (display-color (display-layer 7)) (color 24 36 56))))
          (lambda ()
            (if present (hash-table-set! *env* 'tab-width tab)
                (hash-table-delete! *env* 'tab-width))
            (if prompt (set-prompt! (car prompt) (cadr prompt)) (reset-prompt!))
            (set-display-color! (display-layer 7) backdrop)
            (set-display-alpha! (display-layer 7) alpha)
            (console-flush)))))))
(when (main-module?)
  (write (demo-prompt-settings))
  (newline))
;;; Loading is quiet. Running prints (4 "$ " #t); temporary settings restore.
