;;; Run in a FRESH demo session: layer 0 must be unused, including its reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; Each stroke join (miter, round, bevel) and each cap (butt, round, square)
;;; drawn side by side with (require 'raster), each over a thin line showing
;;; the path itself; then made an image and drawn twice the size. Two finite
;;; frames, no input wait/audio/files; touches only layer 0.
(require 'raster)

(define stroke-ink (color 70 110 200))
(define path-ink (color 250 250 250))

;; A wide stroke, then the path it follows as a one-pixel line over it.
(define (show-stroke! r path . options)
  (apply raster-stroke! (append (list r path stroke-ink 8) options))
  (raster-stroke! r path path-ink 1))

(define (stroke-sheet)
  (let ((r (make-raster 144 80 (color 30 30 40))))
    ;; Joins: the same corner three ways.
    (for-each (lambda (join-x)
                (let ((join (car join-x)) (x (cadr join-x)))
                  (show-stroke! r (list (list 'M x 34) (list 'L (+ x 18) 8) (list 'L (+ x 36) 34)) 'join join)))
              '((miter 8) (round 56) (bevel 104)))
    ;; Caps: the same line three ways, ending at the faint guides.
    (for-each (lambda (cap-y)
                (show-stroke! r (list (list 'M 24 (cadr cap-y)) (list 'L 120 (cadr cap-y))) 'cap (car cap-y)))
              '((butt 48) (round 60) (square 72)))
    (raster-stroke! r '((M 24 42) (L 24 78)) (color 120 120 130) 1)
    (raster-stroke! r '((M 120 42) (L 120 78)) (color 120 120 130) 1)
    r))

(define (demo-raster-strokes)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-raster-strokes: layer 0 must be unused/off in a fresh session"))
  (let ((image #f))
    (dynamic-wind
      (lambda () (set-display-mode! 0 'pixel))
      (lambda ()
        (set! image (raster->image (stroke-sheet)))
        (let ((d (display-layer 0))) ; keep transient authority out of globals/_
          (clear! d)
          (draw-image d image 8 8 288 160)
          (console-flush)
          (do ((i 0 (+ i 1))) ((= i 2)) (wait-frame))))
      (lambda ()
        (when image (release-image! image))
        ;; Off detaches only our slot; manager reserves remain until VM teardown.
        (set-display-mode! 0 'off)))))
(when (main-module?) (demo-raster-strokes))
