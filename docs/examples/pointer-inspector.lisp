;;; Finite mixed input: (run-file "/usr/examples/pointer-inspector.lisp").
;;; load/require install definitions only. Twenty polls, at most 100ms each.
(define (pointer-inspector)
  (with-input-events
    (lambda ()
      (let loop ((remaining 20))
        (if (> remaining 0)
            (let ((e (input-read-event 100)))
              (when e
                (write (list (input-event-kind e)
                             (input-event-position e)
                             (input-event-pointer-action e)
                             (input-event-pointer-buttons e)
                             (input-event-wheel-delta e)
                             (input-event-wheel-unit e)
                             (input-event-recovery-buttons e)
                             (input-event-recovery-position e)))
                (newline))
              (unless (and e (input-event-matches? e 'escape '() 'down))
                (loop (- remaining 1)))))))))
(when (main-module?) (pointer-inspector))
