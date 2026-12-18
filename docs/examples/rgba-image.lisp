;;; Run in a FRESH demo session: layer 0 must be unused, including its reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; A grass tile computed byte by byte, made an image with rgba->image, drawn
;;; at four sizes and released. Two finite frames, no input wait/audio/files;
;;; touches only layer 0.
(define (grass-bytes size)
  ;; Green with darker blades: a pixel is a blade where a cheap hash of its
  ;; place says so, so the tile looks the same every run.
  (let ((bytes (make-bytevector (* size size 4) 0)))
    (do ((y 0 (+ y 1))) ((= y size) bytes)
      (do ((x 0 (+ x 1))) ((= x size))
        (let ((at (* 4 (+ x (* y size))))
              (blade (< (modulo (+ (* x 37) (* y 91) (* x y 13)) 17) 4)))
          (bytevector-u8-set! bytes at (if blade 46 68))
          (bytevector-u8-set! bytes (+ at 1) (if blade 125 170))
          (bytevector-u8-set! bytes (+ at 2) (if blade 24 34))
          (bytevector-u8-set! bytes (+ at 3) 255))))))
(define (demo-rgba-image)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-rgba-image: layer 0 must be unused/off in a fresh session"))
  (dynamic-wind
    (lambda () (set-display-mode! 0 'pixel))
    (lambda ()
      (let ((d (display-layer 0)) ; keep transient authority out of globals/_
            (tile (rgba->image 16 16 (grass-bytes 16))))
        (dynamic-wind
          (lambda () #f)
          (lambda ()
            (clear! d)
            (draw-image d tile 8 8)
            (draw-image d tile 32 8 32 32)
            (draw-image d tile 72 8 64 64)
            (draw-image d tile 144 8 128 128)
            (console-flush)
            (do ((i 0 (+ i 1))) ((= i 2)) (wait-frame)))
          (lambda () (release-image! tile)))))
    (lambda ()
      ;; Off detaches only our slot; manager reserves remain until VM teardown.
      (set-display-mode! 0 'off))))
(when (main-module?) (demo-rgba-image))
