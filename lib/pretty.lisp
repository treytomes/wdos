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
  (export pretty-string pretty-syntax pretty-text-rows pretty-rows))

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

(define (pretty-syntax text)
  "(pretty-syntax text)
Return scalar (start end kind) spans for at most8192 scalars of displayed wdos
Lisp. Kinds: paren,string,number,symbol,literal,comment. Handles escaped strings,
quoted symbols, character literals and multi-line strings. No read/eval, I/O,
ANSI or renderer dependency. This is lexical coloring, not syntax validation."
  (unless (and (string? text) (<= (string-length text) 8192))
    (error "pretty-syntax: invalid syntax text"))
  (let ((length (string-length text)))
    (define (delimiter? c)
      (or (char-whitespace? c) (memv c '(#\( #\) #\' #\` #\, #\" #\;))))
    (define (quoted-end start quote)
      (let loop ((i (+ start 1)) (escaped? #f))
        (cond ((>= i length) i)
              (escaped? (loop (+ i 1) #f))
              ((char=? (string-ref text i) #\\) (loop (+ i 1) #t))
              ((char=? (string-ref text i) quote) (+ i 1))
              (else (loop (+ i 1) #f)))))
    (let scan ((i 0) (out '()))
      (if (>= i length) (reverse out)
          (let ((c (string-ref text i)))
            (cond
              ((char-whitespace? c) (scan (+ i 1) out))
              ((memv c '(#\( #\) #\' #\` #\,))
               (scan (+ i 1) (cons (list i (+ i 1) 'paren) out)))
              ((or (char=? c #\") (char=? c #\|))
               (let ((end (quoted-end i c)))
                 (scan end (cons (list i end (if (char=? c #\") 'string 'symbol)) out))))
              ((char=? c #\;)
               (let ((end (let loop ((n i))
                            (if (or (= n length) (char=? (string-ref text n) #\newline)) n
                                (loop (+ n 1))))))
                 (scan end (cons (list i end 'comment) out))))
              (else
                (let* ((character? (and (char=? c #\#) (< (+ i 2) length)
                                       (char=? (string-ref text (+ i 1)) #\\)))
                       (start (if character? (+ i 3) (+ i 1)))
                       (end (let loop ((n start))
                              (if (or (>= n length) (delimiter? (string-ref text n))) n
                                  (loop (+ n 1)))))
                       (token (substring text i end))
                       (kind (cond (character? 'literal)
                                   ((member token '("#t" "#f")) 'literal)
                                   ((string->number token) 'number)
                                   (else 'symbol))))
                  (scan end (cons (list i end kind) out))))))))))

(define (pretty-text-rows text width)
  "(pretty-text-rows text width)
Return fresh (text spans) rows of already-rendered wdos Lisp. Text at most8192
scalars, width1..512. Preserve spaces/newlines; hard-wrap physical lines and
project pretty-syntax spans in one forward pass, including multi-line strings.
No value evaluation, output or font mapping. Hosts choose colors for token kinds."
  (unless (and (string? text) (<= (string-length text) 8192)
               (exact-integer? width) (<= 1 width 512))
    (error "pretty-text-rows: invalid text/width"))
  (let ((remaining (pretty-syntax text)))
    (define (project start end)
      (let scan ((tail remaining) (out '()))
        (cond ((null? tail) (set! remaining '()) (reverse out))
              ((<= (cadar tail) start) (scan (cdr tail) out))
              ((>= (caar tail) end) (set! remaining tail) (reverse out))
              (else
               (let* ((span (car tail))
                      (part (list (- (max start (car span)) start)
                                  (- (min end (cadr span)) start) (caddr span))))
                 (if (> (cadr span) end)
                     (begin (set! remaining tail) (reverse (cons part out)))
                     (scan (cdr tail) (cons part out))))))))
    (let lines ((sources (string-split text #\newline)) (offset 0) (out '()))
      (if (null? sources) (reverse out)
          (let ((source (car sources)))
            (let wrap ((at 0) (out out))
              (let* ((end (min (string-length source) (+ at width)))
                     (row (list (substring source at end) (project (+ offset at) (+ offset end)))))
                (if (= end (string-length source))
                    (lines (cdr sources) (+ offset end 1) (cons row out))
                    (wrap end (cons row out))))))))))

(define (pretty-rows value . options)
  "(pretty-rows value [width [indent]])
Format with pretty-string, then return pretty-text-rows with syntax spans.
Default width80, indent0; width1..512, indent0..128. Inherits pretty-string's
value traversal; callers must bound hostile/cyclic values before formatting.
Rendered text over8192 scalars refuses; no printing, ANSI or evaluation."
  (when (> (length options) 2) (error "pretty-rows: expected width and indent"))
  (let ((width (if (null? options) 80 (car options)))
        (indent (if (and (pair? options) (pair? (cdr options))) (cadr options) 0)))
    (unless (and (exact-integer? width) (<= 1 width 512)
                 (exact-integer? indent) (<= 0 indent 128))
      (error "pretty-rows: invalid width/indent"))
    (pretty-text-rows (pretty-string value indent) width)))
