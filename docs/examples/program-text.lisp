;;; (run-file "/usr/examples/program-text.lisp") borrows layer 0 for five frames.
;;; Call only when layer 0 is unused/off: this demo overwrites its text reserve.
;;; REPL/debugger line ownership hides overlays WITHOUT erasing their contents.
;;; No pixels/sprites/tiles are implied by this implemented text-only API.
(define (demo-program-text)
  (unless (eq? (display-mode 0) 'off)
    (error "demo-program-text: layer 0 must be off"))
  (dynamic-wind
    (lambda () (set-display-mode! 0 'text))
    (lambda ()
      (let ((layer (display-layer 0))) ; ephemeral: never return/store the handle
        (set-display-alpha! layer 1)
        (set-display-colors! layer color:yellow color:transparent)
        (set-display-inverse! layer #f)
        (display-clear! layer)
        (display-write-at! layer -2 0 "ABCD")
        (set-display-cell! layer 0 2 219 color:green)
        (display-clear-region! layer 2 0 2 1)
        (display-scroll! layer 1)
        (display-scroll! layer -1)
        (let loop ((n 5))
          (when (> n 0) (wait-frame) (loop (- n 1))))
        (list (car (display-cell layer 0 2))
              (display-inverse? layer) (display-dimensions layer))))
    (lambda () (set-display-mode! 0 'off))))
(when (main-module?)
  (write (demo-program-text))
  (newline))
;;; Loading is quiet. Result: (219 #f (columns rows)), on a grid >=3 rows.
;;; Switching off releases the attachment, not its reserve. Reacquire next run.
