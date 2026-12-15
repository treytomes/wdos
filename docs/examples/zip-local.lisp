;;; Offline ZIP example. load/require define the demo without touching files.
;;; Run with (run-file "/usr/examples/zip-local.lisp"), or call
;;; (zip-local-demo "/home/my-fresh-zip-demo") after loading this file.
(require 'zip)

(define (zip-local-demo root)
  "(zip-local-demo root) -- make a tiny ZIP and extract it below a fresh root."
  (when (or (file-exists? root) (directory? root))
    (error "zip-local-demo: choose a fresh root" root))
  (make-directory root)
  (let ((source (string-append root "/sample.zip"))
        (target (string-append root "/unpacked")))
    ; Independent Python zipfile fixture: stored hello.txt, exact CRC and sizes.
    (call-with-binary-output-file source
      (lambda (out)
        (write-bytevector
          (bytevector
            80 75 3 4 20 0 0 0 0 0 0 0 33 80 156 106 202 227 11 0 0 0 11 0
            0 0 9 0 0 0 104 101 108 108 111 46 116 120 116 72 101 108 108 111 32 90 73 80
            33 10 80 75 1 2 20 3 20 0 0 0 0 0 0 0 33 80 156 106 202 227 11 0
            0 0 11 0 0 0 9 0 0 0 0 0 0 0 0 0 0 0 164 129 0 0 0 0
            104 101 108 108 111 46 116 120 116 80 75 5 6 0 0 0 0 1 0 1 0 55 0 0
            0 50 0 0 0 0 0)
          out)))
    (parameterize ((unzip-progress #f)) (unzip source target))
    (display "Extracted: ") (display target) (newline)
    (display (call-with-input-file (string-append target "/hello.txt") read-line))
    (newline)))

(when (main-module?) (zip-local-demo "/tmp/zip-local-example"))
