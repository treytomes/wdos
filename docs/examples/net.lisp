;;; net.lisp -- asking a local model a question, with (require 'net)
;;;
;;; The desktop app only: the browser has no /dev/net. Start a model server
;;; such as Ollama on this computer, with a model pulled, then load it at the
;;; prompt with (run-file "/usr/examples/net.lisp"). The first question to a model
;;; can take a minute while it loads; Ctrl+C stops the wait. Chapter 13 of the
;;; manual covers requests, response cleanup and current gaps; docs/fs.md, "Any request:
;;; connection folders", how it travels.

(require 'net)

(define model "llama3")

;; A POST with a JSON body. net-request answers once the server starts to
;; answer; the body is a port that reads the reply as it arrives.
(define r
  (net-request "POST" "http://localhost:11434/api/generate"
               '(("content-type" . "application/json"))
               (string-append "{\"model\":\"" model "\",\"prompt\":\"Why is the sky blue? One sentence.\"}")))

(display "status ") (display (net-response-status r)) (newline)

;; Ollama sends its reply a few words at a time, each as a line of JSON with
;; the words in "response". Show each piece as it comes, then close the body,
;; which ends the request.
(let ((body (net-response-body r)))
  (let loop ((line (read-line body)))
    (unless (eof-object? line)
      (display (hash-table-ref/default (json-read line) "response" ""))
      (loop (read-line body))))
  (newline)
  (close-port body))

;;; It prints, with a real model's own words in place of these:
;;;
;;;   status 200
;;;   The sky looks blue because air scatters blue light the most.
