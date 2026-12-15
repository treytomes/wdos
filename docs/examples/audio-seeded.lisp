;;; Finite, device-free generation; load/require only install definitions.
(require 'audio-synth)
(define (seeded-pickup seed)
  (audio-synthesize (audio-synth-preset 'pickup seed) 8000 0.1 seed))
(define (seeded-audio-summary)
  (let ((clip (seeded-pickup 42)))
    (write (list (audio-clip-sample-rate clip)
                 (audio-clip-sample-count clip)
                 (audio-clip-duration clip)))
    (newline)))
(when (main-module?) (seeded-audio-summary))
;;; Explicit run-file prints:
;;;   (8000 800 1/10)
