;;; Run in a FRESH COMPILED session: layer 0 must be unused, including its reserves.
;;; The reference evaluator sends each pixel as its own call, and a datum that
;;; waits for a frame may make at most 256, so there the frames are refused.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; Circles, an arc, Bezier curves and thick lines, all in a translucent color:
;;; each pixel blends once, and the circle crossing the left edge keeps its
;;; shape. Five finite frames, no input wait/audio/images; touches only layer 0.
(define (demo-pixel-curves)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-pixel-curves: layer 0 must be unused/off in a fresh session"))
  (dynamic-wind
    (lambda () (set-display-mode! 0 'pixel))
    (lambda ()
      (let ((d (display-layer 0)) ; keep transient authority out of globals/_
            (ink (color 255 255 0 160)))
        (clear! d)
        (draw-circle d 60 60 40 ink)
        (fill-circle d 160 60 30 (color 0 128 255 160))
        (draw-circle d 0 160 30 ink)              ; crosses the left edge
        (draw-arc d 160 60 40 180 360 ink)        ; the top half, clockwise
        (draw-bezier d 20 220 120 120 220 220 ink)             ; quadratic
        (draw-bezier d 20 260 80 160 160 360 220 260 color:green) ; cubic
        (draw-thick-line d 240 40 340 120 7 (color 255 0 0 160))
        (draw-thick-line d 240 160 340 160 1 ink) ; width 1 is draw-line
        (console-flush)
        (do ((i 0 (+ i 1))) ((= i 5)) (wait-frame))))
    (lambda ()
      ;; Off detaches only our slot; manager reserves remain until VM teardown.
      (set-display-mode! 0 'off))))
(when (main-module?) (demo-pixel-curves))
