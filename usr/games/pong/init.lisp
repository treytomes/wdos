;; Directory entry for the implementation in pong.lisp.
;; load/require only install definitions; run-file starts the game.
(require "pong.lisp")
(when (main-module?) (pong-run!))
