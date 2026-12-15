;;; Loading only defines data/procedures. Click the genuine Enable sound button,
;;; then (run-file "/usr/examples/audio-tone.lisp"). Never an autoplay test.
(define (audio-example-sine frequency)
  (let ((samples (make-vector 4410 0)) (rate 22050))
    (let loop ((i 0))
      (when (< i (vector-length samples))
        ;; Explicit finite sine-to-signed16 conversion; constructor never clips.
        (vector-set! samples i
          (exact (round (* 30000 (sin (/ (* 6.283185307179586 frequency i) rate))))))
        (loop (+ i 1))))
    (audio-clip samples rate)))
(define (audio-example-tone)
  (if (audio-ready?)
      (begin (audio-play! (audio-example-sine 440) 0.1)
             (display "One finite voice accepted; audibility is not guaranteed.") (newline))
      (begin (display "Sound is not ready: ") (display (audio-state)) (newline)
             (display "Use Enable sound, then run this example again.") (newline))))
(when (main-module?) (audio-example-tone))
;;; It prints nothing when loaded; explicit run output depends on readiness.
