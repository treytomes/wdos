;; The headless CLI must ship these files independently of its mounted workspace.
(require 'sfx)
(define sounds
  '(brick build capture crash game-over level-up line-clear lock paddle pickup power-on rotate score victory wall))
(for-each
  (lambda (name)
    (let ((clip (sfx->clip (sfx-load (string-append "/usr/sounds/" (symbol->string name) ".sfx")))))
      (unless (> (audio-clip-sample-count clip) 0) (error "Empty bundled sound" name))))
  sounds)
(unless (guard (e (#t #t))
          (call-with-output-file "/usr/sounds/power-on.sfx" (lambda (port) (display "wrong" port))) #f)
  (error "Bundled sound must be read-only"))
(unless (= (audio-clip-sample-count (sfx->clip (sfx-load "/usr/sounds/power-on.sfx"))) 8000)
  (error "Power-on sound changed"))
(display "15 bundled sounds ready")
(newline)
