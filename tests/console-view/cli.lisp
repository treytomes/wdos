;; The batch runner seeds /bin but does not load system init.
(load "/bin/view.lisp")
(load "/bin/more.lisp")
(call-with-output-file "/tmp/view.md"
  (lambda (out) (write-string "# CLI\n\n**bold** text\n" out)))
(more (view "/tmp/view.md"))
(call-with-output-file "/tmp/view.lisp"
  (lambda (out) (write-string "; source\n(+ 1 2)\n" out)))
(view "/tmp/view.lisp")
