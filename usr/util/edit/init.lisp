;;; EDIT definitions are quiet; only explicit run-file starts the application.
(require "app/application.lisp")
(define (edit-run!)
  "(edit-run!)
Run the compiled EDIT workspace in one restoring console/input scope. Return the active document's copied #(text dirty? status syntax? path format-info). Retain an edit-application and use edit-workspace-result to inspect all documents after Quit/Abort. File and clipboard I/O is explicit."
  (let ((app (edit-application)))
    (ui-run! app)
    (edit-application-result app)))
(when (main-module?) (edit-run!))
