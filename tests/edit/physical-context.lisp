(require "/usr/util/edit/init.lisp")
;; Quiet, memory-only construction. Loading never runs UI or accesses devices.
(define (edit-acceptance-application)
  "(edit-acceptance-application)
Construct a small memory-only EDIT acceptance context. No file/clipboard/input effects. Retain this app and explicitly call ui-run!; use edit-workspace-result after Abort."
  (edit-application
    (string-append "EDIT scratch: "
      (string (integer->char 945)) " " (string (integer->char 955)) " "
      (string (integer->char 128512))
      "\n\t(define answer 42)\n\"open\ncontinued\nend\"\nlast")))
(define (edit-acceptance-large-application)
  "(edit-acceptance-large-application)
Compiled-only maximum-size memory context: nine documents, each65536 scalars, including4096 lines and65536 tabs. Construction performs no file/clipboard/input work; it may be slow. Pane splitting is explicit after ui-run!."
  (let ((app (edit-application (make-string 65536 #\a))))
    (ui-layout! app '(80 25))
    (do ((i 1 (+ i 1))) ((= i 9))
      (%edit-workspace-add! app
        (cond ((= i 1) (string-append
          (string-join (vector->list (make-vector 4096 "bbbbbbbbbbbbbbb")) "\n") "b"))
          ((= i 2) (make-string 65536 #\tab))
          (else (make-string 65536 (integer->char (+ 97 i)))))))
    app))
