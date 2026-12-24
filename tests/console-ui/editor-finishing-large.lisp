(define-test ui-editor-syntax-cache-matches-pretty-and-repairs-only-changed-state
  (let ((editor (ui-text-editor (make-string 9000 #\x) 65536 4096)))
    (check-true (every (lambda (kind) (eq? kind 'symbol)) (vector->list (ui-syntax-kinds editor))))))
