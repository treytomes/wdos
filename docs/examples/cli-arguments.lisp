;; Finite CLI example: wdos docs/examples/cli-arguments.lisp Ada λ
;; Ordinary load only defines the procedure; run-file executes it.
(define (cli-arguments)
  (for-each (lambda (argument) (display argument) (newline))
            (cdr (command-line))))
(when (main-module?) (cli-arguments))
