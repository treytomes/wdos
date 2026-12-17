;; Authoritative packaged-game Lisp runner, from the wdos checkout:
;; node bin/wdos.mjs --timeout 120000 tests/games/test.lisp [common pong breakout nibbles jezzball tetris]
;; No arguments runs every suite. In the wdos console, run-file runs all suites.
(when (main-module?)
  (let* ((available '("common" "pong" "breakout" "nibbles" "jezzball" "tetris"))
         (args (cdr (command-line)))
         (selected (if (null? args) available args)))
    ;; Validate all selections before loading any file.
    (for-each (lambda (name)
                (when (string=? name "bfxr")
                  (error "Bfxr tests moved to wdos: npm run paces -- --module bfxr"))
                (if (not (member name available)) (error "Unknown game test suite" name)))
              selected)
    (require 'test)
    (for-each (lambda (name) (require (string-append name "/test.lisp"))) selected)
    (let ((result (run-tests/report)))
      (if (or (= (cadr result) 0) (not (= (car result) (cadr result))))
          (error "Game unit tests failed" result)))))
