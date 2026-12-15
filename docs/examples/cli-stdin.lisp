;; CLI example: printf 'hello\n' | wdos docs/examples/cli-stdin.lisp
;; A browser run-file waits for console input; do not run unattended there.
(define (cli-stdin)
  (let ((line (read-line)))
    (if (eof-object? line)
        (display "no input\n" (current-error-port))
        (begin (display "received: ") (display line) (newline)))))
(when (main-module?) (cli-stdin))
