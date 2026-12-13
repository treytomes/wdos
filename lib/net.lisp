;;; net.lisp -- any HTTP request, through /dev/net's connection folders
;;;
;;; Load with (require 'net). The desktop app only: the browser has no
;;; /dev/net, and the compiled runtime only, since it is built on
;;; open-input-output-file, which the reference evaluator has no fd for.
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
  (export net-request net-timeout net-response? net-response-status
          net-response-headers net-response-body net-header))

(define net-timeout
  ;; Five minutes, as the device's idle is: a local model sends nothing, not
  ;; even its head, until it has loaded, which can take a minute or more the
  ;; first time. The device's own ten seconds are for a path read as a page.
  (make-parameter 300000))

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
  (string-append
   "url " url "\n"
   "request " method "\n"
   "timeout " (number->string (net-timeout)) "\n"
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

(define (%net-open-body folder url)
  ;; Opening body sends the request. A request that got no answer says so in
  ;; the words of the request rather than of the file it was made through.
  (guard (e ((error-object? e)
             (let ((message (error-object-message e)))
               (error (string-append "net-request: "
                                     (if (string-search message ": busy:")
                                         "no answer in time"
                                         "the request failed")
                                     ": " url)))))
    (open-input-file (string-append folder "body"))))

(define (net-request method url . options)
  "(net-request method url [headers [body]])
Makes an HTTP request through /dev/net and answers its response once the head
has come: method is a string such as \"POST\", url a full URL, headers a list
of (name . value) strings, and body a string sent as UTF-8, or #f for none.
Read the answer from (net-response-body response) as it arrives, and close
that port when done. Any status is a response. The head may take as long as
(net-timeout) says, five minutes unless parameterized; Ctrl+C stops the wait."
  (let ((headers (if (pair? options) (car options) '()))
        (body (if (and (pair? options) (pair? (cdr options))) (cadr options) #f)))
    (if (not (list? headers)) (error "net-request: headers must be a list of (name . value)" headers))
    (if (and body (not (string? body))) (error "net-request: the body must be a string or #f" body))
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
             (call-with-output-file (string-append folder "postbody")
               (lambda (out) (write-string body out))))
         (let ((port (%net-open-body folder url)))
           (%make-net-response (%net-status folder) (%net-headers folder) port)))
       (lambda () (close-port ctl))))))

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
