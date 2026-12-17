;; Device-free maintainer builder; writes a NEW directory, never shipped assets.
;; node bin/wdos.mjs --writable-home tools/sounds/make-sounds.lisp [directory]
;; Default output: tools/sounds/generated-sounds/ in the host checkout.
(require 'sfx)
(define bundled-sound-recipes
   ;; name wave pitch slide duration release noise low-pass seed [sustain override]
  '((wall sine 330 -600 0.045 0.04 0 1 101)
    (paddle triangle 650 -1200 0.07 0.06 0 1 102)
    (brick breaker 950 -2600 0.10 0.08 0.15 0.8 103)
    (score whistle 900 1700 0.20 0.14 0 1 104)
    (pickup sine 1300 2200 0.12 0.09 0 1 105)
    (crash rasp 180 -600 0.20 0.18 0.65 0.35 106)
    (build bitnoise 600 800 0.055 0.045 0 0.7 107)
    (capture fmsyn 700 1800 0.22 0.16 0 0.8 108)
    (lock triangle 160 -900 0.075 0.06 0.15 0.6 109)
    (rotate sine 500 1400 0.04 0.03 0 1 110)
    (line-clear whistle 1000 2500 0.24 0.18 0 1 111)
    (level-up fmsyn 650 2600 0.38 0.26 0 0.8 112)
    (victory voice 700 1800 0.55 0.35 0 1 113)
    (game-over saw 400 -700 0.55 0.40 0.15 0.35 114)
    ;; Preserve the latest hand-tuned recipe, including independent duration.
    (power-on square 10 400 1 0.12 0 0.65 115 0.5)))
(define (bundled-sound-recipe spec)
  (let* ((wave (list-ref spec 1)) (duration (list-ref spec 4))
         (release (list-ref spec 5)) (attack 0.005)
         (override? (= (length spec) 10))
         (sustain (if override? (list-ref spec 9) (- duration attack release))))
    (sfx-validate
      (list 'wdos-sfx '(format . 1) '(synth-version . 1)
        (cons 'waveform-version (cdr (assq wave (audio-synth-waveforms))))
        (cons 'parameters (audio-synth-parameters
          (list (cons 'waveform wave) '(amplitude . 0.4) (cons 'attack attack)
            (cons 'release release) (cons 'frequency (list-ref spec 2))
            (cons 'slide (list-ref spec 3)) (cons 'noise (list-ref spec 6))
            (cons 'low-pass (list-ref spec 7)))))
        '(rate . 8000) (cons 'duration (if override? duration (+ attack sustain release)))
        (cons 'seed (list-ref spec 8)) '(gain . 0.02)
        (cons 'sustain sustain)))))
(define (make-bundled-sounds! directory)
  (unless (and (string? directory) (<= 1 (string-length directory) 512)
               (not (string-index directory (integer->char 0))))
    (error "Sound builder needs a nonempty destination directory"))
  ;; Preflight the entire destination list before writing any recipe.
  (for-each
    (lambda (spec)
      (when (file-exists? (string-append directory "/" (symbol->string (car spec)) ".sfx"))
        (error "Sound asset exists; generation refused" (car spec))))
    bundled-sound-recipes)
  (unless (file-exists? directory) (make-directory directory))
  (for-each
    (lambda (spec)
      (call-with-output-file (string-append directory "/" (symbol->string (car spec)) ".sfx")
        (lambda (port) (write (bundled-sound-recipe spec) port) (newline port))))
    bundled-sound-recipes))
(when (main-module?)
  (let ((args (cdr (command-line))))
    (unless (<= (length args) 1) (error "Usage: make-sounds.lisp [new-output-directory]"))
    (make-bundled-sounds! (if (null? args) "generated-sounds" (car args)))))
