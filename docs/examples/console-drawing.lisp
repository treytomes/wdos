;;; (load "/usr/examples/console-drawing.lisp") only defines the demo.
;;; (run-file "/usr/examples/console-drawing.lisp") draws on the console.
;;; Requires at least 4 columns and 4 rows. Drawing remains; style/caret restore.
(define (demo-console-drawing)
  (with-console-state
    (lambda ()
      (set-console-colors! color:yellow color:transparent)
      (set-console-inverse! #f)
      (set-console-cursor-visible! #f)
      (console-write-at! -2 0 "ABCD") ; clipped: CD, not wrapping
      (console-write-at! 0 1 "a\tb") ; absolute tab stops
      (set-console-cell! 0 2 9 color:white color:blue) ; glyph, NOT a tab
      (console-clear-region! 2 0 2 1)
      (console-scroll! 1)
      (console-scroll! -1)
      (let ((cell (console-cell 0 2)))
        (list (car cell) (color=? (cadr cell) color:white)
              (color=? (caddr cell) color:blue)
              (console-cell -1 0))))))
(when (main-module?)
  (write (demo-console-drawing))
  (newline))
;;; Running returns/prints (9 #t #t #f). Loading prints nothing.
