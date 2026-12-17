;; Pure helpers shared by the console games. No host/device access.
(define (game-clamp value low high)
  (if (> low high) (error "game-clamp: reversed bounds"))
  (max low (min high value)))
(define (game-round-cell value) (inexact->exact (round value)))
(define (game-random-next seed)
  (if (not (and (integer? seed) (exact? seed))) (error "game-random-next: expected an exact integer seed"))
  (modulo (+ (* seed 1103515245) 12345) 2147483648))
