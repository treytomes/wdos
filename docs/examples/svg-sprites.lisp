;;; Run in a FRESH demo session: layer 0 must be unused, including its reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; /usr/images/slime-walk.svg keeps a slime's four walk frames as Inkscape
;;; layers, all but the first hidden. Each is rendered by id into its own
;;; image, its shadow layer too, and two slimes walk across the screen,
;;; changing frame every third video frame. Twelve finite frames, no input
;;; wait/audio/files written; touches only layer 0.
(require 'svg)

(define (demo-svg-sprites)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-svg-sprites: layer 0 must be unused/off in a fresh session"))
  (let ((frames '()) (shadow #f) (sprites '()) (layer #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (let ((doc (svg-load "/usr/images/slime-walk.svg")))
          ;; Track each image as it is made, so a refusal still releases the rest.
          (for-each (lambda (id) (set! frames (append frames (list (svg->image doc 32 32 'id id)))))
                    '("walk-1" "walk-2" "walk-3" "walk-4"))
          (set! shadow (svg->image doc 32 32 'id "shadow")))
        ;; A shadow and a body for each slime, the shadow first so it is under.
        (do ((k 0 (+ k 1))) ((= k 2))
          (set! sprites (append sprites (list (make-sprite shadow) (make-sprite (car frames))))))
        (set-display-mode! 0 'sprite)
        (set! layer (display-layer 0)) ; keep transient authority out of globals/_
        (for-each (lambda (sprite) (display-add-sprite! layer sprite)) sprites)
        (do ((tick 0 (+ tick 1))) ((= tick 12))
          (let loop ((s sprites) (k 0))
            (unless (null? s)
              (let ((x (+ 24 (* 3 tick) (* k 24))) (y (+ 24 (* k 20))))
                (set-sprite-position! (car s) x y)
                (set-sprite-position! (cadr s) x y)
                (set-sprite-image! (cadr s) (list-ref frames (modulo (+ k (quotient tick 3)) 4))))
              (loop (cddr s) (+ k 1))))
          (wait-frame)))
      (lambda ()
        (when layer (display-clear-sprites! layer))
        (for-each release-sprite! sprites)
        (for-each release-image! frames)
        (when shadow (release-image! shadow))
        (when layer (set-display-mode! 0 'off))))))
(when (main-module?) (demo-svg-sprites))
