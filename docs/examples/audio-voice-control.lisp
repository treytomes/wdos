;;; Finite tracked voice, no playback on load/require. Run only after Enable sound.
;;; Tokens stay local; this program returns ordinary state symbols, never a token.
(define (audio-example-voice-control)
  (if (not (audio-ready?))
      (begin
        (display "Sound is not ready: ") (display (audio-state)) (newline)
        (display "Use Enable sound, then explicitly run again.") (newline)
        (list 'not-ready))
      (let ((samples (make-vector 1600 0)))
        ;; 0.2-second, 400 Hz square at 8000 Hz; integer PCM, low gain.
        (let loop ((i 0))
          (when (< i 1600)
            (vector-set! samples i (if (< (modulo i 20) 10) 4000 -4000))
            (loop (+ i 1))))
        (let ((voice (audio-play-voice! (audio-clip samples 8000) 0.02)))
          (let ((initial (audio-voice-state voice)))
            ;; A query is a snapshot, not a promise that the voice is still active.
            ;; A terminal race can make gain refuse; do not recreate the voice.
            (when (eq? initial 'playing)
              (guard (e (#t (display "Voice ended before gain acceptance.") (newline)))
                (set-audio-voice-gain! voice 0.01)))
            (audio-stop! voice)
            (list initial (audio-voice-state voice)))))))
(when (main-module?)
  (write (audio-example-voice-control)) (newline))
;;; Explicit run reports e.g. (playing stopped), or a later terminal snapshot.
;;; Acceptance is not proof of speakers; stop/gain may click.
