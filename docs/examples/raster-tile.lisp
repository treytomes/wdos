;;; Run in a FRESH demo session: layer 0 must be unused, including its reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; Four 16x16 tiles drawn in code with (require 'raster) -- grass, grass with
;;; flowers, a dirt path and a stone -- made one image, cut into a tile set,
;;; and shown as a small map. Two finite frames, no input wait/audio/files;
;;; touches only layer 0.
(require 'raster)

(define tile-size 16)

;; Grass tufts, two blades each, at places a cheap hash picks, so the sheet
;; looks the same every run. Crisp, so the pixels stay pixel-art hard.
(define (draw-grass! r x0)
  (raster-fill! r (rect-path x0 0 tile-size tile-size) (color 68 170 34) 'crisp #t)
  (do ((k 0 (+ k 1))) ((= k 6))
    (let ((x (+ x0 (modulo (* k 5) 13))) (y (+ 4 (modulo (* k 7) 11))))
      (raster-fill! r (polygon-path (list (list x y) (list (+ x 0.5) (- y 3)) (list (+ x 2) (- y 1))
                                          (list (+ x 3.5) (- y 4)) (list (+ x 4) y)))
                    (color 46 125 24) 'crisp #t))))

(define (draw-flowers! r x0)
  (draw-grass! r x0)
  (for-each (lambda (spot)
              (let ((x (+ x0 (car spot))) (y (cadr spot)))
                ;; Anti-aliased petals, a hard yellow centre.
                (raster-fill! r (circle-path x y 2) (color 240 240 255))
                (raster-fill! r (rect-path (- x 0.5) (- y 0.5) 1 1) (color 250 210 40) 'crisp #t)))
            '((4.5 4.5) (11.5 9.5) (5.5 12.5))))

(define (draw-path! r x0)
  (draw-grass! r x0)
  ;; A sandy band with soft edges, and a few pebbles.
  (raster-fill! r (rect-path x0 4 tile-size 8) (color 190 150 90))
  (raster-fill! r '((M 0 4) (Q 8 2 16 4) (L 16 5) (Q 8 3 0 5) (Z)) (color 150 110 60)
                'transform (transform-translate (transform-identity) x0 0))
  (for-each (lambda (p) (raster-fill! r (ellipse-path (+ x0 (car p)) (cadr p) 1 0.75) (color 120 100 80)))
            '((3 7) (9 9.5) (13 6.5))))

(define (draw-stone! r x0)
  (draw-grass! r x0)
  ;; Shadow, body and highlight: the same rounded shape three times.
  (let ((stone (rect-path 3 5 10 8 3)))
    (raster-fill! r stone (color 0 0 0) 'opacity 0.3
                  'transform (transform-translate (transform-identity) (+ x0 1) 1.5))
    (raster-fill! r stone (color 140 140 150)
                  'transform (transform-translate (transform-identity) x0 0))
    (raster-fill! r (ellipse-path (+ x0 6.5) 7.5 2.5 1.25) (color 200 200 210 200))))

;; The sheet: four tiles side by side, as make-tile-set cuts them.
(define (tile-sheet)
  (let ((r (make-raster (* 4 tile-size) tile-size)))
    (draw-grass! r 0)
    (draw-flowers! r tile-size)
    (draw-path! r (* 2 tile-size))
    (draw-stone! r (* 3 tile-size))
    r))

(define demo-map
  '#(#(0 0 1 0 0 3 0 0)
     #(2 2 2 2 2 2 2 2)
     #(0 3 0 0 1 0 0 1)
     #(1 0 0 1 0 0 3 0)))

(define (demo-raster-tile)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-raster-tile: layer 0 must be unused/off in a fresh session"))
  (let ((image #f) (tiles #f) (layer #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (set! image (raster->image (tile-sheet)))
        (set! tiles (make-tile-set image tile-size tile-size))
        (set-display-mode! 0 'tile)
        (set! layer (display-layer 0)) ; keep transient authority out of globals/_
        (set-display-tile-set! layer tiles)
        (set-cell-size! layer 32 32)
        (set-tile-map! layer demo-map)
        (wait-frame)
        (set-tile! layer 0 0 1)
        (wait-frame))
      (lambda ()
        (when layer
          (clear! layer)
          (set-display-tile-set! layer #f))
        (when tiles (release-tile-set! tiles))
        (when image (release-image! image))
        (when layer (set-display-mode! 0 'off))))))
(when (main-module?) (demo-raster-tile))
