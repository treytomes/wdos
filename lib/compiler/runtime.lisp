;;; runtime.lisp -- the procedures a compiled program starts with, written in
;;; the Lisp lib/compiler/compile.lisp compiles (TODO.md, Track E5).
;;;
;;; This file is compiled into every module, ahead of the program. It is the
;;; only code that may use the compiler's % intrinsics, which assume their
;;; arguments' types: each procedure here checks first and raises cog-lisp's
;;; error otherwise, in cog-lisp's words. The reference for every behavior is
;;; the reference evaluator, src/cog/.
;;;
;;; This first slice has fixnums, pairs, byte strings, characters, symbols,
;;; vectors and procedures, `error' as the only condition, and output by
;;; display, write and newline.

;;; ----------------------------------------------------------------- errors

(define (error message . irritants) (%raise (%cons message irritants)))

(define (%report-error payload)
  ;; What the top level prints for an unhandled error: the message displayed,
  ;; then each irritant written.
  (display "error: ")
  (display (%car payload))
  (for-each (lambda (x) (%write-byte 32) (write x)) (%cdr payload))
  (newline))

(define (%arguments n)
  (if (%eq? n 1) "1 argument" (string-append (number->string n) " arguments")))

(define (%arity-error p argc)
  ;; A procedure called with the wrong number of arguments.
  (let* ((arity (%procedure-arity p))
         (required (%fx-quotient arity 2))
         (name (%procedure-name p)))
    (%raise (%cons (string-append (if (%null? name) "procedure" (%symbol->string name))
                                  ": expected "
                                  (if (%eq? (%fx-remainder arity 2) 1) "at least " "")
                                  (%arguments required)
                                  ", got "
                                  (number->string argc))
                   '()))))

(define (%type-error who what x)
  (%raise (%cons (string-append who ": " what ":") (%cons x '()))))

;;; ------------------------------------------------------------- predicates

(define (not x) (%eq? x #f))
(define (eq? a b) (%eq? a b))
(define (null? x) (%eq? x '()))
(define (pair? x) (%pair? x))
(define (boolean? x) (if (%eq? x #t) #t (%eq? x #f)))
(define (symbol? x) (%symbol? x))
(define (string? x) (%string? x))
(define (char? x) (%char? x))
(define (procedure? x) (%procedure? x))
(define (vector? x) (%vector? x))
(define (number? x) (%fixnum? x))
(define (integer? x) (%fixnum? x))
(define (exact? x) (%fixnum? x))
(define (exact-integer? x) (%fixnum? x))

(define (eqv? a b)
  (cond ((%eq? a b) #t)
        ((%char? a) (if (%char? b) (%eq? (%char->integer a) (%char->integer b)) #f))
        (else #f)))

(define (equal? a b)
  (cond ((eqv? a b) #t)
        ((%pair? a) (if (%pair? b) (if (equal? (%car a) (%car b)) (equal? (%cdr a) (%cdr b)) #f) #f))
        ((%string? a) (if (%string? b) (string=? a b) #f))
        ((%vector? a)
         (if (%vector? b)
             (let ((n (%vector-length a)))
               (if (%eq? n (%vector-length b))
                   (let loop ((i 0))
                     (cond ((%eq? i n) #t)
                           ((equal? (%vector-ref a i) (%vector-ref b i)) (loop (%fx+ i 1)))
                           (else #f)))
                   #f))
             #f))
        (else #f)))

;;; ------------------------------------------------------------------ pairs

(define (cons a b) (%cons a b))
(define (car p) (if (%pair? p) (%car p) (%type-error "car" "not a pair" p)))
(define (cdr p) (if (%pair? p) (%cdr p) (%type-error "cdr" "not a pair" p)))
(define (set-car! p v) (if (%pair? p) (%set-car! p v) (%type-error "set-car!" "not a pair" p)))
(define (set-cdr! p v) (if (%pair? p) (%set-cdr! p v) (%type-error "set-cdr!" "not a pair" p)))
(define (caar x) (car (car x)))
(define (cadr x) (car (cdr x)))
(define (cdar x) (cdr (car x)))
(define (cddr x) (cdr (cdr x)))
(define (caddr x) (car (cddr x)))
(define (cdddr x) (cdr (cddr x)))
(define (cadddr x) (car (cdddr x)))

(define (list . xs) xs)

(define (list? x)
  (let loop ((x x))
    (cond ((%eq? x '()) #t)
          ((%pair? x) (loop (%cdr x)))
          (else #f))))

(define (length l)
  (let loop ((x l) (n 0))
    (cond ((%eq? x '()) n)
          ((%pair? x) (loop (%cdr x) (%fx+ n 1)))
          (else (%type-error "length" "not a list" l)))))

(define (%append a b)
  (if (%pair? a) (%cons (%car a) (%append (%cdr a) b)) b))

(define (append . ls)
  (cond ((%eq? ls '()) '())
        ((%eq? (%cdr ls) '()) (%car ls))
        (else (%append (%car ls) (apply append (%cdr ls))))))

(define (reverse l)
  (let loop ((l l) (out '()))
    (if (%pair? l) (loop (%cdr l) (%cons (%car l) out)) out)))

(define (list-tail l k) (if (%eq? k 0) l (list-tail (cdr l) (%fx- k 1))))
(define (list-ref l k) (car (list-tail l k)))

(define (memq x l) (cond ((%pair? l) (if (%eq? x (%car l)) l (memq x (%cdr l)))) (else #f)))
(define (memv x l) (cond ((%pair? l) (if (eqv? x (%car l)) l (memv x (%cdr l)))) (else #f)))
(define (member x l) (cond ((%pair? l) (if (equal? x (%car l)) l (member x (%cdr l)))) (else #f)))
(define (assq x l) (cond ((%pair? l) (if (%eq? x (car (%car l))) (%car l) (assq x (%cdr l)))) (else #f)))
(define (assv x l) (cond ((%pair? l) (if (eqv? x (car (%car l))) (%car l) (assv x (%cdr l)))) (else #f)))
(define (assoc x l) (cond ((%pair? l) (if (equal? x (car (%car l))) (%car l) (assoc x (%cdr l)))) (else #f)))

;; cog-lisp's map and for-each take one list: (map f l1 l2) is an arity error.
(define (map f l)
  (let loop ((l l))
    (if (%pair? l) (let ((head (f (%car l)))) (%cons head (loop (%cdr l)))) '())))

(define (for-each f l)
  (let loop ((l l))
    (if (%pair? l) (begin (f (%car l)) (loop (%cdr l))) (if #f #f))))

(define (apply f l)
  (cond ((not (%procedure? f)) (%raise (%cons "object is not applicable:" (%cons f '()))))
        ((not (list? l)) (%type-error "apply" "not a list" l))
        (else (%apply f l))))

;;; ---------------------------------------------------------------- numbers

(define (%number who x)
  ;; x, when it is a number; otherwise the error cog-lisp gives `who'.
  (cond ((%fixnum? x) x)
        ((if (%string? x) #t (%char? x))
         (%raise (%cons (string-append who ": not a number: a string or a character") '())))
        (else (%type-error who "not a number" x))))

(define (+ . xs)
  (let loop ((xs xs) (sum 0))
    (if (%pair? xs) (loop (%cdr xs) (%fx+ sum (%number "+" (%car xs)))) sum)))

(define (* . xs)
  (let loop ((xs xs) (product 1))
    (if (%pair? xs) (loop (%cdr xs) (%fx* product (%number "*" (%car xs)))) product)))

(define (- x . ys)
  (if (%eq? ys '())
      (%fx- 0 (%number "-" x))
      (let loop ((ys ys) (difference (%number "-" x)))
        (if (%pair? ys) (loop (%cdr ys) (%fx- difference (%number "-" (%car ys)))) difference))))

(define (%chain who less? x ys)
  ;; Whether each argument stands in the relation to the next.
  (let loop ((x (%number who x)) (ys ys))
    (cond ((%eq? ys '()) #t)
          (else (let ((y (%number who (%car ys))))
                  (if (less? x y) (loop y (%cdr ys)) (begin (%check-numbers who (%cdr ys)) #f)))))))

(define (%check-numbers who ys)
  (for-each (lambda (y) (%number who y)) ys))

(define (< x . ys) (%chain "<" (lambda (a b) (%fx< a b)) x ys))
(define (> x . ys) (%chain ">" (lambda (a b) (%fx< b a)) x ys))
(define (<= x . ys) (%chain "<=" (lambda (a b) (%fx<= a b)) x ys))
(define (>= x . ys) (%chain ">=" (lambda (a b) (%fx<= b a)) x ys))
(define (= x . ys) (%chain "=" (lambda (a b) (%fx= a b)) x ys))

(define (zero? x) (%eq? (%number "zero?" x) 0))
(define (positive? x) (%fx< 0 (%number "positive?" x)))
(define (negative? x) (%fx< (%number "negative?" x) 0))
(define (abs x) (if (%fx< (%number "abs" x) 0) (%fx- 0 x) x))
(define (min x . ys) (let loop ((m (%number "min" x)) (ys ys)) (if (%pair? ys) (loop (if (%fx< (%number "min" (%car ys)) m) (%car ys) m) (%cdr ys)) m)))
(define (max x . ys) (let loop ((m (%number "max" x)) (ys ys)) (if (%pair? ys) (loop (if (%fx< m (%number "max" (%car ys))) (%car ys) m) (%cdr ys)) m)))

(define (%divisor who d)
  (if (%eq? (%number who d) 0)
      (%raise (%cons (string-append who ": division by zero") '()))
      d))

(define (quotient a b) (%fx-quotient (%number "quotient" a) (%divisor "quotient" b)))
(define (remainder a b) (%fx-remainder (%number "remainder" a) (%divisor "remainder" b)))
(define (modulo a b)
  (let ((r (%fx-remainder (%number "modulo" a) (%divisor "modulo" b))))
    (if (if (%eq? r 0) #f (if (%fx< r 0) (not (%fx< b 0)) (%fx< b 0))) (%fx+ r b) r)))
(define (even? n) (%eq? (remainder n 2) 0))
(define (odd? n) (not (even? n)))

(define (number->string n)
  ;; Decimal digits. Negative numbers are worked in the negative, so the
  ;; smallest fixnum, whose negation is not a fixnum, prints too.
  (let ((n (%number "number->string" n)))
    (if (%eq? n 0)
        "0"
        (let loop ((m (if (%fx< n 0) n (%fx- 0 n))) (digits '()))
          (if (%eq? m 0)
              (list->string (if (%fx< n 0) (%cons #\- digits) digits))
              (loop (%fx-quotient m 10)
                    (%cons (%integer->char (%fx- 48 (%fx-remainder m 10))) digits)))))))

;;; ----------------------------------------------------- characters, strings

(define (char->integer c) (if (%char? c) (%char->integer c) (%type-error "char->integer" "not a character" c)))
(define (integer->char n) (%integer->char (%number "integer->char" n)))

(define (%string who s) (if (%string? s) s (%type-error who "not a string" s)))

(define (string-length s) (%string-length (%string "string-length" s)))

(define (%index who k n)
  (if (if (%fixnum? k) (if (%fx< k 0) #f (%fx< k n)) #f)
      k
      (%raise (%cons (string-append who ": index " (number->string k)
                                    " out of range for a string of length " (number->string n))
                     '()))))

(define (string-ref s k)
  (%string-ref s (%index "string-ref" k (string-length s))))

(define (make-string n . fill)
  (%make-string (%number "make-string" n) (if (%pair? fill) (%car fill) #\space)))

(define (list->string chars)
  (let ((s (%make-string (length chars) #\space)))
    (let loop ((chars chars) (i 0))
      (if (%pair? chars)
          (begin (%string-set! s i (%car chars)) (loop (%cdr chars) (%fx+ i 1)))
          s))))

(define (string->list s)
  (let ((n (string-length s)))
    (let loop ((i (%fx- n 1)) (out '()))
      (if (%fx< i 0) out (loop (%fx- i 1) (%cons (%string-ref s i) out))))))

(define (string . chars) (list->string chars))

(define (string-append . ss)
  (let* ((total (let loop ((ss ss) (n 0))
                  (if (%pair? ss) (loop (%cdr ss) (%fx+ n (string-length (%car ss)))) n)))
         (out (%make-string total #\space)))
    (let loop ((ss ss) (at 0))
      (if (%pair? ss)
          (let ((s (%car ss)) (n (%string-length (%car ss))))
            (let copy ((i 0))
              (if (%fx< i n)
                  (begin (%string-set! out (%fx+ at i) (%string-ref s i)) (copy (%fx+ i 1)))))
            (loop (%cdr ss) (%fx+ at n)))
          out))))

(define (string=? a b)
  (let ((n (string-length a)))
    (if (%eq? n (string-length b))
        (let loop ((i 0))
          (cond ((%eq? i n) #t)
                ((%eq? (%char->integer (%string-ref a i)) (%char->integer (%string-ref b i)))
                 (loop (%fx+ i 1)))
                (else #f)))
        #f)))

(define (symbol->string s)
  (if (%symbol? s) (%symbol->string s) (%type-error "symbol->string" "not a symbol" s)))

;;; ---------------------------------------------------------------- vectors

(define (vector . xs) (list->vector xs))

(define (make-vector n . fill)
  (%make-vector (%number "make-vector" n) (if (%pair? fill) (%car fill) 0)))

(define (list->vector l)
  (let ((v (%make-vector (length l) 0)))
    (let loop ((l l) (i 0))
      (if (%pair? l) (begin (%vector-set! v i (%car l)) (loop (%cdr l) (%fx+ i 1))) v))))

(define (vector->list v)
  (let loop ((i (%fx- (vector-length v) 1)) (out '()))
    (if (%fx< i 0) out (loop (%fx- i 1) (%cons (%vector-ref v i) out)))))

(define (vector-length v)
  (if (%vector? v) (%vector-length v) (%type-error "vector-length" "not a vector" v)))

(define (%vector-index who v k)
  (let ((n (vector-length v)))
    (if (if (%fixnum? k) (if (%fx< k 0) #f (%fx< k n)) #f)
        k
        (%raise (%cons (string-append who ": index " (number->string k)
                                      " out of range for a vector of length " (number->string n))
                       '())))))

(define (vector-ref v k) (%vector-ref v (%vector-index "vector-ref" v k)))
(define (vector-set! v k x) (%vector-set! v (%vector-index "vector-set!" v k) x))

;;; ----------------------------------------------------------------- output

(define (newline) (%write-byte 10))
(define (display x) (%print x #f))
(define (write x) (%print x #t))

(define (%put-code code)
  ;; A character, as UTF-8. Strings here hold codes up to 255.
  (if (%fx< code 128)
      (%write-byte code)
      (begin (%write-byte (%fx+ 192 (%fx-quotient code 64)))
             (%write-byte (%fx+ 128 (%fx-remainder code 64))))))

(define (%put-string s)
  (let ((n (%string-length s)))
    (let loop ((i 0))
      (if (%fx< i n) (begin (%put-code (%char->integer (%string-ref s i))) (loop (%fx+ i 1)))))))

(define %hex-digits "0123456789abcdef")

(define (%put-hex n)
  (if (%fx< n 16)
      (%put-code (%char->integer (%string-ref %hex-digits n)))
      (begin (%put-hex (%fx-quotient n 16)) (%put-hex (%fx-remainder n 16)))))

(define (%write-string s)
  (%write-byte 34)
  (let ((n (%string-length s)))
    (let loop ((i 0))
      (if (%fx< i n)
          (let ((c (%char->integer (%string-ref s i))))
            (cond ((%eq? c 34) (%put-string "\\\""))
                  ((%eq? c 92) (%put-string "\\\\"))
                  ((%eq? c 10) (%put-string "\\n"))
                  ((%eq? c 9) (%put-string "\\t"))
                  ((%eq? c 13) (%put-string "\\r"))
                  ((if (%fx< c 32) #t (%eq? c 127))
                   (begin (%put-string "\\x") (%put-hex c) (%write-byte 59)))
                  (else (%put-code c)))
            (loop (%fx+ i 1))))))
  (%write-byte 34))

(define %char-names
  '((0 . "null") (7 . "alarm") (8 . "backspace") (9 . "tab") (10 . "newline")
    (13 . "return") (27 . "escape") (32 . "space") (127 . "delete")))

(define (%write-char code)
  (%put-string "#\\")
  (let ((name (assv code %char-names)))
    (cond (name (%put-string (%cdr name)))
          ((%fx< code 32) (begin (%write-byte 120) (%put-hex code)))
          (else (%put-code code)))))

(define (%print x written?)
  (cond ((%fixnum? x) (%put-string (number->string x)))
        ((%eq? x #t) (%put-string "#t"))
        ((%eq? x #f) (%put-string "#f"))
        ((%eq? x '()) (%put-string "()"))
        ((%pair? x) (%print-list x written?))
        ((%symbol? x) (%put-string (%symbol->string x)))
        ((%string? x) (if written? (%write-string x) (%put-string x)))
        ((%char? x) (if written? (%write-char (%char->integer x)) (%put-code (%char->integer x))))
        ((%vector? x) (%write-byte 35) (%print-list (vector->list x) written?))
        ((%procedure? x)
         (let ((name (%procedure-name x)))
           (if (%null? name)
               (%put-string "#<procedure>")
               (begin (%put-string "#<procedure ") (%put-string (%symbol->string name)) (%write-byte 62)))))
        ((%eq? x (if #f #f)) (%put-string "#<unspecified>"))
        (else (%put-string "#<object>"))))

(define (%print-list x written?)
  (%write-byte 40)
  (if (%pair? x)
      (begin
        (%print (%car x) written?)
        (let loop ((rest (%cdr x)))
          (cond ((%pair? rest)
                 (%write-byte 32) (%print (%car rest) written?) (loop (%cdr rest)))
                ((%eq? rest '()) #t)
                (else (%put-string " . ") (%print rest written?))))))
  (%write-byte 41))
