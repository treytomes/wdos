;;; EDIT definitions are quiet; only explicit run-file starts the application.
(require "app/application.lisp")
(define (edit-run!)
  "(edit-run!)
Run the compiled EDIT workspace in one restoring console/input scope. Return the active document's copied #(text dirty? status syntax? path format-info). Retain an edit-application and use edit-workspace-result to inspect all documents after Quit/Abort. File and clipboard I/O is explicit."
  (let ((app (edit-application)))
    (ui-run! app)
    (edit-application-result app)))
(define (%edit-run-path! filename)
  ;; Read and validate before acquiring the screen, input or a UI owner.
  (let* ((path (%ui-normalize-file-path (current-directory) filename))
         (data (editor-read-document path 65536))
         (app (edit-application (vector-ref data 0))))
    (%edit-install-file! (ui-model app) data)
    (ui-run! app)))
(when (main-module?) (edit-run!))
