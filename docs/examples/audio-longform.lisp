;;; Compiled-only, finite manual acceptance fixture. Quiet load; explicit run.
;;; Original 15-second mono musical phrase, not speech or a streaming demo.
(define (audio-longform-clip)
  ;; Keep phase continuous across note boundaries. The short amplitude ramps
  ;; make pitch changes gentle; a half-second note is not a separately played clip.
  (let ((rate 16000) (count 240000) (samples (make-vector 240000 0))
        (phase 0.0) (notes '#(261.63 329.63 392.0 329.63 293.66 349.23 440.0 349.23)))
    (let fill ((i 0))
      (when (< i count)
        (when (= (modulo i rate) 0)
          (display "Preparing second ") (display (+ 1 (quotient i rate)))
          (display "/15") (newline) (console-flush) (wait-frame))
        (let* ((within (modulo i 8000))
               (envelope (min 1.0 (/ within 320.0) (/ (- 7999 within) 320.0)))
               (frequency (vector-ref notes (modulo (quotient i 8000) 8))))
          (vector-set! samples i (exact (round (* 6000.0 envelope (sin (* 6.283185307179586 phase))))))
          (set! phase (+ phase (/ frequency rate)))
          (set! phase (- phase (floor phase))))
        (fill (+ i 1))))
    (audio-clip samples rate)))

(define (audio-longform-test mode)
  "(audio-longform-test mode)
Compiled-only manual fixture: complete, stop, background or sleep. Explicit low-gain 15-second phrase. Escape stops only its local voice; stop also stops after three observed seconds. No activation, global voice roots, file writes or automatic restart."
  (unless (memq mode '(complete stop background sleep))
    (error "audio-longform-test: expected complete, stop, background or sleep"))
  (if (not (audio-ready?))
      (begin (display "Sound is not ready; enable it and explicitly run again.") (newline)
             (list 'not-ready (audio-state)))
      (let ((clip (audio-longform-clip)) (voice #f) (reason 'observed))
        (display "Playing 15 seconds; Escape stops. Mode: ") (display mode) (newline)
        (console-flush)
        (with-input-events
          (lambda ()
            (dynamic-wind
              (lambda () #f)
              (lambda ()
                (set! voice (audio-play-voice! clip 0.1))
                (let ((started (get-internal-real-time)))
                  (let poll ()
                    (let ((state (audio-voice-state voice))
                          (elapsed (- (get-internal-real-time) started)))
                      (cond
                        ((not (eq? state 'playing)) (list reason state))
                        ((and (eq? mode 'stop) (>= elapsed 3000))
                         (set! reason 'automatic-stop) (audio-stop! voice)
                         (list reason (audio-voice-state voice)))
                        ((>= elapsed 25000)
                         (set! reason 'deadline) (audio-stop! voice)
                         (list reason (audio-voice-state voice)))
                        (else
                          (let ((event (input-read-event 0)))
                            (if (and event (input-event-matches? event 'escape '() 'down))
                                (begin (set! reason 'escape) (audio-stop! voice)
                                       (list reason (audio-voice-state voice)))
                                (begin (wait-frame) (poll))))))))))
              (lambda ()
                ;; No stale-token mutation after accepted restore or Host teardown.
                (when (and voice (not (eq? (audio-voice-state voice) 'stale)))
                  (audio-stop! voice)))))))))

(when (main-module?)
  (write (audio-longform-test 'complete)) (newline))
