;;; records-db.lisp -- /dev/db: keeping something between visits
;;;
;;; Load it at the prompt with (load "/usr/examples/records-db.lisp"). /dev/db is
;;; the platform's own storage, in the browser and the desktop app alike: each
;;; record is a file, /dev/db/<key>, read and written like any other, and
;;; directory-list names the keys. A record survives a reload, where /tmp
;;; does not. docs/fs.md, "The record device", says more.

;; How many times this example has been loaded: read the count, or 0 the
;; first time, and write it back one higher.
(define (visits)
  (if (file-exists? "/dev/db/example-visits")
      (call-with-input-file "/dev/db/example-visits" read)
      0))
(call-with-output-file "/dev/db/example-visits"
  (lambda (out) (write (+ (visits) 1) out)))
(write (> (visits) 0)) (newline)

;; A record holds any text, so it can hold Lisp data written with write.
(call-with-output-file "/dev/db/example-settings"
  (lambda (out) (write '((theme . "amber") (volume . 7)) out)))
(define settings (call-with-input-file "/dev/db/example-settings" read))
(write (cdr (assq 'theme settings))) (newline)

(write (if (member "example-settings" (directory-list "/dev/db")) 'listed 'missing)) (newline)

;; delete-file removes a record.
(delete-file "/dev/db/example-settings")
(write (file-exists? "/dev/db/example-settings")) (newline)

;;; It prints:
;;;
;;;   #t
;;;   "amber"
;;;   listed
;;;   #f
