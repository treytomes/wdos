;;; No playback. Explicit run inspects readiness/caps and stops this convenience
;;; owner's voices. Other low-level fds and Hosts remain independent.
(define (audio-example-status)
  (display "Sound state: ") (display (audio-state)) (newline)
  (display "Ready snapshot: ") (write (audio-ready?)) (newline)
  (write (audio-capabilities)) (newline)
  (audio-stop-all!)
  (display "Convenience-owner voices stopped.") (newline))
(when (main-module?) (audio-example-status))
;;; It prints nothing when loaded; explicit run output depends on the backend.
