;;; Browser/PWA or desktop console; no CLI native-input capability.
;;; Load/require silently; run-file starts at most20 events, 500ms inactivity.
;;; Right-click on the drawable page: secondary down/up are mouse, not keys.
;;; The page suppresses that gesture's native menu only in this pointer scope.
;;; Toolbar/external menus and keyboard Menu/Shift+F10 keep their normal policy.
(define (demo-secondary-click budget timeout)
  (with-input-events '(key pointer)
    (lambda ()
      (let loop ((left budget) (edges 0) (buttons '()))
        (if (= left 0) (list edges buttons)
            (let ((event (input-read-event timeout)))
              (cond
                ((not event) (list edges buttons))
                ((input-event-matches? event 'escape '() 'down)
                 (list edges buttons))
                ((eq? (input-event-kind event) 'recovery)
                 (loop (- left 1) edges (input-event-recovery-buttons event)))
                ((eq? (input-event-kind event) 'pointer)
                 (let* ((position (input-event-position event))
                        (cell (input-position->console-cell
                                (car position) (cadr position)))
                        (secondary (eq? (input-event-pointer-button event)
                                        'secondary)))
                   (write (list (input-event-pointer-action event)
                                (input-event-pointer-button event)
                                (input-event-pointer-buttons event) position cell))
                   (newline)
                   (when (and cell secondary)
                     (console-write-at! (car cell) (cadr cell)
                       (if (eq? (input-event-pointer-action event) 'down) "D" "U")))
                   (loop (- left 1) (+ edges (if secondary 1 0))
                         (input-event-pointer-buttons event))))
                (else (loop (- left 1) edges buttons)))))))))
(when (main-module?)
  (write (demo-secondary-click 20 500))
  (newline))
