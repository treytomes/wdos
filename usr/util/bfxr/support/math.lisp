;; Private utility helpers; do not replace another home's game-* procedures.
(define (bfxr-support-clamp value low high)
  (if (> low high) (error "bfxr-support-clamp: reversed bounds"))
  (max low (min high value)))
(define (bfxr-support-round-cell value) (inexact->exact (round value)))
(define (bfxr-support-random-next seed)
  (if (not (and (integer? seed) (exact? seed))) (error "bfxr-support-random-next: expected an exact integer seed"))
  (modulo (+ (* seed 1103515245) 12345) 2147483648))
