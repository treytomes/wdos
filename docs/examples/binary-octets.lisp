;;; (run-file "/usr/examples/binary-octets.lisp") round-trips non-UTF8 octets.
;;; Uses ONLY a fresh /tmp path and deletes it on unwind, including failures.
;;; No network request: HTTP/wget additionally need desktop /dev/net.
(define (demo-binary-octets)
  (let ((path "/tmp/example-octets.bin"))
    (when (file-exists? path) (error "demo-binary-octets: destination exists"))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (call-with-binary-output-file path
          (lambda (out) (write-bytevector (bytevector 0 128 255) out)))
        (call-with-binary-input-file path
          (lambda (in)
            (list (peek-u8 in) (read-u8 in) (read-u8 in) (read-u8 in)
                  (eof-object? (read-u8 in))))))
      (lambda () (when (file-exists? path) (delete-file path))))))
(when (main-module?)
  (write (demo-binary-octets))
  (newline))
;;; Quiet on load. Running prints (0 0 128 255 #t); all ports are closed.
