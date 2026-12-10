;;; runtime.lisp -- the procedures a compiled program starts with, written in
;;; the Lisp lib/compiler/compile.lisp compiles (TODO.md, Track E5).
;;;
;;; This file is compiled into every module, ahead of the program. It is the
;;; only code that may use the compiler's % intrinsics, which assume their
;;; arguments' types: each procedure here checks first and raises cog-lisp's
;;; error otherwise, in cog-lisp's words. The reference for every behavior is
;;; the reference evaluator, src/cog/.
;;;
;;; So far it has fixnums, pairs, byte strings, characters, symbols, vectors
;;; and procedures; cog-lisp's conditions, handlers and restarts; and output
;;; to the console or a string port.

;;; ------------------------------------------------------------- conditions
;;;
;;; As in the reference evaluator (src/cog/interpreter.js, `signal'), a raise
;;; calls the handlers where it happened, innermost first, each with itself
;;; and those inside it removed; only a guard clause chosen or a restart
;;; invoked unwinds, as tag 1 (`%throw-unwind'), and a raise no handler takes
;;; goes to the top level as tag 0 (`%uncaught'). Every place that changes
;;; the handlers or restarts puts them back however it is left (`%protect').

;; Innermost first. A handler is a procedure, whose value a continuable
;; raise answers; or (#f . procedure), a guard's or handler-bind's, which
;; declines by returning.
(define %handlers '())
;; Innermost first; a restart-case's first case is the innermost of its own.
(define %restarts '())

(define (%signal payload continuable?)
  (let ((saved %handlers))
    (%protect
     (lambda ()
       (let loop ((hs saved))
         (if (%pair? hs)
             (let ((h (%car hs)))
               (set! %handlers (%cdr hs))
               (if (%pair? h)
                   (begin ((%cdr h) payload) (loop (%cdr hs)))
                   (let ((value (h payload)))
                     (if continuable?
                         value
                         (%fail "handler returned from a non-continuable raise")))))
             (%uncaught payload))))
     (lambda () (set! %handlers saved)))))

(define (raise x) (%signal x #f))
(define (raise-continuable x) (%signal x #t))

(define (%raise-error kind message irritants)
  (%signal (%make-condition kind message irritants) #f))

(define (%fail message) (%raise-error 'LispError message '()))

(define (error message . irritants)
  (%raise-error 'LispError (if (%string? message) message (%display-string message)) irritants))

(define (with-exception-handler handler thunk)
  (%procedure "with-exception-handler" handler)
  (let ((saved %handlers))
    (set! %handlers (%cons handler saved))
    (%protect thunk (lambda () (set! %handlers saved)))))

(define (%handler-bind handler thunk)
  ;; Common Lisp's handler-bind: the handler is called where the condition
  ;; was raised and, when it returns, declines.
  (%procedure "%handler-bind" handler)
  (let ((saved %handlers))
    (set! %handlers (%cons (%cons #f handler) saved))
    (%protect thunk (lambda () (set! %handlers saved)))))

(define (%guard body choose)
  ;; guard's body, with a handler that runs `choose' where the condition was
  ;; raised; the thunk it answers for a matching clause runs here, unwound to.
  (let* ((saved %handlers)
         (target (%cons #f #f))
         (entry (%cons #f (lambda (c)
                            (let ((clause (choose c)))
                              (if clause (%throw-unwind target clause) #f))))))
    (%catch-unwind target
                   (lambda ()
                     (set! %handlers (%cons entry saved))
                     (%protect body (lambda () (set! %handlers saved))))
                   (lambda (clause) (clause)))))

(define (dynamic-wind before thunk after)
  (before)
  (%protect thunk after))

(define (condition? x) (%condition? x))
(define (error-object? x) (%condition? x))

(define (error-object-message c)
  (if (%condition? c)
      (%condition-message c)
      (%fail (string-append "error-object-message: not an error object: " (%show c)))))

(define (error-object-irritants c)
  (if (%condition? c)
      (%condition-irritants c)
      (%fail (string-append "error-object-irritants: not an error object: " (%show c)))))

(define (condition-report c)
  (if (%condition? c)
      (with-output-to-string
       (lambda ()
         (display (%condition-message c))
         (for-each (lambda (x) (%put-code 32) (write x)) (%condition-irritants c))))
      (string-append "uncaught raise: " (%show c))))

(define (read-error? c) (if (%condition? c) (%eq? (%condition-kind c) 'LispReadError) #f))
(define (file-error? c) (if (%condition? c) (%eq? (%condition-kind c) 'LispFileError) #f))

(define (%condition-kind? c kind)
  (if (%condition? c)
      (let ((k (%symbol "%condition-kind?" kind)))
        (if (%eq? k (%condition-kind c)) #t (if (%eq? k 'LispError) #t (%eq? k 'Error))))
      #f))

(define (%report-error payload)
  ;; What the top level prints for a raise no handler took.
  (display "error: ")
  (display (condition-report payload))
  (newline))

;;; --------------------------------------------------------------- restarts

(define (%restart-case thunk cases)
  ;; restart-case's form, with a restart for each (name . procedure) case; one
  ;; invoked unwinds here and its procedure is applied to its arguments.
  (let* ((saved %restarts)
         (target (%cons #f #f))
         (restarts (map (lambda (c) (%make-restart (%car c) target (%cdr c))) cases)))
    (%catch-unwind target
                   (lambda ()
                     (set! %restarts (%append restarts saved))
                     (%protect thunk
                               (lambda ()
                                 (for-each (lambda (r) (%restart-deactivate! r)) restarts)
                                 (set! %restarts saved))))
                   (lambda (invoked) (apply (%restart-procedure (%car invoked)) (%cdr invoked))))))

(define (%find-restart name)
  (let loop ((rs %restarts))
    (if (%pair? rs)
        (let ((r (%car rs)))
          (if (if (%restart-active? r) (%eq? (%restart-name r) name) #f) r (loop (%cdr rs))))
        #f)))

(define (find-restart name) (%find-restart (%symbol "find-restart" name)))

(define (compute-restarts)
  (let loop ((rs %restarts))
    (cond ((%eq? rs '()) '())
          ((%restart-active? (%car rs)) (%cons (%car rs) (loop (%cdr rs))))
          (else (loop (%cdr rs))))))

(define (restart-name r)
  (if (%restart? r) (%restart-name r) (%fail (string-append "restart-name: not a restart: " (%show r)))))

(define (invoke-restart which . args)
  (let ((r (cond ((%restart? which)
                  (if (%restart-active? which)
                      which
                      (%fail (string-append "invoke-restart: restart is not active: "
                                            (%symbol->string (%restart-name which))))))
                 ((%symbol? which)
                  (let ((found (%find-restart which)))
                    (if found
                        found
                        (%fail (string-append "invoke-restart: no active restart named "
                                              (%symbol->string which))))))
                 (else (%fail (string-append "invoke-restart: not a restart: " (%show which)))))))
    (%throw-unwind (%restart-target r) (%cons r args))))

(define (%standard-restart name v)
  (let ((r (%find-restart name)))
    (if r
        (invoke-restart r v)
        (let ((who (%symbol->string name)))
          (%fail (string-append who ": no active restart named " who))))))

(define (use-value v) (%standard-restart 'use-value v))
(define (store-value v) (%standard-restart 'store-value v))

(define (abort)
  (let ((r (%find-restart 'abort))) (if r (invoke-restart r) (%exit 1))))

(define (exit . code)
  (%exit (cond ((%eq? code '()) 0)
               ((%eq? (%car code) #t) 0)
               ((%fixnum? (%car code)) (%car code))
               (else 1))))

;;; ---------------------------------------------- values, parameters, setters

(define (values . xs)
  (if (if (%pair? xs) (%eq? (%cdr xs) '()) #f) (%car xs) (%make-values (list->vector xs))))

(define (call-with-values producer consumer)
  (let ((v (producer)))
    (if (%values? v) (apply consumer (vector->list (%values-items v))) (consumer v))))

;; A parameter is a procedure: called with nothing it answers its value, and
;; %parameterize, which alone has the key, converts and sets it.
(define %parameter-key (%cons 'parameter '()))
(define %parameters '())

(define (make-parameter value . converter)
  (let* ((convert (if (%pair? converter) (%procedure "make-parameter" (%car converter)) #f))
         (value (if convert (convert value) value))
         (p (lambda args
              (cond ((%eq? args '()) value)
                    ((%eq? (%car args) %parameter-key)
                     (let ((v (%car (%cdr (%cdr args)))))
                       (if (%eq? (%car (%cdr args)) 'convert)
                           (if convert (convert v) v)
                           (set! value v))))
                    (else (%raise-error 'LispArityError "a parameter takes no arguments" '()))))))
    (set! %parameters (%cons p %parameters))
    p))

(define (%parameterize params values body)
  (for-each (lambda (p)
              (if (not (memq p %parameters))
                  (%fail (string-append "parameterize: not a parameter: " (%show p)))))
            params)
  (let* ((new (%map2 (lambda (p v) (p %parameter-key 'convert v)) params values))
         (old (map (lambda (p) (p)) params))
         (set-all (lambda (vs) (%map2 (lambda (p v) (p %parameter-key 'set v)) params vs))))
    (set-all new)
    (%protect body (lambda () (set-all old)))))

(define (%map2 f a b)
  (if (%pair? a) (let ((x (f (%car a) (%car b)))) (%cons x (%map2 f (%cdr a) (%cdr b)))) '()))

;; SRFI 17: (set! (proc arg ...) v) is ((setter proc) arg ... v).
(define %setters '())

(define (setter p)
  (let ((procedure (%procedure "setter" p)))
    (cond ((assq procedure %setters) => %cdr)
          ((%eq? procedure car) set-car!)
          ((%eq? procedure cdr) set-cdr!)
          ((%eq? procedure vector-ref) vector-set!)
          ((%eq? procedure string-ref) string-set!)
          ((%eq? procedure setter) %set-setter!)
          (else (%fail (string-append "setter: no setter for " (%show p)))))))

(define (%set-setter! p s)
  (let ((procedure (%procedure "setter" p)))
    (if (if (%eq? procedure car) #t (if (%eq? procedure cdr) #t (if (%eq? procedure vector-ref) #t (%eq? procedure string-ref))))
        (%fail (string-append "setter: the setter of " (%symbol->string (%procedure-name procedure)) " is built in")))
    (set! %setters (%cons (%cons procedure (%procedure "setter" s)) %setters))
    (if #f #f)))

(define (getter-with-setter get set)
  ;; A new procedure that calls get, with set as its setter.
  (%procedure "getter-with-setter" get)
  (let ((copy (lambda args (apply get args))))
    (set! %setters (%cons (%cons copy (%procedure "getter-with-setter" set)) %setters))
    copy))

;;; ---------------------------------------------- the errors the runtime raises

(define (%compile-failed message)
  ;; A form that did not compile, now that it runs.
  (%raise-error 'LispCompileError message '()))

(define (%unbound-variable cell)
  ;; An unbound global, from the compiled code's bound check: the value a
  ;; restart supplies.
  (restart-case (%raise-error 'LispUnboundError
                              (string-append "unbound variable: " (%symbol->string (%cell-name cell)))
                              '())
    (use-value (v) v)
    (store-value (v) (%cell-set! cell v) v)))

(define (%not-applicable x) (%fail (string-append "object is not applicable: " (%show x))))

(define (%overflow) (%fail "integer overflow: bignums are not compiled yet"))

(define (%arguments n)
  (if (%eq? n 1) "1 argument" (string-append (number->string n) " arguments")))

(define (%arity-error p argc)
  ;; A procedure called with the wrong number of arguments.
  (let* ((arity (%procedure-arity p))
         (required (%fx-quotient arity 2))
         (name (%procedure-name p)))
    (%raise-error 'LispArityError
                  (string-append (if (%null? name) "procedure" (%symbol->string name))
                                 ": expected "
                                 (if (%eq? (%fx-remainder arity 2) 1) "at least " "")
                                 (%arguments required)
                                 ", got "
                                 (number->string argc))
                  '())))

(define (%type-error who what x)
  (%fail (string-append who ": " what ": " (%show x))))

(define (%procedure who x) (if (%procedure? x) x (%type-error who "not a procedure" x)))
(define (%symbol who x) (if (%symbol? x) x (%type-error who "not a symbol" x)))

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

;; equal? is the reference evaluator's: it assumes two pairs or vectors equal
;; while it compares them, so it ends on cycles. The fast walk below assumes
;; nothing, and counts; past a million nodes, which only a cycle or a vast
;; value reaches, the comparison starts again remembering what it assumed.
(define %equal-budget 0)
(define %equal-assumed #f)    ; #f in the fast walk; else ((a . b) ...)
(define %equal-restart (%cons 'equal '()))

(define (equal? a b)
  (set! %equal-budget 1000000)
  (set! %equal-assumed #f)
  (%catch-unwind %equal-restart
                 (lambda () (%equal? a b))
                 (lambda (ignored)
                   (set! %equal-assumed '())
                   (%equal? a b))))

(define (%equal-assume? a b)
  ;; Whether to answer #t at once: in the slow walk, when a and b are already
  ;; assumed equal (and if not, they are from now on).
  (if %equal-assumed
      (let loop ((l %equal-assumed))
        (cond ((%eq? l '()) (set! %equal-assumed (%cons (%cons a b) %equal-assumed)) #f)
              ((if (%eq? (%car (%car l)) a) (%eq? (%cdr (%car l)) b) #f) #t)
              (else (loop (%cdr l)))))
      (begin
        (set! %equal-budget (%fx- %equal-budget 1))
        (if (%fx< %equal-budget 0) (%throw-unwind %equal-restart #f))
        #f)))

(define (%equal? a b)
  (cond ((eqv? a b) #t)
        ((%pair? a)
         (if (%pair? b)
             (if (%equal-assume? a b) #t (if (%equal? (%car a) (%car b)) (%equal? (%cdr a) (%cdr b)) #f))
             #f))
        ((%string? a) (if (%string? b) (string=? a b) #f))
        ((%vector? a)
         (if (%vector? b)
             (let ((n (%vector-length a)))
               (cond ((not (%eq? n (%vector-length b))) #f)
                     ((%equal-assume? a b) #t)
                     (else
                      (let loop ((i 0))
                        (cond ((%eq? i n) #t)
                              ((%equal? (%vector-ref a i) (%vector-ref b i)) (loop (%fx+ i 1)))
                              (else #f))))))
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
  (cond ((not (%procedure? f)) (%not-applicable f))
        ((not (list? l)) (%type-error "apply" "not a list" l))
        (else (%apply f l))))

;;; ---------------------------------------------------------------- numbers

(define (%number who x)
  ;; x, when it is a number; otherwise the error cog-lisp gives `who'.
  (cond ((%fixnum? x) x)
        ((if (%string? x) #t (%char? x))
         (%fail (string-append who ": not a number: a string or a character")))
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
      (%fail (string-append who ": division by zero"))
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
      (%fail (string-append who ": index " (number->string k)
                            " out of range for a string of length " (number->string n)))))

(define (string-ref s k)
  (%string-ref s (%index "string-ref" k (string-length s))))

(define (make-string n . fill)
  (%make-string (%number "make-string" n) (if (%pair? fill) (%car fill) #\space)))

(define (list->string chars)
  (let ((s (%make-string (length chars) #\space)))
    (let loop ((chars chars) (i 0))
      (if (%pair? chars)
          (begin (%string-put! s i (%car chars)) (loop (%cdr chars) (%fx+ i 1)))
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
                  (begin (%string-put! out (%fx+ at i) (%string-ref s i)) (copy (%fx+ i 1)))))
            (loop (%cdr ss) (%fx+ at n)))
          out))))

(define (%string-put! s i c)
  ;; A character into a string, which is widened first when the character's
  ;; code does not fit in a byte and the string's do.
  (if (if (%fx< 255 (%char->integer c)) (not (%string-wide? s)) #f) (%string-widen! s))
  (%string-set! s i c))

(define (%string-copy! to from n)
  ;; The first n characters of from into to.
  (let loop ((i 0))
    (if (%fx< i n) (begin (%string-put! to i (%string-ref from i)) (loop (%fx+ i 1))))))

(define (%substring s start end)
  (let* ((n (%fx- end start)) (out (%make-string n #\space)))
    (let loop ((i 0))
      (if (%fx< i n) (begin (%string-put! out i (%string-ref s (%fx+ start i))) (loop (%fx+ i 1))) out))))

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
        (%fail (string-append who ": index " (number->string k)
                              " out of range for a vector of length " (number->string n))))))

(define (vector-ref v k) (%vector-ref v (%vector-index "vector-ref" v k)))
(define (vector-set! v k x) (%vector-set! v (%vector-index "vector-set!" v k) x))

;;; ----------------------------------------------------------------- output

;; A port is kind 0, the console, or kind 1, a string port, whose data is
;; (buffer . length): a string that doubles when it fills.
(define %console (%make-port 0 #f))
(define %output %console)

(define (%string-port) (%make-port 1 (%cons (%make-string 32 #\space) 0)))

(define (%port-string port)
  (let ((data (%port-data port)))
    (%substring (%car data) 0 (%cdr data))))

(define (%put-code code)
  ;; A character to the current output: as UTF-8 to the console.
  (let ((port %output))
    (if (%eq? (%port-kind port) 0)
        (cond ((%fx< code 128) (%write-byte code))
              ((%fx< code 2048)
               (%write-byte (%fx+ 192 (%fx-quotient code 64)))
               (%utf8-tail code 1))
              ((%fx< code 65536)
               (%write-byte (%fx+ 224 (%fx-quotient code 4096)))
               (%utf8-tail code 2))
              (else
               (%write-byte (%fx+ 240 (%fx-quotient code 262144)))
               (%utf8-tail code 3)))
        (let* ((data (%port-data port)) (buffer (%car data)) (n (%cdr data)))
          (if (%eq? n (%string-length buffer))
              (let ((bigger (%make-string (%fx* n 2) #\space)))
                (%string-copy! bigger buffer n)
                (%set-car! data bigger)
                (set! buffer bigger)))
          (%string-put! buffer n (%integer->char code))
          (%set-cdr! data (%fx+ n 1))))))

(define (%utf8-tail code k)
  ;; The last k continuation bytes of a code's UTF-8: six bits each.
  (if (%fx< 0 k)
      (begin (%write-byte (%fx+ 128 (%fx-remainder (%fx-quotient code (%expt64 (%fx- k 1))) 64)))
             (%utf8-tail code (%fx- k 1)))))

(define (%expt64 k) (if (%eq? k 0) 1 (%fx* 64 (%expt64 (%fx- k 1)))))

(define (%to-port port thunk)
  (let ((saved %output))
    (set! %output port)
    (%protect thunk (lambda () (set! %output saved)))))

(define (%output-port who p)
  (if (%port? p) p (%type-error who "not an output port" p)))

(define (%with-port who port thunk)
  ;; Output to the optional port argument, or to the current output.
  (if (%pair? port) (%to-port (%output-port who (%car port)) thunk) (thunk)))

(define (newline . port) (%with-port "newline" port (lambda () (%put-code 10))))
(define (display x . port) (%with-port "display" port (lambda () (%print-top x #f))))
(define (write x . port) (%with-port "write" port (lambda () (%print-top x #t))))
(define (write-char c . port)
  (if (not (%char? c)) (%type-error "write-char" "not a character" c))
  (%with-port "write-char" port (lambda () (%put-code (%char->integer c)))))
(define (write-string s . port)
  (%string "write-string" s)
  (%with-port "write-string" port (lambda () (%put-string s))))

(define (current-output-port) %output)
(define (current-error-port) %output)
(define (open-output-string) (%string-port))

(define (get-output-string p)
  (let ((port (%output-port "get-output-string" p)))
    (if (%eq? (%port-kind port) 1) (%port-string port) "")))

(define (with-output-to-string thunk)
  (let ((port (%string-port)))
    (%to-port port thunk)
    (%port-string port)))

(define (%display-string x) (with-output-to-string (lambda () (%print-top x #f))))

(define (%show x)
  ;; x written, cut at 60 characters, as the reference evaluator's messages show it.
  (let ((text (with-output-to-string (lambda () (%print-top x #t)))))
    (if (%fx< 60 (%string-length text)) (string-append (%substring text 0 60) "...") text)))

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
  (%put-code 34)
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
                   (begin (%put-string "\\x") (%put-hex c) (%put-code 59)))
                  (else (%put-code c)))
            (loop (%fx+ i 1))))))
  (%put-code 34))

(define %char-names
  '((0 . "null") (7 . "alarm") (8 . "backspace") (9 . "tab") (10 . "newline")
    (13 . "return") (27 . "escape") (32 . "space") (127 . "delete")))

(define (%write-char code)
  (%put-string "#\\")
  (let ((name (assv code %char-names)))
    (cond (name (%put-string (%cdr name)))
          ((%fx< code 32) (begin (%put-code 120) (%put-hex code)))
          (else (%put-code code)))))

;;; Cycles. As the reference evaluator's printer does, a pair or vector
;;; reached again from inside itself is labeled: #0=(1 2 . #0#). Finding them
;;; takes two steps, so that printing what has no cycle costs nothing more:
;;; %acyclic? proves most values free of cycles in one walk, with Brent's
;;; algorithm along each cdr chain; only a value it cannot clear is walked
;;; again, tracking the path, for the nodes to label.

(define %print-labels '())     ; the nodes to label
(define %print-assigned '())   ; (node . number) for the labels printed so far

(define (%print-top x written?)
  (let ((saved-labels %print-labels) (saved-assigned %print-assigned))
    (set! %print-labels (if (%acyclic? x 0) '() (%cycle-labels x)))
    (set! %print-assigned '())
    (%print x written?)
    (set! %print-labels saved-labels)
    (set! %print-assigned saved-assigned)))

(define (%acyclic? x depth)
  ;; #t when x surely has no cycle; #f when it may, or nests too deep to tell.
  (cond ((%fx< 400 depth) #f)
        ((%pair? x)
         (let loop ((hare x) (tortoise #f) (power 1) (steps 0))
           (cond ((not (%pair? hare)) (%acyclic? hare (%fx+ depth 1)))
                 ((not (%acyclic? (%car hare) (%fx+ depth 1))) #f)
                 (else
                  (let* ((reset? (%eq? steps power))
                         (tortoise (if reset? hare tortoise))
                         (next (%cdr hare)))
                    (if (%eq? next tortoise)
                        #f
                        (loop next tortoise (if reset? (%fx* power 2) power) (if reset? 1 (%fx+ steps 1)))))))))
        ((%vector? x)
         (let ((n (%vector-length x)))
           (let loop ((i 0))
             (cond ((%eq? i n) #t)
                   ((%acyclic? (%vector-ref x i) (%fx+ depth 1)) (loop (%fx+ i 1)))
                   (else #f)))))
        (else #t)))

(define (%cycle-labels root)
  (let ((labels '()))
    (let walk ((x root) (path '()))
      (if (if (%pair? x) #t (%vector? x))
          (if (memq x path)
              (if (not (memq x labels)) (set! labels (%cons x labels)))
              (let ((path (%cons x path)))
                (if (%pair? x)
                    (begin (walk (%car x) path) (walk (%cdr x) path))
                    (let ((n (%vector-length x)))
                      (let loop ((i 0))
                        (if (%fx< i n) (begin (walk (%vector-ref x i) path) (loop (%fx+ i 1)))))))))))
    labels))

(define (%print-label x)
  ;; #t when x was printed as a reference to its label, #n#; it prints #n=
  ;; first, and answers #f, when this is its first appearance.
  (if (if (%eq? %print-labels '()) #f (memq x %print-labels))
      (let ((seen (assq x %print-assigned)))
        (if seen
            (begin (%put-code 35) (%put-string (number->string (%cdr seen))) (%put-code 35) #t)
            (let ((n (length %print-assigned)))
              (set! %print-assigned (%cons (%cons x n) %print-assigned))
              (%put-code 35) (%put-string (number->string n)) (%put-code 61)
              #f)))
      #f))

(define (%labeled? x) (if (%eq? %print-labels '()) #f (memq x %print-labels)))

(define (%print x written?)
  (cond ((%fixnum? x) (%put-string (number->string x)))
        ((if (if (%pair? x) #t (%vector? x)) (%print-label x) #f) #t)
        ((%eq? x #t) (%put-string "#t"))
        ((%eq? x #f) (%put-string "#f"))
        ((%eq? x '()) (%put-string "()"))
        ((%pair? x) (%print-list x written?))
        ((%symbol? x) (%put-string (%symbol->string x)))
        ((%string? x) (if written? (%write-string x) (%put-string x)))
        ((%char? x) (if written? (%write-char (%char->integer x)) (%put-code (%char->integer x))))
        ((%vector? x)
         (%put-code 35) (%put-code 40)
         (let ((n (%vector-length x)))
           (let loop ((i 0))
             (if (%fx< i n)
                 (begin (if (%fx< 0 i) (%put-code 32))
                        (%print (%vector-ref x i) written?)
                        (loop (%fx+ i 1))))))
         (%put-code 41))
        ((%procedure? x)
         (let ((name (%procedure-name x)))
           (if (%null? name)
               (%put-string "#<procedure>")
               (begin (%put-string "#<procedure ") (%put-string (%symbol->string name)) (%put-code 62)))))
        ((%eq? x (if #f #f)) (%put-string "#<unspecified>"))
        ((%condition? x)
         (%put-string "#<condition ") (%put-string (%condition-message x)) (%put-code 62))
        ((%restart? x)
         (%put-string "#<restart ") (%put-string (%symbol->string (%restart-name x))) (%put-code 62))
        ((%port? x) (%put-string "#<output-port>"))
        ((%values? x)
         ;; Multiple values print as each, apart.
         (let loop ((items (vector->list (%values-items x))) (first? #t))
           (if (%pair? items)
               (begin (if (not first?) (%put-code 32))
                      (%print (%car items) written?)
                      (loop (%cdr items) #f)))))
        (else (%put-string "#<object>"))))

(define (%print-list x written?)
  (%put-code 40)
  (if (%pair? x)
      (begin
        (%print (%car x) written?)
        (let loop ((rest (%cdr x)))
          (cond ((if (%pair? rest) (not (%labeled? rest)) #f)
                 (%put-code 32) (%print (%car rest) written?) (loop (%cdr rest)))
                ((%eq? rest '()) #t)
                (else (%put-string " . ") (%print rest written?))))))
  (%put-code 41))
