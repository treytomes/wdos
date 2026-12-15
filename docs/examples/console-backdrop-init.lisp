;;; Copy these forms into /home/init.lisp, or load this example from any script.
;;; Layer 7 is independent of selected or already-painted console cell colors.
(require 'display)
(set-display-mode! 7 'solid-color)
(set-display-color! (display-layer 7) (color 24 36 56))
(set-display-alpha! (display-layer 7) 1)

;;; Explicit user style choice, not a side effect of configuring the backdrop.
(set-console-colors! color:white color:transparent)
;;; Optional: (console-clear!) to replace pre-existing opaque cell backgrounds.
;;; No global opaque handle is retained, so this configuration does not block save.
(console-flush)
