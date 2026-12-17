;;; Run in a FRESH demo session: layer 0 must be unused, including its reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; Five finite frames, no input wait/audio/images; touches only layer 0.
(define (demo-pixel-shapes)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-pixel-shapes: layer 0 must be unused/off in a fresh session"))
  (dynamic-wind
    (lambda () (set-display-mode! 0 'pixel))
    (lambda ()
      (let ((d (display-layer 0))) ; keep transient authority out of globals/_
        (clear! d)
        (set-display-alpha! d 3/4)
        (set-pen-color! d color:yellow)
        (set-pixel! d 4 4)
        (draw-line d -4 8 80 20)
        (draw-rect d 8 12 100 80)
        (fill-rect d 20 24 70 60 (color 255 0 0 128))
        (draw-poly d '((110 20) (160 30) (140 90)))
        (fill-poly d #(#(170 20) #(230 20) #(200 90)) color:green)
        (draw-ellipse d 8 100 100 170)
        (fill-ellipse d 110 100 200 170 (color 0 128 255 160))
        (scroll-x! d 2)
        (scroll-y! d -1)
        (console-flush)
        (do ((i 0 (+ i 1))) ((= i 5)) (wait-frame))))
    (lambda ()
      ;; Off detaches only our slot; manager reserves remain until VM teardown.
      (set-display-mode! 0 'off))))
(when (main-module?) (demo-pixel-shapes))
