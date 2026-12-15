;;; Mark complete console cells while primary is held. No unshipped pixel API.
;;; Twenty bounded polls; Escape stops. load/require do not start input.
(define (pointer-console-draw)
  (with-console-state
    (lambda ()
      (set-console-cursor-visible! #f)
      (with-input-events '(key pointer resize)
        (lambda ()
          (let loop ((remaining 20))
            (if (> remaining 0)
                (let ((e (input-read-event 100)))
                  ;; Cancel/recovery must end derived gestures. Here every sample
                  ;; carries held state; no separately latched drag flag exists.
                  (when (and e (eq? (input-event-kind e) 'pointer)
                             (memq 'primary (input-event-pointer-buttons e)))
                    (let* ((p (input-event-position e))
                           (cell (input-position->console-cell (car p) (cadr p))))
                      (when cell (console-write-at! (car cell) (cadr cell) "*"))))
                  (unless (and e (input-event-matches? e 'escape '() 'down))
                    (loop (- remaining 1)))))))))))
(when (main-module?) (pointer-console-draw))
