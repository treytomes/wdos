;;; Public extraction demo: source must exist and destination must be new.
;;; Isolated fixture demo, run by tools/zip/run-tests.mjs --demo.
;;; Replace the default source with your downloaded ZIP when calling manually.
(require 'zip)

(define (unzip-contract-demo source-path . destination-folder)
  (guard (e ((error-object? e)
             (display "Unzip demo failed: ")
             (display (error-object-message e))
             (newline)))
    (let ((target (apply unzip (cons source-path destination-folder))))
      (display "Unzip demo: ")
      (display target)
      (newline))))

(when (main-module?)
  (unzip-contract-demo "/home/wordnet.zip" "/home/wordnet-source"))
