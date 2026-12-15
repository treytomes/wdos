;;; (run-file "/usr/examples/keyboard-inspectors.lisp") starts general input.
;;; Escape, 20 events or 1000ms inactivity stops. No files are saved by Ctrl+S.
;;; After loading, (demo-legacy-keys 20 1000) demonstrates the old raw reader.
;;; Tests can pass timeout 0: polls never wait and must guard #f.
(define (demo-legacy-keys budget timeout)
  (with-console-input-mode 'raw
    (lambda ()
      (let loop ((left budget) (seen '()))
        (if (= left 0) (reverse seen)
            (let ((event (console-read-event timeout)))
              (if (not event) (reverse seen)
                  (let ((summary (list (console-event-kind event)
                                       (console-event-key event)
                                       (console-event-action event)
                                       (console-event-char event)
                                       (console-event-modifiers event))))
                    (write summary) (newline)
                    (if (eq? (console-event-key event) 'escape)
                        (reverse (cons summary seen))
                        (loop (- left 1) (cons summary seen)))))))))))
(define (demo-general-keys budget timeout)
  (with-input-events
    (lambda ()
      (let loop ((left budget) (held '()) (saves 0))
        (if (= left 0) (list saves held)
            (let ((event (input-read-event timeout)))
              (cond
                ((not event) (list saves held))
                ((input-event-matches? event 'escape '() 'down) (list saves held))
                ((eq? (input-event-kind event) 'recovery)
                 ; Discard edge-derived state; use the historical boundary snapshot.
                 (write (list 'resync (input-event-recovery-reason event)
                              (input-event-recovery-dropped event)))
                 (newline)
                 (loop (- left 1) (input-event-recovery-keys event) saves))
                ((input-event-matches? event 's '(ctrl) 'down)
                 (display "Ctrl+S matched (no save)") (newline)
                 (loop (- left 1) held (+ saves 1)))
                (else (loop (- left 1) held saves)))))))))
(when (main-module?)
  (write (demo-general-keys 20 1000))
  (newline))
;;; Quiet on load. Legacy and general readers never compete within one scope.
