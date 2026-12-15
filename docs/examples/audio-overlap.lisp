;;; Click Enable sound, then (run-file "/usr/examples/audio-overlap.lisp").
;;; Loading defines these procedures but never starts sound.
(define (audio-example-square period)
  (let ((samples (make-vector 8000 0)))
    (let loop ((i 0))
      (when (< i 8000)
        (vector-set! samples i (if (< (modulo i period) (quotient period 2)) 16000 -16000))
        (loop (+ i 1))))
    (audio-clip samples 8000)))
(define (audio-example-overlap)
  (let ((first (audio-example-square 20)) (second (audio-example-square 32)))
    (if (audio-ready?)
        (begin (audio-play! first 0.1) (audio-play! second 0.1)
               (display "Two finite voices accepted; they may overlap.") (newline))
        (begin (display "Sound is not ready: ") (display (audio-state)) (newline)
               (display "Use Enable sound, then run this example again.") (newline)))))
(when (main-module?) (audio-example-overlap))
;;; It prints nothing when loaded; explicit run output depends on readiness.
