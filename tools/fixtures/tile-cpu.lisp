;;; CLI fixture: CPU resources only, no renderer or personal files.
(let ((a #f) (b #f) (tiles #f))
  (dynamic-wind
    (lambda () #f)
    (lambda ()
      (set! a (make-image 2 2 color:red))
      (set! b (compose-image 4 2 (list (list a 0 0 4 2 0 0 2 2))))
      (set! tiles (make-tile-set b 2 2))
      (write (list (image-width b) (tile-size tiles) (tile-set-dimensions tiles)))
      (newline))
    (lambda ()
      (when tiles (release-tile-set! tiles))
      (when b (release-image! b))
      (when a (release-image! a)))))
