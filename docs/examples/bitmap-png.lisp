;;; Finite PNG load/crop/save; optional pixel draw/snapshot/save.
;;; Quiet load. Fresh /tmp output directory only; never overwrite an old run.
(define (%bitmap-png-fixture)
  (bytevector 137 80 78 71 13 10 26 10 0 0 0 13 73 72 68 82
    0 0 0 2 0 0 0 2 8 6 0 0 0 114 182 13 36 0 0 0 29 73 68 65 84
    120 1 1 18 0 237 255 0 255 0 0 255 0 255 0 128 0 7 8 9 0 0 0 255
    255 51 138 5 148 48 249 131 153 0 0 0 0 73 69 78 68 174 66 96 130))
(define (bitmap-png-demo root . options)
  (if (> (length options) 1) (error "bitmap-png-demo: too many options"))
  (let ((draw? (if (null? options) #f (car options))))
    (if (not (boolean? draw?)) (error "bitmap-png-demo: expected boolean draw option"))
    (if (file-exists? root) (error "bitmap-png-demo: output directory already exists"))
    (if (and draw? (not (eq? (display-mode 0) 'off)))
        (error "bitmap-png-demo: requires fresh unused layer 0"))
    (make-directory root)
    (let ((source (string-append root "/source.png"))
          (cropped (string-append root "/cropped.png"))
          (pixels (string-append root "/pixels.png")))
      (call-with-binary-output-file source
        (lambda (port) (write-bytevector (%bitmap-png-fixture) port)))
      (let ((image (load-image source)))
        (dynamic-wind
          (lambda () #f)
          (lambda ()
            (let ((crop (image-region image 0 0 2 1)))
              (dynamic-wind
                (lambda () #f)
                (lambda ()
                  (save-image crop cropped)
                  (if draw?
                      (begin
                        (set-display-mode! 0 'pixel)
                        (let ((d (display-layer 0)))
                          (draw-image d crop 4 4 32 16 0 0 2 1)
                          (let ((snapshot (image-region d 4 4 32 16)))
                            (dynamic-wind
                              (lambda () #f)
                              (lambda () (save-image snapshot pixels))
                              (lambda () (release-image! snapshot))))
                          (wait-frame)
                          (wait-frame))))
                  (write (list (image-width image) (image-height image)
                               (= (color-alpha (image-pixel image 0 1)) 0)))
                  (newline))
                (lambda () (release-image! crop)))))
          (lambda ()
            (release-image! image)
            (if draw? (set-display-mode! 0 'off)))))))
  (if #f #f))
(when (main-module?) (bitmap-png-demo "/tmp/bitmap-png-example"))
