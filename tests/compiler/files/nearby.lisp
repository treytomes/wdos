;; Loaded by tests/compiler/programs/files.lisp: a relative path here is
;; relative to this file's folder.
(define nearby-first-line (call-with-input-file "greeting.txt" read-line))
(define nearby-exists (file-exists? "greeting.txt"))
