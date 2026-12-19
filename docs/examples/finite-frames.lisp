;;; (run-file "/usr/examples/finite-frames.lisp") draws five frame numbers.
;;; A page/frame-loop host is required; this is not a fixed-duration sleep.
;;; CSS pixels and text cells are deliberately returned separately.
(define (demo-finite-frames)
  (with-console-state
    (lambda ()
      (set-console-cursor-visible! #f)
      (let ((start (get-internal-real-time)))
        (let loop ((n 0))
          (when (< n 5)
            (console-write-at! 0 0 (number->string n) color:light-green)
            (wait-frame)
            (loop (+ n 1))))
        (list 'frames 5 'css (display-size) 'cells (console-size)
              'elapsed-ms (- (get-internal-real-time) start))))))
(when (main-module?)
  (write (demo-finite-frames))
  (newline))
;;; Loading is quiet. Elapsed milliseconds vary; Host+C interrupts the wait.
