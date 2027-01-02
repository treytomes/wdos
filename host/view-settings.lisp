;;; App-owned view preference policy. The page retains platform storage lookup,
;;; actual fullscreen/zoom presentation and trusted click activation.
(define zoom-key (host-text "wdos.view.zoom"))
(define fullscreen-key (host-text "wdos.view.fullscreen"))
(define (present? value) (if (or (host-null? value) (host-undefined? value)) #f #t))
;;; Storage reads remain native so opaque results never cross a generated return boundary.
(define (restore-zoom page saved)
  (when (and (if (host-null? saved) #f #t)
      (host-truth ((host-bind-data-method
        (host-regexp (host-text "^(?:[1-9]|1[0-6])$") (host-text "u")) (host-text "test")) saved)))
    ((host-bind-data-method page (host-text "setZoom")) (host-number-value saved)))
  (host-undefined-value))
(define (fullscreen-setting saved)
  (if (or (host-equal? saved (host-text "true")) (host-equal? saved (host-text "false")))
      (host-equal? saved (host-text "true"))
      (host-null-value)))
(define (create-saver storage allowed notify)
  (let ((warned #f))
    (host-named-callback (lambda (key value)
      (when (host-truth (host-apply-data allowed))
        (host-try-data
          (lambda ()
            (when (present? storage)
              ((host-bind-data-method storage (host-text "setItem")) key value))
            (host-undefined-value))
          (lambda (error)
            (unless warned
              (set! warned #t)
              (host-apply-data notify (host-text "View settings could not be saved in this host")))
            (host-undefined-value))))
      (host-undefined-value))
      (host-integer 2) (host-text "save"))))
