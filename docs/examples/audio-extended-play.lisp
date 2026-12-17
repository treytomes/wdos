;;; One cautious audition per explicit call/run. Never enables sound.
(require 'audio-synth)
(define (audition-extended-wave wave seed)
  ;; Validate selection before checking readiness; no unsupported-label fallback.
  (let ((p (audio-synth-parameters (list (cons 'waveform wave) '(frequency . 440)
                                      '(amplitude . 0.5) '(attack . 0.01)
                                      '(release . 0.05)))))
    (if (audio-ready?)
        (let ((clip (audio-synthesize p 16000 0.2 seed)) (voice #f))
          (dynamic-wind
            (lambda () #f)
            (lambda ()
              (set! voice (audio-play-voice! clip 0.02))
              (let loop ((left 24))
                (when (and (> left 0) (eq? (audio-voice-state voice) 'playing))
                  (wait-frame)
                  (loop (- left 1)))))
            (lambda ()
              ;; Cancelled/stale ownership must not mask interruption cleanup.
              (when voice
                (guard (e (else #f))
                  (when (eq? (audio-voice-state voice) 'playing) (audio-stop! voice))))))
          (write (list wave 'audition-finished))
          (newline))
        (display "Sound is not ready; nothing played.\n"))))
(when (main-module?) (audition-extended-wave 'breaker 42))
