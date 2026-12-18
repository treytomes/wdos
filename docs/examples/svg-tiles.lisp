;;; Run in a FRESH demo session: layer 0 must be unused, including its reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; /usr/images/jrpg-tiles.svg, four 16x16 tiles drawn in an editor, rendered
;;; at twice its size into one image, cut into a tile set and shown as a map.
;;; Rendering at a whole multiple of the viewBox keeps the tile edges on
;;; pixel edges, so the ground shows no seams. Two finite frames, no input
;;; wait/audio/files written; touches only layer 0.
(require 'svg)

(define svg-tiles-map
  '#(#(0 0 2 0 0 3 0 0 3 0)
     #(1 1 2 1 1 1 0 0 0 0)
     #(0 0 2 2 2 2 2 2 2 2)
     #(3 0 0 0 0 0 0 3 0 0)))

(define (demo-svg-tiles)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-svg-tiles: layer 0 must be unused/off in a fresh session"))
  (let ((image #f) (tiles #f) (layer #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        ;; 64x16 user units at 128x32 pixels: each tile is 32 pixels square.
        (set! image (svg->image (svg-load "/usr/images/jrpg-tiles.svg") 128 32))
        (set! tiles (make-tile-set image 32 32))
        (set-display-mode! 0 'tile)
        (set! layer (display-layer 0)) ; keep transient authority out of globals/_
        (set-display-tile-set! layer tiles)
        (set-cell-size! layer 32 32)
        (set-tile-map! layer svg-tiles-map)
        (wait-frame)
        (set-tile! layer 9 3 1)
        (wait-frame))
      (lambda ()
        (when layer
          (clear! layer)
          (set-display-tile-set! layer #f))
        (when tiles (release-tile-set! tiles))
        (when image (release-image! image))
        (when layer (set-display-mode! 0 'off))))))
(when (main-module?) (demo-svg-tiles))
