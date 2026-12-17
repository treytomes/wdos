;; Exercise real default entries without entering an interactive loop.
(require 'test)
(require "/usr/games/common/sound.lisp")
(require 'console-ui)
(define-test packaged-game-home-launcher-identity
  (let ((original (list breakout jezzball nibbles pong tetris))
        (console game-with-audio-console) (ui-run ui-run!)
        (cwd (current-directory))
        (calls '()))
    (dynamic-wind
      (lambda ()
        (cd "/tmp")
        (set! game-with-audio-console
          (lambda (name thunk)
            (set! calls (cons name calls))
            (let ((result (make-vector 16 0)))
              (when (eq? name 'nibbles)
                (vector-set! result 6 (vector (vector 0 0 0 0) (vector 0 0 0 0))))
              result)))
        (set! ui-run! (lambda (app)
          (let ((name (if (ui-model app) 'tetris 'pong)))
            (unless (ui-model app) (ui-layout! app '(80 30)))
            (set! calls (cons name calls))
            (ui-model app)))))
      (lambda ()
        (do ((i 0 (+ i 1))) ((= i 2))
          (breakout) (jezzball) (nibbles) (pong) (tetris)
          (check-true (eq? (list-ref original 0) breakout))
          (check-true (eq? (list-ref original 1) jezzball))
          (check-true (eq? (list-ref original 2) nibbles))
          (check-true (eq? (list-ref original 3) pong))
          (check-true (eq? (list-ref original 4) tetris)))
        (check (reverse calls) '(breakout jezzball nibbles pong tetris
                                breakout jezzball nibbles pong tetris))
        (check (current-directory) "/tmp"))
      (lambda () (cd cwd) (set! game-with-audio-console console) (set! ui-run! ui-run)))))

(define-test packaged-game-home-option-forwarding
  ;; run-file reloads an initializer; explicitly cache it before injecting its entry.
  (require "/usr/games/pong/init.lisp")
  (require "/usr/games/nibbles/init.lisp")
  (let ((p pong-run!) (n nibbles-run!) (trace '()))
    (dynamic-wind
      (lambda ()
        (set! pong-run! (lambda options (set! trace (cons options trace))))
        (set! nibbles-run! (lambda options (set! trace (cons options trace)))))
      (lambda ()
        (pong 'easy) (pong 'normal) (pong 'hard) (nibbles 1) (nibbles 2)
        (check (reverse trace) '((easy) (normal) (hard) (1) (2)))
        ;; Forward the complete rest list; the actual entries retain validation.
        (pong 'easy 'hard) (nibbles 1 2)
        (check (car trace) '(1 2))
        (check (cadr trace) '(easy hard)))
      (lambda () (set! pong-run! p) (set! nibbles-run! n)))))
