;;; Quiet load. Explicit run-file opens the normal document viewer until Quit.
(define (demo-view-svg filename) (view filename))
(when (main-module?) (demo-view-svg "/usr/images/jrpg-tiles.svg"))
