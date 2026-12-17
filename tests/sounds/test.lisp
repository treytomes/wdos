;; Both-VM suite. The pacing harness seeds the maintainer builder beside this file.
(require 'sfx)
(require 'test)
(require "sounds-generator.lisp")
(define-test bundled-sound-recipes-match-generator
  (check (length bundled-sound-recipes) 15)
  (for-each
    (lambda (spec)
      (let* ((path (string-append "/usr/sounds/" (symbol->string (car spec)) ".sfx"))
             (effect (sfx-load path)) (clip (sfx->clip effect)))
        (check effect (bundled-sound-recipe spec))
        (check-true (<= (audio-clip-duration clip) 1))
        (check (sfx-ref effect 'gain) 0.02)
        (check-true (any (lambda (sample) (not (= sample 0))) (vector->list (audio-clip-samples clip))))
        (check (audio-clip-samples clip) (audio-clip-samples (sfx->clip effect)))))
    bundled-sound-recipes))
(define-test bundled-sounds-are-read-only
  (let ((path "/usr/sounds/power-on.sfx") (original (sfx-load "/usr/sounds/power-on.sfx")))
    (check-error (call-with-output-file path (lambda (port) (display "wrong" port))))
    (check-error (delete-file path))
    (check (sfx-load path) original)
    (check-error (make-bundled-sounds! "/usr/sounds") "exists")
    (check (sfx-load path) original)))
(define-test bundled-sound-builder-never-overwrites
  (make-bundled-sounds! "/tmp/sound-builder-test")
  (for-each
    (lambda (spec)
      (check (sfx-load (string-append "/tmp/sound-builder-test/" (symbol->string (car spec)) ".sfx"))
             (sfx-load (string-append "/usr/sounds/" (symbol->string (car spec)) ".sfx"))))
    bundled-sound-recipes)
  (check-error (make-bundled-sounds! "/tmp/sound-builder-test") "exists"))
