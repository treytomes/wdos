;;; Fresh graphical session; all handles local, only own resources released.
(require "/usr/examples/bitmap-png.lisp")
(when (main-module?) (bitmap-png-demo "/tmp/bitmap-png-draw-example" #t))
