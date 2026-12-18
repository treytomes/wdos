;;; Run in a FRESH demo session: layers 0 and 1 must be unused, including their reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; A small JRPG scene, every picture drawn from /usr/images at load time:
;;; the ground is jrpg-tiles.svg rendered into a tile set and laid out as a
;;; map on layer 1, and a slime from slime-walk.svg walks along the path on
;;; layer 0, in front, its frame changing every other video frame over a
;;; shadow. Ten finite frames, so it runs in the reference evaluator too: that
;;; journals every call one typed line makes, at most 256, and a frame here
;;; costs about ten. No input wait/audio/files written; touches only layers 0
;;; and 1.
(require 'svg)

;; 0 grass, 1 water, 2 path, 3 tree.
(define jrpg-scene-map
  '#(#(3 0 0 0 3 0 0 0 0 3)
     #(0 0 1 1 0 0 3 0 0 0)
     #(2 2 2 2 2 2 2 2 2 2)
     #(0 0 0 0 0 0 0 1 1 0)
     #(3 0 3 0 0 0 0 1 1 3)))

(define jrpg-scene-cell 32)

(define (demo-jrpg-scene)
  (unless (and (eq? (display-mode 0) 'off) (eq? (display-mode 1) 'off))
    (error "demo-jrpg-scene: layers 0 and 1 must be unused/off in a fresh session"))
  (let ((sheet #f) (tiles #f) (frames '()) (shadow #f) (body #f) (under #f)
        (ground #f) (actors #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        ;; Load time: every image is rendered once, before the first frame.
        (set! sheet (svg->image (svg-load "/usr/images/jrpg-tiles.svg") (* 4 jrpg-scene-cell) jrpg-scene-cell))
        (set! tiles (make-tile-set sheet jrpg-scene-cell jrpg-scene-cell))
        (let ((slime (svg-load "/usr/images/slime-walk.svg")))
          (for-each (lambda (id)
                      (set! frames (append frames (list (svg->image slime jrpg-scene-cell jrpg-scene-cell 'id id)))))
                    '("walk-1" "walk-2" "walk-3" "walk-4"))
          (set! shadow (svg->image slime jrpg-scene-cell jrpg-scene-cell 'id "shadow")))
        (set! under (make-sprite shadow))
        (set! body (make-sprite (car frames)))
        ;; The ground behind, the slime in front.
        (set-display-mode! 1 'tile)
        (set! ground (display-layer 1)) ; keep transient authority out of globals/_
        (set-display-tile-set! ground tiles)
        (set-cell-size! ground jrpg-scene-cell jrpg-scene-cell)
        (set-tile-map! ground jrpg-scene-map)
        (set-display-mode! 0 'sprite)
        (set! actors (display-layer 0))
        (display-add-sprite! actors under)
        (display-add-sprite! actors body)
        ;; Each frame: the slime steps along the path, row 2.
        (do ((tick 0 (+ tick 1))) ((= tick 10))
          (let ((x (* 28 tick)) (y (* 2 jrpg-scene-cell)))
            (set-sprite-position! under x y)
            (set-sprite-position! body x y)
            ;; Only when the frame changes: every call counts in the reference replay.
            (if (even? tick)
                (set-sprite-image! body (list-ref frames (modulo (quotient tick 2) 4)))))
          (wait-frame)))
      (lambda ()
        (when actors (display-clear-sprites! actors))
        (when body (release-sprite! body))
        (when under (release-sprite! under))
        (for-each release-image! frames)
        (when shadow (release-image! shadow))
        (when ground
          (clear! ground)
          (set-display-tile-set! ground #f))
        (when tiles (release-tile-set! tiles))
        (when sheet (release-image! sheet))
        (when actors (set-display-mode! 0 'off))
        (when ground (set-display-mode! 1 'off))))))
(when (main-module?) (demo-jrpg-scene))
