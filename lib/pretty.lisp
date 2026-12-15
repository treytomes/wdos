;;; pretty.lisp -- data as a readable, indented string: (pretty-string value [indent])
;;;
;;; Load with (require 'pretty). From ~/projects/lisp-expert's pretty.lisp, where
;;; it was lisp-pretty (specs/22-lisp-expert-libraries.md R-4). Changed: the name;
;;; its own string-join and ->string are gone (string-join is built in, with the
;;; same arguments); a hash table's keys are printed sorted, so the same table
;;; always prints the same way; vectors and records are printed too.
;;;
;;; A list prints one element a line, indented, between ( and ); a hash table as
;;; #hash( key: value, ... ); a dotted pair as (a . b); strings as written, with
;;; their quotes; () as (); #t and #f as themselves. A record prints as
;;; #point( x: value, y: value ), recursively formatting each named field.

;;; A library (specs/27-namespaces.md): (require 'pretty) brings these names in; each
;;; is also pretty:name everywhere, and the names not exported are private.

(library pretty
  (export pretty-string))

(define (%pretty-atom x)
  (cond ((string? x) (with-output-to-string (lambda () (write x))))
        ((eq? x #t) "#t")
        ((eq? x #f) "#f")
        ;; wdos: no Smalltalk nil reaches a wdos program, so no "#<null>" clause
        (else (with-output-to-string (lambda () (display x))))))

(define (%pretty-key k)
  (if (string? k) (with-output-to-string (lambda () (write k))) (%pretty-atom k)))

;; the items, each on a line indented by indent + 2, between open and close
(define (%pretty-block open items close indent)
  (let ((pad (make-string indent #\space))
        (inner (make-string (+ indent 2) #\space)))
    (string-append open "\n"
                   (string-join (map (lambda (item) (string-append inner item)) items) ",\n")
                    "\n" pad close)))

;; Record types are records too, but keep their ordinary opaque printing.
(define (%pretty-record value slots indent)
  (let ((type (vector-ref slots 0)))
    (if (not type)
        (%pretty-atom value)
        (let* ((type-slots (%record-inspect type))
               (name (symbol->string (vector-ref type-slots 1)))
               (n (string-length name))
               (label (if (and (> n 2)
                               (char=? (string-ref name 0) #\<)
                               (char=? (string-ref name (- n 1)) #\>))
                          (substring name 1 (- n 1))
                          name))
               (fields (vector-ref type-slots 2))
               (open (string-append "#" label "(")))
          (if (null? fields)
              (string-append open ")")
              (%pretty-block open
                             (let loop ((names fields) (i 1))
                               (if (null? names)
                                   '()
                                   (cons (string-append (symbol->string (car names)) ": "
                                                        (%pretty (vector-ref slots i) (+ indent 2)))
                                         (loop (cdr names) (+ i 1)))))
                             ")" indent))))))

(define (%pretty value indent)
  (cond ((and (pair? value) (not (list? value)))
         (string-append "(" (%pretty (car value) indent) " . " (%pretty (cdr value) indent) ")"))
        ((null? value) "()")
        ((list? value)
         (%pretty-block "(" (map (lambda (x) (%pretty x (+ indent 2))) value) ")" indent))
        ((vector? value)
         (if (= (vector-length value) 0)
             "#()"
             (%pretty-block "#(" (map (lambda (x) (%pretty x (+ indent 2))) (vector->list value)) ")" indent)))
        ((hash-table? value)
         (let ((keys (sort (hash-table-keys value) (lambda (a b) (string<? (%pretty-key a) (%pretty-key b))))))
           (if (null? keys)
               "#hash()"
               (%pretty-block "#hash("
                              (map (lambda (k) (string-append (%pretty-key k) ": " (%pretty (hash-table-ref value k) (+ indent 2))))
                                   keys)
                              ")" indent))))
        (else (let ((slots (%record-inspect value)))
                (if slots (%pretty-record value slots indent) (%pretty-atom value))))))

(define (pretty-string value . indent)
  "(pretty-string value [indent])
value as a readable string: a list one element a line, a hash table as #hash( key: value, ... ) with its keys sorted, a record as #type( field: value, ... ), nested values indented, the rest as display shows them (strings as write does). indent, 0 by default, is the column the value starts at."
  (%pretty value (if (pair? indent) (car indent) 0)))
