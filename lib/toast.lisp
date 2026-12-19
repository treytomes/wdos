;;; Optional system notifications. Import is quiet; no console or input lease.
(define (toast! text . options)
  "(toast! text [level [milliseconds]])
Requires toast. Post a transient noninteractive system toast inside the canvas.
Text1..256 Unicode scalars; level info/warning/error, default info; duration250..10000ms, default2000. Three visible/eight queued, identical text+level coalesces. Returns unspecified; refusal raises an error. No console/caret/input changes, sound, HTML or OS notifications. Headless/no-service hosts refuse."
  (unless (and (string? text) (<= 1 (string-length text) 256))
    (error "toast!: expected 1..256 text scalars"))
  (when (> (length options) 2) (error "toast!: expected at most level and milliseconds"))
  (let ((level (if (pair? options) (car options) 'info))
        (duration (if (and (pair? options) (pair? (cdr options))) (cadr options) 2000)))
    (unless (memq level '(info warning error)) (error "toast!: expected info, warning or error"))
    (unless (and (exact-integer? duration) (<= 250 duration 10000))
      (error "toast!: expected duration250..10000ms"))
    (for-each (lambda (c)
      (let ((n (char->integer c)))
        (when (or (and (< n 32) (not (memv n '(9 10)))) (= n 127) (<= 55296 n 57343))
          (error "toast!: invalid Unicode or control character")))) (string->list text))
    (let ((packet (with-output-to-string (lambda ()
                   (json-write (vector 1 text (symbol->string level) duration)) (newline)))))
      (call-with-output-file "/dev/toast"
        (lambda (out) (display packet out)))))
  (if #f #f))
