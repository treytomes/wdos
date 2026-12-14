;;; json.lisp -- reading and writing JSON
;;;
;;; Load it at the prompt with (load "/usr/examples/json.lisp"). json-read turns
;;; a string of JSON into Lisp data: an object into a hash table with string keys, an
;;; array into a vector, null into (). json-write goes the other way.

(define text "{\"name\": \"wdos\", \"version\": 1.5, \"tags\": [\"lisp\", \"console\"], \"license\": null}")

(define data (json-read text))
(write (hash-table-ref data "name")) (newline)
(write (hash-table-ref data "tags")) (newline)
(write (hash-table-ref data "license")) (newline)
(write (vector-ref (hash-table-ref data "tags") 0)) (newline)

;; Change it, and write it back. An object's keys are written sorted, so the
;; same table always writes the same text.
(hash-table-set! data "version" 2)
(hash-table-delete! data "license")
(json-write data)
(newline)

;; Building JSON from scratch: a hash table for an object, a vector for an
;; array, #t and #f for true and false.
(define reply (make-hash-table))
(hash-table-set! reply "ok" #t)
(hash-table-set! reply "items" (vector 1 2 3))
(hash-table-set! reply "note" "a \"quoted\" word")
(display (with-output-to-string (lambda () (json-write reply))))
(newline)

;;; It prints:
;;;
;;;   "wdos"
;;;   #("lisp" "console")
;;;   ()
;;;   "lisp"
;;;   {"name":"wdos","tags":["lisp","console"],"version":2}
;;;   {"items":[1,2,3],"note":"a \"quoted\" word","ok":true}
