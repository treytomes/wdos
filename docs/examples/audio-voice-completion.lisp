;;; Bounded cooperative polling, never an infinite completion wait or wall-clock
;;; guess. Loading/require is quiet. Explicit run checks readiness first.
(define (audio-example-voice-completion)
  (if (not (audio-ready?))
      (begin
        (display "Sound is not ready: ") (display (audio-state)) (newline)
        (display "Use Enable sound, then explicitly run again.") (newline)
        (list 'not-ready))
      (let ((samples (make-vector 1600 0)))
        (let fill ((i 0))
          (when (< i 1600)
            (vector-set! samples i (if (< (modulo i 20) 10) 4000 -4000))
            (fill (+ i 1))))
        (let ((voice (audio-play-voice! (audio-clip samples 8000) 0.02)))
          (let poll ((remaining 24))
            (let ((state (audio-voice-state voice)))
              (cond
                ((not (eq? state 'playing)) (list 'observed state))
                ((= remaining 0)
                 ;; Frames only cooperate with the UI. They cannot advance the
                 ;; audio clock or prove natural completion, even after 24 frames.
                 (audio-stop! voice)
                 (list 'poll-limit (audio-voice-state voice)))
                (else (wait-frame) (poll (- remaining 1))))))))))
(when (main-module?)
  (write (audio-example-voice-completion)) (newline))
;;; Explicit run reports (observed completed/cancelled/...) or (poll-limit stopped).
;;; The local token never becomes _, a global or a persistent callback.
