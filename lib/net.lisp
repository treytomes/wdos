;;; net.lisp -- any HTTP request, through /dev/net's connection folders
;;;
;;; Load with (require 'net). The desktop app only: the browser has no
;;; /dev/net. Binary downloads also work in the reference evaluator; ordinary
;;; streamed text ports still have reference-evaluator limitations.
;;;
;;; A request is a folder of files (docs/fs.md, "Any request: connection
;;; folders"): opening /dev/net/clone makes a connection and reads its number,
;;; lines written to it say the URL, the method and the headers, postbody takes
;;; the request's body, and opening body sends it and reads the answer as it
;;; comes. net-request does those steps and nothing else, so a program can
;;; always do the same by hand:
;;;
;;;   (define r (net-request "POST" "http://localhost:11434/api/generate"
;;;                          '(("content-type" . "application/json"))
;;;                          "{\"model\":\"llama3\",\"prompt\":\"Hi\"}"))
;;;   (net-response-status r)           ; 200
;;;   (net-header r "content-type")     ; "application/x-ndjson"
;;;   (read-line (net-response-body r)) ; the first line, as soon as it comes
;;;   (close-port (net-response-body r))
;;;
;;; A response is a record, which prints as #<net-response>. Its body is
;;; an input port that reads the answer as it arrives; closing it ends the
;;; connection, and stops the request when the answer has not finished. Any
;;; status is a response, a 404 included, because the body of an error often
;;; says what went wrong.

(library net
  (export net-request net-request/binary net-download net-progress net-timeout net-limit net-redirect net-response? net-response-status
          net-response-headers net-response-body net-header))

(define net-timeout
  ;; Five minutes, as the device's idle is: a local model sends nothing, not
  ;; even its head, until it has loaded, which can take a minute or more the
  ;; first time. The device's own ten seconds are for a path read as a page.
  (make-parameter 300000))

(define net-limit (make-parameter 4194304))
(define net-progress (make-parameter #t))
(define net-redirect
  ;; Default emits no new control, preserving older devices and ordinary net.
  ;; Error needs the capable device/bridge and never retries with follow.
  (make-parameter 'follow))

(define (%net-line? s)
  ;; A string a ctl line can carry: no line break inside it.
  (and (string? s) (not (string-index s #\newline)) (not (string-index s #\return))))

(define (%net-check what s)
  (if (not (%net-line? s))
      (error (string-append "net-request: " what " must be a string on one line") s)))

(define (%net-commands method url headers)
  ;; ctl's lines for the request, as one string: one write, taken whole.
  (%net-check "the method" method)
  (%net-check "the URL" url)
  (let ((timeout (net-timeout)))
    (if (not (and (exact-integer? timeout) (< 0 timeout)))
        (error "net-request: net-timeout must be a positive whole number of milliseconds" timeout)))
  (unless (and (exact-integer? (net-limit)) (<= 1 (net-limit) 2147483647))
    (error "net-request: net-limit must be an integer from 1 to 2147483647 bytes" (net-limit)))
  (unless (memq (net-redirect) '(follow error))
    (error "net-request: net-redirect must be follow or error"))
  (string-append
   "url " url "\n"
   "request " method "\n"
   "timeout " (number->string (net-timeout)) "\n"
    "limit " (number->string (net-limit)) "\n"
    (if (eq? (net-redirect) 'error) "redirect error\n" "")
   (string-join
    (map (lambda (header)
           (if (not (pair? header))
               (error "net-request: a header must be a pair (name . value)" header))
           (%net-check "a header's name" (car header))
           (%net-check "a header's value" (cdr header))
           (string-append "header " (car header) ": " (cdr header) "\n"))
         headers)
    "")))

(define (%net-text path)
  ;; The whole of a small file, as a string.
  (call-with-input-file path
    (lambda (in)
      (let loop ((parts '()))
        (let ((part (read-string 4096 in)))
          (if (eof-object? part)
              (string-join (reverse parts) "")
              (loop (cons part parts))))))))

(define (%net-status folder)
  ;; status reads "200 OK", or the code alone: the code, as a number.
  (let* ((line (%net-text (string-append folder "status")))
         (space (string-index line #\space)))
    (string->number (if space (substring line 0 space) line))))

(define (%net-headers folder)
  ;; headers reads "name: value" lines: an association list, in order.
  (let loop ((lines (string-split (%net-text (string-append folder "headers")) #\newline))
             (out '()))
    (cond ((null? lines) (reverse out))
          ((string=? (car lines) "") (loop (cdr lines) out))
          (else
           (let* ((line (car lines)) (colon (string-index line #\:)))
             (loop (cdr lines)
                   (if colon
                       (cons (cons (substring line 0 colon)
                                   (string-trim (substring line (+ colon 1) (string-length line))))
                             out)
                       out)))))))

(define (%net-open-body folder url binary?)
  ;; Opening body sends the request. A request that got no answer says so in
  ;; the words of the request rather than of the file it was made through.
  (guard (e ((error-object? e)
             (let ((message (error-object-message e)))
               (error (string-append "net-request: "
                                     (if (string-search message ": busy:")
                                         "no answer in time"
                                         "the request failed")
                                     ": " url)))))
    ((if binary? open-binary-input-file open-input-file) (string-append folder "body"))))

(define (%net-request binary? method url options)
  "(net-request method url [headers [body]])
Makes an HTTP request through /dev/net and answers its response once the head
has come: method is a string such as \"POST\", url a full URL, headers a list
of (name . value) strings, and body a string sent as UTF-8, or #f for none.
Read the answer from (net-response-body response) as it arrives, and close
that port when done. Any status is a response. The head may take as long as
(net-timeout) says, five minutes unless parameterized; Host+C stops the wait."
  (when (> (length options) 2) (error "net-request: too many arguments"))
  (let ((headers (if (pair? options) (car options) '()))
        (body (if (and (pair? options) (pair? (cdr options))) (cadr options) #f)))
    (if (not (list? headers)) (error "net-request: headers must be a list of (name . value)" headers))
    (if (and body (not (or (string? body) (bytevector? body))))
        (error "net-request: the body must be a string, bytevector or #f" body))
    (let* ((commands (%net-commands method url headers))
           (ctl (open-input-output-file "/dev/net/clone"))
           (folder (string-append "/dev/net/" (read-line ctl) "/")))
      ;; ctl is closed however this ends: once body is open it holds the
      ;; connection, and when something failed first the connection goes.
      (dynamic-wind
       (lambda () #f)
       (lambda ()
         (write-string commands ctl)
         (if body
             (if (bytevector? body)
                 (call-with-binary-output-file (string-append folder "postbody")
                   (lambda (out) (write-bytevector body out)))
                 (call-with-output-file (string-append folder "postbody")
                   (lambda (out) (write-string body out)))))
         (let ((port (%net-open-body folder url binary?)) (handed-off #f))
           (dynamic-wind
             (lambda () #f)
             (lambda ()
               (let ((response (%make-net-response (%net-status folder) (%net-headers folder) port)))
                 (set! handed-off #t)
                 response))
             (lambda () (unless handed-off (close-port port))))))
       (lambda () (close-port ctl))))))

(define (net-request method url . options)
  "(net-request method url [headers [body]])
An HTTP response with a UTF-8 text input port; body is a string, bytevector or #f.
Close the response body when done. HTTP error statuses are still responses."
  (%net-request #f method url options))

(define (net-request/binary method url . options)
  "(net-request/binary method url [headers [body]])
An HTTP response with a byte-preserving binary input port. Read it with read-u8
or read-bytevector and close it when done. Uses net-timeout and net-limit."
  (%net-request #t method url options))

(define (%net-filename url)
  (%net-check "the URL" url)
  (let* ((without-fragment (car (string-split url #\#)))
         (clean (car (string-split without-fragment #\?)))
         (pieces (string-split clean #\/))
         (name (car (reverse pieces))))
    ;; With no path, or a trailing slash, use a stable local fallback. Never
    ;; interpret percent escapes or Content-Disposition as filesystem syntax.
    (if (or (< (length pieces) 4) (string=? name "") (string=? name ".")
            (string=? name "..") (string-index name #\\) (string-index name #\:))
        "index.html" name)))

(define (%net-decimal tenths)
  (string-append (number->string (quotient tenths 10)) "."
                 (number->string (remainder tenths 10))))

(define (%net-byte-size bytes)
  (cond ((>= bytes 1048576) (string-append (%net-decimal (quotient (* bytes 10) 1048576)) " MiB"))
        ((>= bytes 1024) (string-append (%net-decimal (quotient (* bytes 10) 1024)) " KiB"))
        (else (string-append (number->string bytes) " B"))))

(define (%net-content-length response)
  ;; Ignore missing/malformed lengths; never turn an unknown size into 0%.
  (let ((text (net-header response "content-length")))
    (and text (<= 1 (string-length text) 20)
         (let loop ((chars (string->list text)))
           (or (null? chars)
               (and (<= 48 (char->integer (car chars)) 57) (loop (cdr chars)))))
         (string->number text))))

(define (%net-progress-text bytes total elapsed phase width)
  (let* ((elapsed (max 1 elapsed))
         (rate (quotient (* bytes 1000) elapsed))
         (size (%net-byte-size bytes))
         (speed (string-append (%net-byte-size rate) "/s")))
    (cond ((eq? phase 'connecting) "Connecting...")
          ((eq? phase 'failed) (string-append "Failed: " size " received"))
          ((eq? phase 'done)
           (string-append "100%  " size "  " speed "  done ("
                          (%net-decimal (quotient elapsed 100)) "s)"))
          (total
           (let* ((percent (if (= total 0) 0 (min 99 (quotient (* bytes 100) total))))
                  (bar-width (min 20 (max 0 (- width 55))))
                  (filled (quotient (* percent bar-width) 100)))
             (string-append
               (number->string percent) "% "
               (if (= bar-width 0) ""
                   (string-append "[" (make-string filled #\=)
                     (if (< filled bar-width) ">" "")
                     (make-string (max 0 (- bar-width filled 1)) #\space) "] "))
               size " / " (%net-byte-size total) "  " speed
               (if (= bytes 0) "  ETA --"
                   (string-append "  ETA "
                     (number->string (quotient (* (max 0 (- total bytes)) elapsed) (* bytes 1000))) "s")))))
          (else (string-append size "  " speed "  (size unknown)")))))

(define (%net-progress-ascii text)
  (list->string
    (map (lambda (c) (if (<= 32 (char->integer c) 126) c #\?))
         (string->list text))))

(define (%net-progress-row next?)
  ;; Use live geometry/caret on each repaint, including after resize or a
  ;; resumed debugger. Positioned drawing itself never advances the caret.
  (let* ((size (console-size)) (position (console-position))
         (columns (car size)) (rows (cadr size))
         (row (+ (cadr position) (if (or next? (> (car position) 0)) 1 0))))
    (and (> columns 0) (> rows 0)
         (begin
           (when (>= row rows) (console-scroll! 1) (set! row (- rows 1)))
           (set-console-position! 0 row)
           (cons columns row)))))

(define (%net-download-indicator target)
  ;; An optional, best-effort console view. A headless host without drawing
  ;; controls remains quiet; presentation must not turn a good download bad.
  (let* ((enabled (and (net-progress)
                       (guard (e ((error-object? e) #f)) (console-size) (console-position) #t)))
        (started (if enabled (get-internal-real-time) 0))
        (last-paint -100))
    (lambda (bytes total phase)
      (when enabled
        (guard (e ((error-object? e) (set! enabled #f)))
          (let ((elapsed (- (get-internal-real-time) started)))
            (when (or (not (eq? phase 'downloading)) (>= (- elapsed last-paint) 100))
              (let ((line (%net-progress-row #f)))
                (when line
                  (let* ((width (car line)) (row (cdr line))
                         (message (if (eq? phase 'connecting)
                                      (string-append "Connecting... "
                                        (substring target 0 (min 160 (string-length target))))
                                      (%net-progress-text bytes total elapsed phase width)))
                         (text (%net-progress-ascii message)))
                    (console-clear-region! 0 row width 1)
                    (console-write-at! 0 row (substring text 0 (min width (string-length text))))
                    (when (or (eq? phase 'done) (eq? phase 'failed))
                      (%net-progress-row #t))
                    (console-flush)))
                (set! last-paint elapsed)))))))))

(define (net-download url . destination)
  "(net-download url [destination])
Download HTTP bytes to a new file and return its path. Used by standard wget.
Default destination is the literal URL basename (no query/fragment), or index.html.
Existing targets are refused; failed downloads may leave a partial file.
Console progress is shown unless net-progress is parameterized to #f."
  (when (> (length destination) 1) (error "wget: too many arguments"))
  (let ((target (if (null? destination) (%net-filename url) (car destination))))
    (unless (string? target) (error "wget: destination must be a string" target))
    (when (file-exists? target) (error "wget: target already exists" target))
    (let ((progress (%net-download-indicator target)) (received 0) (total #f) (complete #f))
      (progress 0 #f 'connecting)
      (dynamic-wind
        (lambda () #f)
        (lambda ()
          (let* ((response (net-request/binary "GET" url))
                 (body (net-response-body response)))
            (dynamic-wind
              (lambda () #f)
              (lambda ()
                (unless (<= 200 (net-response-status response) 299)
                  (error "wget: HTTP status" (net-response-status response)))
                (set! total (%net-content-length response))
                (progress 0 total 'receiving)
                (call-with-binary-output-file target
                  (lambda (out)
                    (let loop ()
                      (let ((bytes (read-bytevector 4096 body)))
                        (unless (eof-object? bytes)
                          (write-bytevector bytes out)
                          (set! received (+ received (bytevector-length bytes)))
                          (progress received total 'downloading)
                          (loop))))))
                target)
              (lambda () (close-port body))))
          ;; Completion includes both port closures, not merely the last read.
          (set! complete #t)
          target)
        (lambda () (progress received total (if complete 'done 'failed)))))))

;; The record's own procedures are private, and the public ones below call
;; them, because a procedure define-record-type makes has no documentation
;; string, and these have one each.
(define-record-type <net-response>
  (%make-net-response status headers body)
  %net-response?
  (status %net-response-status)
  (headers %net-response-headers)
  (body %net-response-body))

(define (net-response? x)
  "(net-response? x)
#t if x is a response net-request answered."
  (%net-response? x))

(define (%net-response who r)
  (if (not (%net-response? r)) (error (string-append who ": not a response") r))
  r)

(define (net-response-status r)
  "(net-response-status response)
The response's status code, a number such as 200 or 404."
  (%net-response-status (%net-response "net-response-status" r)))

(define (net-response-headers r)
  "(net-response-headers response)
The response's headers, a list of (name . value) in the order they came,
names in lower case; a header that came twice is there twice."
  (%net-response-headers (%net-response "net-response-headers" r)))

(define (net-response-body r)
  "(net-response-body response)
An input port that reads the response's body as it arrives. Closing it ends
the connection."
  (%net-response-body (%net-response "net-response-body" r)))

(define (net-header r name)
  "(net-header response name)
The value of the response's first header called name, in any case, or #f."
  (let ((wanted (string-downcase name)))
    (let loop ((headers (net-response-headers r)))
      (cond ((null? headers) #f)
            ((string=? (car (car headers)) wanted) (cdr (car headers)))
            (else (loop (cdr headers)))))))
