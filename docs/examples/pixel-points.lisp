;;; FRESH demo session only; layer 0 and all its reserves must be unused.
;;; Two frames keep even reference datum replay within its finite call budget.
;;; 100 individual set-pixel! calls/frame fit one 2800-byte graphics batch.
(define (demo-pixel-points)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-pixel-points: layer 0 must be unused/off in a fresh session"))
  (dynamic-wind
    (lambda () (set-display-mode! 0 'pixel))
    (lambda ()
      (let ((d (display-layer 0)))
        (clear! d)
        (set-pen-color! d color:cyan)
        (console-flush) ; setup is not part of the per-frame point envelope
        (do ((frame 0 (+ frame 1))) ((= frame 2))
          (do ((i 0 (+ i 1))) ((= i 100))
            (set-pixel! d i (+ 10 frame)))
          (wait-frame))))
    (lambda () (set-display-mode! 0 'off))))
(when (main-module?) (demo-pixel-points))
