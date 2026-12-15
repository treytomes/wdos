;;; Finite cautious playback; explicit run-file only, never enables sound.
(require 'audio-synth)
(define (play-seeded-laser seed)
  (if (audio-ready?)
      (let ((clip (audio-synthesize (audio-synth-preset 'laser seed) 16000 0.2 seed)))
        (audio-play! clip 0.02)
        (display "Finite seeded laser accepted.\n"))
      (display "Sound is not ready; nothing played.\n")))
(when (main-module?) (play-seeded-laser 42))
;;; Explicit run-file without a ready device prints:
;;;   Sound is not ready; nothing played.
