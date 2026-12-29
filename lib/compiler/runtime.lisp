;;; runtime.lisp -- the procedures a compiled program starts with, written in
;;; the Lisp lib/compiler/compile.lisp compiles (TODO.md, Track E5).
;;;
;;; This file is compiled into every module, ahead of the program. It is the
;;; only code that may use the compiler's % intrinsics, which assume their
;;; arguments' types: each procedure here checks first and raises cog-lisp's
;;; error otherwise, in cog-lisp's words. The reference for every behavior is
;;; the reference evaluator, src/cog/.
;;;
;;; So far it has fixnums, pairs, strings, characters, symbols, vectors, hash
;;; tables and procedures, with the reference evaluator's procedures on them;
;;; cog-lisp's conditions, handlers and restarts; output to the console or a
;;; string port; and input from a string port, with read.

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

;; The effective console environment, mirrored only when a setting changes.
(define %env-table #f)
(define %env-width 0)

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
  (%system-span 'error "error: ")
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
                    (lambda (invoked)
                      (%accepted-restart (%car invoked))
                      (apply (%restart-procedure (%car invoked)) (%cdr invoked))))))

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
  (console-flush)
  (let ((status (cond ((%eq? code '()) 0)
                      ((%eq? (%car code) #t) 0)
                      ((%fixnum? (%car code)) (%car code))
                      (else 1))))
    (%exit (if (and %script-arguments (or (< status 0) (> status 255))) 1 status))))

(define (reboot)
  ;; The whole machine again: the host stops this one (reboot, 25), and the page
  ;; that booted it boots a fresh one, so /etc/init.lisp runs from the top.
  ;; /home is a disk and keeps its files; everything else starts over.
  (console-flush)
  (%syscall 25 0 0 0 0))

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
;; (parameters . their values before) for each parameterize in force,
;; innermost first, for %repl-reset to put back after a trap.
(define %parameterized '())

(define (make-parameter value . converter)
  (let* ((convert (if (%pair? converter) (%procedure "make-parameter" (%car converter)) #f))
         (value (if convert (convert value) value))
         ;; In a begin, so that it is not named p: a parameter prints as
         ;; #<procedure>, as the reference evaluator's does.
         (p (begin
             (lambda args
              (cond ((%eq? args '()) value)
                    ((%eq? (%car args) %parameter-key)
                     (let ((v (%car (%cdr (%cdr args)))))
                       (if (%eq? (%car (%cdr args)) 'convert)
                           (if convert (convert v) v)
                           (set! value v))))
                    (else (%raise-error 'LispArityError "a parameter takes no arguments" '())))))))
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
    (set! %parameterized (%cons (%cons params old) %parameterized))
    (%protect body (lambda () (set! %parameterized (%cdr %parameterized)) (set-all old)))))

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
          ((%eq? procedure hash-table-ref) hash-table-set!)
          ((%eq? procedure hash-table-ref/default) %set-defaulted)
          ((%eq? procedure setter) %set-setter!)
          (else (%fail (string-append "setter: no setter for " (%show p)))))))

(define (%set-setter! p s)
  (let ((procedure (%procedure "setter" p)))
    (if (memq procedure (list car cdr vector-ref string-ref hash-table-ref hash-table-ref/default))
        (%fail (string-append "setter: the setter of " (%symbol->string (%procedure-name procedure)) " is built in")))
    (set! %setters (%cons (%cons procedure (%procedure "setter" s)) %setters))
    (if #f #f)))

;; (set! (hash-table-ref/default h k d) v) has the default among its arguments.
(define %set-defaulted (%named-lambda hash-table-set! (h k d v) (hash-table-set! h k v)))

(define (getter-with-setter get set)
  ;; A new procedure that calls get, with set as its setter and get's
  ;; documentation.
  (%procedure "getter-with-setter" get)
  (let ((copy (lambda args (apply get args))) (doc (procedure-documentation get)))
    (set! %setters (%cons (%cons copy (%procedure "getter-with-setter" set)) %setters))
    (if doc (set! %procedure-docs (%cons (%cons copy doc) %procedure-docs)))
    copy))

;;; A procedure's documentation: the string before the rest of its lambda's
;;; body, which the compiler keeps beside its module's codes (%module-linked),
;;; as (place . documentation). A procedure holds its codes and its place in
;;; them, so it needs no field of its own, and an image none either: a
;;; restore links the modules again, and they hand their docs over again.

(define %procedure-docs '())   ; (procedure . documentation) given one after it was made

(define (procedure-documentation proc)
  ;; Its own string; a built-in's is /lib/documentation.lisp's, as the
  ;; reference evaluator gives it.
  (let* ((p (%procedure "procedure-documentation" proc))
         (given (assq p %procedure-docs))
         (builtin (if given #f (%procedure-builtin-doc p))))
    (cond
     (given (%cdr given))
     (builtin (%vector-ref builtin 2))
     (else
        (let ((codes (%procedure-codes p)) (index (%procedure-index p)))
          (let loop ((ms %modules))
            (cond ((%eq? ms '()) #f)
                  ((%eq? (%vector-ref (%car ms) 0) codes)
                   (let ((entry (assv index (%vector-ref (%car ms) 3))))
                     (if entry (%cdr entry) #f)))
                  (else (loop (%cdr ms))))))))))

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

(define (%too-deep)
  ;; A trampoline's chain holds as much as it may (docs/runtime.md, "Frames
  ;; on the heap"): the recursion ends as one past the engine's stack does.
  (%fail "stack overflow"))

(define (%stack-mark . mark)
  ;; The depth mark, or with an argument, a new one and the old: for the
  ;; paces, which set it low to see what reaches it.
  (let ((old (%depth-mark)))
    (if (pair? mark) (%set-depth-mark! (%car mark)))
    old))

(define (%stack-depth) (%depth))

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
(define (eq? a b)
  ;; As the reference evaluator's, where every exact integer and every
  ;; character is one value: two bignums of the same value are eq?, and so
  ;; are two characters of the same code, which the runtime makes afresh.
  ;; Floats are eq? as JavaScript's === has them: by value, 0.0 the same as
  ;; -0.0, and a NaN not itself.
  (cond ((%float? a) (if (%float? b) (%fl= a b) #f))
        ((%eq? a b) #t)
        ((%bignum? a) (if (%bignum? b) (%eq? (%int-compare a b) 0) #f))
        ((%char? a) (if (%char? b) (%eq? (%char->integer a) (%char->integer b)) #f))
        (else #f)))
(define (null? x) (%eq? x '()))
(define (pair? x) (%pair? x))
(define (boolean? x) (if (%eq? x #t) #t (%eq? x #f)))
(define (boolean=? a b . more)
  ;; R7RS's: whether the booleans are all the same, as the reference
  ;; evaluator answers it.
  (let loop ((xs (%cons b more)))
    (cond ((%eq? xs '()) #t)
          ((%eq? (%car xs) a) (loop (%cdr xs)))
          (else #f))))
(define (symbol? x) (%symbol? x))
(define (string? x) (%string? x))
(define (char? x) (%char? x))
(define (procedure? x) (%procedure? x))
(define (vector? x) (%vector? x))
(define (number? x) (%number? x))
(define (integer? x) (if (%integer? x) #t (if (%float? x) (%fl-integer? x) #f)))
(define (rational? x) (if (%float? x) (%fl-finite? x) (%number? x)))
(define (real? x) (%number? x))
(define (complex? x) (%number? x))
(define (exact-integer? x) (%integer? x))
(define (exact-rational? x) (if (%integer? x) #t (%ratio? x)))
(define (exact? x) (not (%float? (%number "exact?" x))))
(define (inexact? x) (%float? (%number "inexact?" x)))
(define (nan? x) (let ((n (%number "nan?" x))) (if (%float? n) (%fl-nan? n) #f)))
(define (infinite? x)
  (let ((n (%number "infinite?" x))) (if (%float? n) (if (%fl-nan? n) #f (not (%fl-finite? n))) #f)))
(define (finite? x) (let ((n (%number "finite?" x))) (if (%float? n) (%fl-finite? n) #t)))

(define (eqv? a b)
  (cond ((%eq? a b) #t)
        ((%char? a) (if (%char? b) (%eq? (%char->integer a) (%char->integer b)) #f))
        ((%bignum? a) (if (%bignum? b) (%eq? (%int-compare a b) 0) #f))
        ((%float? a) (if (%float? b) (%fl-same? a b) #f))
        ((%ratio? a)
         (if (%ratio? b)
             (if (%eq? (%int-compare (%ratio-num a) (%ratio-num b)) 0)
                 (%eq? (%int-compare (%ratio-den a) (%ratio-den b)) 0)
                 #f)
             #f))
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
;;;
;;; As the reference evaluator's (src/cog/builtins.js, installLists), with its
;;; checks and its words: a list argument is checked whole before it is used
;;; ("map: not a list: (1 . 2)"), and an optional argument past the last is
;;; an arity error ("delete: expected 2 to 3 arguments, got 4").

(define (%optional who rest required most)
  ;; rest, the optional arguments, when with the required ones before them
  ;; they number no more than most.
  (let ((n (%fx+ required (%list-length rest))))
    (if (%fx< most n)
        (%raise-error 'LispArityError
                      (string-append who ": expected " (number->string required) " to "
                                     (number->string most) " arguments, got " (number->string n))
                      '())
        rest)))

(define (%opt rest k default)
  ;; The kth optional argument, or default when it was not given.
  (cond ((not (%pair? rest)) default)
        ((%eq? k 0) (%car rest))
        (else (%opt (%cdr rest) (%fx- k 1) default))))

(define (%list-length l)
  ;; The length of a proper list; #f for an improper or circular one.
  (let loop ((slow l) (fast l) (n 0))
    (cond ((%eq? fast '()) n)
          ((not (%pair? fast)) #f)
          ((%eq? (%cdr fast) '()) (%fx+ n 1))
          ((not (%pair? (%cdr fast))) #f)
          (else (let ((fast (%cdr (%cdr fast))) (slow (%cdr slow)))
                  (if (%eq? fast slow) #f (loop slow fast (%fx+ n 2))))))))

(define (%items who l) (if (%list-length l) l (%type-error who "not a list" l)))
(define (%pair who p) (if (%pair? p) p (%type-error who "not a pair" p)))
(define (%a who p) (%car (%pair who p)))
(define (%d who p) (%cdr (%pair who p)))

(define (%index-arg who k)
  ;; An index or a count: a non-negative fixnum.
  (if (if (%fixnum? k) (%fx<= 0 k) #f) k (%type-error who "not an index" k)))

(define (%reverse! l)
  (let loop ((l l) (out '()))
    (if (%pair? l) (let ((next (%cdr l))) (%set-cdr! l out) (loop next l)) out)))

(define (cons a b) (%cons a b))
(define (car p) (%a "car" p))
(define (cdr p) (%d "cdr" p))
(define (set-car! p v) (%set-car! (%pair "set-car!" p) v))
(define (set-cdr! p v) (%set-cdr! (%pair "set-cdr!" p) v))
(define (caar x) (%a "caar" (%a "caar" x)))
(define (cadr x) (%a "cadr" (%d "cadr" x)))
(define (cdar x) (%d "cdar" (%a "cdar" x)))
(define (cddr x) (%d "cddr" (%d "cddr" x)))
(define (caaar x) (%a "caaar" (%a "caaar" (%a "caaar" x))))
(define (caadr x) (%a "caadr" (%a "caadr" (%d "caadr" x))))
(define (cadar x) (%a "cadar" (%d "cadar" (%a "cadar" x))))
(define (caddr x) (%a "caddr" (%d "caddr" (%d "caddr" x))))
(define (cdaar x) (%d "cdaar" (%a "cdaar" (%a "cdaar" x))))
(define (cdadr x) (%d "cdadr" (%a "cdadr" (%d "cdadr" x))))
(define (cddar x) (%d "cddar" (%d "cddar" (%a "cddar" x))))
(define (cdddr x) (%d "cdddr" (%d "cdddr" (%d "cdddr" x))))
(define (caaaar x) (%a "caaaar" (%a "caaaar" (%a "caaaar" (%a "caaaar" x)))))
(define (caaadr x) (%a "caaadr" (%a "caaadr" (%a "caaadr" (%d "caaadr" x)))))
(define (caadar x) (%a "caadar" (%a "caadar" (%d "caadar" (%a "caadar" x)))))
(define (caaddr x) (%a "caaddr" (%a "caaddr" (%d "caaddr" (%d "caaddr" x)))))
(define (cadaar x) (%a "cadaar" (%d "cadaar" (%a "cadaar" (%a "cadaar" x)))))
(define (cadadr x) (%a "cadadr" (%d "cadadr" (%a "cadadr" (%d "cadadr" x)))))
(define (caddar x) (%a "caddar" (%d "caddar" (%d "caddar" (%a "caddar" x)))))
(define (cadddr x) (%a "cadddr" (%d "cadddr" (%d "cadddr" (%d "cadddr" x)))))
(define (cdaaar x) (%d "cdaaar" (%a "cdaaar" (%a "cdaaar" (%a "cdaaar" x)))))
(define (cdaadr x) (%d "cdaadr" (%a "cdaadr" (%a "cdaadr" (%d "cdaadr" x)))))
(define (cdadar x) (%d "cdadar" (%a "cdadar" (%d "cdadar" (%a "cdadar" x)))))
(define (cdaddr x) (%d "cdaddr" (%a "cdaddr" (%d "cdaddr" (%d "cdaddr" x)))))
(define (cddaar x) (%d "cddaar" (%d "cddaar" (%a "cddaar" (%a "cddaar" x)))))
(define (cddadr x) (%d "cddadr" (%d "cddadr" (%a "cddadr" (%d "cddadr" x)))))
(define (cdddar x) (%d "cdddar" (%d "cdddar" (%d "cdddar" (%a "cdddar" x)))))
(define (cddddr x) (%d "cddddr" (%d "cddddr" (%d "cddddr" (%d "cddddr" x)))))
(define (list . xs) xs)
(define (list? x) (if (%list-length x) #t #f))

(define (length l)
  (let ((n (%list-length l))) (if n n (%type-error "length" "not a list" l))))

(define (%append a b)
  ;; a's items before b; a is a list.
  (let loop ((r (reverse a)) (out b))
    (if (%pair? r) (loop (%cdr r) (%cons (%car r) out)) out)))

(define (append . ls)
  ;; The last argument is not copied, and need not be a list.
  (cond ((%eq? ls '()) '())
        ((%eq? (%cdr ls) '()) (%car ls))
        (else (let ((tail (apply append (%cdr ls))))
                (%append (%items "append" (%car ls)) tail)))))

(define (reverse l)
  (%items "reverse" l)
  (let loop ((l l) (out '()))
    (if (%pair? l) (loop (%cdr l) (%cons (%car l) out)) out)))

(define (list-tail l k)
  (let loop ((v l) (i (%index-arg "list-tail" k)))
    (cond ((%eq? i 0) v)
          ((%pair? v) (loop (%cdr v) (%fx- i 1)))
          (else (%fail (string-append "list-tail: index out of range: " (%show k)))))))

(define (list-ref l k)
  (let loop ((v l) (i (%index-arg "list-ref" k)))
    (cond ((not (%pair? v)) (%fail (string-append "list-ref: index out of range: " (%show k))))
          ((%eq? i 0) (%car v))
          (else (loop (%cdr v) (%fx- i 1))))))

;; cog-lisp's member and assoc take no equality procedure.
;; memq and assq are eq?'s, so a bignum, a character or a float is found by
;; its value (see eq?).
(define (%held-by-value? x) (if (%bignum? x) #t (if (%char? x) #t (%float? x))))
(define (memq x l)
  (if (%held-by-value? x)
      (let loop ((l l)) (cond ((%pair? l) (if (eq? x (%car l)) l (loop (%cdr l)))) (else #f)))
      (cond ((%pair? l) (if (%eq? x (%car l)) l (memq x (%cdr l)))) (else #f))))
(define (memv x l) (cond ((%pair? l) (if (eqv? x (%car l)) l (memv x (%cdr l)))) (else #f)))
(define (member x l) (cond ((%pair? l) (if (equal? x (%car l)) l (member x (%cdr l)))) (else #f)))

(define (%assoc who same? x l)
  (%items who l)
  (let loop ((l l))
    (cond ((%pair? l) (if (same? x (%car (%pair who (%car l)))) (%car l) (loop (%cdr l))))
          (else #f))))

(define (assq x l)
  (if (%held-by-value? x)
      (%assoc "assq" eq? x l)
      (%assoc "assq" (lambda (a b) (%eq? a b)) x l)))
(define (assv x l) (%assoc "assv" eqv? x l))
(define (assoc x l) (%assoc "assoc" equal? x l))

(define (%rows who l ls)
  ;; The lists of a walk over several, checked; their items are taken a row
  ;; at a time until the shortest ends.
  (%items who l)
  (for-each (lambda (x) (%items who x)) ls)
  (%cons l ls))

(define (%row-ready? lists)
  (cond ((%eq? lists '()) #t)
        ((%pair? (%car lists)) (%row-ready? (%cdr lists)))
        (else #f)))

(define (%row-cars lists) (if (%pair? lists) (%cons (%car (%car lists)) (%row-cars (%cdr lists))) '()))
(define (%row-cdrs lists) (if (%pair? lists) (%cons (%cdr (%car lists)) (%row-cdrs (%cdr lists))) '()))

;; cog-lisp maps over one list: (map f l1 l2) is an arity error there.
(define (map f l)
  (%items "map" l)
  (let loop ((l l) (out '()))
    (if (%pair? l) (loop (%cdr l) (%cons (f (%car l)) out)) (%reverse! out))))

(define (for-each f l)
  (%items "for-each" l)
  (let loop ((l l))
    (if (%pair? l) (begin (f (%car l)) (loop (%cdr l))) (if #f #f))))

(define (append-map f l)
  (%items "append-map" l)
  (let loop ((l l) (parts '()))
    (if (%pair? l)
        (loop (%cdr l) (%cons (%items "append-map" (f (%car l))) parts))
        (let join ((parts parts) (out '()))
          (if (%pair? parts) (join (%cdr parts) (%append (%car parts) out)) out)))))

(define (filter-map f l)
  (%items "filter-map" l)
  (let loop ((l l) (out '()))
    (if (%pair? l)
        (let ((v (f (%car l)))) (loop (%cdr l) (if v (%cons v out) out)))
        (%reverse! out))))

(define (%keep who keep? l)
  (%items who l)
  (let loop ((l l) (out '()))
    (if (%pair? l)
        (loop (%cdr l) (if (keep? (%car l)) (%cons (%car l) out) out))
        (%reverse! out))))

(define (filter f l) (%keep "filter" (lambda (x) (f x)) l))
(define (remove f l) (%keep "remove" (lambda (x) (not (f x))) l))

(define (delete x l . eq)
  (%optional "delete" eq 2 3)
  (let ((same? (if (%pair? eq) (%car eq) equal?)))
    (%keep "delete" (lambda (y) (not (same? x y))) l)))

(define (delete-duplicates l . eq)
  (%optional "delete-duplicates" eq 1 2)
  (%items "delete-duplicates" l)
  (let ((same? (if (%pair? eq) (%car eq) equal?)))
    (let loop ((l l) (kept '()))
      (if (%pair? l)
          (loop (%cdr l)
                (if (let seen ((k (reverse kept)))
                      (cond ((not (%pair? k)) #f) ((same? (%car k) (%car l)) #t) (else (seen (%cdr k)))))
                    kept
                    (%cons (%car l) kept)))
          (%reverse! kept)))))

(define (alist-delete key l . eq)
  (%optional "alist-delete" eq 2 3)
  (let ((same? (if (%pair? eq) (%car eq) equal?)))
    (%keep "alist-delete" (lambda (entry) (not (same? key (%car (%pair "alist-delete" entry))))) l)))

(define (fold f init l . ls)
  (if (%eq? ls '())
      (let loop ((l (%items "fold" l)) (acc init))
        (if (%pair? l) (loop (%cdr l) (f (%car l) acc)) acc))
      (let loop ((lists (%rows "fold" l ls)) (acc init))
        (if (%row-ready? lists)
            (loop (%row-cdrs lists) (apply f (%append (%row-cars lists) (%cons acc '()))))
            acc))))

(define (reduce f ridentity l)
  (%items "reduce" l)
  (if (%pair? l)
      (let loop ((l (%cdr l)) (acc (%car l)))
        (if (%pair? l) (loop (%cdr l) (f (%car l) acc)) acc))
      ridentity))

(define (find f l)
  (%items "find" l)
  (let loop ((l l))
    (cond ((not (%pair? l)) #f)
          ((f (%car l)) (%car l))
          (else (loop (%cdr l))))))

(define (any f l . ls)
  (let loop ((lists (%rows "any" l ls)))
    (if (%row-ready? lists)
        (let ((v (apply f (%row-cars lists)))) (if v v (loop (%row-cdrs lists))))
        #f)))

(define (every f l . ls)
  (let loop ((lists (%rows "every" l ls)) (last #t))
    (if (%row-ready? lists)
        (let ((v (apply f (%row-cars lists)))) (if v (loop (%row-cdrs lists) v) #f))
        last)))

(define (iota count . opt)
  (%optional "iota" opt 1 3)
  (let ((n (%index-arg "iota" count))
        (start (%number "iota" (%opt opt 0 0)))
        (step (%number "iota" (%opt opt 1 1))))
    (let loop ((i (%fx- n 1)) (out '()))
      (if (%fx< i 0) out (loop (%fx- i 1) (%cons (+ start (* i step)) out))))))

(define (%merge a b less?)
  ;; Two sorted lists as one; of equal items, a's come first.
  (let loop ((a a) (b b) (out '()))
    (cond ((not (%pair? a)) (%append (%reverse! out) b))
          ((not (%pair? b)) (%append (%reverse! out) a))
          ((less? (%car b) (%car a)) (loop a (%cdr b) (%cons (%car b) out)))
          (else (loop (%cdr a) b (%cons (%car a) out))))))

(define (%merge-sort l n less?)
  ;; The first n items of l, sorted, stably.
  (if (%fx< n 2)
      (if (%eq? n 1) (%cons (%car l) '()) '())
      (let ((half (%fx-quotient n 2)))
        (%merge (%merge-sort l half less?)
                (%merge-sort (list-tail l half) (%fx- n half) less?)
                less?))))

(define (sort seq less?)
  (if (%vector? seq)
      (list->vector (%merge-sort (vector->list seq) (%vector-length seq) less?))
      (%merge-sort seq (length (%items "sort" seq)) less?)))

(define (apply f l)
  (cond ((not (%procedure? f)) (%not-applicable f))
        ((not (list? l)) (%type-error "apply" "not a list" l))
        (else (%apply f l))))

;;; ---------------------------------------------------------------- numbers
;;;
;;; An exact integer is a fixnum or a bignum, and one in the fixnum range is
;;; always a fixnum, so one integer has one representation. A bignum is a sign
;;; (1 or -1) and a magnitude: a vector of 15-bit limbs, lowest first, with no
;;; zero limb at the top. 15 bits keep every step of the arithmetic below in a
;;; fixnum: a limb product plus two limbs is at most 2^30 - 1.

(define (%integer? x) (if (%fixnum? x) #t (%bignum? x)))

(define (%number? x)
  (cond ((%fixnum? x) #t) ((%bignum? x) #t) ((%float? x) #t) (else (%ratio? x))))

(define (%number who x)
  ;; x, when it is a number; otherwise the error cog-lisp gives `who'.
  (cond ((%number? x) x)
        ((if (%string? x) #t (%char? x))
         (%fail (string-append who ": not a number: a string or a character")))
        (else (%type-error who "not a number" x))))

(define (%real who x) (if (%number? x) x (%type-error who "not a real number" x)))

(define (%rational who x)
  (if (if (%float? x) (%fl-finite? x) (%number? x)) x (%type-error who "not a rational number" x)))

(define (%integer who x)
  ;; An integer, exact or not.
  (cond ((%integer? x) x)
        ((if (%float? x) (%fl-integer? x) #f) x)
        (else (%type-error who "not an integer" x))))

;; Magnitudes.

(define (%limb v i) (if (%fx< i (%vector-length v)) (%vector-ref v i) 0))

(define (%vector-head v n)
  (let ((w (%make-vector n 0)))
    (let loop ((i 0))
      (if (%fx< i n) (begin (%vector-set! w i (%vector-ref v i)) (loop (%fx+ i 1))) w))))

(define (%mag-trim v)
  ;; v without zero limbs at the top.
  (let loop ((n (%vector-length v)))
    (if (if (%fx< 0 n) (%eq? (%vector-ref v (%fx- n 1)) 0) #f)
        (loop (%fx- n 1))
        (if (%eq? n (%vector-length v)) v (%vector-head v n)))))

(define (%fixnum-limbs n)
  ;; |n| as a magnitude. Worked in the negative, so the smallest fixnum,
  ;; whose negation is no fixnum, has one.
  (let loop ((m (if (%fx< n 0) n (%fx- 0 n))) (limbs '()))
    (if (%eq? m 0)
        (%list->vector (%reverse! limbs))
        (loop (%fx-quotient m 32768) (%cons (%fx- 0 (%fx-remainder m 32768)) limbs)))))

(define (%magnitude x) (if (%bignum? x) (%bignum-limbs x) (%fixnum-limbs x)))

(define (%int-sign x)
  (cond ((%bignum? x) (%bignum-sign x))
        ((%fx< x 0) -1)
        ((%eq? x 0) 0)
        (else 1)))

(define (%integer-of sign mag)
  ;; The integer with this sign and magnitude: a fixnum when it fits.
  (let ((n (%vector-length mag)))
    (cond ((%eq? n 0) 0)
          ((%fx< n 3)
           (let ((v (if (%eq? n 2)
                        (%fx+ (%vector-ref mag 0) (%fx* (%vector-ref mag 1) 32768))
                        (%vector-ref mag 0))))
             (if (%fx< sign 0) (%fx- 0 v) v)))
          ((if (%eq? n 3)
               (if (%fx< sign 0)
                   (if (%eq? (%vector-ref mag 2) 1)
                       (if (%eq? (%vector-ref mag 1) 0) (%eq? (%vector-ref mag 0) 0) #f)
                       #f)
                   #f)
               #f)
           -1073741824)
          (else (%make-bignum sign mag)))))

(define (%mag-compare a b)
  ;; -1, 0 or 1, as a is less than, equal to or greater than b.
  (let ((na (%vector-length a)) (nb (%vector-length b)))
    (cond ((%fx< na nb) -1)
          ((%fx< nb na) 1)
          (else
           (let loop ((i (%fx- na 1)))
             (cond ((%fx< i 0) 0)
                   ((%fx< (%vector-ref a i) (%vector-ref b i)) -1)
                   ((%fx< (%vector-ref b i) (%vector-ref a i)) 1)
                   (else (loop (%fx- i 1)))))))))

(define (%mag-add a b)
  (let* ((na (%vector-length a)) (nb (%vector-length b))
         (n (if (%fx< na nb) nb na))
         (r (%make-vector (%fx+ n 1) 0)))
    (let loop ((i 0) (carry 0))
      (if (%fx< i n)
          (let ((s (%fx+ (%fx+ (%limb a i) (%limb b i)) carry)))
            (%vector-set! r i (%fx-remainder s 32768))
            (loop (%fx+ i 1) (%fx-quotient s 32768)))
          (begin (%vector-set! r n carry) (%mag-trim r))))))

(define (%mag-sub a b)
  ;; a - b, for a at least b.
  (let* ((n (%vector-length a)) (r (%make-vector n 0)))
    (let loop ((i 0) (borrow 0))
      (if (%fx< i n)
          (let ((d (%fx- (%fx- (%vector-ref a i) (%limb b i)) borrow)))
            (if (%fx< d 0)
                (begin (%vector-set! r i (%fx+ d 32768)) (loop (%fx+ i 1) 1))
                (begin (%vector-set! r i d) (loop (%fx+ i 1) 0))))
          (%mag-trim r)))))

(define (%mag-mul a b)
  (let* ((na (%vector-length a)) (nb (%vector-length b))
         (r (%make-vector (%fx+ na nb) 0)))
    (let rows ((i 0))
      (if (%fx< i na)
          (let ((ai (%vector-ref a i)))
            (let cols ((j 0) (carry 0))
              (if (%fx< j nb)
                  (let ((t (%fx+ (%fx+ (%fx* ai (%vector-ref b j)) (%vector-ref r (%fx+ i j))) carry)))
                    (%vector-set! r (%fx+ i j) (%fx-remainder t 32768))
                    (cols (%fx+ j 1) (%fx-quotient t 32768)))
                  (%vector-set! r (%fx+ i nb) carry)))
            (rows (%fx+ i 1)))
          (%mag-trim r)))))

(define (%mag-small-divide a d)
  ;; (quotient . remainder) of a magnitude by a fixnum from 1 to 32767: the
  ;; quotient a magnitude, the remainder a fixnum.
  (let* ((n (%vector-length a)) (q (%make-vector n 0)))
    (let loop ((i (%fx- n 1)) (rem 0))
      (if (%fx< i 0)
          (%cons (%mag-trim q) rem)
          (let ((cur (%fx+ (%fx* rem 32768) (%vector-ref a i))))
            (%vector-set! q i (%fx-quotient cur d))
            (loop (%fx- i 1) (%fx-remainder cur d)))))))

(define (%mag-small-mul a k)
  ;; a times a fixnum from 1 to 32767, with room for one more limb.
  (let* ((n (%vector-length a)) (r (%make-vector (%fx+ n 1) 0)))
    (let loop ((i 0) (carry 0))
      (if (%fx< i n)
          (let ((t (%fx+ (%fx* (%vector-ref a i) k) carry)))
            (%vector-set! r i (%fx-remainder t 32768))
            (loop (%fx+ i 1) (%fx-quotient t 32768)))
          (begin (%vector-set! r n carry) r)))))

(define (%mag-divide a b)
  ;; (quotient . remainder) of two magnitudes, b not zero: Knuth's algorithm
  ;; D, with the divisor scaled so its top limb is at least half the base.
  (let ((nb (%vector-length b)))
    (cond ((%fx< (%mag-compare a b) 0) (%cons (vector) a))
          ((%eq? nb 1)
           (let ((qr (%mag-small-divide a (%vector-ref b 0))))
             (%cons (%car qr) (if (%eq? (%cdr qr) 0) (vector) (vector (%cdr qr))))))
          (else
           (let* ((f (%fx-quotient 32768 (%fx+ (%vector-ref b (%fx- nb 1)) 1)))
                  (u (%mag-small-mul a f))
                  (v (%vector-head (%mag-small-mul b f) nb))
                  (top (%vector-ref v (%fx- nb 1)))
                  (next (%vector-ref v (%fx- nb 2)))
                  (m (%fx- (%vector-length a) nb))
                  (q (%make-vector (%fx+ m 1) 0)))
             (let digit ((j m))
               (if (%fx< j 0)
                   (%cons (%mag-trim q)
                          (%car (%mag-small-divide (%mag-trim (%vector-head u nb)) f)))
                   (let* ((num (%fx+ (%fx* (%vector-ref u (%fx+ j nb)) 32768)
                                     (%vector-ref u (%fx+ j (%fx- nb 1)))))
                          (qhat (%fx-quotient num top))
                          (qhat (if (%fx< qhat 32768) qhat 32767))
                          (rhat (%fx- num (%fx* qhat top)))
                          (qhat (let refine ((qhat qhat) (rhat rhat))
                                  (if (if (%fx< rhat 32768)
                                          (%fx< (%fx+ (%fx* rhat 32768) (%vector-ref u (%fx+ j (%fx- nb 2))))
                                                (%fx* qhat next))
                                          #f)
                                      (refine (%fx- qhat 1) (%fx+ rhat top))
                                      qhat))))
                     ;; u[j .. j+nb] -= qhat * v
                     (let sub ((i 0) (carry 0) (borrow 0))
                       (if (%fx< i nb)
                           (let* ((p (%fx+ (%fx* qhat (%vector-ref v i)) carry))
                                  (t (%fx- (%fx- (%vector-ref u (%fx+ i j)) (%fx-remainder p 32768)) borrow)))
                             (if (%fx< t 0)
                                 (begin (%vector-set! u (%fx+ i j) (%fx+ t 32768))
                                        (sub (%fx+ i 1) (%fx-quotient p 32768) 1))
                                 (begin (%vector-set! u (%fx+ i j) t)
                                        (sub (%fx+ i 1) (%fx-quotient p 32768) 0))))
                           (let ((t (%fx- (%fx- (%vector-ref u (%fx+ j nb)) carry) borrow)))
                             (if (%fx< t 0)
                                 ;; qhat was one too many: add v back.
                                 (begin
                                   (%vector-set! u (%fx+ j nb) (%fx+ t 32768))
                                   (let add ((i 0) (carry 0))
                                     (if (%fx< i nb)
                                         (let ((s (%fx+ (%fx+ (%vector-ref u (%fx+ i j)) (%vector-ref v i)) carry)))
                                           (%vector-set! u (%fx+ i j) (%fx-remainder s 32768))
                                           (add (%fx+ i 1) (%fx-quotient s 32768)))
                                         (%vector-set! u (%fx+ j nb)
                                                       (%fx-remainder (%fx+ (%vector-ref u (%fx+ j nb)) carry) 32768))))
                                   (%vector-set! q j (%fx- qhat 1)))
                                 (begin (%vector-set! u (%fx+ j nb) t)
                                        (%vector-set! q j qhat))))))
                     (digit (%fx- j 1))))))))))

;; Integers.

(define (%int-negate x)
  (cond ((%bignum? x) (%integer-of (%fx- 0 (%bignum-sign x)) (%bignum-limbs x)))
        ((%eq? x -1073741824) (%make-bignum 1 (%fixnum-limbs x)))
        (else (%fx- 0 x))))

(define (%int-add a b)
  (let ((s (if (if (%fixnum? a) (%fixnum? b) #f) (%fx+? a b) #f)))
    (if s s (%big-add a b))))

(define (%big-add a b)
  (let ((sa (%int-sign a)) (sb (%int-sign b)))
    (cond ((%eq? sa 0) b)
          ((%eq? sb 0) a)
          ((%eq? sa sb) (%integer-of sa (%mag-add (%magnitude a) (%magnitude b))))
          (else
           (let* ((ma (%magnitude a)) (mb (%magnitude b)) (c (%mag-compare ma mb)))
             (cond ((%eq? c 0) 0)
                   ((%fx< 0 c) (%integer-of sa (%mag-sub ma mb)))
                   (else (%integer-of sb (%mag-sub mb ma)))))))))

(define (%int-sub a b)
  (let ((s (if (if (%fixnum? a) (%fixnum? b) #f) (%fx-? a b) #f)))
    (if s s (%big-add a (%int-negate b)))))

(define (%int-mul a b)
  (let ((p (if (if (%fixnum? a) (%fixnum? b) #f) (%fx*? a b) #f)))
    (if p p (%integer-of (%fx* (%int-sign a) (%int-sign b)) (%mag-mul (%magnitude a) (%magnitude b))))))

(define (%int-compare a b)
  (if (if (%fixnum? a) (%fixnum? b) #f)
      (cond ((%fx< a b) -1) ((%eq? a b) 0) (else 1))
      (let ((sa (%int-sign a)) (sb (%int-sign b)))
        (cond ((%fx< sa sb) -1)
              ((%fx< sb sa) 1)
              ((%fx< sa 0) (%mag-compare (%magnitude b) (%magnitude a)))
              (else (%mag-compare (%magnitude a) (%magnitude b)))))))

(define (%int-divide a b)
  ;; (quotient . remainder), the quotient truncated, for b not zero.
  (cond ((if (%fixnum? a) (if (%fixnum? b) (not (%eq? b -1)) #f) #f)
         (%cons (%fx-quotient a b) (%fx-remainder a b)))
        ((%eq? b -1) (%cons (%int-negate a) 0))
        (else
         (let ((qr (%mag-divide (%magnitude a) (%magnitude b))) (sa (%int-sign a)))
           (%cons (%integer-of (%fx* sa (%int-sign b)) (%car qr)) (%integer-of sa (%cdr qr)))))))

(define (%int-floor-divide a b)
  ;; (quotient . remainder), the quotient rounded down.
  (let* ((qr (%int-divide a b)) (r (%cdr qr)))
    (if (if (%eq? r 0) #f (not (%eq? (%int-sign r) (%int-sign b))))
        (%cons (%int-sub (%car qr) 1) (%int-add r b))
        qr)))

(define (%int-zero? x) (%eq? x 0))

(define (%int-even? n)
  (%eq? (%fx-remainder (if (%bignum? n) (%vector-ref (%bignum-limbs n) 0) n) 2) 0))

;; Ratios and floats, as src/cog/numbers.js has them. A ratio is type 32, a
;; numerator and a denominator in lowest terms, the denominator above 1, so
;; one exact number has one representation. A float is type 12, an f64.
;; Arithmetic stays exact until a float joins it; exact division by zero is
;; an error, and float division by zero IEEE's answer.

(define (%int-abs x) (if (%eq? (%int-sign x) -1) (%int-negate x) x))

(define (%int-expt b p)
  ;; b to a non-negative integer power.
  (let loop ((result 1) (b b) (p p))
    (cond ((%eq? p 0) result)
          ((%int-even? p) (loop result (%int-mul b b) (%car (%int-divide p 2))))
          (else (loop (%int-mul result b) b (%int-sub p 1))))))

(define (%make-rat n d)
  ;; n/d in lowest terms, an integer when it is whole; d is not zero.
  (let* ((negative? (%eq? (%int-sign d) -1))
         (n (if negative? (%int-negate n) n))
         (d (if negative? (%int-negate d) d))
         (g (%gcd (%int-abs n) d))
         (n (if (%eq? g 1) n (%car (%int-divide n g))))
         (d (if (%eq? g 1) d (%car (%int-divide d g)))))
    (if (%eq? d 1) n (%make-ratio n d))))

(define (%rnum x) (if (%ratio? x) (%ratio-num x) x))
(define (%rden x) (if (%ratio? x) (%ratio-den x) 1))

(define (%exact-pow2 k) (if (%fx< k 0) (%make-ratio 1 (%int-expt 2 (%fx- 0 k))) (%int-expt 2 k)))
(define (%exact-pow10 k) (if (%fx< k 0) (%make-ratio 1 (%int-expt 10 (%fx- 0 k))) (%int-expt 10 k)))

;; Floats.

(define (%fx-pow2 k) (let loop ((k k) (p 1)) (if (%eq? k 0) p (loop (%fx- k 1) (%fx* p 2)))))

(define %fl-zero (%fixnum->flonum 0))
(define %fl-one (%fixnum->flonum 1))
(define %fl-two (%fixnum->flonum 2))
(define %fl-2^15 (%fixnum->flonum 32768))
(define %fl-2^26 (%fixnum->flonum 67108864))
(define %fl-2^29 (%fixnum->flonum 536870912))
(define %fl-inf (%fl/ %fl-one %fl-zero))
(define %fl-nan (%fl/ %fl-zero %fl-zero))

(define (%fl-nan? x) (not (%fl= x x)))
(define (%fl-finite? x) (%fl< (%fl-abs x) %fl-inf))
(define (%fl-integer? x) (if (%fl-finite? x) (%fl= (%fl-floor x) x) #f))
(define (%fl-negative-zero? x) (if (%fl= x %fl-zero) (%fl< (%fl/ %fl-one x) %fl-zero) #f))

(define (%fl-same? a b)
  ;; As JavaScript's Object.is: a NaN is itself, and 0.0 is not -0.0.
  (cond ((%fl-nan? a) (%fl-nan? b))
        ((not (%fl= a b)) #f)
        ((%fl= a %fl-zero) (%eq? (%fl-negative-zero? a) (%fl-negative-zero? b)))
        (else #t)))

(define (%fl-scale x k)
  ;; x times 2^k: exact whenever the answer is a float, as each step's is.
  (cond ((%fx< 29 k) (%fl-scale (%fl* x %fl-2^29) (%fx- k 29)))
        ((%fx< k -29) (%fl-scale (%fl/ x %fl-2^29) (%fx+ k 29)))
        ((%fx< k 0) (%fl/ x (%fixnum->flonum (%fx-pow2 (%fx- 0 k)))))
        (else (%fl* x (%fixnum->flonum (%fx-pow2 k))))))

(define %fl-2^23 (%fl-scale %fl-one 23))
(define %fl-2^52 (%fl-scale %fl-one 52))
(define %fl-2^53 (%fl-scale %fl-one 53))
(define %fl-2^82 (%fl-scale %fl-one 82))
(define %fl-1e6 (%fixnum->flonum 1000000))
(define %fl-1e-4 (%fl/ %fl-one (%fixnum->flonum 10000)))
;; As literals: a procedure is bound only once its define has run, and the
;; bignum arithmetic calls some defined further down (%list->vector).
(define %two-52 4503599627370496)
(define %two-53 9007199254740992)

(define (%small-int->fl q)
  ;; An integer below 2^53 in magnitude, exactly.
  (if (%fixnum? q)
      (%fixnum->flonum q)
      (let ((limbs (%bignum-limbs q)))
        (let loop ((i (%fx- (%vector-length limbs) 1)) (acc %fl-zero))
          (if (%fx< i 0)
              (if (%fx< (%bignum-sign q) 0) (%fl-neg acc) acc)
              (loop (%fx- i 1) (%fl+ (%fl* acc %fl-2^15) (%fixnum->flonum (%vector-ref limbs i)))))))))

(define (%rat->fl n d)
  ;; The float nearest n/d, for positive integers, a tie to the even one: as
  ;; JavaScript reads a decimal and converts a bigint.
  (let try ((e (%fx- (%fx- (%bit-length n) (%bit-length d)) 53)))
    (if (%fx< 971 e)
        %fl-inf
        (let* ((e (if (%fx< e -1074) -1074 e))
               (qr (if (%fx< e 0)
                       (%int-divide (%int-mul n (%int-expt 2 (%fx- 0 e))) d)
                       (%int-divide n (%int-mul d (%int-expt 2 e)))))
               (den (if (%fx< e 0) d (%int-mul d (%int-expt 2 e))))
               (q (%car qr)))
          (if (%eq? (%int-compare q %two-53) -1)
              (let* ((c (%int-compare (%int-mul (%cdr qr) 2) den))
                     (q (if (if (%eq? c 1) #t (if (%eq? c 0) (not (%int-even? q)) #f)) (%int-add q 1) q))
                     (carry? (%eq? (%int-compare q %two-53) 0))
                     (e (if carry? (%fx+ e 1) e)))
                (if (%fx< 971 e) %fl-inf (%fl-scale (%small-int->fl (if carry? %two-52 q)) e)))
              (try (%fx+ e 1)))))))

(define (%int->fl n)
  (cond ((%fixnum? n) (%fixnum->flonum n))
        ((%fx< (%bignum-sign n) 0) (%fl-neg (%rat->fl (%int-negate n) 1)))
        (else (%rat->fl n 1))))

(define (%ratio->fl r)
  ;; The float nearest a ratio, as the reference evaluator's ratioToFloat.
  (let ((n (%ratio-num r)))
    (if (%eq? (%int-sign n) -1)
        (%fl-neg (%rat->fl (%int-negate n) (%ratio-den r)))
        (%rat->fl n (%ratio-den r)))))

(define (%->fl x)
  (cond ((%float? x) x) ((%ratio? x) (%ratio->fl x)) (else (%int->fl x))))

(define (%fl->small-int m)
  ;; A float that is an integer from 0 below 2^53, as an integer.
  (let* ((hi (%fl-floor (%fl/ m %fl-2^26))) (lo (%fl- m (%fl* hi %fl-2^26))))
    (%int-add (%int-mul (%flonum->fixnum hi) 67108864) (%flonum->fixnum lo))))

(define (%fl-parts a)
  ;; A positive finite float as (m . e), a = m * 2^e: m an integer below
  ;; 2^53, and at least 2^52 unless e is the least, -1074.
  (let loop ((m a) (e 0))
    (cond ((not (%fl< m %fl-2^53))
           (if (%fl< m %fl-2^82) (loop (%fl/ m %fl-two) (%fx+ e 1)) (loop (%fl/ m %fl-2^29) (%fx+ e 29))))
          ((if (%fl< m %fl-2^52) (%fx< -1074 e) #f)
           (if (if (%fl< m %fl-2^23) (%fx< -1046 e) #f)
               (loop (%fl* m %fl-2^29) (%fx- e 29))
               (loop (%fl* m %fl-two) (%fx- e 1))))
          (else (%cons (%fl->small-int m) e)))))

(define (%fl->exact x who)
  ;; The exact number a float is; an infinity or a NaN has none.
  (cond ((not (%fl-finite? x))
         (%fail (string-append (if who (string-append who ": ") "") "no exact value for " (%fl->string x))))
        ((%fl= x %fl-zero) 0)
        ;; The common case, an integral float well inside the fixnums, in
        ;; one truncation instead of a mantissa times a power of two.
        ((if (%fl< (%fl-abs x) %fl-2^26) (%fl= (%fl-floor x) x) #f) (%flonum->fixnum x))
        (else
         (let* ((parts (%fl-parts (%fl-abs x)))
                (v (%mul (%car parts) (%exact-pow2 (%cdr parts)))))
           (if (%fl< x %fl-zero) (%negate v) v)))))

(define (%to-exact x) (if (%float? x) (%fl->exact x #f) x))

;; The arithmetic, on any two numbers.

(define (%negate x)
  (cond ((%float? x) (%fl-neg x))
        ((%ratio? x) (%make-ratio (%int-negate (%ratio-num x)) (%ratio-den x)))
        (else (%int-negate x))))

(define (%add a b)
  (cond ((if (%integer? a) (%integer? b) #f) (%int-add a b))
        ((if (%float? a) #t (%float? b)) (%fl+ (%->fl a) (%->fl b)))
        (else (%make-rat (%int-add (%int-mul (%rnum a) (%rden b)) (%int-mul (%rnum b) (%rden a)))
                         (%int-mul (%rden a) (%rden b))))))

(define (%sub a b)
  (if (if (%integer? a) (%integer? b) #f) (%int-sub a b) (%add a (%negate b))))

(define (%mul a b)
  (cond ((if (%integer? a) (%integer? b) #f) (%int-mul a b))
        ((if (%float? a) #t (%float? b)) (%fl* (%->fl a) (%->fl b)))
        (else (%make-rat (%int-mul (%rnum a) (%rnum b)) (%int-mul (%rden a) (%rden b))))))

(define (%div a b)
  (cond ((if (%float? a) #t (%float? b)) (%fl/ (%->fl a) (%->fl b)))
        ((%eq? (%rnum b) 0) (%raise-error 'ZeroDivide "division by zero" '()))
        (else (%make-rat (%int-mul (%rnum a) (%rden b)) (%int-mul (%rden a) (%rnum b))))))

(define (%num-compare a b)
  ;; -1, 0 or 1; #f when either is a NaN. (Not %compare: the compiler, which
  ;; links into the same session, defines that name for itself.)
  (cond ((if (%integer? a) (%integer? b) #f) (%int-compare a b))
        ((if (%float? a) #t (%float? b))
         (let ((x (%->fl a)) (y (%->fl b)))
           (cond ((%fl< x y) -1) ((%fl< y x) 1) ((%fl= x y) 0) (else #f))))
        (else (%int-compare (%int-mul (%rnum a) (%rden b)) (%int-mul (%rnum b) (%rden a))))))

(define (%sign x)
  ;; -1, 0 or 1; #f for a NaN.
  (if (%float? x)
      (cond ((%fl< x %fl-zero) -1) ((%fl< %fl-zero x) 1) ((%fl= x %fl-zero) 0) (else #f))
      (%int-sign (%rnum x))))

;; The procedures.

(define (+ . xs)
  (let loop ((xs xs) (sum 0))
    (if (%pair? xs) (loop (%cdr xs) (%add sum (%number "+" (%car xs)))) sum)))

(define (* . xs)
  (let loop ((xs xs) (product 1))
    (if (%pair? xs) (loop (%cdr xs) (%mul product (%number "*" (%car xs)))) product)))

(define (- x . ys)
  (if (%eq? ys '())
      (%negate (%number "-" x))
      (let loop ((ys ys) (difference (%number "-" x)))
        (if (%pair? ys) (loop (%cdr ys) (%sub difference (%number "-" (%car ys)))) difference))))

(define (/ x . ys)
  ;; cog-lisp's message for an exact division by zero names no procedure.
  (if (%eq? ys '())
      (%div 1 (%number "/" x))
      (let loop ((ys ys) (quotient (%number "/" x)))
        (if (%pair? ys) (loop (%cdr ys) (%div quotient (%number "/" (%car ys)))) quotient))))

(define (%chain who holds? x ys)
  ;; Whether each argument stands in the relation to the next; a NaN stands
  ;; in none.
  (let loop ((x (%number who x)) (ys ys))
    (cond ((%eq? ys '()) #t)
          (else (let ((y (%number who (%car ys))))
                  (if (holds? (%num-compare x y)) (loop y (%cdr ys)) (begin (%check-numbers who (%cdr ys)) #f)))))))

(define (%check-numbers who ys)
  (for-each (lambda (y) (%number who y)) ys))

(define (< x . ys) (%chain "<" (lambda (c) (%eq? c -1)) x ys))
(define (> x . ys) (%chain ">" (lambda (c) (%eq? c 1)) x ys))
(define (<= x . ys) (%chain "<=" (lambda (c) (if c (not (%eq? c 1)) #f)) x ys))
(define (>= x . ys) (%chain ">=" (lambda (c) (if c (not (%eq? c -1)) #f)) x ys))
(define (= x . ys) (%chain "=" (lambda (c) (%eq? c 0)) x ys))

(define (zero? x) (%eq? (%sign (%number "zero?" x)) 0))
(define (positive? x) (%eq? (%sign (%real "positive?" x)) 1))
(define (negative? x) (%eq? (%sign (%real "negative?" x)) -1))
(define (abs x) (let ((n (%real "abs" x))) (if (%eq? (%sign n) -1) (%negate n) n)))
(define (magnitude x) (let ((n (%number "magnitude" x))) (if (%eq? (%sign n) -1) (%negate n) n)))
(define (square x) (%mul (%number "square" x) x))

(define (%extreme who wanted x ys)
  ;; A NaN wins; a float among the arguments makes the answer one.
  (let loop ((best (%real who x)) (inexact? (%float? x)) (ys ys))
    (if (%pair? ys)
        (let* ((n (%real who (%car ys))) (c (%num-compare n best)))
          (loop (if (if c (%eq? c wanted) #t) n best) (if inexact? #t (%float? n)) (%cdr ys)))
        (if inexact? (%->fl best) best))))

(define (min x . ys) (%extreme "min" -1 x ys))
(define (max x . ys) (%extreme "max" 1 x ys))

(define (%divide who a b floor?)
  ;; (quotient . remainder) of two integers, exact or not.
  (let ((a (%integer who a)) (b (%integer who b)))
    (if (if (%integer? a) (%integer? b) #f)
        (begin
          (if (%eq? b 0) (%raise-error 'ZeroDivide (string-append who ": division by zero") '()))
          (if floor? (%int-floor-divide a b) (%int-divide a b)))
        (let ((x (%->fl a)) (y (%->fl b)))
          (if (%fl= y %fl-zero) (%raise-error 'ZeroDivide (string-append who ": division by zero") '()))
          (let ((q (if floor? (%fl-floor (%fl/ x y)) (%fl-truncate (%fl/ x y)))))
            (%cons q (%fl- x (%fl* q y))))))))

(define (quotient a b) (%car (%divide "quotient" a b #f)))
(define (remainder a b) (%cdr (%divide "remainder" a b #f)))
(define (modulo a b) (%cdr (%divide "modulo" a b #t)))
(define (truncate-quotient a b) (%car (%divide "truncate-quotient" a b #f)))
(define (truncate-remainder a b) (%cdr (%divide "truncate-remainder" a b #f)))
(define (floor-quotient a b) (%car (%divide "floor-quotient" a b #t)))
(define (floor-remainder a b) (%cdr (%divide "floor-remainder" a b #t)))
(define (truncate/ a b) (let ((qr (%divide "truncate/" a b #f))) (values (%car qr) (%cdr qr))))
(define (floor/ a b) (let ((qr (%divide "floor/" a b #t))) (values (%car qr) (%cdr qr))))

(define (%fl-rem2 n)
  ;; JavaScript's n % 2, for a float that is an integer.
  (%fl- n (%fl* %fl-two (%fl-truncate (%fl/ n %fl-two)))))

(define (even? n)
  (let ((n (%integer "even?" n))) (if (%float? n) (%fl= (%fl-rem2 n) %fl-zero) (%int-even? n))))
(define (odd? n)
  (let ((n (%integer "odd?" n))) (if (%float? n) (%fl= (%fl-abs (%fl-rem2 n)) %fl-one) (not (%int-even? n)))))

(define (%gcd a b)
  (if (%eq? b 0) a (%gcd b (%cdr (%int-divide a b)))))

(define (%gcd-of who ns lcm?)
  ;; gcd or lcm, exactly; an inexact argument makes the answer inexact.
  (let loop ((ns ns) (acc (if lcm? 1 0)) (inexact? #f))
    (if (%pair? ns)
        (let* ((n (%integer who (%car ns))) (b (%int-abs (%to-exact n))))
          (loop (%cdr ns)
                (if lcm?
                    (if (if (%eq? b 0) #t (%eq? acc 0)) 0 (%int-mul (%car (%int-divide acc (%gcd acc b))) b))
                    (%gcd acc b))
                (if inexact? #t (%float? n))))
        (if inexact? (%int->fl acc) acc))))

(define (gcd . ns) (%gcd-of "gcd" ns #f))
(define (lcm . ns) (%gcd-of "lcm" ns #t))

(define (%round-ratio r mode)
  ;; A ratio to an integer: floor, ceiling, truncate, or round (half to even).
  (let* ((n (%ratio-num r)) (d (%ratio-den r)) (qr (%int-divide n d)) (q (%car qr))
         (negative? (%eq? (%int-sign n) -1)))
    (cond ((%eq? mode 'floor) (if negative? (%int-sub q 1) q))
          ((%eq? mode 'ceiling) (if negative? q (%int-add q 1)))
          ((%eq? mode 'round)
           (let ((c (%int-compare (%int-abs (%int-mul 2 (%cdr qr))) d)))
             (if (if (%eq? c 1) #t (if (%eq? c 0) (not (%int-even? q)) #f))
                 (if negative? (%int-sub q 1) (%int-add q 1))
                 q)))
          (else q))))

(define (%exact-floor x) (if (%ratio? x) (%round-ratio x 'floor) x))
(define (%exact-ceiling x) (if (%ratio? x) (%round-ratio x 'ceiling) x))

(define (floor x)
  (let ((n (%real "floor" x))) (cond ((%float? n) (%fl-floor n)) ((%ratio? n) (%round-ratio n 'floor)) (else n))))
(define (ceiling x)
  (let ((n (%real "ceiling" x))) (cond ((%float? n) (%fl-ceiling n)) ((%ratio? n) (%round-ratio n 'ceiling)) (else n))))
(define (truncate x)
  (let ((n (%real "truncate" x))) (cond ((%float? n) (%fl-truncate n)) ((%ratio? n) (%round-ratio n 'truncate)) (else n))))
(define (round x)
  (let ((n (%real "round" x))) (cond ((%float? n) (%fl-round n)) ((%ratio? n) (%round-ratio n 'round)) (else n))))

(define (numerator x)
  (let ((n (%rational "numerator" x)))
    (cond ((%ratio? n) (%ratio-num n)) ((%float? n) (%->fl (%rnum (%fl->exact n #f)))) (else n))))
(define (denominator x)
  (let ((n (%rational "denominator" x)))
    (cond ((%ratio? n) (%ratio-den n)) ((%float? n) (%->fl (%rden (%fl->exact n #f)))) (else 1))))

(define (exact x) (let ((n (%number "exact" x))) (if (%float? n) (%fl->exact n "exact") n)))
(define (inexact->exact x) (%to-exact (%number "inexact->exact" x)))
(define (inexact x) (%->fl (%number "inexact" x)))
(define (exact->inexact x) (%->fl (%number "exact->inexact" x)))

(define (%exact-root n q)
  ;; The exact qth root of a non-negative integer, or #f when it has none.
  (if (%eq? (%int-compare n 2) -1)
      n
      (let grow ((hi 1))
        (if (%eq? (%int-compare (%int-expt hi q) n) 1)
            (let search ((lo 0) (hi hi))
              (if (%eq? (%int-compare lo (%int-sub hi 1)) -1)
                  (let ((mid (%car (%int-divide (%int-add lo hi) 2))))
                    (if (%eq? (%int-compare (%int-expt mid q) n) 1) (search lo mid) (search mid hi)))
                  (if (%eq? (%int-compare (%int-expt lo q) n) 0) lo #f)))
            (grow (%int-mul hi 2))))))

(define (expt b e)
  (let ((base (%number "expt" b)) (power (%number "expt" e)))
    (cond ((if (%integer? power) (not (%float? base)) #f)
           (cond ((not (%eq? (%int-sign power) -1))
                  (if (%integer? base)
                      (%int-expt base power)
                      (%make-ratio (%int-expt (%ratio-num base) power) (%int-expt (%ratio-den base) power))))
                 ((%eq? (%sign base) 0) (%raise-error 'ZeroDivide "expt: division by zero" '()))
                 (else (let ((p (%int-negate power)))
                         (%make-rat (%int-expt (%rden base) p) (%int-expt (%rnum base) p))))))
          ;; An exact base to an exact fractional power stays exact when the root is.
          ((if (%ratio? power)
               (if (%float? base) #f (if (%eq? (%sign base) -1) #f (%eq? (%int-sign (%ratio-num power)) 1)))
               #f)
           (let ((a (%exact-root (%rnum base) (%ratio-den power)))
                 (b (%exact-root (%rden base) (%ratio-den power))))
             (if (if a b #f)
                 (%make-rat (%int-expt a (%ratio-num power)) (%int-expt b (%ratio-num power)))
                 (%float-expt base power))))
          (else (%float-expt base power)))))

(define (%float-expt base power)
  (let* ((x (%->fl base)) (y (%->fl power)) (r (%fl-math 9 x y)))
    (if (if (%fl-nan? r) (not (if (%fl-nan? x) #t (%fl-nan? y))) #f)
        (%fail (string-append "expt: no real value for " (%show base) " to the " (%show power))))
    r))

(define (%bit-length n)
  ;; The bits of a positive integer's magnitude.
  (let* ((mag (%magnitude n)) (k (%vector-length mag)))
    (let loop ((top (%vector-ref mag (%fx- k 1))) (bits (%fx* 15 (%fx- k 1))))
      (if (%eq? top 0) bits (loop (%fx-quotient top 2) (%fx+ bits 1))))))

(define (%isqrt n)
  ;; The largest s with s * s <= n, by Newton's method from a power of two
  ;; above the root.
  (if (%eq? (%int-compare n 2) -1)
      n
      (let loop ((s (%int-expt 2 (%fx-quotient (%fx+ (%bit-length n) 1) 2))))
        (let ((t (%car (%int-divide (%int-add s (%car (%int-divide n s))) 2))))
          (if (%eq? (%int-compare t s) -1) (loop t) s)))))

(define (%exact-sqrt n)
  ;; The exact square root of a non-negative integer, or #f.
  (let ((s (%isqrt n))) (if (%eq? (%int-compare (%int-mul s s) n) 0) s #f)))

(define (sqrt x)
  (let ((n (%number "sqrt" x)))
    (if (%eq? (%sign n) -1)
        (%fail (string-append "sqrt: no real square root of " (%show n) " (complex numbers are not built in)")))
    (cond ((%float? n) (%fl-sqrt n))
          ((%integer? n) (let ((s (%exact-sqrt n))) (if s s (%fl-sqrt (%int->fl n)))))
          (else (let ((a (%exact-sqrt (%ratio-num n))) (b (%exact-sqrt (%ratio-den n))))
                  (if (if a b #f) (%make-rat a b) (%fl-sqrt (%ratio->fl n))))))))

(define (exact-integer-sqrt x)
  (if (if (%integer? x) (not (%eq? (%int-sign x) -1)) #f)
      (let ((s (%isqrt x))) (values s (%int-sub x (%int-mul s s))))
      (%fail (string-append "exact-integer-sqrt: not an exact non-negative integer: " (%show x)))))

;; The float functions WebAssembly has no instruction for: the host's, as
;; the reference evaluator's are JavaScript's Math (math, syscall 23).

(define %math-at 4096)

(define (%fl-math op x y)
  (%store-f64 %math-at x)
  (%store-f64 (%fx+ %math-at 8) y)
  (%syscall 23 op %math-at 0 0)
  (%load-f64 (%fx+ %math-at 16)))

(define (exp x) (%fl-math 0 (%->fl (%real "exp" x)) %fl-zero))
(define (log x . base)
  (%optional "log" base 1 2)
  (let ((v (%fl-math 1 (%->fl (%real "log" x)) %fl-zero)))
    (if (%pair? base) (%fl/ v (%fl-math 1 (%->fl (%real "log" (%car base))) %fl-zero)) v)))
(define (sin x) (%fl-math 2 (%->fl (%real "sin" x)) %fl-zero))
(define (cos x) (%fl-math 3 (%->fl (%real "cos" x)) %fl-zero))
(define (tan x) (%fl-math 4 (%->fl (%real "tan" x)) %fl-zero))
(define (asin x) (%fl-math 5 (%->fl (%real "asin" x)) %fl-zero))
(define (acos x) (%fl-math 6 (%->fl (%real "acos" x)) %fl-zero))
(define (atan y . x)
  (%optional "atan" x 1 2)
  (if (%pair? x)
      (%fl-math 8 (%->fl (%real "atan" y)) (%->fl (%real "atan" (%car x))))
      (%fl-math 7 (%->fl (%real "atan" y)) %fl-zero)))

(define (rationalize x y)
  ;; The simplest rational within y of x (Stern-Brocot).
  (let* ((inexact? (if (%float? x) #t (%float? y)))
         (lo (%to-exact (%sub (%number "rationalize" x) (%number "rationalize" y))))
         (hi (%to-exact (%add x y)))
         (r (if (%eq? (%num-compare lo hi) 1) (%simplest hi lo) (%simplest lo hi))))
    (if inexact? (%->fl r) r)))

(define (%simplest lo hi)
  (cond ((%eq? (%sign lo) 1) (%simplest-positive lo hi))
        ((%eq? (%sign hi) -1) (%negate (%simplest-positive (%negate hi) (%negate lo))))
        (else 0)))

(define (%simplest-positive lo hi)
  (let ((fl (%exact-floor lo)))
    (cond ((%eq? (%num-compare fl lo) 0) fl)
          ((%eq? (%num-compare fl (%exact-floor hi)) -1) (%int-add fl 1))
          (else (%add fl (%div 1 (%simplest-positive (%div 1 (%sub hi fl)) (%div 1 (%sub lo fl)))))))))

;; Numbers as text.

(define (%int->string n r)
  ;; An integer's digits in radix r. A fixnum is worked in the negative, so
  ;; the smallest fixnum, whose negation is not a fixnum, prints too.
  (cond ((%eq? n 0) "0")
        ((%bignum? n)
         (let loop ((m (%bignum-limbs n)) (digits '()))
           (if (%eq? (%vector-length m) 0)
               (list->string (if (%fx< (%bignum-sign n) 0) (%cons #\- digits) digits))
               (let ((qr (%mag-small-divide m r)))
                 (loop (%car qr) (%cons (%digit-char (%cdr qr)) digits))))))
        (else
         (let loop ((m (if (%fx< n 0) n (%fx- 0 n))) (digits '()))
           (if (%eq? m 0)
               (list->string (if (%fx< n 0) (%cons #\- digits) digits))
               (loop (%fx-quotient m r) (%cons (%digit-char (%fx- 0 (%fx-remainder m r))) digits)))))))

(define (%shortest-digits a even-ties?)
  ;; The fewest decimal digits that read back as the positive float a, and
  ;; of those the nearest to it, as JavaScript chooses them: (digits . n),
  ;; the value being 0.digits * 10^n. A tie goes to the even digits, as
  ;; String(x) has it, or to the larger, as toExponential has it.
  (let* ((parts (%fl-parts a)) (m (%car parts)) (e (%cdr parts))
         (v (%mul m (%exact-pow2 e)))
         (half (%exact-pow2 (%fx- e 1)))
         ;; At a power of two, the float below is nearer.
         (below (if (if (%eq? (%int-compare m %two-52) 0) (%fx< -1074 e) #f) (%exact-pow2 (%fx- e 2)) half))
         (lo (%sub v below))
         (hi (%add v half))
         ;; A decimal halfway between two floats reads as the even one.
         (inclusive? (%int-even? m))
         (bits (%fx+ (%bit-length m) (%fx- e 1)))
         (k10 (let fix ((k (%car (%int-floor-divide (%fx* bits 30103) 100000))))
                (cond ((%eq? (%num-compare (%exact-pow10 k) v) 1) (fix (%fx- k 1)))
                      ((not (%eq? (%num-compare (%exact-pow10 (%fx+ k 1)) v) 1)) (fix (%fx+ k 1)))
                      (else k)))))
    (let try ((k 1))
      (let* ((scale (%exact-pow10 (%fx- (%fx+ k10 1) k)))
             (l (%div lo scale)) (h (%div hi scale)) (t (%div v scale))
             (s-lo (let ((c (%exact-ceiling l)))
                     (if (if inclusive? #f (%eq? (%num-compare c l) 0)) (%int-add c 1) c)))
             (s-hi (let ((f (%exact-floor h)))
                     (if (if inclusive? #f (%eq? (%num-compare f h) 0)) (%int-sub f 1) f))))
        (if (%eq? (%int-compare s-hi s-lo) -1)
            (try (%fx+ k 1))
            (let* ((s0 (if (%ratio? t)
                           (let* ((f (%round-ratio t 'floor))
                                  (c (%num-compare (%mul 2 (%sub t f)) 1)))
                             (cond ((%eq? c 1) (%int-add f 1))
                                   ((%eq? c -1) f)
                                   ((if even-ties? (%int-even? f) #f) f)
                                   (else (%int-add f 1))))
                           t))
                   (s (cond ((%eq? (%int-compare s0 s-lo) -1) s-lo)
                            ((%eq? (%int-compare s0 s-hi) 1) s-hi)
                            (else s0)))
                   (text (%int->string s 10))
                   (len (%string-length text))
                   (kept (let strip ((j len))
                           (if (if (%fx< 1 j) (%eq? (%code-at text (%fx- j 1)) 48) #f) (strip (%fx- j 1)) j))))
              (%cons (%substring text 0 kept) (%fx- (%fx+ len (%fx+ k10 1)) k))))))))

(define (%zeros n) (if (%fx< 0 n) (%make-string n #\0) ""))

(define (%fl->string x)
  ;; As cog-lisp (Pharo) prints a float: plain digits from 1.0e-4 up to
  ;; below 1.0e6, an exponent outside that, and always a point.
  (cond ((%fl-nan? x) "+nan.0")
        ((%fl= x %fl-inf) "+inf.0")
        ((%fl= x (%fl-neg %fl-inf)) "-inf.0")
        ((%fl= x %fl-zero) (if (%fl-negative-zero? x) "-0.0" "0.0"))
        (else
         (let* ((a (%fl-abs x))
                (plain? (if (%fl< a %fl-1e6) (not (%fl< a %fl-1e-4)) #f))
                (sd (%shortest-digits a plain?))
                (digits (%car sd)) (n (%cdr sd)) (k (%string-length digits))
                (body (cond ((not plain?)
                             (string-append (%substring digits 0 1) "."
                                            (if (%fx< 1 k) (%substring digits 1 k) "0")
                                            "e" (%int->string (%fx- n 1) 10)))
                            ((%fx<= k n) (string-append digits (%zeros (%fx- n k)) ".0"))
                            ((%fx< 0 n) (string-append (%substring digits 0 n) "." (%substring digits n k)))
                            (else (string-append "0." (%zeros (%fx- 0 n)) digits)))))
           (if (%fl< x %fl-zero) (string-append "-" body) body)))))

(define (number->string n . radix)
  (%optional "number->string" radix 1 2)
  (let ((r (if (%pair? radix) (%car radix) 10)))
    (if (not (memv r '(2 8 10 16))) (%fail "number->string: the radix must be 2, 8, 10 or 16"))
    (let ((n (%number "number->string" n)))
      (cond ((%float? n)
             (if (not (%eq? r 10))
                 (%fail (string-append "number->string: radix " (%int->string r 10) " is for exact numbers")))
             (%fl->string n))
            ((%ratio? n) (string-append (%int->string (%ratio-num n) r) "/" (%int->string (%ratio-den n) r)))
            (else (%int->string n r))))))

(define (%digit-char d) (%integer->char (if (%fx< d 10) (%fx+ 48 d) (%fx+ 87 d))))

;;; ----------------------------------------------------------- characters
;;;
;;; The reference evaluator classifies and maps case by Unicode's tables, and
;;; these are the same tables: every code point, so the two place agree on
;;; every script (docs/runtime.md). A mapping that answers two characters, such
;;; as the one from ß to SS, is left undone, since a character cannot become
;;; two; `string-upcase` makes that one itself. The tables are generated by
;;; `tools/unicode-tables.mjs` and each holds runs, sorted and not touching:
;;; (lo hi delta) maps lo to hi to the code point plus delta, and (lo hi) says
;;; every code point from lo to hi is a letter, a decimal digit or a space.

(define (%char who c) (if (%char? c) c (%type-error who "not a character" c)))

(define (%code-in? c lo hi) (if (%fx<= lo c) (%fx<= c hi) #f))

;; (code-run-ref runs c) -- the run holding c, or #f: a binary search over the
;; runs, which are sorted by their first code point.
(define (%code-run-ref runs c)
  (let loop ((lo 0) (hi (%fx- (%vector-length runs) 1)))
    (if (%fx< hi lo)
        #f
        (let* ((mid (%fx+ lo (%fx-quotient (%fx- hi lo) 2)))
               (run (%vector-ref runs mid))
               (from (%car run))
               (to (car (cdr run))))
          (cond ((%fx< c from) (loop lo (%fx- mid 1)))
                ((%fx< to c) (loop (%fx+ mid 1) hi))
                (else run))))))

;;; BEGIN UNICODE TABLES (node tools/unicode-tables.mjs)
(define %code-up-runs
  '#(
     (97 122 -32)
     (181 181 743)
     (224 246 -32)
     (248 254 -32)
     (255 255 121)
     (257 257 -1)
     (259 259 -1)
     (261 261 -1)
     (263 263 -1)
     (265 265 -1)
     (267 267 -1)
     (269 269 -1)
     (271 271 -1)
     (273 273 -1)
     (275 275 -1)
     (277 277 -1)
     (279 279 -1)
     (281 281 -1)
     (283 283 -1)
     (285 285 -1)
     (287 287 -1)
     (289 289 -1)
     (291 291 -1)
     (293 293 -1)
     (295 295 -1)
     (297 297 -1)
     (299 299 -1)
     (301 301 -1)
     (303 303 -1)
     (305 305 -232)
     (307 307 -1)
     (309 309 -1)
     (311 311 -1)
     (314 314 -1)
     (316 316 -1)
     (318 318 -1)
     (320 320 -1)
     (322 322 -1)
     (324 324 -1)
     (326 326 -1)
     (328 328 -1)
     (331 331 -1)
     (333 333 -1)
     (335 335 -1)
     (337 337 -1)
     (339 339 -1)
     (341 341 -1)
     (343 343 -1)
     (345 345 -1)
     (347 347 -1)
     (349 349 -1)
     (351 351 -1)
     (353 353 -1)
     (355 355 -1)
     (357 357 -1)
     (359 359 -1)
     (361 361 -1)
     (363 363 -1)
     (365 365 -1)
     (367 367 -1)
     (369 369 -1)
     (371 371 -1)
     (373 373 -1)
     (375 375 -1)
     (378 378 -1)
     (380 380 -1)
     (382 382 -1)
     (383 383 -300)
     (384 384 195)
     (387 387 -1)
     (389 389 -1)
     (392 392 -1)
     (396 396 -1)
     (402 402 -1)
     (405 405 97)
     (409 409 -1)
     (410 410 163)
     (411 411 42561)
     (414 414 130)
     (417 417 -1)
     (419 419 -1)
     (421 421 -1)
     (424 424 -1)
     (429 429 -1)
     (432 432 -1)
     (436 436 -1)
     (438 438 -1)
     (441 441 -1)
     (445 445 -1)
     (447 447 56)
     (453 453 -1)
     (454 454 -2)
     (456 456 -1)
     (457 457 -2)
     (459 459 -1)
     (460 460 -2)
     (462 462 -1)
     (464 464 -1)
     (466 466 -1)
     (468 468 -1)
     (470 470 -1)
     (472 472 -1)
     (474 474 -1)
     (476 476 -1)
     (477 477 -79)
     (479 479 -1)
     (481 481 -1)
     (483 483 -1)
     (485 485 -1)
     (487 487 -1)
     (489 489 -1)
     (491 491 -1)
     (493 493 -1)
     (495 495 -1)
     (498 498 -1)
     (499 499 -2)
     (501 501 -1)
     (505 505 -1)
     (507 507 -1)
     (509 509 -1)
     (511 511 -1)
     (513 513 -1)
     (515 515 -1)
     (517 517 -1)
     (519 519 -1)
     (521 521 -1)
     (523 523 -1)
     (525 525 -1)
     (527 527 -1)
     (529 529 -1)
     (531 531 -1)
     (533 533 -1)
     (535 535 -1)
     (537 537 -1)
     (539 539 -1)
     (541 541 -1)
     (543 543 -1)
     (547 547 -1)
     (549 549 -1)
     (551 551 -1)
     (553 553 -1)
     (555 555 -1)
     (557 557 -1)
     (559 559 -1)
     (561 561 -1)
     (563 563 -1)
     (572 572 -1)
     (575 576 10815)
     (578 578 -1)
     (583 583 -1)
     (585 585 -1)
     (587 587 -1)
     (589 589 -1)
     (591 591 -1)
     (592 592 10783)
     (593 593 10780)
     (594 594 10782)
     (595 595 -210)
     (596 596 -206)
     (598 599 -205)
     (601 601 -202)
     (603 603 -203)
     (604 604 42319)
     (608 608 -205)
     (609 609 42315)
     (611 611 -207)
     (612 612 42343)
     (613 613 42280)
     (614 614 42308)
     (616 616 -209)
     (617 617 -211)
     (618 618 42308)
     (619 619 10743)
     (620 620 42305)
     (623 623 -211)
     (625 625 10749)
     (626 626 -213)
     (629 629 -214)
     (637 637 10727)
     (640 640 -218)
     (642 642 42307)
     (643 643 -218)
     (647 647 42282)
     (648 648 -218)
     (649 649 -69)
     (650 651 -217)
     (652 652 -71)
     (658 658 -219)
     (669 669 42261)
     (670 670 42258)
     (837 837 84)
     (881 881 -1)
     (883 883 -1)
     (887 887 -1)
     (891 893 130)
     (940 940 -38)
     (941 943 -37)
     (945 961 -32)
     (962 962 -31)
     (963 971 -32)
     (972 972 -64)
     (973 974 -63)
     (976 976 -62)
     (977 977 -57)
     (981 981 -47)
     (982 982 -54)
     (983 983 -8)
     (985 985 -1)
     (987 987 -1)
     (989 989 -1)
     (991 991 -1)
     (993 993 -1)
     (995 995 -1)
     (997 997 -1)
     (999 999 -1)
     (1001 1001 -1)
     (1003 1003 -1)
     (1005 1005 -1)
     (1007 1007 -1)
     (1008 1008 -86)
     (1009 1009 -80)
     (1010 1010 7)
     (1011 1011 -116)
     (1013 1013 -96)
     (1016 1016 -1)
     (1019 1019 -1)
     (1072 1103 -32)
     (1104 1119 -80)
     (1121 1121 -1)
     (1123 1123 -1)
     (1125 1125 -1)
     (1127 1127 -1)
     (1129 1129 -1)
     (1131 1131 -1)
     (1133 1133 -1)
     (1135 1135 -1)
     (1137 1137 -1)
     (1139 1139 -1)
     (1141 1141 -1)
     (1143 1143 -1)
     (1145 1145 -1)
     (1147 1147 -1)
     (1149 1149 -1)
     (1151 1151 -1)
     (1153 1153 -1)
     (1163 1163 -1)
     (1165 1165 -1)
     (1167 1167 -1)
     (1169 1169 -1)
     (1171 1171 -1)
     (1173 1173 -1)
     (1175 1175 -1)
     (1177 1177 -1)
     (1179 1179 -1)
     (1181 1181 -1)
     (1183 1183 -1)
     (1185 1185 -1)
     (1187 1187 -1)
     (1189 1189 -1)
     (1191 1191 -1)
     (1193 1193 -1)
     (1195 1195 -1)
     (1197 1197 -1)
     (1199 1199 -1)
     (1201 1201 -1)
     (1203 1203 -1)
     (1205 1205 -1)
     (1207 1207 -1)
     (1209 1209 -1)
     (1211 1211 -1)
     (1213 1213 -1)
     (1215 1215 -1)
     (1218 1218 -1)
     (1220 1220 -1)
     (1222 1222 -1)
     (1224 1224 -1)
     (1226 1226 -1)
     (1228 1228 -1)
     (1230 1230 -1)
     (1231 1231 -15)
     (1233 1233 -1)
     (1235 1235 -1)
     (1237 1237 -1)
     (1239 1239 -1)
     (1241 1241 -1)
     (1243 1243 -1)
     (1245 1245 -1)
     (1247 1247 -1)
     (1249 1249 -1)
     (1251 1251 -1)
     (1253 1253 -1)
     (1255 1255 -1)
     (1257 1257 -1)
     (1259 1259 -1)
     (1261 1261 -1)
     (1263 1263 -1)
     (1265 1265 -1)
     (1267 1267 -1)
     (1269 1269 -1)
     (1271 1271 -1)
     (1273 1273 -1)
     (1275 1275 -1)
     (1277 1277 -1)
     (1279 1279 -1)
     (1281 1281 -1)
     (1283 1283 -1)
     (1285 1285 -1)
     (1287 1287 -1)
     (1289 1289 -1)
     (1291 1291 -1)
     (1293 1293 -1)
     (1295 1295 -1)
     (1297 1297 -1)
     (1299 1299 -1)
     (1301 1301 -1)
     (1303 1303 -1)
     (1305 1305 -1)
     (1307 1307 -1)
     (1309 1309 -1)
     (1311 1311 -1)
     (1313 1313 -1)
     (1315 1315 -1)
     (1317 1317 -1)
     (1319 1319 -1)
     (1321 1321 -1)
     (1323 1323 -1)
     (1325 1325 -1)
     (1327 1327 -1)
     (1377 1414 -48)
     (4304 4346 3008)
     (4349 4351 3008)
     (5112 5117 -8)
     (7296 7296 -6254)
     (7297 7297 -6253)
     (7298 7298 -6244)
     (7299 7300 -6242)
     (7301 7301 -6243)
     (7302 7302 -6236)
     (7303 7303 -6181)
     (7304 7304 35266)
     (7306 7306 -1)
     (7545 7545 35332)
     (7549 7549 3814)
     (7566 7566 35384)
     (7681 7681 -1)
     (7683 7683 -1)
     (7685 7685 -1)
     (7687 7687 -1)
     (7689 7689 -1)
     (7691 7691 -1)
     (7693 7693 -1)
     (7695 7695 -1)
     (7697 7697 -1)
     (7699 7699 -1)
     (7701 7701 -1)
     (7703 7703 -1)
     (7705 7705 -1)
     (7707 7707 -1)
     (7709 7709 -1)
     (7711 7711 -1)
     (7713 7713 -1)
     (7715 7715 -1)
     (7717 7717 -1)
     (7719 7719 -1)
     (7721 7721 -1)
     (7723 7723 -1)
     (7725 7725 -1)
     (7727 7727 -1)
     (7729 7729 -1)
     (7731 7731 -1)
     (7733 7733 -1)
     (7735 7735 -1)
     (7737 7737 -1)
     (7739 7739 -1)
     (7741 7741 -1)
     (7743 7743 -1)
     (7745 7745 -1)
     (7747 7747 -1)
     (7749 7749 -1)
     (7751 7751 -1)
     (7753 7753 -1)
     (7755 7755 -1)
     (7757 7757 -1)
     (7759 7759 -1)
     (7761 7761 -1)
     (7763 7763 -1)
     (7765 7765 -1)
     (7767 7767 -1)
     (7769 7769 -1)
     (7771 7771 -1)
     (7773 7773 -1)
     (7775 7775 -1)
     (7777 7777 -1)
     (7779 7779 -1)
     (7781 7781 -1)
     (7783 7783 -1)
     (7785 7785 -1)
     (7787 7787 -1)
     (7789 7789 -1)
     (7791 7791 -1)
     (7793 7793 -1)
     (7795 7795 -1)
     (7797 7797 -1)
     (7799 7799 -1)
     (7801 7801 -1)
     (7803 7803 -1)
     (7805 7805 -1)
     (7807 7807 -1)
     (7809 7809 -1)
     (7811 7811 -1)
     (7813 7813 -1)
     (7815 7815 -1)
     (7817 7817 -1)
     (7819 7819 -1)
     (7821 7821 -1)
     (7823 7823 -1)
     (7825 7825 -1)
     (7827 7827 -1)
     (7829 7829 -1)
     (7835 7835 -59)
     (7841 7841 -1)
     (7843 7843 -1)
     (7845 7845 -1)
     (7847 7847 -1)
     (7849 7849 -1)
     (7851 7851 -1)
     (7853 7853 -1)
     (7855 7855 -1)
     (7857 7857 -1)
     (7859 7859 -1)
     (7861 7861 -1)
     (7863 7863 -1)
     (7865 7865 -1)
     (7867 7867 -1)
     (7869 7869 -1)
     (7871 7871 -1)
     (7873 7873 -1)
     (7875 7875 -1)
     (7877 7877 -1)
     (7879 7879 -1)
     (7881 7881 -1)
     (7883 7883 -1)
     (7885 7885 -1)
     (7887 7887 -1)
     (7889 7889 -1)
     (7891 7891 -1)
     (7893 7893 -1)
     (7895 7895 -1)
     (7897 7897 -1)
     (7899 7899 -1)
     (7901 7901 -1)
     (7903 7903 -1)
     (7905 7905 -1)
     (7907 7907 -1)
     (7909 7909 -1)
     (7911 7911 -1)
     (7913 7913 -1)
     (7915 7915 -1)
     (7917 7917 -1)
     (7919 7919 -1)
     (7921 7921 -1)
     (7923 7923 -1)
     (7925 7925 -1)
     (7927 7927 -1)
     (7929 7929 -1)
     (7931 7931 -1)
     (7933 7933 -1)
     (7935 7935 -1)
     (7936 7943 8)
     (7952 7957 8)
     (7968 7975 8)
     (7984 7991 8)
     (8000 8005 8)
     (8017 8017 8)
     (8019 8019 8)
     (8021 8021 8)
     (8023 8023 8)
     (8032 8039 8)
     (8048 8049 74)
     (8050 8053 86)
     (8054 8055 100)
     (8056 8057 128)
     (8058 8059 112)
     (8060 8061 126)
     (8112 8113 8)
     (8126 8126 -7205)
     (8144 8145 8)
     (8160 8161 8)
     (8165 8165 7)
     (8526 8526 -28)
     (8560 8575 -16)
     (8580 8580 -1)
     (9424 9449 -26)
     (11312 11359 -48)
     (11361 11361 -1)
     (11365 11365 -10795)
     (11366 11366 -10792)
     (11368 11368 -1)
     (11370 11370 -1)
     (11372 11372 -1)
     (11379 11379 -1)
     (11382 11382 -1)
     (11393 11393 -1)
     (11395 11395 -1)
     (11397 11397 -1)
     (11399 11399 -1)
     (11401 11401 -1)
     (11403 11403 -1)
     (11405 11405 -1)
     (11407 11407 -1)
     (11409 11409 -1)
     (11411 11411 -1)
     (11413 11413 -1)
     (11415 11415 -1)
     (11417 11417 -1)
     (11419 11419 -1)
     (11421 11421 -1)
     (11423 11423 -1)
     (11425 11425 -1)
     (11427 11427 -1)
     (11429 11429 -1)
     (11431 11431 -1)
     (11433 11433 -1)
     (11435 11435 -1)
     (11437 11437 -1)
     (11439 11439 -1)
     (11441 11441 -1)
     (11443 11443 -1)
     (11445 11445 -1)
     (11447 11447 -1)
     (11449 11449 -1)
     (11451 11451 -1)
     (11453 11453 -1)
     (11455 11455 -1)
     (11457 11457 -1)
     (11459 11459 -1)
     (11461 11461 -1)
     (11463 11463 -1)
     (11465 11465 -1)
     (11467 11467 -1)
     (11469 11469 -1)
     (11471 11471 -1)
     (11473 11473 -1)
     (11475 11475 -1)
     (11477 11477 -1)
     (11479 11479 -1)
     (11481 11481 -1)
     (11483 11483 -1)
     (11485 11485 -1)
     (11487 11487 -1)
     (11489 11489 -1)
     (11491 11491 -1)
     (11500 11500 -1)
     (11502 11502 -1)
     (11507 11507 -1)
     (11520 11557 -7264)
     (11559 11559 -7264)
     (11565 11565 -7264)
     (42561 42561 -1)
     (42563 42563 -1)
     (42565 42565 -1)
     (42567 42567 -1)
     (42569 42569 -1)
     (42571 42571 -1)
     (42573 42573 -1)
     (42575 42575 -1)
     (42577 42577 -1)
     (42579 42579 -1)
     (42581 42581 -1)
     (42583 42583 -1)
     (42585 42585 -1)
     (42587 42587 -1)
     (42589 42589 -1)
     (42591 42591 -1)
     (42593 42593 -1)
     (42595 42595 -1)
     (42597 42597 -1)
     (42599 42599 -1)
     (42601 42601 -1)
     (42603 42603 -1)
     (42605 42605 -1)
     (42625 42625 -1)
     (42627 42627 -1)
     (42629 42629 -1)
     (42631 42631 -1)
     (42633 42633 -1)
     (42635 42635 -1)
     (42637 42637 -1)
     (42639 42639 -1)
     (42641 42641 -1)
     (42643 42643 -1)
     (42645 42645 -1)
     (42647 42647 -1)
     (42649 42649 -1)
     (42651 42651 -1)
     (42787 42787 -1)
     (42789 42789 -1)
     (42791 42791 -1)
     (42793 42793 -1)
     (42795 42795 -1)
     (42797 42797 -1)
     (42799 42799 -1)
     (42803 42803 -1)
     (42805 42805 -1)
     (42807 42807 -1)
     (42809 42809 -1)
     (42811 42811 -1)
     (42813 42813 -1)
     (42815 42815 -1)
     (42817 42817 -1)
     (42819 42819 -1)
     (42821 42821 -1)
     (42823 42823 -1)
     (42825 42825 -1)
     (42827 42827 -1)
     (42829 42829 -1)
     (42831 42831 -1)
     (42833 42833 -1)
     (42835 42835 -1)
     (42837 42837 -1)
     (42839 42839 -1)
     (42841 42841 -1)
     (42843 42843 -1)
     (42845 42845 -1)
     (42847 42847 -1)
     (42849 42849 -1)
     (42851 42851 -1)
     (42853 42853 -1)
     (42855 42855 -1)
     (42857 42857 -1)
     (42859 42859 -1)
     (42861 42861 -1)
     (42863 42863 -1)
     (42874 42874 -1)
     (42876 42876 -1)
     (42879 42879 -1)
     (42881 42881 -1)
     (42883 42883 -1)
     (42885 42885 -1)
     (42887 42887 -1)
     (42892 42892 -1)
     (42897 42897 -1)
     (42899 42899 -1)
     (42900 42900 48)
     (42903 42903 -1)
     (42905 42905 -1)
     (42907 42907 -1)
     (42909 42909 -1)
     (42911 42911 -1)
     (42913 42913 -1)
     (42915 42915 -1)
     (42917 42917 -1)
     (42919 42919 -1)
     (42921 42921 -1)
     (42933 42933 -1)
     (42935 42935 -1)
     (42937 42937 -1)
     (42939 42939 -1)
     (42941 42941 -1)
     (42943 42943 -1)
     (42945 42945 -1)
     (42947 42947 -1)
     (42952 42952 -1)
     (42954 42954 -1)
     (42957 42957 -1)
     (42959 42959 -1)
     (42961 42961 -1)
     (42963 42963 -1)
     (42965 42965 -1)
     (42967 42967 -1)
     (42969 42969 -1)
     (42971 42971 -1)
     (42998 42998 -1)
     (43859 43859 -928)
     (43888 43967 -38864)
     (65345 65370 -32)
     (66600 66639 -40)
     (66776 66811 -40)
     (66967 66977 -39)
     (66979 66993 -39)
     (66995 67001 -39)
     (67003 67004 -39)
     (68800 68850 -64)
     (68976 68997 -32)
     (71872 71903 -32)
     (93792 93823 -32)
     (93883 93907 -27)
     (125218 125251 -34)
     ))

(define %code-down-runs
  '#(
     (65 90 32)
     (192 214 32)
     (216 222 32)
     (256 256 1)
     (258 258 1)
     (260 260 1)
     (262 262 1)
     (264 264 1)
     (266 266 1)
     (268 268 1)
     (270 270 1)
     (272 272 1)
     (274 274 1)
     (276 276 1)
     (278 278 1)
     (280 280 1)
     (282 282 1)
     (284 284 1)
     (286 286 1)
     (288 288 1)
     (290 290 1)
     (292 292 1)
     (294 294 1)
     (296 296 1)
     (298 298 1)
     (300 300 1)
     (302 302 1)
     (306 306 1)
     (308 308 1)
     (310 310 1)
     (313 313 1)
     (315 315 1)
     (317 317 1)
     (319 319 1)
     (321 321 1)
     (323 323 1)
     (325 325 1)
     (327 327 1)
     (330 330 1)
     (332 332 1)
     (334 334 1)
     (336 336 1)
     (338 338 1)
     (340 340 1)
     (342 342 1)
     (344 344 1)
     (346 346 1)
     (348 348 1)
     (350 350 1)
     (352 352 1)
     (354 354 1)
     (356 356 1)
     (358 358 1)
     (360 360 1)
     (362 362 1)
     (364 364 1)
     (366 366 1)
     (368 368 1)
     (370 370 1)
     (372 372 1)
     (374 374 1)
     (376 376 -121)
     (377 377 1)
     (379 379 1)
     (381 381 1)
     (385 385 210)
     (386 386 1)
     (388 388 1)
     (390 390 206)
     (391 391 1)
     (393 394 205)
     (395 395 1)
     (398 398 79)
     (399 399 202)
     (400 400 203)
     (401 401 1)
     (403 403 205)
     (404 404 207)
     (406 406 211)
     (407 407 209)
     (408 408 1)
     (412 412 211)
     (413 413 213)
     (415 415 214)
     (416 416 1)
     (418 418 1)
     (420 420 1)
     (422 422 218)
     (423 423 1)
     (425 425 218)
     (428 428 1)
     (430 430 218)
     (431 431 1)
     (433 434 217)
     (435 435 1)
     (437 437 1)
     (439 439 219)
     (440 440 1)
     (444 444 1)
     (452 452 2)
     (453 453 1)
     (455 455 2)
     (456 456 1)
     (458 458 2)
     (459 459 1)
     (461 461 1)
     (463 463 1)
     (465 465 1)
     (467 467 1)
     (469 469 1)
     (471 471 1)
     (473 473 1)
     (475 475 1)
     (478 478 1)
     (480 480 1)
     (482 482 1)
     (484 484 1)
     (486 486 1)
     (488 488 1)
     (490 490 1)
     (492 492 1)
     (494 494 1)
     (497 497 2)
     (498 498 1)
     (500 500 1)
     (502 502 -97)
     (503 503 -56)
     (504 504 1)
     (506 506 1)
     (508 508 1)
     (510 510 1)
     (512 512 1)
     (514 514 1)
     (516 516 1)
     (518 518 1)
     (520 520 1)
     (522 522 1)
     (524 524 1)
     (526 526 1)
     (528 528 1)
     (530 530 1)
     (532 532 1)
     (534 534 1)
     (536 536 1)
     (538 538 1)
     (540 540 1)
     (542 542 1)
     (544 544 -130)
     (546 546 1)
     (548 548 1)
     (550 550 1)
     (552 552 1)
     (554 554 1)
     (556 556 1)
     (558 558 1)
     (560 560 1)
     (562 562 1)
     (570 570 10795)
     (571 571 1)
     (573 573 -163)
     (574 574 10792)
     (577 577 1)
     (579 579 -195)
     (580 580 69)
     (581 581 71)
     (582 582 1)
     (584 584 1)
     (586 586 1)
     (588 588 1)
     (590 590 1)
     (880 880 1)
     (882 882 1)
     (886 886 1)
     (895 895 116)
     (902 902 38)
     (904 906 37)
     (908 908 64)
     (910 911 63)
     (913 929 32)
     (931 939 32)
     (975 975 8)
     (984 984 1)
     (986 986 1)
     (988 988 1)
     (990 990 1)
     (992 992 1)
     (994 994 1)
     (996 996 1)
     (998 998 1)
     (1000 1000 1)
     (1002 1002 1)
     (1004 1004 1)
     (1006 1006 1)
     (1012 1012 -60)
     (1015 1015 1)
     (1017 1017 -7)
     (1018 1018 1)
     (1021 1023 -130)
     (1024 1039 80)
     (1040 1071 32)
     (1120 1120 1)
     (1122 1122 1)
     (1124 1124 1)
     (1126 1126 1)
     (1128 1128 1)
     (1130 1130 1)
     (1132 1132 1)
     (1134 1134 1)
     (1136 1136 1)
     (1138 1138 1)
     (1140 1140 1)
     (1142 1142 1)
     (1144 1144 1)
     (1146 1146 1)
     (1148 1148 1)
     (1150 1150 1)
     (1152 1152 1)
     (1162 1162 1)
     (1164 1164 1)
     (1166 1166 1)
     (1168 1168 1)
     (1170 1170 1)
     (1172 1172 1)
     (1174 1174 1)
     (1176 1176 1)
     (1178 1178 1)
     (1180 1180 1)
     (1182 1182 1)
     (1184 1184 1)
     (1186 1186 1)
     (1188 1188 1)
     (1190 1190 1)
     (1192 1192 1)
     (1194 1194 1)
     (1196 1196 1)
     (1198 1198 1)
     (1200 1200 1)
     (1202 1202 1)
     (1204 1204 1)
     (1206 1206 1)
     (1208 1208 1)
     (1210 1210 1)
     (1212 1212 1)
     (1214 1214 1)
     (1216 1216 15)
     (1217 1217 1)
     (1219 1219 1)
     (1221 1221 1)
     (1223 1223 1)
     (1225 1225 1)
     (1227 1227 1)
     (1229 1229 1)
     (1232 1232 1)
     (1234 1234 1)
     (1236 1236 1)
     (1238 1238 1)
     (1240 1240 1)
     (1242 1242 1)
     (1244 1244 1)
     (1246 1246 1)
     (1248 1248 1)
     (1250 1250 1)
     (1252 1252 1)
     (1254 1254 1)
     (1256 1256 1)
     (1258 1258 1)
     (1260 1260 1)
     (1262 1262 1)
     (1264 1264 1)
     (1266 1266 1)
     (1268 1268 1)
     (1270 1270 1)
     (1272 1272 1)
     (1274 1274 1)
     (1276 1276 1)
     (1278 1278 1)
     (1280 1280 1)
     (1282 1282 1)
     (1284 1284 1)
     (1286 1286 1)
     (1288 1288 1)
     (1290 1290 1)
     (1292 1292 1)
     (1294 1294 1)
     (1296 1296 1)
     (1298 1298 1)
     (1300 1300 1)
     (1302 1302 1)
     (1304 1304 1)
     (1306 1306 1)
     (1308 1308 1)
     (1310 1310 1)
     (1312 1312 1)
     (1314 1314 1)
     (1316 1316 1)
     (1318 1318 1)
     (1320 1320 1)
     (1322 1322 1)
     (1324 1324 1)
     (1326 1326 1)
     (1329 1366 48)
     (4256 4293 7264)
     (4295 4295 7264)
     (4301 4301 7264)
     (5024 5103 38864)
     (5104 5109 8)
     (7305 7305 1)
     (7312 7354 -3008)
     (7357 7359 -3008)
     (7680 7680 1)
     (7682 7682 1)
     (7684 7684 1)
     (7686 7686 1)
     (7688 7688 1)
     (7690 7690 1)
     (7692 7692 1)
     (7694 7694 1)
     (7696 7696 1)
     (7698 7698 1)
     (7700 7700 1)
     (7702 7702 1)
     (7704 7704 1)
     (7706 7706 1)
     (7708 7708 1)
     (7710 7710 1)
     (7712 7712 1)
     (7714 7714 1)
     (7716 7716 1)
     (7718 7718 1)
     (7720 7720 1)
     (7722 7722 1)
     (7724 7724 1)
     (7726 7726 1)
     (7728 7728 1)
     (7730 7730 1)
     (7732 7732 1)
     (7734 7734 1)
     (7736 7736 1)
     (7738 7738 1)
     (7740 7740 1)
     (7742 7742 1)
     (7744 7744 1)
     (7746 7746 1)
     (7748 7748 1)
     (7750 7750 1)
     (7752 7752 1)
     (7754 7754 1)
     (7756 7756 1)
     (7758 7758 1)
     (7760 7760 1)
     (7762 7762 1)
     (7764 7764 1)
     (7766 7766 1)
     (7768 7768 1)
     (7770 7770 1)
     (7772 7772 1)
     (7774 7774 1)
     (7776 7776 1)
     (7778 7778 1)
     (7780 7780 1)
     (7782 7782 1)
     (7784 7784 1)
     (7786 7786 1)
     (7788 7788 1)
     (7790 7790 1)
     (7792 7792 1)
     (7794 7794 1)
     (7796 7796 1)
     (7798 7798 1)
     (7800 7800 1)
     (7802 7802 1)
     (7804 7804 1)
     (7806 7806 1)
     (7808 7808 1)
     (7810 7810 1)
     (7812 7812 1)
     (7814 7814 1)
     (7816 7816 1)
     (7818 7818 1)
     (7820 7820 1)
     (7822 7822 1)
     (7824 7824 1)
     (7826 7826 1)
     (7828 7828 1)
     (7838 7838 -7615)
     (7840 7840 1)
     (7842 7842 1)
     (7844 7844 1)
     (7846 7846 1)
     (7848 7848 1)
     (7850 7850 1)
     (7852 7852 1)
     (7854 7854 1)
     (7856 7856 1)
     (7858 7858 1)
     (7860 7860 1)
     (7862 7862 1)
     (7864 7864 1)
     (7866 7866 1)
     (7868 7868 1)
     (7870 7870 1)
     (7872 7872 1)
     (7874 7874 1)
     (7876 7876 1)
     (7878 7878 1)
     (7880 7880 1)
     (7882 7882 1)
     (7884 7884 1)
     (7886 7886 1)
     (7888 7888 1)
     (7890 7890 1)
     (7892 7892 1)
     (7894 7894 1)
     (7896 7896 1)
     (7898 7898 1)
     (7900 7900 1)
     (7902 7902 1)
     (7904 7904 1)
     (7906 7906 1)
     (7908 7908 1)
     (7910 7910 1)
     (7912 7912 1)
     (7914 7914 1)
     (7916 7916 1)
     (7918 7918 1)
     (7920 7920 1)
     (7922 7922 1)
     (7924 7924 1)
     (7926 7926 1)
     (7928 7928 1)
     (7930 7930 1)
     (7932 7932 1)
     (7934 7934 1)
     (7944 7951 -8)
     (7960 7965 -8)
     (7976 7983 -8)
     (7992 7999 -8)
     (8008 8013 -8)
     (8025 8025 -8)
     (8027 8027 -8)
     (8029 8029 -8)
     (8031 8031 -8)
     (8040 8047 -8)
     (8072 8079 -8)
     (8088 8095 -8)
     (8104 8111 -8)
     (8120 8121 -8)
     (8122 8123 -74)
     (8124 8124 -9)
     (8136 8139 -86)
     (8140 8140 -9)
     (8152 8153 -8)
     (8154 8155 -100)
     (8168 8169 -8)
     (8170 8171 -112)
     (8172 8172 -7)
     (8184 8185 -128)
     (8186 8187 -126)
     (8188 8188 -9)
     (8486 8486 -7517)
     (8490 8490 -8383)
     (8491 8491 -8262)
     (8498 8498 28)
     (8544 8559 16)
     (8579 8579 1)
     (9398 9423 26)
     (11264 11311 48)
     (11360 11360 1)
     (11362 11362 -10743)
     (11363 11363 -3814)
     (11364 11364 -10727)
     (11367 11367 1)
     (11369 11369 1)
     (11371 11371 1)
     (11373 11373 -10780)
     (11374 11374 -10749)
     (11375 11375 -10783)
     (11376 11376 -10782)
     (11378 11378 1)
     (11381 11381 1)
     (11390 11391 -10815)
     (11392 11392 1)
     (11394 11394 1)
     (11396 11396 1)
     (11398 11398 1)
     (11400 11400 1)
     (11402 11402 1)
     (11404 11404 1)
     (11406 11406 1)
     (11408 11408 1)
     (11410 11410 1)
     (11412 11412 1)
     (11414 11414 1)
     (11416 11416 1)
     (11418 11418 1)
     (11420 11420 1)
     (11422 11422 1)
     (11424 11424 1)
     (11426 11426 1)
     (11428 11428 1)
     (11430 11430 1)
     (11432 11432 1)
     (11434 11434 1)
     (11436 11436 1)
     (11438 11438 1)
     (11440 11440 1)
     (11442 11442 1)
     (11444 11444 1)
     (11446 11446 1)
     (11448 11448 1)
     (11450 11450 1)
     (11452 11452 1)
     (11454 11454 1)
     (11456 11456 1)
     (11458 11458 1)
     (11460 11460 1)
     (11462 11462 1)
     (11464 11464 1)
     (11466 11466 1)
     (11468 11468 1)
     (11470 11470 1)
     (11472 11472 1)
     (11474 11474 1)
     (11476 11476 1)
     (11478 11478 1)
     (11480 11480 1)
     (11482 11482 1)
     (11484 11484 1)
     (11486 11486 1)
     (11488 11488 1)
     (11490 11490 1)
     (11499 11499 1)
     (11501 11501 1)
     (11506 11506 1)
     (42560 42560 1)
     (42562 42562 1)
     (42564 42564 1)
     (42566 42566 1)
     (42568 42568 1)
     (42570 42570 1)
     (42572 42572 1)
     (42574 42574 1)
     (42576 42576 1)
     (42578 42578 1)
     (42580 42580 1)
     (42582 42582 1)
     (42584 42584 1)
     (42586 42586 1)
     (42588 42588 1)
     (42590 42590 1)
     (42592 42592 1)
     (42594 42594 1)
     (42596 42596 1)
     (42598 42598 1)
     (42600 42600 1)
     (42602 42602 1)
     (42604 42604 1)
     (42624 42624 1)
     (42626 42626 1)
     (42628 42628 1)
     (42630 42630 1)
     (42632 42632 1)
     (42634 42634 1)
     (42636 42636 1)
     (42638 42638 1)
     (42640 42640 1)
     (42642 42642 1)
     (42644 42644 1)
     (42646 42646 1)
     (42648 42648 1)
     (42650 42650 1)
     (42786 42786 1)
     (42788 42788 1)
     (42790 42790 1)
     (42792 42792 1)
     (42794 42794 1)
     (42796 42796 1)
     (42798 42798 1)
     (42802 42802 1)
     (42804 42804 1)
     (42806 42806 1)
     (42808 42808 1)
     (42810 42810 1)
     (42812 42812 1)
     (42814 42814 1)
     (42816 42816 1)
     (42818 42818 1)
     (42820 42820 1)
     (42822 42822 1)
     (42824 42824 1)
     (42826 42826 1)
     (42828 42828 1)
     (42830 42830 1)
     (42832 42832 1)
     (42834 42834 1)
     (42836 42836 1)
     (42838 42838 1)
     (42840 42840 1)
     (42842 42842 1)
     (42844 42844 1)
     (42846 42846 1)
     (42848 42848 1)
     (42850 42850 1)
     (42852 42852 1)
     (42854 42854 1)
     (42856 42856 1)
     (42858 42858 1)
     (42860 42860 1)
     (42862 42862 1)
     (42873 42873 1)
     (42875 42875 1)
     (42877 42877 -35332)
     (42878 42878 1)
     (42880 42880 1)
     (42882 42882 1)
     (42884 42884 1)
     (42886 42886 1)
     (42891 42891 1)
     (42893 42893 -42280)
     (42896 42896 1)
     (42898 42898 1)
     (42902 42902 1)
     (42904 42904 1)
     (42906 42906 1)
     (42908 42908 1)
     (42910 42910 1)
     (42912 42912 1)
     (42914 42914 1)
     (42916 42916 1)
     (42918 42918 1)
     (42920 42920 1)
     (42922 42922 -42308)
     (42923 42923 -42319)
     (42924 42924 -42315)
     (42925 42925 -42305)
     (42926 42926 -42308)
     (42928 42928 -42258)
     (42929 42929 -42282)
     (42930 42930 -42261)
     (42931 42931 928)
     (42932 42932 1)
     (42934 42934 1)
     (42936 42936 1)
     (42938 42938 1)
     (42940 42940 1)
     (42942 42942 1)
     (42944 42944 1)
     (42946 42946 1)
     (42948 42948 -48)
     (42949 42949 -42307)
     (42950 42950 -35384)
     (42951 42951 1)
     (42953 42953 1)
     (42955 42955 -42343)
     (42956 42956 1)
     (42958 42958 1)
     (42960 42960 1)
     (42962 42962 1)
     (42964 42964 1)
     (42966 42966 1)
     (42968 42968 1)
     (42970 42970 1)
     (42972 42972 -42561)
     (42997 42997 1)
     (65313 65338 32)
     (66560 66599 40)
     (66736 66771 40)
     (66928 66938 39)
     (66940 66954 39)
     (66956 66962 39)
     (66964 66965 39)
     (68736 68786 64)
     (68944 68965 32)
     (71840 71871 32)
     (93760 93791 32)
     (93856 93880 27)
     (125184 125217 34)
     ))

(define %code-letter-runs
  '#(
     (65 90)
     (97 122)
     (170 170)
     (181 181)
     (186 186)
     (192 214)
     (216 246)
     (248 705)
     (710 721)
     (736 740)
     (748 748)
     (750 750)
     (880 884)
     (886 887)
     (890 893)
     (895 895)
     (902 902)
     (904 906)
     (908 908)
     (910 929)
     (931 1013)
     (1015 1153)
     (1162 1327)
     (1329 1366)
     (1369 1369)
     (1376 1416)
     (1488 1514)
     (1519 1522)
     (1568 1610)
     (1646 1647)
     (1649 1747)
     (1749 1749)
     (1765 1766)
     (1774 1775)
     (1786 1788)
     (1791 1791)
     (1808 1808)
     (1810 1839)
     (1869 1957)
     (1969 1969)
     (1994 2026)
     (2036 2037)
     (2042 2042)
     (2048 2069)
     (2074 2074)
     (2084 2084)
     (2088 2088)
     (2112 2136)
     (2144 2154)
     (2160 2183)
     (2185 2191)
     (2208 2249)
     (2308 2361)
     (2365 2365)
     (2384 2384)
     (2392 2401)
     (2417 2432)
     (2437 2444)
     (2447 2448)
     (2451 2472)
     (2474 2480)
     (2482 2482)
     (2486 2489)
     (2493 2493)
     (2510 2510)
     (2524 2525)
     (2527 2529)
     (2544 2545)
     (2556 2556)
     (2565 2570)
     (2575 2576)
     (2579 2600)
     (2602 2608)
     (2610 2611)
     (2613 2614)
     (2616 2617)
     (2649 2652)
     (2654 2654)
     (2674 2676)
     (2693 2701)
     (2703 2705)
     (2707 2728)
     (2730 2736)
     (2738 2739)
     (2741 2745)
     (2749 2749)
     (2768 2768)
     (2784 2785)
     (2809 2809)
     (2821 2828)
     (2831 2832)
     (2835 2856)
     (2858 2864)
     (2866 2867)
     (2869 2873)
     (2877 2877)
     (2908 2909)
     (2911 2913)
     (2929 2929)
     (2947 2947)
     (2949 2954)
     (2958 2960)
     (2962 2965)
     (2969 2970)
     (2972 2972)
     (2974 2975)
     (2979 2980)
     (2984 2986)
     (2990 3001)
     (3024 3024)
     (3077 3084)
     (3086 3088)
     (3090 3112)
     (3114 3129)
     (3133 3133)
     (3160 3162)
     (3164 3165)
     (3168 3169)
     (3200 3200)
     (3205 3212)
     (3214 3216)
     (3218 3240)
     (3242 3251)
     (3253 3257)
     (3261 3261)
     (3292 3294)
     (3296 3297)
     (3313 3314)
     (3332 3340)
     (3342 3344)
     (3346 3386)
     (3389 3389)
     (3406 3406)
     (3412 3414)
     (3423 3425)
     (3450 3455)
     (3461 3478)
     (3482 3505)
     (3507 3515)
     (3517 3517)
     (3520 3526)
     (3585 3632)
     (3634 3635)
     (3648 3654)
     (3713 3714)
     (3716 3716)
     (3718 3722)
     (3724 3747)
     (3749 3749)
     (3751 3760)
     (3762 3763)
     (3773 3773)
     (3776 3780)
     (3782 3782)
     (3804 3807)
     (3840 3840)
     (3904 3911)
     (3913 3948)
     (3976 3980)
     (4096 4138)
     (4159 4159)
     (4176 4181)
     (4186 4189)
     (4193 4193)
     (4197 4198)
     (4206 4208)
     (4213 4225)
     (4238 4238)
     (4256 4293)
     (4295 4295)
     (4301 4301)
     (4304 4346)
     (4348 4680)
     (4682 4685)
     (4688 4694)
     (4696 4696)
     (4698 4701)
     (4704 4744)
     (4746 4749)
     (4752 4784)
     (4786 4789)
     (4792 4798)
     (4800 4800)
     (4802 4805)
     (4808 4822)
     (4824 4880)
     (4882 4885)
     (4888 4954)
     (4992 5007)
     (5024 5109)
     (5112 5117)
     (5121 5740)
     (5743 5759)
     (5761 5786)
     (5792 5866)
     (5873 5880)
     (5888 5905)
     (5919 5937)
     (5952 5969)
     (5984 5996)
     (5998 6000)
     (6016 6067)
     (6103 6103)
     (6108 6108)
     (6176 6264)
     (6272 6276)
     (6279 6312)
     (6314 6314)
     (6320 6389)
     (6400 6430)
     (6480 6509)
     (6512 6516)
     (6528 6571)
     (6576 6601)
     (6656 6678)
     (6688 6740)
     (6823 6823)
     (6917 6963)
     (6981 6988)
     (7043 7072)
     (7086 7087)
     (7098 7141)
     (7168 7203)
     (7245 7247)
     (7258 7293)
     (7296 7306)
     (7312 7354)
     (7357 7359)
     (7401 7404)
     (7406 7411)
     (7413 7414)
     (7418 7418)
     (7424 7615)
     (7680 7957)
     (7960 7965)
     (7968 8005)
     (8008 8013)
     (8016 8023)
     (8025 8025)
     (8027 8027)
     (8029 8029)
     (8031 8061)
     (8064 8116)
     (8118 8124)
     (8126 8126)
     (8130 8132)
     (8134 8140)
     (8144 8147)
     (8150 8155)
     (8160 8172)
     (8178 8180)
     (8182 8188)
     (8305 8305)
     (8319 8319)
     (8336 8348)
     (8450 8450)
     (8455 8455)
     (8458 8467)
     (8469 8469)
     (8473 8477)
     (8484 8484)
     (8486 8486)
     (8488 8488)
     (8490 8493)
     (8495 8505)
     (8508 8511)
     (8517 8521)
     (8526 8526)
     (8579 8580)
     (11264 11492)
     (11499 11502)
     (11506 11507)
     (11520 11557)
     (11559 11559)
     (11565 11565)
     (11568 11623)
     (11631 11631)
     (11648 11670)
     (11680 11686)
     (11688 11694)
     (11696 11702)
     (11704 11710)
     (11712 11718)
     (11720 11726)
     (11728 11734)
     (11736 11742)
     (11823 11823)
     (12293 12294)
     (12337 12341)
     (12347 12348)
     (12353 12438)
     (12445 12447)
     (12449 12538)
     (12540 12543)
     (12549 12591)
     (12593 12686)
     (12704 12735)
     (12784 12799)
     (13312 19903)
     (19968 42124)
     (42192 42237)
     (42240 42508)
     (42512 42527)
     (42538 42539)
     (42560 42606)
     (42623 42653)
     (42656 42725)
     (42775 42783)
     (42786 42888)
     (42891 42972)
     (42993 43009)
     (43011 43013)
     (43015 43018)
     (43020 43042)
     (43072 43123)
     (43138 43187)
     (43250 43255)
     (43259 43259)
     (43261 43262)
     (43274 43301)
     (43312 43334)
     (43360 43388)
     (43396 43442)
     (43471 43471)
     (43488 43492)
     (43494 43503)
     (43514 43518)
     (43520 43560)
     (43584 43586)
     (43588 43595)
     (43616 43638)
     (43642 43642)
     (43646 43695)
     (43697 43697)
     (43701 43702)
     (43705 43709)
     (43712 43712)
     (43714 43714)
     (43739 43741)
     (43744 43754)
     (43762 43764)
     (43777 43782)
     (43785 43790)
     (43793 43798)
     (43808 43814)
     (43816 43822)
     (43824 43866)
     (43868 43881)
     (43888 44002)
     (44032 55203)
     (55216 55238)
     (55243 55291)
     (63744 64109)
     (64112 64217)
     (64256 64262)
     (64275 64279)
     (64285 64285)
     (64287 64296)
     (64298 64310)
     (64312 64316)
     (64318 64318)
     (64320 64321)
     (64323 64324)
     (64326 64433)
     (64467 64829)
     (64848 64911)
     (64914 64967)
     (65008 65019)
     (65136 65140)
     (65142 65276)
     (65313 65338)
     (65345 65370)
     (65382 65470)
     (65474 65479)
     (65482 65487)
     (65490 65495)
     (65498 65500)
     (65536 65547)
     (65549 65574)
     (65576 65594)
     (65596 65597)
     (65599 65613)
     (65616 65629)
     (65664 65786)
     (66176 66204)
     (66208 66256)
     (66304 66335)
     (66349 66368)
     (66370 66377)
     (66384 66421)
     (66432 66461)
     (66464 66499)
     (66504 66511)
     (66560 66717)
     (66736 66771)
     (66776 66811)
     (66816 66855)
     (66864 66915)
     (66928 66938)
     (66940 66954)
     (66956 66962)
     (66964 66965)
     (66967 66977)
     (66979 66993)
     (66995 67001)
     (67003 67004)
     (67008 67059)
     (67072 67382)
     (67392 67413)
     (67424 67431)
     (67456 67461)
     (67463 67504)
     (67506 67514)
     (67584 67589)
     (67592 67592)
     (67594 67637)
     (67639 67640)
     (67644 67644)
     (67647 67669)
     (67680 67702)
     (67712 67742)
     (67808 67826)
     (67828 67829)
     (67840 67861)
     (67872 67897)
     (67904 67929)
     (67968 68023)
     (68030 68031)
     (68096 68096)
     (68112 68115)
     (68117 68119)
     (68121 68149)
     (68192 68220)
     (68224 68252)
     (68288 68295)
     (68297 68324)
     (68352 68405)
     (68416 68437)
     (68448 68466)
     (68480 68497)
     (68608 68680)
     (68736 68786)
     (68800 68850)
     (68864 68899)
     (68938 68965)
     (68975 68997)
     (69248 69289)
     (69296 69297)
     (69314 69319)
     (69376 69404)
     (69415 69415)
     (69424 69445)
     (69488 69505)
     (69552 69572)
     (69600 69622)
     (69635 69687)
     (69745 69746)
     (69749 69749)
     (69763 69807)
     (69840 69864)
     (69891 69926)
     (69956 69956)
     (69959 69959)
     (69968 70002)
     (70006 70006)
     (70019 70066)
     (70081 70084)
     (70106 70106)
     (70108 70108)
     (70144 70161)
     (70163 70187)
     (70207 70208)
     (70272 70278)
     (70280 70280)
     (70282 70285)
     (70287 70301)
     (70303 70312)
     (70320 70366)
     (70405 70412)
     (70415 70416)
     (70419 70440)
     (70442 70448)
     (70450 70451)
     (70453 70457)
     (70461 70461)
     (70480 70480)
     (70493 70497)
     (70528 70537)
     (70539 70539)
     (70542 70542)
     (70544 70581)
     (70583 70583)
     (70609 70609)
     (70611 70611)
     (70656 70708)
     (70727 70730)
     (70751 70753)
     (70784 70831)
     (70852 70853)
     (70855 70855)
     (71040 71086)
     (71128 71131)
     (71168 71215)
     (71236 71236)
     (71296 71338)
     (71352 71352)
     (71424 71450)
     (71488 71494)
     (71680 71723)
     (71840 71903)
     (71935 71942)
     (71945 71945)
     (71948 71955)
     (71957 71958)
     (71960 71983)
     (71999 71999)
     (72001 72001)
     (72096 72103)
     (72106 72144)
     (72161 72161)
     (72163 72163)
     (72192 72192)
     (72203 72242)
     (72250 72250)
     (72272 72272)
     (72284 72329)
     (72349 72349)
     (72368 72440)
     (72640 72672)
     (72704 72712)
     (72714 72750)
     (72768 72768)
     (72818 72847)
     (72960 72966)
     (72968 72969)
     (72971 73008)
     (73030 73030)
     (73056 73061)
     (73063 73064)
     (73066 73097)
     (73112 73112)
     (73136 73179)
     (73440 73458)
     (73474 73474)
     (73476 73488)
     (73490 73523)
     (73648 73648)
     (73728 74649)
     (74880 75075)
     (77712 77808)
     (77824 78895)
     (78913 78918)
     (78944 82938)
     (82944 83526)
     (90368 90397)
     (92160 92728)
     (92736 92766)
     (92784 92862)
     (92880 92909)
     (92928 92975)
     (92992 92995)
     (93027 93047)
     (93053 93071)
     (93504 93548)
     (93760 93823)
     (93856 93880)
     (93883 93907)
     (93952 94026)
     (94032 94032)
     (94099 94111)
     (94176 94177)
     (94179 94179)
     (94194 94195)
     (94208 101589)
     (101631 101662)
     (101760 101874)
     (110576 110579)
     (110581 110587)
     (110589 110590)
     (110592 110882)
     (110898 110898)
     (110928 110930)
     (110933 110933)
     (110948 110951)
     (110960 111355)
     (113664 113770)
     (113776 113788)
     (113792 113800)
     (113808 113817)
     (119808 119892)
     (119894 119964)
     (119966 119967)
     (119970 119970)
     (119973 119974)
     (119977 119980)
     (119982 119993)
     (119995 119995)
     (119997 120003)
     (120005 120069)
     (120071 120074)
     (120077 120084)
     (120086 120092)
     (120094 120121)
     (120123 120126)
     (120128 120132)
     (120134 120134)
     (120138 120144)
     (120146 120485)
     (120488 120512)
     (120514 120538)
     (120540 120570)
     (120572 120596)
     (120598 120628)
     (120630 120654)
     (120656 120686)
     (120688 120712)
     (120714 120744)
     (120746 120770)
     (120772 120779)
     (122624 122654)
     (122661 122666)
     (122928 122989)
     (123136 123180)
     (123191 123197)
     (123214 123214)
     (123536 123565)
     (123584 123627)
     (124112 124139)
     (124368 124397)
     (124400 124400)
     (124608 124638)
     (124640 124642)
     (124644 124645)
     (124647 124653)
     (124656 124660)
     (124670 124671)
     (124896 124902)
     (124904 124907)
     (124909 124910)
     (124912 124926)
     (124928 125124)
     (125184 125251)
     (125259 125259)
     (126464 126467)
     (126469 126495)
     (126497 126498)
     (126500 126500)
     (126503 126503)
     (126505 126514)
     (126516 126519)
     (126521 126521)
     (126523 126523)
     (126530 126530)
     (126535 126535)
     (126537 126537)
     (126539 126539)
     (126541 126543)
     (126545 126546)
     (126548 126548)
     (126551 126551)
     (126553 126553)
     (126555 126555)
     (126557 126557)
     (126559 126559)
     (126561 126562)
     (126564 126564)
     (126567 126570)
     (126572 126578)
     (126580 126583)
     (126585 126588)
     (126590 126590)
     (126592 126601)
     (126603 126619)
     (126625 126627)
     (126629 126633)
     (126635 126651)
     (131072 173791)
     (173824 178205)
     (178208 183981)
     (183984 191456)
     (191472 192093)
     (194560 195101)
     (196608 201546)
     (201552 210041)
     ))

(define %code-digit-runs
  '#(
     (48 57)
     (1632 1641)
     (1776 1785)
     (1984 1993)
     (2406 2415)
     (2534 2543)
     (2662 2671)
     (2790 2799)
     (2918 2927)
     (3046 3055)
     (3174 3183)
     (3302 3311)
     (3430 3439)
     (3558 3567)
     (3664 3673)
     (3792 3801)
     (3872 3881)
     (4160 4169)
     (4240 4249)
     (6112 6121)
     (6160 6169)
     (6470 6479)
     (6608 6617)
     (6784 6793)
     (6800 6809)
     (6992 7001)
     (7088 7097)
     (7232 7241)
     (7248 7257)
     (42528 42537)
     (43216 43225)
     (43264 43273)
     (43472 43481)
     (43504 43513)
     (43600 43609)
     (44016 44025)
     (65296 65305)
     (66720 66729)
     (68912 68921)
     (68928 68937)
     (69734 69743)
     (69872 69881)
     (69942 69951)
     (70096 70105)
     (70384 70393)
     (70736 70745)
     (70864 70873)
     (71248 71257)
     (71360 71369)
     (71376 71395)
     (71472 71481)
     (71904 71913)
     (72016 72025)
     (72688 72697)
     (72784 72793)
     (73040 73049)
     (73120 73129)
     (73184 73193)
     (73552 73561)
     (90416 90425)
     (92768 92777)
     (92864 92873)
     (93008 93017)
     (93552 93561)
     (118000 118009)
     (120782 120831)
     (123200 123209)
     (123632 123641)
     (124144 124153)
     (124401 124410)
     (125264 125273)
     (130032 130041)
     ))

(define %code-space-runs
  '#(
     (9 13)
     (32 32)
     (160 160)
     (5760 5760)
     (8192 8202)
     (8232 8233)
     (8239 8239)
     (8287 8287)
     (12288 12288)
     (65279 65279)
     ))
;;; END UNICODE TABLES

(define (%code-upcase c)
  (let ((run (%code-run-ref %code-up-runs c)))
    (if run (%fx+ c (car (cdr (cdr run)))) c)))

(define (%code-downcase c)
  (let ((run (%code-run-ref %code-down-runs c)))
    (if run (%fx+ c (car (cdr (cdr run)))) c)))

(define (%code-alphabetic? c) (if (%code-run-ref %code-letter-runs c) #t #f))

(define (%code-whitespace? c) (if (%code-run-ref %code-space-runs c) #t #f))

(define (%code-digit c)
  ;; The value of a decimal digit in any script, or #f: the digits come in sets
  ;; of ten, so a digit's value is its distance from the start of its run,
  ;; modulo ten.
  (let ((run (%code-run-ref %code-digit-runs c)))
    (if run (%fx-remainder (%fx- c (%car run)) 10) #f)))

(define (%char-chain who holds? key cs)
  ;; Whether each character stands in the relation to the next; every
  ;; argument is checked first.
  (for-each (lambda (c) (%char who c)) cs)
  (let loop ((cs cs))
    (cond ((not (%pair? (%cdr cs))) #t)
          ((holds? (key (%car cs)) (key (%car (%cdr cs)))) (loop (%cdr cs)))
          (else #f))))

(define (%char-code c) (%char->integer c))
(define (%char-fold c) (%code-downcase (%char->integer c)))

(define (char=? c . cs) (%char-chain "char=?" (lambda (a b) (%eq? a b)) %char-code (%cons c cs)))
(define (char<? c . cs) (%char-chain "char<?" (lambda (a b) (%fx< a b)) %char-code (%cons c cs)))
(define (char>? c . cs) (%char-chain "char>?" (lambda (a b) (%fx< b a)) %char-code (%cons c cs)))
(define (char<=? c . cs) (%char-chain "char<=?" (lambda (a b) (%fx<= a b)) %char-code (%cons c cs)))
(define (char>=? c . cs) (%char-chain "char>=?" (lambda (a b) (%fx<= b a)) %char-code (%cons c cs)))
(define (char-ci=? c . cs) (%char-chain "char-ci=?" (lambda (a b) (%eq? a b)) %char-fold (%cons c cs)))

(define (char->integer c) (%char->integer (%char "char->integer" c)))
(define (integer->char n)
  (let ((code (%index-arg "integer->char" n)))
    (if (%fx< 1114111 code)
        (%fail (string-append "integer->char: not a character code: " (%show n)))
        (%integer->char code))))

(define (char-upcase c) (%integer->char (%code-upcase (%char->integer (%char "char-upcase" c)))))
(define (char-downcase c) (%integer->char (%code-downcase (%char->integer (%char "char-downcase" c)))))
(define (char-alphabetic? c) (%code-alphabetic? (%char->integer (%char "char-alphabetic?" c))))
(define (char-numeric? c) (if (%code-digit (%char->integer (%char "char-numeric?" c))) #t #f))
(define (char-whitespace? c) (%code-whitespace? (%char->integer (%char "char-whitespace?" c))))
(define (char-upper-case? c)
  (let ((code (%char->integer (%char "char-upper-case?" c))))
    (not (%eq? (%code-downcase code) code))))
(define (char-lower-case? c)
  (let ((code (%char->integer (%char "char-lower-case?" c))))
    (if (%eq? code 223) #t (not (%eq? (%code-upcase code) code)))))
(define (digit-value c)
  (let ((code (%char->integer (%char "digit-value" c))))
    (if (%code-in? code 48 57) (%fx- code 48) #f)))

;;; -------------------------------------------------------------- strings

(define (%string who s) (if (%string? s) s (%type-error who "not a string" s)))

(define (%bounded who k n what inclusive?)
  ;; An index into a string or vector of length n; with inclusive?, n itself
  ;; is allowed, as an end.
  (if (if (%fixnum? k) (if (%fx<= 0 k) (if inclusive? (%fx<= k n) (%fx< k n)) #f) #f)
      k
      (%fail (string-append who ": index " (%show k) " out of range for a " what
                            " of length " (number->string n)))))

(define (%span who n opt)
  ;; The optional start and end into something of length n, as (start . end).
  (let ((b (%opt opt 0 0)) (e (%opt opt 1 n)))
    (if (if (%fixnum? b) (if (%fixnum? e) (if (%fx<= 0 b) (if (%fx<= b e) (%fx<= e n) #f) #f) #f) #f)
        (%cons b e)
        (%fail (string-append who ": bad range " (%show b) " to " (%show e)
                              " for length " (number->string n))))))

(define (%mutable-string who s)
  ;; s, unless it is a literal, which the reference evaluator will not change.
  (if (%literal-string? s) (%fail (string-append who ": string is immutable (a literal); copy it first")) s))

(define (string-length s) (%string-length (%string "string-length" s)))

(define (string-ref s k)
  (let ((s (%string "string-ref" s)))
    (%string-ref s (%bounded "string-ref" k (%string-length s) "string" #f))))

(define (string-set! s k c)
  (let* ((s (%mutable-string "string-set!" (%string "string-set!" s)))
         (i (%bounded "string-set!" k (%string-length s) "string" #f)))
    (%string-put! s i (%char "string-set!" c))))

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

(define (%string-range who s opt)
  ;; The characters of s between the optional start and end, as a new string.
  (let* ((s (%string who s)) (r (%span who (%string-length s) opt)))
    (%substring s (%car r) (%cdr r))))

(define (substring s b . e)
  (%optional "substring" e 2 3)
  (%string-range "substring" s (%cons b e)))

(define (string-copy s . opt)
  (%optional "string-copy" opt 1 3)
  (%string-range "string-copy" s opt))

(define (string-copy! to at from . opt)
  (%optional "string-copy!" opt 3 5)
  (let* ((target (%mutable-string "string-copy!" (%string "string-copy!" to)))
         (source (%string-range "string-copy!" from opt))
         (i (%bounded "string-copy!" at (%string-length target) "string" #t))
         (n (%string-length source)))
    (if (%fx< (%string-length target) (%fx+ i n))
        (%fail "string-copy!: the copy does not fit")
        (let loop ((j 0))
          (if (%fx< j n) (begin (%string-put! target (%fx+ i j) (%string-ref source j)) (loop (%fx+ j 1))))))))

(define (string-fill! s c . opt)
  (%optional "string-fill!" opt 2 4)
  (let* ((s (%mutable-string "string-fill!" (%string "string-fill!" s))) (r (%span "string-fill!" (%string-length s) opt)))
    (let loop ((i (%car r)))
      (if (%fx< i (%cdr r)) (begin (%string-put! s i (%char "string-fill!" c)) (loop (%fx+ i 1)))))))

(define (string-append . ss)
  (let* ((total (let loop ((ss ss) (n 0))
                  (if (%pair? ss)
                      (loop (%cdr ss) (%fx+ n (%string-length (%string "string-append" (%car ss)))))
                      n)))
         (out (%make-string total #\space)))
    (let loop ((ss ss) (at 0))
      (if (%pair? ss)
          (let ((s (%car ss)) (n (%string-length (%car ss))))
            (let copy ((i 0))
              (if (%fx< i n)
                  (begin (%string-put! out (%fx+ at i) (%string-ref s i)) (copy (%fx+ i 1)))))
            (loop (%cdr ss) (%fx+ at n)))
          out))))

(define (make-string k . fill)
  (%optional "make-string" fill 1 2)
  (let ((c (if (%pair? fill) (%char "make-string" (%car fill)) #\space)))
    (let* ((n (%index-arg "make-string" k)) (s (%make-string n #\space)))
      (if (%fx< 255 (%char->integer c)) (%string-widen! s))
      (let loop ((i 0)) (if (%fx< i n) (begin (%string-set! s i c) (loop (%fx+ i 1))) s)))))

(define (%chars->string who chars)
  (let ((s (%make-string (length chars) #\space)))
    (let loop ((chars chars) (i 0))
      (if (%pair? chars)
          (begin (%string-put! s i (%char who (%car chars))) (loop (%cdr chars) (%fx+ i 1)))
          s))))

(define (string . chars) (%chars->string "string" chars))
(define (list->string chars) (%chars->string "list->string" (%items "list->string" chars)))

(define (string->list s . opt)
  (%optional "string->list" opt 1 3)
  (let* ((s (%string "string->list" s)) (r (%span "string->list" (%string-length s) opt)))
    (let loop ((i (%fx- (%cdr r) 1)) (out '()))
      (if (%fx< i (%car r)) out (loop (%fx- i 1) (%cons (%string-ref s i) out))))))

(define (symbol->string s) (%symbol->string (%symbol "symbol->string" s)))

(define %gensym-count 0)

(define (gensym . prefix)
  ;; A symbol no other is eq? to, as the reference evaluator's: the prefix,
  ;; g unless given, then a count.
  (%optional "gensym" prefix 0 1)
  (set! %gensym-count (%fx+ %gensym-count 1))
  (%make-symbol
   (string-append (cond ((not (%pair? prefix)) "g")
                        ((%string? (%car prefix)) (%car prefix))
                        (else (%display-string (%car prefix))))
                  (number->string %gensym-count))))

;; Symbols are interned: the module's own, in the table the compiler makes
;; (%symbol-table), and then those made since, here.
(define %made-symbols '())

(define (string->symbol s)
  (let ((s (%string "string->symbol" s)))
    (or (%find-symbol s)
        (let ((sym (%make-symbol (%make-literal-string (%substring s 0 (%string-length s))))))
          (set! %made-symbols (%cons sym %made-symbols))
          sym))))

(define (%find-symbol s)
  ;; The symbol interned as s, or #f.
  (let* ((table (%symbol-table)) (n (%vector-length table)))
    (let loop ((i 0))
      (cond ((%fx< i n)
             (if (%string-same? s (%symbol->string (%vector-ref table i))) (%vector-ref table i) (loop (%fx+ i 1))))
            (else
             (let made ((l %made-symbols))
               (cond ((%pair? l) (if (%string-same? s (%symbol->string (%car l))) (%car l) (made (%cdr l))))
                     (else #f))))))))

(define (%string-map who f s)
  (let* ((s (%string who s)) (n (%string-length s)) (out (%make-string n #\space)))
    (let loop ((i 0))
      (if (%fx< i n)
          (begin (%string-put! out i (%integer->char (f (%char->integer (%string-ref s i))))) (loop (%fx+ i 1)))
          out))))

(define (string-upcase s)
  ;; ß is the one character here whose capital is two: SS.
  (let ((up (%string-map "string-upcase" %code-upcase s)))
    (if (string-index up #\ß)
        (list->string (fold (lambda (c acc) (if (%eq? (%char->integer c) 223) (%cons #\S (%cons #\S acc)) (%cons c acc)))
                            '() (reverse (string->list up))))
        up)))
(define (string-downcase s) (%string-map "string-downcase" %code-downcase s))

(define (%string-compare a b key)
  ;; Negative, zero or positive, as a sorts before, with or after b.
  (let ((m (%string-length a)) (n (%string-length b)))
    (let loop ((i 0))
      (cond ((%eq? i m) (if (%eq? i n) 0 -1))
            ((%eq? i n) 1)
            (else (let ((x (key (%char->integer (%string-ref a i))))
                        (y (key (%char->integer (%string-ref b i)))))
                    (cond ((%fx< x y) -1) ((%fx< y x) 1) (else (loop (%fx+ i 1))))))))))

(define (%string-same? a b)
  (if (%eq? (%string-length a) (%string-length b)) (%eq? (%string-compare a b (lambda (c) c)) 0) #f))

(define (%string-chain who holds? key ss)
  (for-each (lambda (s) (%string who s)) ss)
  (let loop ((ss ss))
    (cond ((not (%pair? (%cdr ss))) #t)
          ((holds? (%string-compare (%car ss) (%car (%cdr ss)) key)) (loop (%cdr ss)))
          (else #f))))

(define (%code c) c)
(define (string=? s . ss) (%string-chain "string=?" (lambda (r) (%eq? r 0)) %code (%cons s ss)))
(define (string<? s . ss) (%string-chain "string<?" (lambda (r) (%fx< r 0)) %code (%cons s ss)))
(define (string>? s . ss) (%string-chain "string>?" (lambda (r) (%fx< 0 r)) %code (%cons s ss)))
(define (string<=? s . ss) (%string-chain "string<=?" (lambda (r) (%fx<= r 0)) %code (%cons s ss)))
(define (string>=? s . ss) (%string-chain "string>=?" (lambda (r) (%fx<= 0 r)) %code (%cons s ss)))
(define (string-ci=? s . ss) (%string-chain "string-ci=?" (lambda (r) (%eq? r 0)) %code-downcase (%cons s ss)))

(define (string-index s p)
  (let* ((s (%string "string-index" s)) (n (%string-length s)))
    (let loop ((i 0))
      (cond ((%eq? i n) #f)
            ((if (%char? p)
                 (%eq? (%char->integer p) (%char->integer (%string-ref s i)))
                 (p (%string-ref s i)))
             i)
            (else (loop (%fx+ i 1)))))))

(define (%string-at? hay i needle)
  ;; Whether needle's characters stand in hay from index i.
  (let ((n (%string-length needle)))
    (let loop ((j 0))
      (cond ((%eq? j n) #t)
            ((%eq? (%char->integer (%string-ref hay (%fx+ i j))) (%char->integer (%string-ref needle j)))
             (loop (%fx+ j 1)))
            (else #f)))))

(define (string-search s pattern . start)
  (%optional "string-search" start 2 3)
  (let* ((hay (%string "string-search" s))
         (needle (%string "string-search" pattern))
         (last (%fx- (%string-length hay) (%string-length needle))))
    (let loop ((i (if (%pair? start) (%index-arg "string-search" (%car start)) 0)))
      (cond ((%fx< last i) #f)
            ((%string-at? hay i needle) i)
            (else (loop (%fx+ i 1)))))))

(define (string-prefix? p s)
  (let* ((s (%string "string-prefix?" s)) (p (%string "string-prefix?" p)))
    (if (%fx<= (%string-length p) (%string-length s)) (%string-at? s 0 p) #f)))

(define (string-suffix? p s)
  (let* ((s (%string "string-suffix?" s)) (p (%string "string-suffix?" p))
         (at (%fx- (%string-length s) (%string-length p))))
    (if (%fx<= 0 at) (%string-at? s at p) #f)))

(define (%space-at? s i) (%code-whitespace? (%char->integer (%string-ref s i))))

(define (string-trim s)
  (let* ((s (%string "string-trim" s))
         (n (%string-length s))
         (b (let loop ((i 0)) (if (if (%fx< i n) (%space-at? s i) #f) (loop (%fx+ i 1)) i)))
         (e (let loop ((i n)) (if (if (%fx< b i) (%space-at? s (%fx- i 1)) #f) (loop (%fx- i 1)) i))))
    (%substring s b e)))

(define (string-join l . d)
  (%optional "string-join" d 1 2)
  (%items "string-join" l)
  (for-each (lambda (s) (%string "string-join" s)) l)
  (let ((sep (if (%pair? d) (%string "string-join" (%car d)) " ")))
    (if (%pair? l)
        (apply string-append
               (%cons (%car l) (fold (lambda (s acc) (%cons sep (%cons s acc))) '() (reverse (%cdr l)))))
        "")))

(define (string-split s . d)
  (%optional "string-split" d 1 2)
  (let* ((s (%string "string-split" s)) (n (%string-length s)))
    (if (%pair? d)
        (let* ((sep (if (%char? (%car d)) (string (%car d)) (%string "string-split" (%car d))))
               (k (%string-length sep)))
          (if (%eq? k 0)
              (let loop ((i (%fx- n 1)) (out '()))
                (if (%fx< i 0) out (loop (%fx- i 1) (%cons (%substring s i (%fx+ i 1)) out))))
              (let loop ((i 0) (from 0) (out '()))
                (cond ((%fx< (%fx- n k) i) (%reverse! (%cons (%substring s from n) out)))
                      ((%string-at? s i sep) (loop (%fx+ i k) (%fx+ i k) (%cons (%substring s from i) out)))
                      (else (loop (%fx+ i 1) from out))))))
        (let loop ((i 0) (from #f) (out '()))
          (cond ((%eq? i n) (%reverse! (if from (%cons (%substring s from n) out) out)))
                ((%space-at? s i) (loop (%fx+ i 1) #f (if from (%cons (%substring s from i) out) out)))
                (else (loop (%fx+ i 1) (if from from i) out)))))))

;;; ---------------------------------------------------------------- vectors

(define (%vector who v) (if (%vector? v) v (%type-error who "not a vector" v)))

(define (%mutable-vector who v)
  (if (%literal-vector? v) (%fail (string-append who ": vector is immutable (a literal); copy it first")) v))

(define (vector . xs) (list->vector xs))

(define (make-vector k . fill)
  (%optional "make-vector" fill 1 2)
  (%make-vector (%index-arg "make-vector" k) (if (%pair? fill) (%car fill) #f)))

(define (%list->vector l)
  (let ((v (%make-vector (length l) 0)))
    (let loop ((l l) (i 0))
      (if (%pair? l) (begin (%vector-set! v i (%car l)) (loop (%cdr l) (%fx+ i 1))) v))))

(define (list->vector l) (%list->vector (%items "list->vector" l)))
(define (list->array l) (%list->vector (%items "list->array" l)))

(define (vector-length v) (%vector-length (%vector "vector-length" v)))

(define (vector-ref v k)
  (let ((v (%vector "vector-ref" v)))
    (%vector-ref v (%bounded "vector-ref" k (%vector-length v) "vector" #f))))

(define (vector-set! v k x)
  (let ((v (%mutable-vector "vector-set!" (%vector "vector-set!" v))))
    (%vector-set! v (%bounded "vector-set!" k (%vector-length v) "vector" #f) x)))

(define (%vector-range who v opt)
  ;; The items of v between the optional start and end, as a list.
  (let* ((v (%vector who v)) (r (%span who (%vector-length v) opt)))
    (let loop ((i (%fx- (%cdr r) 1)) (out '()))
      (if (%fx< i (%car r)) out (loop (%fx- i 1) (%cons (%vector-ref v i) out))))))

(define (vector->list v . opt)
  (%optional "vector->list" opt 1 3)
  (%vector-range "vector->list" v opt))

(define (vector-copy v . opt)
  (%optional "vector-copy" opt 1 3)
  (%list->vector (%vector-range "vector-copy" v opt)))

(define (subvector v b e) (%list->vector (%vector-range "subvector" v (list b e))))

(define (vector-append . vs)
  (for-each (lambda (v) (%vector "vector-append" v)) vs)
  (%list->vector (apply append (map (lambda (v) (%vector-range "vector-append" v '())) vs))))

(define (vector-fill! v x . opt)
  (%optional "vector-fill!" opt 2 4)
  (let* ((v (%mutable-vector "vector-fill!" (%vector "vector-fill!" v))) (r (%span "vector-fill!" (%vector-length v) opt)))
    (let loop ((i (%car r)))
      (if (%fx< i (%cdr r)) (begin (%vector-set! v i x) (loop (%fx+ i 1)))))))

(define (vector-map f v)
  (let* ((v (%vector "vector-map" v)) (n (%vector-length v)) (out (%make-vector n 0)))
    (let loop ((i 0))
      (if (%fx< i n) (begin (%vector-set! out i (f (%vector-ref v i))) (loop (%fx+ i 1))) out))))

(define (vector-for-each f v)
  (let* ((v (%vector "vector-for-each" v)) (n (%vector-length v)))
    (let loop ((i 0))
      (if (%fx< i n) (begin (f (%vector-ref v i)) (loop (%fx+ i 1)))))))

;;; ----------------------------------------------------------------- output

;; A port is kind 0, the console, or kind 1, a string port, whose data is
;; (buffer . length): a string that doubles when it fills.
(define %console (%make-port 0 #f))
(define %output %console)
(define %standard-error #f) ; batch-only live port; interactive behavior unchanged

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
  (%check-port-open who p)
  (let ((terminal (%terminal-state p)))
    (if terminal (%check-terminal who terminal 2))
    (if (or terminal (if (%port? p) (%fx< (%port-kind p) 2) #f)) p (%type-error who "not a textual output port" p))))

(define (%with-port who port thunk)
  ;; Output to the optional port argument, or to the current output. To an
  ;; input/output file port, the call's text is one write to its file, sent
  ;; before the call returns.
  (%optional who port (if (%string-same? who "newline") 0 1) (if (%string-same? who "newline") 1 2))
  (let* ((active (if (%pair? port) (%car port) %output))
         (terminal (%terminal-state active)))
    (%check-port-open who active)
    (if terminal
        (begin (%check-terminal who terminal 2)
               (%to-port (%vector-ref terminal 4) thunk)
               (%send-terminal who terminal))
  (if (%pair? port)
      (let ((writer (%writer-of (%car port))))
        (if writer
            (begin (%to-port writer thunk) (%send-written who (%input-of (%car port))))
            (%to-port (%output-port who (%car port)) thunk)))
      (thunk)))))

(define (newline . port) (%with-port "newline" port (lambda () (%put-code 10))))
(define (display x . port) (%with-port "display" port (lambda () (%print-top x #f))))
(define (write x . port) (%with-port "write" port (lambda () (%print-top x #t))))
;; As write: the printer labels what a value reaches again from inside
;; itself, as the reference evaluator's write-shared does.
(define (write-shared x . port) (%with-port "write-shared" port (lambda () (%print-top x #t))))
(define (write-char c . port)
  (if (not (%char? c)) (%type-error "write-char" "not a character" c))
  (%with-port "write-char" port (lambda () (%put-code (%char->integer c)))))
(define (write-string s . port)
  (%string "write-string" s)
  (%with-port "write-string" port (lambda () (%put-string s))))

(define (current-output-port) %output)
(define (current-error-port) (if %standard-error %standard-error %output))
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
                  ((%eq? c 0) (%put-string "\\0"))
                  ((if (%fx< c 32) #t (%eq? c 127))
                   (begin (%put-string "\\x") (%put-hex c) (%put-code 59)))
                  (else (%put-code c)))
            (loop (%fx+ i 1))))))
  (%put-code 34))

;; The names `write` gives characters: cog-lisp's five. Every other control
;; character is written by its code (#\x7), as cog-lisp's printer does, though
;; the reader also takes R7RS's names for them.
(define %char-names
  '((0 . "null") (9 . "tab") (10 . "newline") (13 . "return") (32 . "space")))

(define (%write-char code)
  (%put-string "#\\")
  (let ((name (assv code %char-names)))
    (cond (name (%put-string (%cdr name)))
          ((if (%fx< code 32) #t (%eq? code 127)) (begin (%put-code 120) (%put-hex code)))
          (else (%put-code code)))))

;;; Cycles. As the reference evaluator's printer does, a pair or vector
;;; reached again from inside itself is labeled: #0=(1 2 . #0#). Finding them
;;; takes two steps, so that printing what has no cycle costs nothing more:
;;; %acyclic? proves a value free of cycles in one walk, with Brent's
;;; algorithm along the walk's path, through cars and cdrs alike; only a value
;;; with a cycle is walked again, tracking the path, for the nodes to label.
;;; The path is never kept as a list, so a list nested a million deep is
;;; cleared in one walk, as E11 lets the printer go that deep.

(define %print-labels '())     ; the nodes to label
(define %print-assigned '())   ; (node . number) for the labels printed so far

(define (%print-top x written?)
  (let ((saved-labels %print-labels) (saved-assigned %print-assigned))
    (set! %print-labels (if (%acyclic? x #f 1 0) '() (%cycle-labels x)))
    (set! %print-assigned '())
    (%print x written?)
    (set! %print-labels saved-labels)
    (set! %print-assigned saved-assigned)))

(define (%acyclic? x tortoise power steps)
  ;; #t when no path down from x comes back to a node on it. The path from
  ;; the root to x is summed up as Brent's algorithm keeps it: tortoise, a
  ;; node on it (#f at the root), saved when steps reached power. Each node
  ;; is a step, a car's or a cdr's. A path that cycles meets its tortoise
  ;; within twice the cycle's length once power passes that length, and a
  ;; path that meets its tortoise has come back to a node it holds.
  (cond ((%pair? x)
         (let loop ((hare x) (tortoise tortoise) (power power) (steps steps))
           (cond ((not (%pair? hare)) (%acyclic? hare tortoise power steps))
                 ((%eq? hare tortoise) #f)
                 (else
                  (let* ((reset? (%eq? steps power))
                         (tortoise (if reset? hare tortoise))
                         (power (if reset? (%fx* power 2) power))
                         (steps (if reset? 1 (%fx+ steps 1))))
                    (if (%acyclic? (%car hare) tortoise power steps)
                        (loop (%cdr hare) tortoise power steps)
                        #f))))))
        ((%vector? x)
         (if (%eq? x tortoise)
             #f
             (let* ((reset? (%eq? steps power))
                    (tortoise (if reset? x tortoise))
                    (power (if reset? (%fx* power 2) power))
                    (steps (if reset? 1 (%fx+ steps 1)))
                    (n (%vector-length x)))
               (let loop ((i 0))
                 (cond ((%eq? i n) #t)
                       ((%acyclic? (%vector-ref x i) tortoise power steps) (loop (%fx+ i 1)))
                       (else #f))))))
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
        ((%bignum? x) (%put-string (number->string x)))
        ((%float? x) (%put-string (%fl->string x)))
        ((%ratio? x) (%put-string (number->string x)))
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
        ((%port? x) (%put-string (if (or (%eq? (%port-kind x) 2) (%eq? (%port-kind x) 3)) "#<input-port>" "#<output-port>")))
        ((%eq? x (%eof)) (%put-string "#<eof>"))
        ((%table? x)
         (%put-string "#<hash-table ") (%put-string (number->string (%vector-ref (%table-data x) 0))) (%put-code 62))
        ((%record? x)
         (let ((type (%vector-ref (%record-slots x) 0)))
           (if type
               (begin (%put-string "#<") (%put-string (%record-type-name type)) (%put-code 62))
               (begin (%put-string "#<record-type ") (%put-string (%record-type-name x)) (%put-code 62)))))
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

;;; ------------------------------------------------------------------ input
;;;
;;; An input port is kind 2, and its data is (text . position). The current
;;; input is the console's: when its text is used up it reads one typed line
;;; and adds it, as a file's port reads its next piece, so a program can ask a
;;; person for a line while it runs without knowing the console's calls.
;;;
;;; A file's input port reads its file as the program reads the port, not all
;;; at once when it opens: the text is what has been read and not yet taken,
;;; and %refill adds the next piece when it runs out. So a file that arrives
;;; slowly, such as a /dev/net body a local model is still writing, is read as
;;; it comes (TODO-TAURI.md, section 4). %peek and %peek-at refill when they
;;; reach the end of the text; a refill keeps the one character before the
;;; position, which is all %back ever steps back over.

(define (%input-port text) (%make-port 2 (%cons text 0)))
(define %console-in (%input-port ""))  ; the console's, which reads typed lines
(define %stdin %console-in)             ; the current input, until a file replaces it

(define (%input-port? p) (if (%port? p) (%eq? (%port-kind p) 2) #f))

(define (%in-port who rest)
  ;; The optional port argument, or the current input.
  (let* ((port (if (%pair? rest) (%car rest) %stdin))
         (terminal (%terminal-state port)))
    (%check-port-open who port)
    (if terminal (%check-terminal who terminal 1))
    (if (%input-port? port) port (%type-error who "not an input port" port))))

(define (%peek port)
  ;; The code of the next character, or #f at the end.
  (let ((d (%port-data port)))
    (cond ((%fx< (%cdr d) (%string-length (%car d))) (%char->integer (%string-ref (%car d) (%cdr d))))
          ((%refill port) (%peek port))
          (else #f))))

(define (%peek-at port k)
  (let* ((d (%port-data port)) (i (%fx+ (%cdr d) k)))
    (cond ((%fx< i (%string-length (%car d))) (%char->integer (%string-ref (%car d) i)))
          ((%refill port) (%peek-at port k))
          (else #f))))

(define (%next port)
  (let ((c (%peek port)))
    (if c (let ((d (%port-data port))) (%set-cdr! d (%fx+ (%cdr d) 1))))
    c))

(define (%back port)
  (let ((d (%port-data port))) (%set-cdr! d (%fx- (%cdr d) 1))))

(define (current-input-port) %stdin)
(define (open-input-string s)
  (let ((s (%string "open-input-string" s))) (%input-port (%substring s 0 (%string-length s)))))
(define (eof-object) (%eof))
(define (eof-object? x) (%eq? x (%eof)))
(define (char-ready? . p)
  ;; Whether a read-char would answer without waiting: a character is here,
  ;; or the port is a string's, or its file is over. The console's input is
  ;; not ready until a line has been typed, since a read would open the editor
  ;; and wait.
  (%optional "char-ready?" p 0 1)
  (let* ((port (%in-port "char-ready?" p)) (d (%port-data port)))
    (if (%fx< (%cdr d) (%string-length (%car d)))
        #t
        (if (%eq? port %console-in) #f (not (%input-of port))))))
(define (close-input-port p) (%close-input p))

(define (read-char . p)
  (%optional "read-char" p 0 1)
  (let ((c (%next (%in-port "read-char" p)))) (if c (%integer->char c) (%eof))))

(define (peek-char . p)
  (%optional "peek-char" p 0 1)
  (let ((c (%peek (%in-port "peek-char" p)))) (if c (%integer->char c) (%eof))))

(define (%take-text port end)
  ;; The text from the port's position to end, which becomes its position.
  (let* ((d (%port-data port)) (text (%substring (%car d) (%cdr d) end)))
    (%set-cdr! d end)
    text))

(define (read-line . p)
  ;; A file's line may end in a piece not read yet, so the search reads on
  ;; until a newline or the end of the file.
  (%optional "read-line" p 0 1)
  (let ((port (%in-port "read-line" p)))
    (if (%peek port)
        (let scan ()
          (let* ((d (%port-data port)) (n (%string-length (%car d))))
            (let loop ((i (%cdr d)))
              (cond ((%eq? i n) (if (%refill port) (scan) (%take-text port n)))
                    ((%eq? (%char->integer (%string-ref (%car d) i)) 10)
                     (let ((line (%take-text port i))) (%next port) line))
                    (else (loop (%fx+ i 1)))))))
        (%eof))))

(define (read-string k . p)
  ;; The next k characters, or fewer at the end of the file; and fewer when a
  ;; file that arrives slowly has sent no more yet, which its last read says by
  ;; answering short (%more-ready?). A file on a disk answers each read in
  ;; full until its end, so it reads k as it always did.
  (%optional "read-string" p 1 2)
  (let* ((port (%in-port "read-string" p)) (k (%index-arg "read-string" k)))
    (if (%peek port)
        (let fill ()
          (let* ((d (%port-data port)) (n (%string-length (%car d))) (have (%fx- n (%cdr d))))
            (cond ((not (%fx< have k)) (%take-text port (%fx+ (%cdr d) k)))
                  ((not (%more-ready? port)) (%take-text port n))
                  ((%refill port) (fill))
                  (else (%take-text port n)))))
        (%eof))))

;;; The reader: src/cog/reader.js, as Lisp. It reads what the reference
;;; evaluator reads, with its words for what it cannot; a number the runtime
;;; cannot hold yet (a bignum, a ratio, a float) is an error that says so.

(define %read-close (%cons 'close '()))   ; a ) for the list reading it
(define %read-dot (%cons 'dot '()))       ; a lone . inside a list

;; Optional source provenance. It belongs to one explicit analysis string port,
;; not to ordinary reads, persistent values, terminal input or images.
(define %source-read-port #f)
(define %source-read-capture #f)

(define (%read-source source)
  (let ((port (open-input-string source)) (forms '()) (spans '()) (completed-spans '()) (count 0)
        (saved-port %source-read-port) (saved-capture %source-read-capture))
    (%protect
     (lambda ()
       (set! %source-read-port port)
       (set! %source-read-capture
             (lambda (value start end)
               (set! count (+ count 1))
               (if (> count 131072) (error "source analysis: too many syntax nodes"))
               (set! spans (cons (list value start end) spans))))
       (guard (e (#t (list (reverse forms) (reverse completed-spans)
                           (if (condition? e) (condition-report e) "source read failed")
                           (cdr (%port-data port)))))
         (let loop ()
           (let ((form (read port)))
             (if (eof-object? form)
                 (list (reverse forms) (reverse spans) #f (cdr (%port-data port)))
                 (begin (set! forms (cons form forms)) (set! completed-spans spans) (loop)))))))
     (lambda ()
       (set! %source-read-port saved-port)
       (set! %source-read-capture saved-capture)))))

(define (%read-error message) (%raise-error 'LispReadError message '()))

(define (read . p)
  (%optional "read" p 0 1)
  (let* ((port (%in-port "read" p)) (datum (%read-item port (%cons '() '()))))
    (cond ((%eq? datum %read-close) (%read-error "unexpected )"))
          ((%eq? datum %read-dot) (%read-error "unexpected ."))
          (else datum))))

(define (%delimiter? c)
  (if (memv c '(32 9 10 13 12 40 41 34 59 91 93)) #t #f))

(define (%skip-atmosphere port labels)
  ;; Past whitespace and comments.
  (let ((c (%peek port)))
    (cond ((not c) #f)
          ((memv c '(32 9 10 13 12)) (%next port) (%skip-atmosphere port labels))
          ((%eq? c 59)
           (let loop () (let ((d (%peek port))) (if (if d (not (%eq? d 10)) #f) (begin (%next port) (loop)))))
           (%skip-atmosphere port labels))
          ((if (%eq? c 35) (%eq? (%peek-at port 1) 124) #f)
           (%next port) (%next port)
           (%skip-block-comment port 1)
           (%skip-atmosphere port labels))
          ((if (%eq? c 35) (%eq? (%peek-at port 1) 59) #f)
            (%next port) (%next port)
            (let ((saved %source-read-capture))
              (%protect
               (lambda ()
                 (set! %source-read-capture #f)
                 (if (%eq? (%read-item port labels) (%eof)) (%read-error "unexpected end of input after #;")))
               (lambda () (set! %source-read-capture saved))))
            (%skip-atmosphere port labels))
          (else #f))))

(define (%skip-block-comment port depth)
  (if (%fx< 0 depth)
      (let ((d (%next port)))
        (cond ((not d) (%read-error "unterminated #| comment"))
              ((if (%eq? d 124) (%eq? (%peek port) 35) #f) (%next port) (%skip-block-comment port (%fx- depth 1)))
              ((if (%eq? d 35) (%eq? (%peek port) 124) #f) (%next port) (%skip-block-comment port (%fx+ depth 1)))
              (else (%skip-block-comment port depth))))))

(define (%read-item port labels)
  ;; A datum, or %read-close or %read-dot for the list reading it.
  (%skip-atmosphere port labels)
  (if (and %source-read-capture (eq? port %source-read-port))
      (let* ((start (cdr (%port-data port))) (value (%read-item-body port labels))
             (end (cdr (%port-data port))))
        (if (not (or (eq? value %read-close) (eq? value %read-dot) (eof-object? value)))
            (%source-read-capture value start end))
        value)
      (%read-item-body port labels)))

(define (%read-item-body port labels)
  (let ((c (%next port)))
    (cond ((not c) (%eof))
          ((%eq? c 40) (%read-list port labels))
          ((%eq? c 41) %read-close)
          ((%eq? c 91) (%read-error "[...] is a Smalltalk send, which wdos does not have"))
          ((%eq? c 93) (%read-error "unexpected ]"))
          ((%eq? c 39) (%read-quoted port labels 'quote))
          ((%eq? c 96) (%read-quoted port labels 'quasiquote))
          ((%eq? c 44)
           (if (%eq? (%peek port) 64)
               (begin (%next port) (%read-quoted port labels 'unquote-splicing))
               (%read-quoted port labels 'unquote)))
          ((%eq? c 34) (%make-literal-string (%read-string-literal port)))
          ((%eq? c 124) (string->symbol (%read-bar-symbol port)))
          ((%eq? c 35) (%read-hash port labels))
          (else
           (%back port)
           (let ((token (%read-token port)))
             (if (%string-same? token ".") %read-dot (%atom token)))))))

(define (%read-quoted port labels name)
  (let ((datum (%read-item port labels)))
    (cond ((%eq? datum (%eof))
           (%read-error (string-append "unexpected end of input after " (%symbol->string name))))
          ((if (%eq? datum %read-close) #t (%eq? datum %read-dot))
           (%read-error (string-append "bad syntax after " (%symbol->string name))))
          (else (%cons name (%cons datum '()))))))

(define (%read-list port labels)
  (let loop ((items '()))
    (let ((item (%read-item port labels)))
      (cond ((%eq? item (%eof)) (%read-error "unexpected end of input: a list is missing its )"))
            ((%eq? item %read-close) (%reverse! items))
            ((%eq? item %read-dot)
             (if (%eq? items '()) (%read-error "bad dotted list: nothing before the dot"))
             (let ((tail (%read-item port labels)))
               (if (if (%eq? tail (%eof)) #t (if (%eq? tail %read-close) #t (%eq? tail %read-dot)))
                   (%read-error "bad dotted list"))
               (if (not (%eq? (%read-item port labels) %read-close))
                   (%read-error "bad dotted list: more than one datum after the dot"))
               (let* ((last items) (head (%reverse! items)))
                 (%set-cdr! last tail)
                 head)))
            (else (loop (%cons item items)))))))

(define (%codes->string codes)
  ;; A reversed list of codes as a string.
  (list->string (map (lambda (c) (%integer->char c)) (%reverse! codes))))

(define (%read-string-literal port)
  (let loop ((acc '()))
    (let ((c (%next port)))
      (cond ((not c) (%read-error "unterminated string"))
            ((%eq? c 34) (%codes->string acc))
            ((not (%eq? c 92)) (loop (%cons c acc)))
            (else
             (let ((e (%next port)))
               (cond ((not e) (%read-error "unterminated string"))
                     ((%eq? e 110) (loop (%cons 10 acc)))
                     ((%eq? e 116) (loop (%cons 9 acc)))
                     ((%eq? e 114) (loop (%cons 13 acc)))
                     ((%eq? e 97) (loop (%cons 7 acc)))
                     ((%eq? e 98) (loop (%cons 8 acc)))
                     ((%eq? e 48) (loop (%cons 0 acc)))
                     ((memv e '(92 34 124)) (loop (%cons e acc)))
                     ((memv e '(120 88)) (loop (%cons (%read-hex-escape port "bad \\x escape in a string") acc)))
                     ((memv e '(10 32 9 13))
                      ;; A line continuation: to the end of the line, then past its indent.
                      (%back port)
                      (%skip-blanks port)
                      (if (%eq? (%peek port) 13) (%next port))
                      (if (%eq? (%peek port) 10) (%next port))
                      (%skip-blanks port)
                      (loop acc))
                     (else (%read-error (string-append "unknown escape in a string: \\"
                                                       (string (%integer->char e))))))))))))

(define (%skip-blanks port)
  (if (memv (%peek port) '(32 9)) (begin (%next port) (%skip-blanks port))))

(define (%read-hex-escape port message)
  ;; The code of \x...; once the x is taken.
  (let loop ((acc '()))
    (let ((c (%peek port)))
      (if (if c (not (%eq? c 59)) #f)
          (begin (%next port) (loop (%cons c acc)))
          (let* ((semi (%next port)) (value (%digits-magnitude (%reverse! acc) 16)))
            (if (if (%eq? semi 59) (if value (%fx<= value 1114111) #f) #f) value (%read-error message)))))))

(define (%digit-of c radix)
  ;; The value of a digit's code in a radix, or #f.
  (let ((d (cond ((%code-in? c 48 57) (%fx- c 48))
                 ((%code-in? c 97 102) (%fx- c 87))
                 ((%code-in? c 65 70) (%fx- c 55))
                 (else #f))))
    (if (if d (%fx< d radix) #f) d #f)))

(define (%digits-value codes radix)
  ;; The value of a list of digit codes, an exact integer; #f when the list
  ;; is empty or one is no digit.
  (if (%pair? codes)
      (let loop ((codes codes) (n 0))
        (if (%pair? codes)
            (let ((d (%digit-of (%car codes) radix)))
              (if d (loop (%cdr codes) (%int-add (%int-mul n radix) d)) #f))
            n))
      #f))

(define (%digits-magnitude codes radix)
  ;; The value of digit codes as a non-negative fixnum, or #f.
  (let ((v (%digits-value codes radix)))
    (if (%fixnum? v) v #f)))

(define (%read-bar-symbol port)
  (let loop ((acc '()))
    (let ((c (%next port)))
      (cond ((not c) (%read-error "unterminated |symbol|"))
            ((%eq? c 124) (%codes->string acc))
            ((%eq? c 92)
             (let ((e (%next port)))
               (cond ((%eq? e 120) (loop (%cons (%read-hex-escape port "bad \\x escape in a |symbol|") acc)))
                     (e (loop (%cons e acc)))
                     (else (loop acc)))))
            (else (loop (%cons c acc)))))))

(define (%read-token port)
  (let loop ((acc '()))
    (let ((c (%peek port)))
      (if (if c (not (%delimiter? c)) #f)
          (begin (%next port) (loop (%cons c acc)))
          (%codes->string acc)))))

(define (%atom token)
  ;; A token as a number, or else a symbol.
  (let ((parsed (%parse-number token 10)))
    (cond ((not parsed) (string->symbol token))
          ((%string? parsed) (%read-error parsed))
          (else parsed))))

(define %char-codes
  '(("alarm" . 7) ("backspace" . 8) ("delete" . 127) ("escape" . 27) ("newline" . 10)
    ("null" . 0) ("nul" . 0) ("return" . 13) ("space" . 32) ("tab" . 9) ("linefeed" . 10)))

(define (%read-hash port labels)
  (let ((c (%peek port)))
    (cond ((%eq? c 40)
           (%next port)
           (let loop ((items '()))
             (let ((item (%read-item port labels)))
               (cond ((%eq? item (%eof)) (%read-error "unexpected end of input: a vector is missing its )"))
                     ((%eq? item %read-close)
                      (let* ((n (%list-length items)) (v (%make-literal-vector n 0)))
                        (let fill ((items items) (i (%fx- n 1)))
                          (if (%pair? items) (begin (%vector-set! v i (%car items)) (fill (%cdr items) (%fx- i 1))) v))))
                     ((%eq? item %read-dot) (%read-error "unexpected . in a vector"))
                     (else (loop (%cons item items)))))))
          ((%eq? c 92)
           (%next port)
           (let ((first (%next port)))
             (if (not first) (%read-error "unexpected end of input after #\\"))
             (let loop ((rest '()))
               (let ((d (%peek port)))
                 (if (if d (not (%delimiter? d)) #f)
                     (begin (%next port) (loop (%cons d rest)))
                     (if (%eq? rest '())
                         (%integer->char first)
                         (let* ((ordered (reverse rest))
                                (name (list->string (map (lambda (c) (%integer->char c)) (%cons first ordered))))
                                (named (assoc (string-downcase name) %char-codes))
                                (code (if (memv first '(120 88)) (%digits-magnitude ordered 16) #f)))
                           (cond (named (%integer->char (%cdr named)))
                                 ((if code (%fx<= code 1114111) #f) (%integer->char code))
                                 (else (%read-error (string-append "unknown character name: #\\" name)))))))))))
          ((if c (%code-in? c 48 57) #f)
           (let loop ((n 0))
             (let ((d (%next port)))
               (cond ((if d (%code-in? d 48 57) #f) (loop (%fx+ (%fx* n 10) (%fx- d 48))))
                     ((%eq? d 35)
                      (let ((label (assv n (%car labels))))
                        (if label
                            (%car (%cdr label))
                            (%read-error (string-append "unknown datum label: #" (number->string n) "#")))))
                     ((%eq? d 61) (%read-labelled port labels n))
                     (else (%read-error "unknown # syntax"))))))
          (else
           (let* ((token (string-append "#" (%read-token port))) (lower (string-downcase token)))
             (cond ((if (%string-same? lower "#t") #t (%string-same? lower "#true")) #t)
                   ((if (%string-same? lower "#f") #t (%string-same? lower "#false")) #f)
                   (else
                    (let ((parsed (%parse-number token 10)))
                      (cond ((not parsed) (%read-error "unknown # syntax"))
                            ((%string? parsed) (%read-error parsed))
                            (else parsed))))))))))

(define (%read-labelled port labels n)
  ;; #n=datum: the datum, with every #n# inside it pointing back at it.
  (let* ((placeholder (%cons 'placeholder '())) (entry (%cons placeholder '())))
    (%set-car! labels (%cons (%cons n entry) (%car labels)))
    (let ((datum (%read-item port labels)))
      (if (if (%eq? datum (%eof)) #t (if (%eq? datum %read-close) #t (%eq? datum %read-dot)))
          (%read-error (string-append "nothing after #" (number->string n) "=")))
      (%set-car! entry datum)
      (%patch datum placeholder datum (%cons '() '()))
      datum)))

(define (%patch where placeholder value seen)
  ;; The placeholder replaced by value everywhere inside where; seen holds,
  ;; in its car, what has been walked, so a cycle ends.
  (let loop ((where where))
    (cond ((memq where (%car seen)) #f)
          ((%pair? where)
           (%set-car! seen (%cons where (%car seen)))
           (if (%eq? (%car where) placeholder) (%set-car! where value) (%patch (%car where) placeholder value seen))
           (if (%eq? (%cdr where) placeholder) (%set-cdr! where value) (loop (%cdr where))))
          ((%vector? where)
           (%set-car! seen (%cons where (%car seen)))
           (let walk ((i 0))
             (if (%fx< i (%vector-length where))
                 (begin
                   (if (%eq? (%vector-ref where i) placeholder)
                       (%vector-set! where i value)
                       (%patch (%vector-ref where i) placeholder value seen))
                   (walk (%fx+ i 1))))))
          (else #f))))

;;; Numbers from text, as src/cog/numbers.js's parseNumber reads them. The
;;; answer is a number; #f for text that is no number; or a string, the
;;; error, for a malformed one.

(define (%parse-number text radix)
  (let ((n (%string-length text)))
    (let prefix ((i 0) (r #f) (exactness #f))
      (if (if (%fx< i n) (%eq? (%char->integer (%string-ref text i)) 35) #f)
          (let ((p (if (%fx< (%fx+ i 1) n) (%code-downcase (%char->integer (%string-ref text (%fx+ i 1)))) #f)))
            (cond ((memv p '(120 98 111 100))
                   (if r "unknown # syntax"
                       (prefix (%fx+ i 2) (cdr (assv p '((120 . 16) (98 . 2) (111 . 8) (100 . 10)))) exactness)))
                  ((memv p '(101 105))
                   (if exactness "unknown # syntax" (prefix (%fx+ i 2) r p)))
                  (else (if (%eq? i 0) #f "unknown # syntax"))))
          (let ((parsed (%parse-unprefixed text i (if r r radix) (%eq? exactness 101))))
            (cond ((not parsed) (if (%fx< 0 i) "unknown # syntax" #f))
                  ((%string? parsed) parsed)
                  ((%eq? exactness 101)
                   (if (if (%float? parsed) (not (%fl-finite? parsed)) #f) "unknown # syntax" (%to-exact parsed)))
                  ((%eq? exactness 105) (%->fl parsed))
                  (else parsed)))))))

(define (%parse-unprefixed text start radix exact?)
  (let* ((n (%string-length text))
         (codes (let loop ((i (%fx- n 1)) (out '()))
                  (if (%fx< i start) out (loop (%fx- i 1) (%cons (%code-downcase (%char->integer (%string-ref text i))) out)))))
         (sign (if (%pair? codes) (memv (%car codes) '(43 45)) #f))
         (digits (if sign (%cdr codes) codes))
         (negative? (if sign (%eq? (%car codes) 45) #f)))
    (cond ((if sign (equal? digits '(105 110 102 46 48)) #f) (if negative? (%fl-neg %fl-inf) %fl-inf))
          ((if sign (equal? digits '(110 97 110 46 48)) #f) %fl-nan)
          ((%all-digits? digits radix) (%signed (%digits-value digits radix) negative?))
          ((%ratio-parts digits radix)
           => (lambda (parts)
                (let ((num (%signed (%digits-value (%car parts) radix) negative?))
                      (den (%signed (%digits-value (%cdr parts) radix) #f)))
                  (if (%eq? den 0)
                      (string-append "division by zero: " (%substring text start n))
                      (%make-rat num den)))))
          ((not (%eq? radix 10)) #f)
          ((%decimal? digits) (%decimal-value digits negative? exact?))
          (else #f))))

(define (%decimal-value codes negative? exact?)
  ;; digits[.digits][e[+-]digits], which %decimal? has checked: exactly as
  ;; written for #e, else the float nearest to it, as JavaScript reads it.
  (let loop ((codes codes) (digits '()) (fraction 0) (point? #f))
    (if (if (%pair? codes) (not (%eq? (%car codes) 101)) #f)
        (if (%eq? (%car codes) 46)
            (loop (%cdr codes) digits fraction #t)
            (loop (%cdr codes) (%cons (%car codes) digits) (if point? (%fx+ fraction 1) fraction) point?))
        (let* ((e (if (%pair? codes) (%cdr codes) '()))
               (e-negative? (if (%pair? e) (%eq? (%car e) 45) #f))
               (e-digits (if (if (%pair? e) (memv (%car e) '(43 45)) #f) (%cdr e) e))
               (exponent (if (%pair? e-digits) (%signed (%digits-value e-digits 10) e-negative?) 0))
               (scale (%int-sub exponent fraction))
               (digits (reverse digits))
               (d (%digits-value digits 10)))
          (if exact?
              (let ((v (%mul d (%exact-pow10 scale)))) (if negative? (%negate v) v))
              (let ((v (%decimal-float d (%significant-digits digits) scale)))
                (if negative? (%fl-neg v) v)))))))

(define (%significant-digits codes)
  (let skip ((l codes)) (if (if (%pair? l) (%eq? (%car l) 48) #f) (skip (%cdr l)) (%list-length l))))

(define (%decimal-float d nd scale)
  ;; The float nearest d * 10^scale, d having nd digits: past 10^309 it is
  ;; infinite, and below 10^-324 zero, whatever the exponent's size.
  (cond ((%eq? d 0) %fl-zero)
        ((%eq? (%num-compare (%int-add scale nd) 310) 1) %fl-inf)
        ((%eq? (%num-compare (%int-add scale nd) -324) -1) %fl-zero)
        ((%fx< scale 0) (%rat->fl d (%int-expt 10 (%fx- 0 scale))))
        (else (%rat->fl (%int-mul d (%int-expt 10 scale)) 1))))

(define (%signed v negative?)
  ;; A value %digits-value gave, with its sign.
  (if negative? (%int-negate v) v))

(define (%all-digits? codes radix)
  (if (%pair? codes)
      (let loop ((codes codes))
        (cond ((not (%pair? codes)) #t)
              ((%digit-of (%car codes) radix) (loop (%cdr codes)))
              (else #f)))
      #f))

(define (%ratio-parts codes radix)
  ;; (numerator . denominator) digit codes for digits/digits; else #f.
  (let loop ((codes codes) (before '()))
    (cond ((not (%pair? codes)) #f)
          ((%eq? (%car codes) 47)
           (let ((num (reverse before)) (den (%cdr codes)))
             (if (if (%all-digits? num radix) (%all-digits? den radix) #f) (%cons num den) #f)))
          (else (loop (%cdr codes) (%cons (%car codes) before))))))

(define (%decimal? codes)
  ;; Whether digits[.digits][e[+-]digits], with a digit somewhere before the
  ;; exponent, and a point or an exponent.
  (let* ((whole (%count-digits codes))
         (after-whole (list-tail codes whole))
         (point? (if (%pair? after-whole) (%eq? (%car after-whole) 46) #f))
         (after-point (if point? (%cdr after-whole) after-whole))
         (fraction (%count-digits after-point))
         (rest (list-tail after-point fraction)))
    (cond ((%eq? (%fx+ whole fraction) 0) #f)
          ((%eq? rest '()) point?)
          ((%eq? (%car rest) 101)
           (let* ((e (%cdr rest)) (e (if (if (%pair? e) (memv (%car e) '(43 45)) #f) (%cdr e) e)))
             (if (%pair? e) (%eq? (%count-digits e) (%list-length e)) #f)))
          (else #f))))

(define (%count-digits codes)
  (let loop ((codes codes) (k 0))
    (if (if (%pair? codes) (%code-in? (%car codes) 48 57) #f) (loop (%cdr codes) (%fx+ k 1)) k)))

(define (string->number s . radix)
  (%optional "string->number" radix 1 2)
  (let ((r (if (%pair? radix) (%car radix) 10)))
    (if (not (memv r '(2 8 10 16))) (%fail "string->number: the radix must be 2, 8, 10 or 16"))
    (let* ((s (%string "string->number" s)) (parsed (%parse-number s r)))
      (cond ((if (not parsed) #t (%string? parsed)) #f)
            (else parsed)))))

;;; ----------------------------------------------------------------- records
;;;
;;; define-record-type's records (docs/runtime.md, "Records"): a type of
;;; their own, 39, holding one vector, whose slot 0 is the record's type and
;;; the rest its fields in order. A record type is a record too, with #f in
;;; slot 0, then its name and its fields' names. The compiler works out each
;;; field's place (compile.lisp, %record-definitions); these check that what
;;; they are given is of the type. As the reference evaluator's
;;; (src/cog/builtins.js, installRecords), with its words.

(define (%make-record-type name fields) (%make-record (vector #f name fields)))

(define (%record type . fields) (%make-record (list->vector (%cons type fields))))

(define (%record-is? type x) (if (%record? x) (%eq? (%vector-ref (%record-slots x) 0) type) #f))

;; A snapshot for record-aware library printers; non-records answer #f.
(define (%record-inspect x) (if (%record? x) (vector-copy (%record-slots x)) #f))

(define (%record-ref type r i who)
  (if (%record-is? type r)
      (%vector-ref (%record-slots r) (%fx+ i 1))
      (%record-refused type r who)))

(define (%record-set! type r i v who)
  (if (%record-is? type r)
      (%vector-set! (%record-slots r) (%fx+ i 1) v)
      (%record-refused type r who)))

(define (%record-refused type r who)
  (%type-error (%symbol->string who) (string-append "not a record of type " (%record-type-name type)) r))

(define (%record-type-name type)
  ;; Its name, without the angle brackets R7RS's examples give one: <point>
  ;; is point.
  (let* ((s (%symbol->string (%vector-ref (%record-slots type) 1))) (n (%string-length s)))
    (if (if (%fx< 2 n) (if (char=? (string-ref s 0) #\<) (char=? (string-ref s (%fx- n 1)) #\>) #f) #f)
        (substring s 1 (%fx- n 1))
        s)))

;;; ------------------------------------------------------------- hash tables
;;;
;;; As the reference evaluator's (installTables), whose tables keep their keys
;;; in the order they were first put. A table's data is a vector:
;;;   0 the count of keys
;;;   1 the buckets: a vector of lists of entries
;;;   2 the entries, in order: a vector of #(key value index), #f once deleted
;;;   3 how much of the entries vector is used
;;; The runtime has no identity hash, so keys hash by what they hold: a
;;; number, a character, a symbol's name, and in an equal? table a string's
;;; characters and the first items of a pair or vector. A key of any other
;;; kind shares a bucket with its kind, which is slower but still right.

(define (%table who t) (if (%table? t) t (%type-error who "not a hash table" t)))

(define (%new-table equality)
  (%make-table equality (vector 0 (%make-vector 8 '()) (%make-vector 8 #f) 0)))

(define (make-hash-table . opt)
  (%optional "make-hash-table" opt 0 2)
  (%new-table (%table-equality-of (%opt opt 0 #f))))

(define (%table-equality-of p)
  (cond ((not p) 'equal)
        ((%eq? p eq?) 'eq)
        ((%eq? p eqv?) 'eqv)
        ((%eq? p equal?) 'equal)
        (else (%fail (string-append "make-hash-table: the equality must be eq?, eqv? or equal?: " (%show p))))))

(define (%string-hash s)
  (let ((n (%string-length s)))
    (let loop ((i 0) (h 7))
      (if (%fx< i n)
          (loop (%fx+ i 1) (%fx-remainder (%fx+ (%fx* h 31) (%char->integer (%string-ref s i))) 16777213))
          h))))

(define (%hash x equal? depth)
  ;; A non-negative fixnum, the same for keys the table's equality holds for.
  ;; Every hash is below 16777213, so a pair's or a vector's sum of them,
  ;; scaled, stays a fixnum.
  (cond ((%fixnum? x) (%fx-remainder (if (%fx< x 0) (%fx- 0 (%fx+ x 1)) x) 16777213))
        ((%bignum? x)
         (let ((limbs (%bignum-limbs x)))
           (let loop ((i 0) (h (%fx+ 8 (%bignum-sign x))))
             (if (%fx< i (%vector-length limbs))
                 (loop (%fx+ i 1) (%fx-remainder (%fx+ (%fx* h 31) (%vector-ref limbs i)) 16777213))
                 h))))
        ((%char? x) (%fx+ (%char->integer x) 7))
        ((%symbol? x) (%string-hash (%symbol->string x)))
        ((%float? x)
         (cond ((not (%fl-finite? x)) 9)
               ((%fl= x %fl-zero) 10)
               (else (let ((parts (%fl-parts (%fl-abs x))))
                       (%fx-remainder (%fx+ (%fx* (%hash (%car parts) #f 0) 3) (%fx+ (%cdr parts) 2000)) 16777213)))))
        ((%ratio? x)
         (%fx-remainder (%fx+ (%fx* (%hash (%ratio-num x) #f 0) 7) (%hash (%ratio-den x) #f 0)) 16777213))
        ((not equal?) 3)
        ((%string? x) (%string-hash x))
        ((%fx< 3 depth) 4)
        ((%pair? x)
         (%fx-remainder (%fx+ (%fx* (%hash (%car x) #t (%fx+ depth 1)) 17) (%hash (%cdr x) #t (%fx+ depth 1)))
                        16777213))
        ((%vector? x)
         (let ((n (%vector-length x)))
           (if (%eq? n 0) 5 (%fx-remainder (%fx+ (%fx* n 31) (%hash (%vector-ref x 0) #t (%fx+ depth 1))) 16777213))))
        (else 6)))

(define (%same-key? equality a b)
  (cond ((%eq? equality 'eq) (eq? a b))
        ((%eq? equality 'eqv) (eqv? a b))
        (else (equal? a b))))

(define (%bucket-of t k)
  ;; The index of the bucket k belongs in.
  (let ((buckets (%vector-ref (%table-data t) 1)))
    (%fx-remainder (%hash k (%eq? (%table-equality t) 'equal) 0) (%vector-length buckets))))

(define (%table-entry t k)
  ;; k's entry, or #f.
  (let ((equality (%table-equality t)))
    (let loop ((l (%vector-ref (%vector-ref (%table-data t) 1) (%bucket-of t k))))
      (cond ((not (%pair? l)) #f)
            ((%same-key? equality (%vector-ref (%car l) 0) k) (%car l))
            (else (loop (%cdr l)))))))

(define (%table-put! t k v)
  (let ((entry (%table-entry t k)))
    (if entry
        (%vector-set! entry 1 v)
        (let* ((data (%table-data t)) (entries (%vector-ref data 2)) (used (%vector-ref data 3)))
          (if (%eq? used (%vector-length entries))
              (let ((bigger (%make-vector (%fx* used 2) #f)))
                (let copy ((i 0)) (if (%fx< i used) (begin (%vector-set! bigger i (%vector-ref entries i)) (copy (%fx+ i 1)))))
                (%vector-set! data 2 bigger)
                (set! entries bigger)))
          (let ((entry (vector k v used)) (b (%bucket-of t k)) (buckets (%vector-ref data 1)))
            (%vector-set! entries used entry)
            (%vector-set! data 3 (%fx+ used 1))
            (%vector-set! buckets b (%cons entry (%vector-ref buckets b)))
            (%vector-set! data 0 (%fx+ (%vector-ref data 0) 1))
            (if (%fx< (%fx* 2 (%vector-length buckets)) (%vector-ref data 0)) (%table-rehash! t)))))
    (if (%eq? t %env-table) (%sync-environment))))

(define (%table-rehash! t)
  ;; Twice the buckets, the entries compacted into their order.
  (let* ((data (%table-data t))
         (live (%table-entries t))
         (n (%vector-ref data 0))
         (buckets (%make-vector (%fx* 2 (%vector-length (%vector-ref data 1))) '()))
         (entries (%make-vector (if (%fx< n 4) 8 (%fx* n 2)) #f)))
    (%vector-set! data 1 buckets)
    (%vector-set! data 2 entries)
    (%vector-set! data 3 n)
    (let loop ((l live) (i 0))
      (if (%pair? l)
          (let* ((entry (%car l)) (b (%bucket-of t (%vector-ref entry 0))))
            (%vector-set! entry 2 i)
            (%vector-set! entries i entry)
            (%vector-set! buckets b (%cons entry (%vector-ref buckets b)))
            (loop (%cdr l) (%fx+ i 1)))))))

(define (%table-delete! t k)
  (let ((entry (%table-entry t k)))
    (if entry
        (let* ((data (%table-data t)) (b (%bucket-of t k)) (buckets (%vector-ref data 1)))
          (%vector-set! buckets b (%keep "hash-table-delete!" (lambda (e) (not (%eq? e entry))) (%vector-ref buckets b)))
          (%vector-set! (%vector-ref data 2) (%vector-ref entry 2) #f)
          (%vector-set! data 0 (%fx- (%vector-ref data 0) 1))
          (if (%fx< (%fx+ 8 (%fx* 2 (%vector-ref data 0))) (%vector-ref data 3)) (%table-rehash! t))))
    (if (%eq? t %env-table) (%sync-environment))))

(define (%table-entries t)
  ;; The live entries, in their order.
  (let* ((data (%table-data t)) (entries (%vector-ref data 2)))
    (let loop ((i (%fx- (%vector-ref data 3) 1)) (out '()))
      (if (%fx< i 0)
          out
          (loop (%fx- i 1) (let ((e (%vector-ref entries i))) (if e (%cons e out) out)))))))

(define (hash-table? x) (%table? x))

(define (hash-table-set! t k v) (%table-put! (%table "hash-table-set!" t) k v) (if #f #f))

(define (hash-table-ref t k . opt)
  (%optional "hash-table-ref" opt 2 4)
  (let ((entry (%table-entry (%table "hash-table-ref" t) k)))
    (cond (entry (if (%pair? (%cdr-or-nil opt)) ((%car (%cdr opt)) (%vector-ref entry 1)) (%vector-ref entry 1)))
          ((%pair? opt) ((%car opt)))
          (else (%fail (string-append "hash-table-ref: no key: " (%show k)))))))

(define (%cdr-or-nil l) (if (%pair? l) (%cdr l) '()))

(define (hash-table-ref/default t k d)
  (let ((entry (%table-entry (%table "hash-table-ref/default" t) k))) (if entry (%vector-ref entry 1) d)))

(define (hash-table-delete! t k) (%table-delete! (%table "hash-table-delete!" t) k) (if #f #f))
(define (hash-table-contains? t k) (if (%table-entry (%table "hash-table-contains?" t) k) #t #f))
(define (hash-table-exists? t k) (if (%table-entry (%table "hash-table-exists?" t) k) #t #f))
(define (hash-table-count t) (%vector-ref (%table-data (%table "hash-table-count" t)) 0))
(define (hash-table-size t) (%vector-ref (%table-data (%table "hash-table-size" t)) 0))
(define (hash-table-keys t) (map (lambda (e) (%vector-ref e 0)) (%table-entries (%table "hash-table-keys" t))))
(define (hash-table-values t) (map (lambda (e) (%vector-ref e 1)) (%table-entries (%table "hash-table-values" t))))
(define (hash-table->alist t)
  (map (lambda (e) (%cons (%vector-ref e 0) (%vector-ref e 1))) (%table-entries (%table "hash-table->alist" t))))

(define (alist->hash-table l . opt)
  (%optional "alist->hash-table" opt 1 2)
  (let ((t (%new-table (%table-equality-of (%opt opt 0 #f)))))
    (for-each (lambda (entry)
                (let ((e (%pair "alist->hash-table" entry)))
                  (if (not (%table-entry t (%car e))) (%table-put! t (%car e) (%cdr e)))))
              (%items "alist->hash-table" l))
    t))

(define (hash-table-walk t f)
  (for-each (lambda (e) (f (%vector-ref e 0) (%vector-ref e 1))) (%table-entries (%table "hash-table-walk" t))))

(define (hash-table-update! t k f . failure)
  (%optional "hash-table-update!" failure 3 4)
  (let* ((t (%table "hash-table-update!" t)) (entry (%table-entry t k)))
    (%table-put! t k (f (cond (entry (%vector-ref entry 1))
                              ((%pair? failure) ((%car failure)))
                              (else (%fail (string-append "hash-table-update!: no key: " (%show k)))))))
    (if #f #f)))

(define (hash-table-update!/default t k f d)
  (let* ((t (%table "hash-table-update!/default" t)) (entry (%table-entry t k)))
    (%table-put! t k (f (if entry (%vector-ref entry 1) d)))
    (if #f #f)))

(define (hash-table-copy t . mutable)
  (%optional "hash-table-copy" mutable 1 2)
  (let* ((t (%table "hash-table-copy" t)) (copy (%new-table (%table-equality t))))
    (for-each (lambda (e) (%table-put! copy (%vector-ref e 0) (%vector-ref e 1))) (%table-entries t))
    copy))

(define (hash-table-clear! t)
  (let ((data (%table-data (%table "hash-table-clear!" t))))
    (%vector-set! data 0 0)
    (%vector-set! data 1 (%make-vector 8 '()))
    (%vector-set! data 2 (%make-vector 8 #f))
    (%vector-set! data 3 0)
    (if (%eq? t %env-table) (%sync-environment))
    (if #f #f)))

;;; ------------------------------------------------------------------ files
;;;
;;; Reading files, over the machine's own syscalls with addresses in the
;;; runtime's memory: open (8), read (10) and close (9). A file is read whole
;;; into a string, a character per byte, as the machine's prompt reads one, and
;;; then it is a string input port like any other. A failed call is a
;;; LispFileError in the reference evaluator's words; a pending one (-1) says
;;; it had no answer yet, as nothing can wait for it until the machine is in a
;;; worker.

(define %path-at 12288)       ; a path, NUL-terminated UTF-8
(define %read-at 16384)       ; where read delivers bytes
(define %read-room 16384)
(define %load-dirs '())       ; the folders of the files being loaded, innermost first
(define %load-paths '())      ; and their paths, #f for a whole program's start
(define %load-main '())       ; entry flags for active file frames, never image state

(define %file-reasons
  '((-1 . "no answer yet") (-2 . "file not found") (-3 . "not a directory") (-4 . "is a directory")
    (-5 . "no space left") (-6 . "bad handle") (-7 . "invalid path or name") (-8 . "busy")
    (-9 . "read-only filesystem")))

(define (%file-failed who status name)
  (let ((reason (assv status %file-reasons)))
    (%raise-error 'LispFileError
                  (string-append (if who (string-append who ": ") "")
                                 (if reason (%cdr reason) (string-append "status " (number->string status)))
                                 ": " name)
                  '())))

(define (%code-at s i) (%char->integer (%string-ref s i)))

(define (%expand-home path)
  ;; Only the leading exact ~ component denotes virtual /home. Do this before
  ;; joining a relative path to cwd or the active file, never on ordinary text.
  (let ((n (%string-length path)))
    (if (if (%fx< 0 n)
            (if (%eq? (%code-at path 0) 126)
                (if (%eq? n 1) #t (%eq? (%code-at path 1) 47))
                #f)
            #f)
        (string-append "/home" (%substring path 1 n))
        path)))

(define (%absolute-path? p)
  ;; /..., or a drive letter's C:...
  (let ((n (%string-length p)))
    (cond ((%eq? n 0) #f)
          ((%eq? (%code-at p 0) 47) #t)
          (else (if (%fx< 1 n) (%eq? (%code-at p 1) 58) #f)))))

(define (%path-parts s)
  ;; The segments of a path between its slashes.
  (let ((n (%string-length s)))
    (let loop ((i 0) (start 0) (parts '()))
      (cond ((%eq? i n) (%reverse! (if (%fx< start i) (%cons (%substring s start i) parts) parts)))
            ((%eq? (%code-at s i) 47)
             (loop (%fx+ i 1) (%fx+ i 1) (if (%fx< start i) (%cons (%substring s start i) parts) parts)))
            (else (loop (%fx+ i 1) start parts))))))

(define (%resolve-path name)
  ;; A relative path is relative to the folder of the file being loaded, its
  ;; . and .. segments resolved, as the reference evaluator's resolvePath.
  (let ((path (%expand-home name)))
    (%validate-path path)
    (if (if (%absolute-path? path) #t (%eq? %load-dirs '()))
        path
        (%normal-path (string-append (%car %load-dirs) "/" path)))))

(define (%validate-path path)
  ;; Validate before normalization can discard a component, and before the
  ;; NUL-terminated syscall transport can truncate the supplied pathname.
  (let ((n (%string-length path)))
    (let loop ((i 0) (bytes 0))
      (if (%fx< i n)
          (let ((code (%code-at path i)))
            (if (%eq? code 0) (%file-failed #f -7 path))
            (if (%eq? code 47)
                (loop (%fx+ i 1) 0)
                (let ((next (%fx+ bytes (cond ((%fx< code 128) 1) ((%fx< code 2048) 2)
                                               ((%fx< code 65536) 3) (else 4)))))
                  (if (%fx< 255 next) (%file-failed #f -7 path))
                  (loop (%fx+ i 1) next))))))))

(define (%normal-path path)
  ;; path with its . and .. segments resolved, and no doubled slash; one that
  ;; starts with / keeps it, and .. at the root stays there.
  (let* ((lead (if (if (%fx< 0 (%string-length path)) (%eq? (%code-at path 0) 47) #f) "/" ""))
         (out (let loop ((parts (%path-parts path)) (out '()))
                (cond ((%eq? parts '()) (%reverse! out))
                      ((string=? (%car parts) ".") (loop (%cdr parts) out))
                      ((if (string=? (%car parts) "..") (if (%pair? out) (not (string=? (%car out) "..")) #f) #f)
                       (loop (%cdr parts) (%cdr out)))
                      ((if (string=? (%car parts) "..") (string=? lead "/") #f) (loop (%cdr parts) out))
                      (else (loop (%cdr parts) (%cons (%car parts) out)))))))
    (let join ((out out) (text lead))
      (cond ((%eq? out '()) (if (string=? text "") "." text))
            ((if (string=? text "") #t (string=? text "/")) (join (%cdr out) (string-append text (%car out))))
            (else (join (%cdr out) (string-append text "/" (%car out))))))))

;; The directory a relative path starts from, as E3's prompt keeps it
;; (src/cog/system.js): the machine's calls take whole paths.
(define %cwd "/")

(define (%machine-path name)
  ;; name as the machine is asked for it: relative to the file being loaded,
  ;; then to the current directory, and resolved.
  (let ((path (%resolve-path name)))
    (%normal-path (if (%absolute-path? path) path (string-append %cwd "/" path)))))

(define (%enter-load dir . path)
  ;; A file's forms start running: its relative paths are relative to dir.
  ;; The compiler calls this around a load it put in place, with the file's
  ;; path, and at the start of a whole program, with the program's folder.
  (set! %load-dirs (%cons dir %load-dirs))
  (set! %load-paths (%cons (if (%pair? path) (%car path) #f) %load-paths))
  (set! %load-main (%cons #f %load-main)))

(define (%leave-load)
  (set! %load-dirs (%cdr %load-dirs))
  (set! %load-paths (%cdr %load-paths))
  (set! %load-main (%cdr %load-main)))

(define (main-module?)
  (if (%pair? %load-main) (%car %load-main) #f))

(define (current-load-path)
  ;; The path of the file being loaded, as the reference evaluator answers
  ;; it, or #f when none is.
  (if (%pair? %load-paths) (%car %load-paths) #f))

(define %script-arguments #f)
(define (command-line)
  ;; R7RS's: the program, then its arguments. The compiled REPL is the
  ;; machine's cog-lisp, as the reference prompt names itself
  ;; (src/cog/kernel.js), and is given none.
  (if %script-arguments (append %script-arguments '()) (list "cog-lisp")))

(define (documentation-categories)
  ;; The sections of lib/documentation.lisp, in its order, as lib/core.lisp's
  ;; answers them in the reference evaluator (TODO.md, E10).
  (list "Special forms" "Derived forms" "Equality and types" "Numbers" "Colors" "Audio" "Clipboard" "Lists"
        "Characters" "Strings" "Vectors" "Hash tables" "Control"
        "Conditions and restarts" "Evaluation and macros" "Output" "Ports" "Files"
        "The system" "The compiler and reader" "Directories" "Compiled code" "Images" "XML" "Raster drawing" "SVG graphics" "Tiled maps"))

(define (%path-folder path)
  (let loop ((i (%fx- (%string-length path) 1)))
    (cond ((%fx< i 0) ".")
          ((%eq? (%code-at path i) 47) (if (%eq? i 0) "/" (%substring path 0 i)))
          (else (loop (%fx- i 1))))))

(define (%stage-path path)
  (%store-byte (%fx+ %path-at (%stage-utf8 path %path-at)) 0)
  %path-at)

(define (%open-file path) (%syscall 8 (%stage-path path) 1 0 0))

(define (%file-call number path)
  ;; unlink (14) or mkdir (15) on path: answers its status.
  (%syscall number (%stage-path path) 0 0 0))

(define (%read-file who name)
  ;; The text of the file name names; who is the procedure, or #f for load,
  ;; whose message names none.
  (%memory-utf8 %read-at (%read-raw who name)))

(define (%read-raw who name . at)
  ;; The bytes of the file name names, at %read-at unless at says; answers
  ;; their count.
  (let* ((path (%machine-path name)) (fd (%open-file path)) (base (if (%pair? at) (%car at) %read-at)))
    (%read-raw-fd who name fd base)))

(define (%ls-text path)
  (let* ((name (%machine-path (%string "directory-list" path)))
         (fd (%syscall 8 (%stage-path name) 65537 0 0)))
    (%memory-utf8 %read-at (%read-raw-fd "directory-list" name fd %read-at))))

(define (%picker-data path listing)
  (let* ((name (%machine-path (%string "picker" path)))
         (fd (%syscall 8 (%stage-path name) (if listing 32769 16385) 0 0)))
    (%memory-utf8 %read-at (%read-raw-fd "picker" name fd %read-at))))

(define (%read-raw-fd who name fd base)
    (if (%fx< fd 0) (%file-failed who (if who fd -2) name))
    ;; The bytes go one after another from %read-at, the memory grown for
    ;; them, and are decoded once they are all there, so no character is cut
    ;; between two reads.
    (let loop ((total 0))
      (let ((at (%fx+ base total)))
        (%memory-room (%fx+ at %read-room))
        (let ((count (%syscall 10 fd at %read-room 0)))
          (cond ((if (%fx< count 0) (%eq? (%syscall 24 0 0 0 0) 1) #f)
                 ;; Ctrl+C cut a waiting read short: the break loop, and on.
                 (%interrupt)
                 (loop total))
                ((%fx< count 0)
                 (%syscall 9 fd 0 0 0)
                 (%file-failed who (if who count -2) name))
                ((%eq? count 0)
                 (%syscall 9 fd 0 0 0)
                 total)
                (else (loop (%fx+ total count))))))))

(define (%memory-room end)
  ;; Grow the memory to hold at least end bytes.
  (let ((have (%fx* (%memory-pages) 65536)))
    (if (%fx< have end) (%memory-grow (%fx+ 1 (%fx-quotient (%fx- end have) 65536))))))

(define (%memory-utf8 address length)
  ;; The bytes at address as UTF-8 text, as files are, Common Lisp's usual
  ;; external format. A byte that starts no well-formed character is a
  ;; character of its own, so a Latin-1 file the machine wrote reads back.
  (let ((end (%fx+ address length)))
    (let loop ((at address) (codes '()))
      (if (%fx< at end)
          (let* ((b (%load-byte at))
                 (n (cond ((%fx< b 128) 0) ((%fx< b 192) -1) ((%fx< b 224) 1) ((%fx< b 240) 2) ((%fx< b 248) 3) (else -1))))
            (if (if (%fx< 0 n) (%fx< (%fx+ at n) end) #f)
                (let tail ((i 1) (code (%fx- b (cond ((%eq? n 1) 192) ((%eq? n 2) 224) (else 240)))))
                  (cond ((%fx< n i) (loop (%fx+ at (%fx+ n 1)) (%cons code codes)))
                        ((let ((c (%load-byte (%fx+ at i)))) (if (%fx<= 128 c) (%fx< c 192) #f))
                         (tail (%fx+ i 1) (%fx+ (%fx* code 64) (%fx- (%load-byte (%fx+ at i)) 128))))
                        (else (loop (%fx+ at 1) (%cons b codes)))))
                (loop (%fx+ at 1) (%cons b codes))))
          (%codes->string codes)))))

(define (file-exists? path)
  (let ((fd (%open-file (%machine-path (%string "file-exists?" path)))))
    (if (%fx< fd 0) #f (begin (%syscall 9 fd 0 0 0) #t))))

;;; A file's input port: its file is open until the port has read it all or
;;; is closed, and %file-inputs holds (port . state) for each, where state is
;;; #(fd who name pending full?): the procedure that opened it and the name it
;;; was given, for an error's words; the bytes of a character the last read
;;; cut in two, which start the next; and whether the last read filled all
;;; the room it was given, which a file that has sent no more yet does not.

(define %file-inputs '())

(define (%input-of port)
  (let ((entry (assq port %file-inputs))) (if entry (%cdr entry) #f)))

(define (%open-or-interrupt path flags)
  ;; The open syscall, except that one Ctrl+C cut short (the page answers an
  ;; open still waiting, such as a /dev/net body whose server is loading a
  ;; model, when Ctrl+C is pressed) enters the break loop, whose continue asks
  ;; again; the host joins that to the open still in flight.
  (console-flush)
  (let ((fd (%syscall 8 (%stage-path path) flags 0 0)))
    (if (if (%fx< fd 0) (%eq? (%syscall 24 0 0 0 0) 1) #f)
        (begin (%interrupt) (%open-or-interrupt path flags))
        fd)))

(define (%open-input who name)
  (if (%terminal-path? (%machine-path name))
      (%open-terminal who name 1)
  (let ((fd (%open-or-interrupt (%machine-path name) 1)))
    (if (%fx< fd 0) (%file-failed who fd name))
    (let ((port (%input-port "")))
      (set! %file-inputs (%cons (%cons port (vector fd who name '() #t)) %file-inputs))
      port))))

(define (%close-input port)
  ;; Close a file input port's file, if it is still open; a port of a string
  ;; has none.
  (if (binary-port? port) (%binary-close port)
  (if (%terminal-state port) (%close-terminal port)
  (let ((state (%input-of port)))
    (if state
        (begin (set! %file-inputs (%remove-port port %file-inputs))
               (%syscall 9 (%vector-ref state 0) 0 0 0)))
     (if #f #f)))))

(define (%more-ready? port)
  ;; Whether another read of the port's file would answer at once: its last
  ;; read filled the room it was given. Not for a string's port.
  (let ((state (%input-of port))) (if state (%vector-ref state 4) #f)))

(define (%utf8-whole address length)
  ;; How many of the length bytes at address end on a whole UTF-8 character:
  ;; the rest start one the next read finishes.
  (let loop ((back 1))
    (if (if (%fx<= back 3) (%fx<= back length) #f)
        (let ((b (%load-byte (%fx+ address (%fx- length back)))))
          (cond ((%fx< b 128) length)
                ((%fx< b 192) (loop (%fx+ back 1)))
                (else (let ((need (cond ((%fx< b 224) 2) ((%fx< b 240) 3) (else 4))))
                        (if (%fx< back need) (%fx- length back) length)))))
        length)))

(define (%bytes-at address count)
  (let loop ((i (%fx- count 1)) (bytes '()))
    (if (%fx< i 0) bytes (loop (%fx- i 1) (%cons (%load-byte (%fx+ address i)) bytes)))))

(define (%stage-bytes bytes address)
  ;; The bytes at address, one after another; answers how many.
  (let loop ((bytes bytes) (i 0))
    (if (%pair? bytes)
        (begin (%store-byte (%fx+ address i) (%car bytes)) (loop (%cdr bytes) (%fx+ i 1)))
        i)))

(define (%append-text port more)
  ;; The port's text with more after it, dropping what was taken but the one
  ;; character before the position, for %back.
  (let* ((d (%port-data port)) (text (%car d)) (n (%string-length text))
         (from (if (%fx< 0 (%cdr d)) (%fx- (%cdr d) 1) 0)))
    (%set-car! d (string-append (%substring text from n) more))
    (%set-cdr! d (%fx- (%cdr d) from))))

(define (%console-refill port)
  ;; One line typed at the console, added to the current input's text with its
  ;; line break; #f when the console gives no more lines. The read is the break
  ;; loop's (%read-console-line), so what the program printed shows before the
  ;; editor opens, and a line emptied with Escape is an empty one. Ctrl+C leaves
  ;; the wait as it leaves a long form: the break loop opens where the read
  ;; stood, and what its continue returns to reads the line again.
  (let ((line (%read-console-line #t)))
    (cond ((%eq? line 'interrupted) (%interrupt) (%console-refill port))
          (line (begin (%append-text port (string-append line (string #\newline))) #t))
          (else #f))))

(define (%refill port)
  ;; Read the next piece of an input port after its text: a line for the
  ;; console's input, #t when one came; a file's next piece, #t when some came
  ;; and #f at the end of the file, which closes it. A read that fails is the
  ;; file's error, but a read Ctrl+C cut short (the page answers a read still
  ;; waiting when Ctrl+C is pressed) enters the break loop, whose continue reads
  ;; again. After a short read the file is arriving as it comes, so the next
  ;; read may wait: what the program has written so far is shown first, or a cat
  ;; of a model's tokens would show none until the end.
  (let ((state (%input-of port)))
    (cond ((%eq? port %console-in) (%console-refill port))
          ((not state) #f)
          (else
           (let* ((fd (%vector-ref state 0))
                  (kept (%stage-bytes (%vector-ref state 3) %read-at))
                  (room (%fx- %read-room kept))
                  (count (begin (%memory-room (%fx+ %read-at %read-room))
                                 (console-flush)
                                (%syscall 10 fd (%fx+ %read-at kept) room 0))))
             (cond ((%fx< count 0)
                    (if (%eq? (%syscall 24 0 0 0 0) 1)
                        (begin (%interrupt) (%refill port))
                        (begin (%close-input port)
                               (%file-failed (%vector-ref state 1) count (%vector-ref state 2)))))
                   ((%eq? count 0)
                    ;; The end of an input file closes it; an input/output
                    ;; file's stays open for its writes, as ctl's must.
                    (if (%eq? (%vector-length state) 6) #f (%close-input port))
                    (if (%fx< 0 kept)
                        (begin (%append-text port (%memory-utf8 %read-at kept)) #t)
                        #f))
                   (else
                    (let* ((total (%fx+ kept count)) (whole (%utf8-whole %read-at total)))
                      (%vector-set! state 3 (%bytes-at (%fx+ %read-at whole) (%fx- total whole)))
                      (%vector-set! state 4 (%eq? count room))
                      (if (%fx< 0 whole)
                          (begin (%append-text port (%memory-utf8 %read-at whole)) #t)
                          (%refill port))))))))))

(define (filesystem-safe-extraction? path)
  (let* ((full (%machine-path (%string "filesystem-safe-extraction?" path)))
         (parts (reverse (cdr (string-split full #\/))))
         (parent (string-append "/" (string-join (reverse (if (null? parts) '() (cdr parts))) "/")))
         (fd (%open-or-interrupt parent 1)))
    (if (< fd 0) #f
        (%protect
          (lambda ()
            (%memory-room (+ %read-at 4100))
            (do ((i 0 (+ i 1))) ((= i 4)) (%store-byte (+ %read-at i) 0))
            (let* ((size (%stage-utf8 full (+ %read-at 4)))
                   (count (%syscall 27 fd #x7a10 %read-at (+ size 4))))
              (and (= count 1) (= (%load-byte %read-at) 1))))
          (lambda () (%syscall 9 fd 0 0 0))))))

(define (open-input-file path)
  (%open-input "open-input-file" (%string "open-input-file" path)))

(define (call-with-input-file path f)
  ;; The file is closed once f returns, or is left, as R7RS says.
  (let ((port (%open-input "call-with-input-file" (%string "call-with-input-file" path))))
    (%protect (lambda () (f port)) (lambda () (%close-input port)))))

(define (with-input-from-file path thunk)
  (let ((port (%open-input "with-input-from-file" (%string "with-input-from-file" path)))
        (saved %stdin))
    (set! %stdin port)
    (%protect thunk (lambda () (set! %stdin saved) (%close-input port)))))

;;; A file read and written through one open fd, for a device whose file is a
;;; conversation: /dev/net's ctl takes a connection's commands and answers its
;;; number (docs/fs.md, "Any request: connection folders"). The port is a file
;;; input port, read as one is, whose state also holds a string port its
;;; output gathers in. Output is not buffered: each call that writes to the
;;; port -- write-string, display, newline -- is one write to the file, sent
;;; before the call returns, so a command has reached the device before the
;;; program opens the next file, and a refused command is that call's error.
;;; The file is opened to read and write, neither made nor emptied, so it is
;;; for a file that is there; a disk file's reads and writes share one offset.

(define (%open-input-output who name)
  (if (%terminal-path? (%machine-path name))
      (%open-terminal who name 3)
  (let ((fd (%open-or-interrupt (%machine-path name) 3)))   ; read, write
    (if (%fx< fd 0) (%file-failed who fd name))
    (let ((port (%input-port "")))
      (set! %file-inputs
            (%cons (%cons port (vector fd who name '() #t (%string-port))) %file-inputs))
      port))))

(define (%writer-of port)
  ;; The string port an input/output file port's output gathers in, or #f for
  ;; any other port.
  (let ((state (%input-of port)))
    (if state (if (%eq? (%vector-length state) 6) (%vector-ref state 5) #f) #f)))

(define (%send-written who state)
  ;; What the port's output gathered, as one write to its file.
  (let* ((writer (%vector-ref state 5)) (text (%port-string writer)))
    (%set-cdr! (%port-data writer) 0)
    (if (%fx< 0 (%string-length text))
        (let* ((count (%stage-utf8 text %read-at))
            (written (begin (console-flush) (%syscall 11 (%vector-ref state 0) %read-at count 0))))
          (cond ((%eq? written -7)
                 ;; The file was there, so -7 is not the path: the device
                 ;; refused what was written, as ctl refuses a command.
                 (%raise-error 'LispFileError
                               (string-append who ": refused: " (%vector-ref state 2)) '()))
                ((%fx< written 0) (%file-failed who written (%vector-ref state 2))))))
    (if #f #f)))

(define (open-input-output-file path)
  (%open-input-output "open-input-output-file" (%string "open-input-output-file" path)))

(define (call-with-input-output-file path f)
  ;; The file is closed once f returns, or is left, as call-with-input-file's.
  (let ((port (%open-input-output "call-with-input-output-file"
                                  (%string "call-with-input-output-file" path))))
    (%protect (lambda () (f port)) (lambda () (%close-input port)))))

;;; Writing files, as the reference evaluator writes them: an output file port
;;; is a string port that gathers its text, and closing it writes the file,
;;; made or replaced, as UTF-8.

(define %file-ports '())      ; (port . path) for each output file port not yet closed

(define (%open-output-file who path)
  (%string who path)
  (if (%terminal-path? (%machine-path path))
      (%open-terminal who path 2)
  (let ((port (%string-port)))
    (set! %file-ports (%cons (%cons port (%machine-path (%string who path))) %file-ports))
    port)))

(define (open-output-file path) (%open-output-file "open-output-file" path))

(define (%close-port p)
  (if (binary-port? p) (%binary-close p))
  (if (%terminal-state p) (%close-terminal p))
  ;; An output file port writes its file, once.
  (let ((entry (assq p %file-ports)))
    (if entry
        (begin
          (set! %file-ports (%remove-port p %file-ports))
          (%write-file (%cdr entry) (%port-string p))))
    (if #f #f)))

(define (%remove-port p entries)
  (cond ((%eq? entries '()) '())
        ((%eq? (%car (%car entries)) p) (%cdr entries))
        (else (%cons (%car entries) (%remove-port p (%cdr entries))))))

(define (%write-file path text)
  ;; The file at path made or replaced, holding text.
  ;; A file can be a console control endpoint; preserve output order.
  (console-flush)
  (let ((fd (%syscall 8 (%stage-path path) 14 0 0)))   ; write, create, truncate
    (if (%fx< fd 0) (%file-failed "close-port" fd path))
    (let* ((count (%stage-utf8 text %read-at))
           (written (%syscall 11 fd %read-at count 0))
           (closed (%syscall 9 fd 0 0 0)))
      (cond ((%fx< written 0) (%file-failed "close-port" written path))
            ((%fx< closed 0) (%file-failed "close-port" closed path))))))

(define (close-port p) (%close-input p) (%close-port p))
(define (close-output-port p)
  ;; An input/output file port has one file, which either side's close closes.
  (if (%writer-of p) (%close-input p))
  (%close-port p))

(define (call-with-output-file path f)
  (let* ((port (%open-output-file "call-with-output-file" path))
         (value (%protect (lambda () (f port))
                         (lambda () (if (%terminal-state port) (%close-terminal port))))))
    (%close-port port)
    value))

(define %console-fd -1)       ; private; never saved as user session data
(define %console-target -1)   ; explicit console-control's temporary descriptor
(define %terminal-ports '())  ; private live handles; never image session data

;;; Binary ports use the existing port type, kinds 3/4. Live descriptors are
;;; transient roots; closed ports retain their kind but cannot be reused.
(define %binary-ports '())
;;; Clipboard has no public port/token or persistent fd. Each finite call
;;; owns one descriptor, explicit commit, and cancellation on unwind.
(define (%clipboard-preflight text)
  (unless (string? text) (error "clipboard-write-text!: expected a string" 'invalid))
  (when (> (string-length text) 65536) (error "clipboard-write-text!: clipboard limit" 'limit))
  (let loop ((i 0) (bytes 0))
    (when (> bytes 65536) (error "clipboard-write-text!: clipboard limit" 'limit))
    (when (< i (string-length text))
      (let ((c (char->integer (string-ref text i))))
        (when (or (= c 0) (<= 55296 c 57343) (> c 1114111))
          (error "clipboard-write-text!: clipboard invalid Unicode or NUL" 'invalid))
        (loop (+ i 1) (+ bytes (cond ((< c 128) 1) ((< c 2048) 2) ((< c 65536) 3) (else 4))))))))
(define (%clipboard-control fd operation body length pull)
  (let ((size (if pull 3072 (+ 8 (vector-length body)))))
    (%memory-room (+ %read-at size))
    (do ((i 0 (+ i 1))) ((= i size)) (%store-byte (+ %read-at i) 0))
    (%store-byte %read-at 1)
    (do ((i 0 (+ i 1)) (n length (quotient n 256))) ((= i 4))
      (%store-byte (+ %read-at 4 i) (modulo n 256)))
    (do ((i 0 (+ i 1))) ((= i (vector-length body)))
      (%store-byte (+ %read-at 8 i) (vector-ref body i)))
    (let ((count (%syscall 27 fd operation %read-at size)))
      (if (< count 8)
          (if (= (%syscall 24 0 0 0 0) 1)
              (begin (%interrupt) (%clipboard-control fd operation body length pull))
              (vector (cond ((or (= count -8) (= count -5)) 4)
                            ((= count -6) 7) ((or (= count -7) (>= count 0)) 6)
                            ((= count -2) 1) (else 3)) 0 0 0 0 0 0 0))
          (list->vector (%bytes-at %read-at count))))))
(define (%clipboard-status packet)
  (+ (vector-ref packet 0) (* 256 (vector-ref packet 1))
     (* 65536 (vector-ref packet 2)) (* 16777216 (vector-ref packet 3))))
(define (%clipboard-length packet)
  (+ (vector-ref packet 4) (* 256 (vector-ref packet 5))
     (* 65536 (vector-ref packet 6)) (* 16777216 (vector-ref packet 7))))
(define (%clipboard-exchange operation text)
  (unless (and (exact-integer? operation) (<= 0 operation 3) (string? text) (<= (string-length text) 65536))
    (%fail "clipboard: invalid operation"))
  (%clipboard-preflight text)
  (console-flush)
  (let ((fd (%open-or-interrupt "/dev/clipboard/text" 3)))
    (if (< fd 0) (if (= fd -5) 4 1)
        (%protect
          (lambda ()
            (define (control op body length pull) (%clipboard-control fd op body length pull))
            (define (simple op) (control op (vector) 0 #f))
            (cond
              ((= operation 0)
               (let ((p (simple 0))) (if (= (%clipboard-status p) 0) (not (= (%clipboard-length p) 0)) (%clipboard-status p))))
              ((= operation 3)
               ;; Public wrapper preflights all scalars/bytes before this point.
               (%memory-room (+ %read-at 65536))
               (let* ((n (%stage-utf8 text %read-at)) (bytes (list->vector (%bytes-at %read-at n)))
                      (p (control 2 (vector) n #f)))
                 (if (not (= (%clipboard-status p) 0)) (%clipboard-status p)
                     (let loop ((at 0))
                       (if (= at n)
                           (let ((p (simple 4))) (if (= (%clipboard-status p) 0) #t (%clipboard-status p)))
                           (let* ((end (min n (+ at 3064))) (part (vector-copy bytes at end))
                                  (p (control 3 part (- end at) #f)))
                             (if (= (%clipboard-status p) 0) (loop end) (%clipboard-status p))))))))
              (else
               (let* ((p (simple 1)) (n (%clipboard-length p)))
                 (cond ((not (= (%clipboard-status p) 0)) (%clipboard-status p))
                       ((= operation 1) (not (= n 0)))
                       (else
                        (let ((out (make-vector n 0)))
                          (let loop ((at 0))
                            (if (= at n)
                                (begin
                                  (%memory-room (+ %read-at n))
                                  (do ((i 0 (+ i 1))) ((= i n)) (%store-byte (+ %read-at i) (vector-ref out i)))
                                  (%memory-utf8 %read-at n))
                                (let* ((p (control 5 (vector) 0 #t)) (count (%clipboard-length p)))
                                  (unless (and (= (%clipboard-status p) 0) (> count 0) (<= (+ at count) n))
                                    (%fail "clipboard: invalid snapshot"))
                                  (do ((i 0 (+ i 1))) ((= i count)) (vector-set! out (+ at i) (vector-ref p (+ 8 i))))
                                  (loop (+ at count))))))))))))
          (lambda () (%syscall 9 fd 0 0 0))))))
(define (binary-port? p)
  (if (%port? p) (or (= (%port-kind p) 3) (= (%port-kind p) 4)) #f))
(define (textual-port? p) (if (%port? p) (not (binary-port? p)) #f))
(define (%binary-state port mode)
  (let ((entry (assq port %binary-ports)))
    (unless (and entry (= (%port-kind port) mode))
      (%fail "binary port: closed or wrong mode"))
    (cdr entry)))
(define (%binary-open path flags)
  (%string "open-binary-file" path)
  (let ((fd (%open-or-interrupt (%machine-path path) flags)))
    (if (< fd 0) (%file-failed "open-binary-file" fd path))
    (let ((port (%make-port (if (= flags 1) 3 4) (cons "" 0))))
      (set! %binary-ports (cons (cons port (vector fd path #f)) %binary-ports))
      port)))
(define (%binary-close port)
  (let ((entry (assq port %binary-ports)))
    (when entry
      (set! %binary-ports (%remove-port port %binary-ports))
      (%set-cdr! (%port-data port) -1)
      (let ((status (%syscall 9 (vector-ref (cdr entry) 0) 0 0 0)))
        (if (< status 0) (%file-failed "close-port" status (vector-ref (cdr entry) 1))))))
  (if #f #f))
(define (%binary-read port count)
  (let ((state (%binary-state port 3)))
    (cond ((= count 0) (vector))
          ((vector-ref state 2)
           (let ((byte (vector-ref state 2)))
             (vector-set! state 2 #f)
             (vector byte)))
          (else
           (console-flush)
           (%memory-room (+ %read-at %read-room))
           (let ((size (%syscall 10 (vector-ref state 0) %read-at (min count %read-room) 0)))
             (cond ((< size 0)
                    (if (= (%syscall 24 0 0 0 0) 1)
                        (begin (%interrupt) (%binary-read port count))
                        (begin (%binary-close port)
                               (%file-failed "read-bytevector" size (vector-ref state 1)))))
                   ((= size 0) (%eof))
                   (else (list->vector (%bytes-at %read-at size)))))))))
(define (%binary-peek port)
  (let ((state (%binary-state port 3)))
    (if (vector-ref state 2) (vector-ref state 2)
        (let ((bytes (%binary-read port 1)))
          (if (eof-object? bytes) bytes
              (let ((byte (vector-ref bytes 0))) (vector-set! state 2 byte) byte))))))
(define (%binary-write port data start end)
  (let ((state (%binary-state port 4)))
    (let loop ((at start))
      (when (< at end)
        (let ((count (min (- end at) %read-room)))
          (%memory-room (+ %read-at count))
          (let stage ((i 0))
            (when (< i count)
              (%store-byte (+ %read-at i) (vector-ref data (+ at i)))
              (stage (+ i 1))))
          (console-flush)
          (let ((size (%syscall 11 (vector-ref state 0) %read-at count 0)))
            (if (<= size 0) (%file-failed "write-bytevector" (if (= size 0) -7 size) (vector-ref state 1)))
            (loop (+ at size)))))))
  (if #f #f))

;; Sound uses the existing fd/control ABI and an independent private owner.
;; These roots are not image session cells.
(define %audio-fd -1)
(define %audio-query-fd -1)
(define %audio-cache-clip #f)
(define %audio-cache-generation 0)
(define (%audio-plan clip gain)
  (if (eq? clip %audio-cache-clip) %audio-cache-generation 0))
(define (%audio-cache! clip generation)
  (set! %audio-cache-clip clip) (set! %audio-cache-generation generation))
(define (%audio-reserve calls) (if #f #f))
(define (%audio-voice-receipt value) value)
(define (%audio-stream-receipt value) value)
(define (%audio-f64 value)
  (%memory-room (+ %read-at 8))
  (%store-f64 %read-at (inexact value))
  (list->vector (%bytes-at %read-at 8)))
(define (%audio-get-f64 bytes at)
  (unless (and (vector? bytes) (exact-integer? at) (<= 0 at (- (vector-length bytes) 8)))
    (error "audio: invalid scalar reply"))
  (%memory-room (+ %read-at 8))
  (do ((i 0 (+ i 1))) ((= i 8)) (%store-byte (+ %read-at i) (vector-ref bytes (+ at i))))
  (%load-f64 %read-at))
(define (%audio-control request data)
  (%audio-control-on request data #f))
(define (%audio-writer-control request data)
  (%audio-control-on request data #t))
(define (%audio-control-on request data writer)
  (console-flush)
  (if (and (= request 30) (< %audio-fd 0)) (vector)
  (if (and (or (<= 27 request 29) (<= 34 request 37)) (< %audio-fd 0)) -6
   (let ((query (and (not writer) (or (= request 20) (= request 21) (= request 31)))))
  (if (and query (< %audio-query-fd 0))
      (begin
        (set! %audio-query-fd (%syscall 8 (%stage-path "/dev/snd/default") 1 0 0))
         (if (and (= %audio-query-fd -5) (not (and (= request 31) (< %audio-fd 0))))
            (begin
              (if (< %audio-fd 0) (set! %audio-fd (%syscall 8 (%stage-path "/dev/snd/default") 3 0 0)))
              (set! %audio-query-fd %audio-fd)))))
  (if (and (not query) (< %audio-fd 0))
      (set! %audio-fd (%syscall 8 (%stage-path "/dev/snd/default") 3 0 0)))
  (let ((fd (if query %audio-query-fd %audio-fd)))
  (if (< fd 0) fd
      (let ((count (vector-length data)))
        (%memory-room (+ %read-at count))
        (let loop ((i 0))
          (when (< i count)
            (%store-byte (+ %read-at i) (vector-ref data i))
            (loop (+ i 1))))
        (let ((status (%syscall 27 fd request %read-at count)))
          (if (< status 0) status (list->vector (%bytes-at %read-at status)))))))))))
(define (%audio-write data)
  (let ((count (vector-length data)))
    (if (> count 3840) (%fail "audio: invalid PCM chunk"))
    (%memory-room (+ %read-at count))
    (let loop ((i 0))
      (when (< i count)
        (%store-byte (+ %read-at i) (vector-ref data i))
        (loop (+ i 1))))
    (%syscall 11 %audio-fd %read-at count 0)))

(define (%terminal-path? path)
  (or (string=? path "/dev/console") (string=? path "/dev/tty")
      (string=? path "/dev/stdin") (string=? path "/dev/stdout") (string=? path "/dev/stderr")))

(define (%terminal-state port)
  (let ((entry (assq port %terminal-ports))) (if entry (cdr entry) #f)))

(define (%check-port-open who port)
  ;; A closed live terminal retains no fd or global root. Its private position
  ;; sentinel still makes every ordinary read/write reject the closed port.
  (if (and (%port? port) (not (= (%port-kind port) 0)) (< (%cdr (%port-data port)) 0))
      (%fail (string-append who ": closed terminal port"))))

(define (%check-terminal who state flags)
  (if (or (vector-ref state 2)
          (and (= flags 1) (= (modulo (vector-ref state 1) 2) 0))
          (and (= flags 2) (< (vector-ref state 1) 2)))
      (%fail (string-append who ": closed terminal port or wrong mode"))))

(define (%open-terminal who name flags)
  (let* ((path (%machine-path name)) (fd (%open-or-interrupt path flags)))
    (if (< fd 0) (%file-failed who fd path))
    (let* ((port (if (= flags 2) (%string-port) (%input-port "")))
           (state (vector fd flags #f path (%string-port))))
      (set! %terminal-ports (cons (cons port state) %terminal-ports))
      (if (not (= flags 2))
          (set! %file-inputs (cons (cons port (vector fd who path '() #f)) %file-inputs)))
      port)))

(define (%close-terminal port)
  (let ((state (%terminal-state port)))
    (if (and state (not (vector-ref state 2)))
        (begin
          (console-flush)
          (let ((status (%syscall 9 (vector-ref state 0) 0 0 0)))
            (if (< status 0) (%file-failed "close-port" status (vector-ref state 3))))
          (vector-set! state 2 #t)
          (set! %file-inputs (%remove-port port %file-inputs))
          (%set-cdr! (%port-data port) -1)
          (set! %terminal-ports (%remove-port port %terminal-ports)))))
  (if #f #f))

(define (%send-terminal who state)
  (let* ((writer (vector-ref state 4)) (text (%port-string writer)))
    (%set-cdr! (%port-data writer) 0)
    (%sync-environment)
    (console-flush)
    (let loop ((at 0))
      (if (< at (string-length text))
          (let* ((end (min (string-length text) (+ at 768)))
                 (count (%stage-utf8 (substring text at end) %read-at))
                 (status (%syscall 11 (vector-ref state 0) %read-at count 0)))
            (if (not (= count status)) (%file-failed who (if (< status 0) status -7) (vector-ref state 3)))
            (loop end)))))
  (if #f #f))

(define %console-at 32768)    ; control scratch, after the normal read area

(define (console-flush)
  ;; Output and queued mutations share the worker's message order. The page
  ;; retains the first refusal until this explicit delivery/error barrier.
  (%sync-environment)
  (%flush)
  (if (< (%syscall 31 10 0 0 0) 0) (%fail "graphics: protected, stale or invalid display request"))
  (if (not (%fx< %console-fd 0))
      (let ((status (%syscall 27 %console-fd 21 0 0)))
        (if (< status 0) (%file-failed "console-flush" status "/dev/console"))))
  (if #f #f))

(define (%console-call who request bytes)
  ;; One ordered control stream. Queries copy their replies out of the scratch
  ;; area so nested/scoped calls cannot overwrite a saved state packet.
  (%sync-environment)
  (%flush)
  (if (and (%fx< %console-target 0) (%fx< %console-fd 0))
      (set! %console-fd (%syscall 8 (%stage-path "/dev/console") 3 0 0)))
   ;; "query" here means a full-buffer REPLY, not read-only authority: 34/37
   ;; return ownership receipts but the provider still requires a writer.
   (let* ((query (memv request '(1 2 4 6 8 10 12 14 18 23 25 26 27 28 30 31 34 36 37)))
         (deferred (and (%fx< %console-target 0) (< request 20) (not query)))
         (fd (if (%fx< %console-target 0) %console-fd %console-target))
         (packet (if deferred (vector-append (%console-i32 request) bytes) bytes))
         (size (vector-length packet))
         (at (if (= size 0) 0 %console-at)))
    (if (%fx< fd 0) (%file-failed who fd "/dev/console"))
    (if (and (not deferred) (not (= request 26))) (console-flush))
    (%memory-room (+ %console-at size))
    (let loop ((i 0))
      (if (< i size) (begin (%store-byte (+ at i) (vector-ref packet i)) (loop (+ i 1)))))
    (let ((status (%syscall 27 fd (if deferred 22 request) at size)))
      (cond ((< status 0)
              (if (and (memv request '(25 30)) (= (%syscall 24 0 0 0 0) 1))
                 (begin (%interrupt) (%console-call who request bytes))
                 (%file-failed who status "/dev/console")))
            (else
              (if (not (if (= request 30) (or (= status 0) (<= 32 status size))
                           (or (= status (if query size 0)) (and (= request 25) (= status 0)))))
                 (%file-failed who -7 "/dev/console"))
             (list->vector (%bytes-at at status)))))))

(define (%console-u32 bytes offset)
  (+ (vector-ref bytes offset)
     (* 256 (vector-ref bytes (+ offset 1)))
     (* 65536 (vector-ref bytes (+ offset 2)))
     (* 16777216 (vector-ref bytes (+ offset 3)))))

(define (%console-coordinate who value)
  (if (not (and (integer? value) (exact? value) (<= -2147483648 value 2147483647)))
      (%fail (string-append who ": coordinate must be a signed 32-bit exact integer")))
  value)

(define (%console-i32 value)
  (let ((v (modulo value 4294967296)))
    (vector (modulo v 256) (modulo (quotient v 256) 256)
            (modulo (quotient v 65536) 256) (quotient v 16777216))))

(define (%console-boolean who value)
  (if (not (boolean? value)) (%fail (string-append who ": expected a boolean")))
  value)

(define (%console-get-boolean who request)
  (let ((value (%console-u32 (%console-call who request (make-vector 4 0)) 0)))
    (if (> value 1) (%file-failed who -7 "/dev/console"))
    (= value 1)))

(define (%console-set-boolean who request value)
  (%console-boolean who value)
  (%console-call who request (vector (if value 1 0) 0 0 0))
  (if #f #f))

(define (console-clear!)
  (%console-call "console-clear!" 0 (vector))
  (if #f #f))

(define (clear) (console-clear!))

(define (console-size)
  (let ((bytes (%console-call "console-size" 1 (make-vector 8 0))))
    (list (%console-u32 bytes 0) (%console-u32 bytes 4))))

(define (console-position)
  (let ((bytes (%console-call "console-position" 2 (make-vector 8 0))))
    (list (%console-u32 bytes 0) (%console-u32 bytes 4))))

(define (console-reserved-top)
  (%console-u32 (%console-call "console-reserved-top" 36 (make-vector 4 0)) 0))

(define (console-reserve-top! rows)
  (if (not (and (integer? rows) (exact? rows) (<= 1 rows 64)))
      (%fail "console-reserve-top!: expected 1..64 exact rows"))
  (%console-u32 (%console-call "console-reserve-top!" 34
                              (vector-append (%console-i32 rows) (make-vector 4 0))) 4))

(define (console-release-top! token)
  (if (not (and (integer? token) (exact? token) (<= 1 token 4294967295)))
      (%fail "console-release-top!: expected a reservation receipt"))
  (%console-call "console-release-top!" 35 (%console-i32 token))
  (if #f #f))

(define (with-console-reserved-top rows thunk)
  (if (not (procedure? thunk)) (%type-error "with-console-reserved-top" "not a procedure" thunk))
  (let ((token (console-reserve-top! rows)))
    (%protect (lambda () (thunk)) (lambda () (console-release-top! token)))))

(define (console-save-screen!)
  (%console-u32 (%console-call "console-save-screen!" 37 (make-vector 4 0)) 0))

(define (console-restore-screen! token)
  (if (not (and (integer? token) (exact? token) (<= 1 token 4294967295)))
      (%fail "console-restore-screen!: expected a screen receipt"))
  (%console-call "console-restore-screen!" 38 (%console-i32 token))
  (if #f #f))

(define (with-console-screen thunk)
  (if (not (procedure? thunk)) (%type-error "with-console-screen" "not a procedure" thunk))
  (let ((token (console-save-screen!)))
    (%protect (lambda () (thunk)) (lambda () (console-restore-screen! token)))))

(define (set-console-position! column row)
  (%console-coordinate "set-console-position!" column)
  (%console-coordinate "set-console-position!" row)
  (%console-call "set-console-position!" 3 (vector-append (%console-i32 column) (%console-i32 row)))
  (if #f #f))

(define (%console-color-bytes who value)
  (if (not (color? value)) (%fail (string-append who ": not a color")))
  (let ((bytes (vector (color-red value) (color-green value) (color-blue value) (color-alpha value))))
    (let loop ((i 0))
      (if (< i 4)
          (let ((n (vector-ref bytes i)))
            (if (not (and (integer? n) (exact? n) (<= 0 n 255)))
                (%fail (string-append who ": invalid color channels")))
            (loop (+ i 1)))))
    bytes))

(define (console-colors)
  (let ((bytes (%console-call "console-colors" 4 (make-vector 8 0))))
    (list (color (vector-ref bytes 0) (vector-ref bytes 1) (vector-ref bytes 2) (vector-ref bytes 3))
          (color (vector-ref bytes 4) (vector-ref bytes 5) (vector-ref bytes 6) (vector-ref bytes 7)))))

(define (set-console-colors! foreground background)
  (let ((fg (%console-color-bytes "set-console-colors!" foreground))
        (bg (%console-color-bytes "set-console-colors!" background)))
    (%console-call "set-console-colors!" 5 (vector-append fg bg)))
  (if #f #f))

(define (console-inverse?) (%console-get-boolean "console-inverse?" 6))
(define (set-console-inverse! value) (%console-set-boolean "set-console-inverse!" 7 value))
(define (console-cursor-visible?) (%console-get-boolean "console-cursor-visible?" 8))
(define (set-console-cursor-visible! value) (%console-set-boolean "set-console-cursor-visible!" 9 value))
(define (console-cursor-blink?) (%console-get-boolean "console-cursor-blink?" 10))
(define (set-console-cursor-blink! value) (%console-set-boolean "set-console-cursor-blink!" 11 value))
(define (console-tab-width)
  (let ((bytes (%console-call "console-tab-width" 14 (make-vector 8 0))))
    (+ (%console-u32 bytes 0) (* 4294967296 (%console-u32 bytes 4)))))

(define (with-console-state thunk)
  (if (not (procedure? thunk)) (%type-error "with-console-state" "not a procedure" thunk))
  (let ((saved (%console-call "with-console-state" 12 (make-vector 32 0))))
    (%protect (lambda () (thunk)) (lambda () (%console-call "with-console-state" 13 saved)))))

(define (console-input-mode)
  (let ((mode (%console-u32 (%console-call "console-input-mode" 23 (make-vector 4 0)) 0)))
    (if (> mode 1) (%file-failed "console-input-mode" -7 "/dev/console"))
    (if (= mode 1) 'raw 'line)))

(define (%set-console-input-mode mode)
  (%console-call "with-console-input-mode" 24 (vector (if (eq? mode 'raw) 1 0) 0 0 0)))

(define (%restore-input-subscription who saved)
  ;; A delivery refusal is consumed once; it must not skip ownership cleanup.
  (guard (e (#t (%console-call who 29 saved) (raise e)))
    (%console-call who 29 saved)))

(define (with-console-input-mode mode thunk)
  (if (not (memq mode '(line raw))) (%fail "with-console-input-mode: expected line or raw"))
  (if (not (procedure? thunk)) (%type-error "with-console-input-mode" "not a procedure" thunk))
  (let ((saved (%console-call "with-console-input-mode" 28 (make-vector 16 0))))
    (%set-console-input-mode mode)
    (%protect thunk (lambda () (%restore-input-subscription "with-console-input-mode" saved)))))

(define (%input-read-bytes wait)
  (%console-call "input-read-event" 30
    (vector-append (%console-i32 1) (%console-i32 wait) (%console-i32 3072) (make-vector 3060 0))))
(define (%input-mask-supported? caps mask)
  (or (= mask 0)
      (and (or (= (modulo mask 2) 0) (= (modulo caps 2) 1))
           (%input-mask-supported? (quotient caps 2) (quotient mask 2)))))
(define (%input-scope mask thunk)
  (let ((caps (%console-call "with-input-events" 27 (make-vector 16 0))))
    (if (not (and (= (%console-u32 caps 0) 1) (= (%console-u32 caps 4) 3072)
                  (%input-mask-supported? (%console-u32 caps 8) 19)
                  (%input-mask-supported? (%console-u32 caps 8) mask) (= (%console-u32 caps 12) 0)))
        (%fail "with-input-events: unsupported capability")))
  (let ((saved (%console-call "with-input-events" 28 (make-vector 16 0))))
    (%console-call "with-input-events" 29
      (vector-append (%console-i32 1) (%console-i32 2) (%console-i32 mask) (%console-i32 0)))
    (%protect thunk (lambda () (%restore-input-subscription "with-input-events" saved)))))

(define (set-input-text-caret! x y height)
  (let ((x (inexact (%real "set-input-text-caret!" x)))
        (y (inexact (%real "set-input-text-caret!" y)))
        (height (inexact (%real "set-input-text-caret!" height))))
    (if (not (and (finite? x) (finite? y) (finite? height) (> height 0)))
        (%fail "set-input-text-caret!: expected finite coordinates and positive height"))
    (%store-f64 %console-at x) (%store-f64 (+ %console-at 8) y) (%store-f64 (+ %console-at 16) height)
    (%console-call "set-input-text-caret!" 32
      (vector-append (list->vector (%bytes-at %console-at 24)) (make-vector 8 0)))
    (if #f #f)))

(define (set-input-text-cell-caret! column row)
  (if (not (and (exact-integer? column) (exact-integer? row)
                (<= 0 column 2147483647) (<= 0 row 2147483647)))
      (%fail "set-input-text-cell-caret!: expected nonnegative console coordinates"))
  (%store-f64 %console-at (inexact column))
  (%store-f64 (+ %console-at 8) (inexact row))
  (%store-f64 (+ %console-at 16) 1.0)
  (%console-call "set-input-text-cell-caret!" 32
    (vector-append (list->vector (%bytes-at %console-at 24)) (%console-i32 1) (%console-i32 0)))
  (if #f #f))

(define (input-position->console-cell x y)
  (let ((x (inexact (%real "input-position->console-cell" x)))
        (y (inexact (%real "input-position->console-cell" y))))
    (if (not (and (finite? x) (finite? y))) (%fail "input-position->console-cell: expected finite real coordinates"))
    (%store-f64 %console-at x) (%store-f64 (+ %console-at 8) y)
    (let* ((bytes (%console-call "input-position->console-cell" 31
                    (vector-append (list->vector (%bytes-at %console-at 16)) (make-vector 8 0))))
           (present (%console-u32 bytes 0)) (column (%console-u32 bytes 4)) (row (%console-u32 bytes 8)))
      (if (not (and (<= present 1) (%input-zero? bytes 12 24)
                    (or (= present 1) (and (= column 0) (= row 0)))))
          (%fail "input-position->console-cell: invalid reply"))
      (if (= present 1) (list column row) #f))))

(define (set-input-text-context! revision text start end)
  (if (not (and (integer? revision) (exact? revision) (<= 0 revision 18446744073709551615)))
      (%fail "set-input-text-context!: expected unsigned 64-bit revision"))
  (if (not (string? text)) (%fail "set-input-text-context!: expected Unicode string"))
  (if (not (and (integer? start) (exact? start) (integer? end) (exact? end)
                (<= 0 start end (string-length text)) (<= (string-length text) 3000)))
      (%fail "set-input-text-context!: invalid scalar selection or window"))
  (let ((count
    (let loop ((at 0) (bytes 0))
      (if (= at (string-length text)) bytes
          (let ((code (char->integer (string-ref text at))))
            (if (<= 55296 code 57343) (%fail "set-input-text-context!: invalid Unicode"))
            (loop (+ at 1) (+ bytes (cond ((< code 128) 1) ((< code 2048) 2) ((< code 65536) 3) (else 4)))))))))
    (if (> count 3000) (%fail "set-input-text-context!: window exceeds 3000 UTF-8 bytes"))
    (%stage-utf8 text %read-at)
    (%console-call "set-input-text-context!" 33
      (vector-append (%console-i32 (modulo revision 4294967296)) (%console-i32 (quotient revision 4294967296))
        (%console-i32 start) (%console-i32 end) (%console-i32 count) (%console-i32 0)
        (list->vector (%bytes-at %read-at count)))))
  (if #f #f))

(define (console-read-event . timeout)
  (%optional "console-read-event" timeout 0 1)
  (let ((wait (if (null? timeout) -1 (car timeout))))
    (if (not (and (integer? wait) (exact? wait) (<= (if (null? timeout) -1 0) wait 2147483647)))
        (%fail "console-read-event: timeout must be a non-negative signed 32-bit exact integer"))
    (let ((bytes (%console-call "console-read-event" 25 (vector-append (%console-i32 wait) (make-vector 28 0)))))
      (if (= (vector-length bytes) 0) #f
          (let* ((kind (%console-u32 bytes 0)) (key (%console-u32 bytes 4))
                 (action (%console-u32 bytes 8)) (character (%console-u32 bytes 12))
                 (mask (%console-u32 bytes 16)) (cols (%console-u32 bytes 20)) (rows (%console-u32 bytes 24)))
            (if (not (and (memv kind '(1 2)) (<= mask 15)
                          (or (= character 4294967295)
                              (and (<= character 1114111) (not (<= 55296 character 57343))))))
                (%fail "console-read-event: invalid event reply"))
            (if (= kind 1)
                (begin
                  (if (not (memv action '(1 2 3))) (%fail "console-read-event: invalid key action"))
                  (%make-console-event 'key (%console-key-name key)
                    (list-ref '(down up repeat) (- action 1))
                    (if (= character 4294967295) #f (integer->char character)) mask 0 0))
                (begin
                  (if (not (and (> cols 0) (> rows 0))) (%fail "console-read-event: invalid resize"))
                  (%make-console-event 'resize #f #f #f 0 cols rows))))))))

(define (console-key-down? key)
  (let ((index (%console-key-index key)))
    (= (%console-u32 (%console-call "console-key-down?" 26 (%console-i32 index)) 0) 1)))

(define internal-time-units-per-second 1000)

(define (get-internal-real-time)
  ;; A full unsigned millisecond value, not a signed-fixnum syscall result.
  ;; Clock reads do not force console delivery or a worker/page round trip.
  (%memory-room (+ %console-at 8))
  (let ((status (%syscall 29 %console-at 8 0 0)))
    (if (not (= status 8)) (%fail "get-internal-real-time: the host refused its clock"))
    (let ((bytes (list->vector (%bytes-at %console-at 8))))
      (+ (%console-u32 bytes 0) (* 4294967296 (%console-u32 bytes 4))))))

(define (display-size)
  ;; Geometry is the committed page surface in CSS pixels. Never infer it
  ;; from console cells or device-pixel canvas dimensions.
  (console-flush)
  (%memory-room (+ %console-at 8))
  (let ((status (%syscall 30 %console-at 8 0 0)))
    (if (= status 8)
        (let ((bytes (list->vector (%bytes-at %console-at 8))))
          (list (%console-u32 bytes 0) (%console-u32 bytes 4)))
        (%fail "display-size: page geometry is unavailable"))))

(define (%graphics-call request target value)
  (let ((mutation (memv request '(4 6))))
    (if (not mutation) (console-flush) (%flush))
    (%memory-room (+ %console-at 20))
    (let ((bytes (vector-append (%console-i32 target) (%console-i32 (if (= request 2) value 0)) (make-vector 8 0))))
      (if (= request 6)
          (begin
            (if (not (and (vector? value) (= (vector-length value) 4))) (%fail "graphics: invalid RGBA"))
            (let loop ((i 0))
              (if (< i 4)
                  (let ((v (vector-ref value i)))
                    (if (not (and (integer? v) (exact? v) (<= 0 v 255))) (%fail "graphics: invalid RGBA"))
                    (vector-set! bytes (+ i 8) v)
                    (loop (+ i 1)))))))
      (if mutation (set! bytes (vector-append (%console-i32 request) bytes)))
      (%stage-bytes (vector->list bytes) %console-at)
      (if (= request 4) (%store-f64 (+ %console-at 12) (inexact value)))
      (let ((status (%syscall 31 (if mutation 8 request) %console-at (vector-length bytes) 0)))
        (if (< status 0) (%fail "graphics: protected, stale or invalid display request"))
        (cond ((or mutation (= request 2)) (if #f #f))
              ((= request 3) (%load-f64 (+ %console-at 8)))
              ((memv request '(5 7))
               (if (or (not (= status 16)) (and (= request 7) (not (= (%load-byte (+ %console-at 11)) 255))))
                   (%fail "graphics: invalid color reply"))
               (list->vector (%bytes-at (+ %console-at 8) 4)))
              (else (%console-u32 (list->vector (%bytes-at %console-at 16)) 4)))))))

(define (%bitmap-request)
  ;; Use the public session binding, never a user-supplied equality procedure.
  (let* ((env (%cell-value (%session-cell "*env*")))
         (value (%env-symbol-ref/default env 'bitmap-limit 64)))
    (if (and (integer? value) (exact? value) (<= 1 value 256)) value 64)))
(define (bitmap-limit)
  (console-flush)
  (let ((requested (%bitmap-request)))
    (%memory-room (+ %console-at 4))
    (%stage-bytes (vector->list (%console-i32 requested)) %console-at)
    (if (not (= (%syscall 31 16 %console-at 4 0) 4)) (%fail "bitmap-limit: unsupported request"))
    (let ((limit (%console-u32 (list->vector (%bytes-at %console-at 4)) 0)))
      (if (<= 1 limit requested) limit (%fail "bitmap-limit: invalid reply")))))

(define (%graphics-text-call target operation bytes)
  (if (not (and (integer? target) (exact? target) (<= 1 target 4294967295)
                (integer? operation) (exact? operation) (<= 0 operation 4294967295)))
      (%fail "graphics: invalid drawing target or operation"))
  (if (memv operation '(207 208)) (%fail "graphics: PNG files require the bitmap file bridge"))
  (if (not (and (vector? bytes) (<= (vector-length bytes) (if (memv operation '(210 421 429 432)) 2992 1100))))
      (%fail "graphics: invalid drawing packet"))
  (let validate ((i 0))
    (if (< i (vector-length bytes))
        (let ((v (vector-ref bytes i)))
          (if (not (and (integer? v) (exact? v) (<= 0 v 255)))
              (%fail "graphics: invalid drawing byte"))
          (validate (+ i 1)))))
  (let ((mutation (memv operation '(0 5 7 15 16 17 19 100 103 105 106 107 108 109 110 111 112 113 114 206 302 303 304 305 306 307 308 309 315 408 409 411 413 415 416 431))))
    (if mutation (%flush) (console-flush))
    (let* ((allocation (memv operation '(200 203 204 209 429)))
           (header (if allocation 12 8))
           (packet (vector-append (if allocation (%console-i32 (%bitmap-request)) (vector))
                                  (%console-i32 target) (%console-i32 operation) bytes)))
      (if (> (vector-length packet) 3000) (%fail "graphics: invalid drawing packet"))
      (%memory-room (+ %console-at (vector-length packet)))
      (%stage-bytes (vector->list packet) %console-at)
      (let ((status (%syscall 31 (if allocation 15 (if mutation 13 12)) %console-at (vector-length packet) 0)))
        (if (< status 0) (%fail "graphics: protected, stale or invalid drawing display request"))
        (if (not (= status (if mutation 0 (vector-length packet)))) (%fail "graphics: invalid drawing display reply"))
        (if mutation (if #f #f)
            (list->vector (%bytes-at (+ %console-at header) (vector-length bytes))))))))

(define (%sprite-f64 bytes at)
  (if (not (and (vector? bytes) (integer? at) (exact? at) (<= 0 at (- (vector-length bytes) 8))))
      (%fail "sprite: invalid scalar reply"))
  (%memory-room (+ %console-at 8))
  (%stage-bytes (vector->list (vector-copy bytes at (+ at 8))) %console-at)
  (%load-f64 %console-at))

(define (%bitmap-file-call operation target path)
  (if (not (and (memv operation '(207 208)) (integer? operation) (exact? operation)
                (integer? target) (exact? target) (<= 1 target 4294967295)))
      (%fail "bitmap file: invalid operation or ID"))
  (let* ((who (if (= operation 207) "load-image" "save-image"))
         (load? (= operation 207)) (header (if load? 16 12))
         (name (%string who path)) (full (%machine-path name)))
    (if (> (string-length full) 1000) (%fail (string-append who ": path too long: " name)))
    (console-flush)
    (%memory-room (+ %console-at 4012))
    (%stage-bytes (vector->list (vector-append (if load? (%console-i32 (%bitmap-request)) (vector))
                                              (%console-i32 target) (%console-i32 operation) #(0 0 0 0))) %console-at)
    (let ((count (%stage-utf8 full (+ %console-at header))))
      (if (> count 1000) (%fail (string-append who ": path too long: " name)))
      (let ((status (%syscall 31 (if load? 15 12) %console-at (+ count header) 0)))
        (if (and (< status 0) (= (%syscall 24 0 0 0 0) 1))
            (begin (%interrupt) (%bitmap-file-call operation target full))
            (begin
              (if (not (= status (+ count header))) (%fail (string-append who ": PNG/file operation refused: " name)))
              (%console-u32 (list->vector (%bytes-at %console-at (+ count header))) (- header 4))))))))

(define (wait-frame)
  (console-flush)
  (let ((status (%syscall 28 0 0 0 0)))
    (cond ((= status 0) (if #f #f))
          ((= (%syscall 24 0 0 0 0) 1) (%interrupt) (wait-frame))
          (else (%fail "wait-frame: the host refused a frame wait")))))

(define (%console-dimension who value)
  (%console-coordinate who value)
  (if (< value 0) (%fail (string-append who ": dimension must be non-negative")))
  value)

(define (%console-drawing-colors who colors)
  (if (> (length colors) 2) (%fail (string-append who ": too many arguments")))
  (vector-append (%console-i32 (if (null? colors) 0 (if (null? (cdr colors)) 1 3)))
                 (if (null? colors) (make-vector 4 0) (%console-color-bytes who (car colors)))
                 (if (or (null? colors) (null? (cdr colors))) (make-vector 4 0)
                     (%console-color-bytes who (cadr colors)))))

(define (console-clear-region! column row width height)
  (%console-coordinate "console-clear-region!" column)
  (%console-coordinate "console-clear-region!" row)
  (%console-dimension "console-clear-region!" width)
  (%console-dimension "console-clear-region!" height)
  (%console-call "console-clear-region!" 15
    (vector-append (%console-i32 column) (%console-i32 row) (%console-i32 width) (%console-i32 height)))
  (if #f #f))

(define (console-scroll! lines)
  (%console-coordinate "console-scroll!" lines)
  (%console-call "console-scroll!" 16 (%console-i32 lines))
  (if #f #f))

(define (console-cell column row)
  (%console-coordinate "console-cell" column)
  (%console-coordinate "console-cell" row)
  (let ((bytes (%console-call "console-cell" 18
                 (vector-append (%console-i32 column) (%console-i32 row) (make-vector 8 0)))))
    (if (= (%console-u32 bytes 0) 0) #f
        (list (%console-u32 bytes 4)
              (color (vector-ref bytes 8) (vector-ref bytes 9) (vector-ref bytes 10) (vector-ref bytes 11))
              (color (vector-ref bytes 12) (vector-ref bytes 13) (vector-ref bytes 14) (vector-ref bytes 15))))))

(define (set-console-cell! column row glyph . colors)
  (%console-coordinate "set-console-cell!" column)
  (%console-coordinate "set-console-cell!" row)
  (%console-dimension "set-console-cell!" glyph)
  (if (> glyph 255) (%fail "set-console-cell!: glyph must be an integer from 0 to 255"))
  (let ((selected (%console-drawing-colors "set-console-cell!" colors)))
    (%console-call "set-console-cell!" 19
      (vector-append (%console-i32 column) (%console-i32 row) (%console-i32 glyph) selected)))
  (if #f #f))

(define (console-write-at! column row text . colors)
  (%console-coordinate "console-write-at!" column)
  (%console-coordinate "console-write-at!" row)
  (%string "console-write-at!" text)
  ;; Validate the whole string and optional colors before any query or drawing.
  (let* ((codes (map char->integer (string->list text)))
         (selected (%console-drawing-colors "console-write-at!" colors)))
    (if (or (memv 10 codes) (memv 13 codes)) (%fail "console-write-at!: expected a single-row string"))
    (let* ((size (console-size)) (width (car size)) (tab (console-tab-width))
           (glyphs
             (if (or (< row 0) (>= row (cadr size))) '()
                 (let loop ((codes codes) (at column) (out '()))
                   (if (or (null? codes) (>= at width)) (reverse out)
                       (let* ((code (car codes))
                              (end (+ at (if (= code 9) (- tab (modulo at tab)) 1)))
                              (glyph (if (= code 9) 32 (if (> code 255) 63 code)))
                              (out (let pad ((i (max 0 at)) (out out))
                                     (if (>= i (min width end)) out
                                         (pad (+ i 1) (cons glyph out))))))
                         (loop (cdr codes) end out)))))))
      ;; Only visible cells are materialized; each packet stays below the
      ;; worker bridge's room, regardless of the source string's length.
      (let loop ((remaining glyphs) (at (max 0 column)))
        (if (not (null? remaining))
            (let* ((chunk (let take ((xs remaining) (n 0) (out '()))
                            (if (or (null? xs) (= n 1024)) (reverse out)
                                (take (cdr xs) (+ n 1) (cons (car xs) out)))))
                   (count (length chunk)))
              (%console-call "console-write-at!" 17
                (vector-append (%console-i32 at) (%console-i32 row) selected (list->vector chunk)))
              (loop (list-tail remaining count) (+ at count)))))))
  (if #f #f))

(define (console-control port operation . arguments)
  (let* ((state (%terminal-state port))
         (operations (list
           (cons 'get-size console-size) (cons 'get-position console-position)
           (cons 'set-position set-console-position!)
           (cons 'get-colors console-colors) (cons 'set-colors set-console-colors!)
           (cons 'get-inverse console-inverse?) (cons 'set-inverse set-console-inverse!)
           (cons 'get-cursor-visible console-cursor-visible?) (cons 'set-cursor-visible set-console-cursor-visible!)
           (cons 'get-cursor-blink console-cursor-blink?) (cons 'set-cursor-blink set-console-cursor-blink!)
           (cons 'clear console-clear!) (cons 'clear-region console-clear-region!)
           (cons 'scroll console-scroll!) (cons 'write-at console-write-at!)
           (cons 'get-cell console-cell) (cons 'set-cell set-console-cell!)))
         (entry (if (symbol? operation) (assq operation operations) #f)))
    (if (not entry) (%fail "console-control: unknown operation"))
    (if (not state) (%fail "console-control: not a terminal port"))
    (%check-terminal "console-control" state
      (if (memq operation '(get-size get-position get-colors get-inverse get-cursor-visible get-cursor-blink get-cell)) 0 2))
    (let ((saved %console-target))
      (set! %console-target (vector-ref state 0))
      (%protect (lambda () (apply (cdr entry) arguments))
                (lambda () (set! %console-target saved))))))

(define (with-output-to-file path thunk)
  (let ((port (%open-output-file "with-output-to-file" path)) (saved %output))
    (set! %output port)
    (let ((value (%protect thunk (lambda () (set! %output saved)
                                   (if (%terminal-state port) (%close-terminal port))))))
      (%close-port port)
      value)))

(define (delete-file path)
  (let* ((name (%string "delete-file" path)) (status (%file-call 14 (%machine-path name))))
    (if (%fx< status 0) (%file-failed "delete-file" status name))
    (if #f #f)))

;;; The machine's directories, as E3's prompt offers them (src/cog/system.js):
;;; cog-lisp has files but no directories, so these are wdos's own. They fail
;;; as the file procedures do, naming the path in full.

(define (current-directory) %cwd)

(define (%scan fd index)
  ;; scan (13): a directory's entry at index, as its name's byte count at
  ;; %read-at; 0 past the last, or a status.
  (%memory-room (%fx+ %read-at %read-room))
  (%syscall 13 fd index %read-at %read-room))

(define (%directory-entry path)
  ;; Whether path opens and answers scan, which a directory does and a file
  ;; does not: the entry's count or status, or the open's status.
  (let ((fd (%open-file path)))
    (if (%fx< fd 0)
        fd
        (let ((entry (%scan fd 0)))
          (%syscall 9 fd 0 0 0)
          entry))))

(define (change-directory path)
  (let* ((full (%machine-path (%string "change-directory" path))) (entry (%directory-entry full)))
    (if (%fx< entry 0) (%file-failed "change-directory" entry full))
    (set! %cwd full)
    full))

(define (directory? path)
  (not (%fx< (%directory-entry (%machine-path (%string "directory?" path))) 0)))

(define (directory-list path)
  (let* ((full (%machine-path (%string "directory-list" path))) (fd (%open-file full)))
    (if (%fx< fd 0) (%file-failed "directory-list" fd full))
    ;; . and .. are entries 0 and 1.
    (let loop ((index 2) (names '()))
      (let ((count (%scan fd index)))
        (cond ((%fx< count 0) (%syscall 9 fd 0 0 0) (%file-failed "directory-list" count full))
              ((%eq? count 0) (%syscall 9 fd 0 0 0) (%reverse! names))
              (else (loop (%fx+ index 1) (%cons (%memory-utf8 %read-at count) names))))))))

(define (make-directory path)
  (let* ((full (%machine-path (%string "make-directory" path))) (status (%file-call 15 full)))
    (if (%fx< status 0) (%file-failed "make-directory" status full))
    (if #f #f)))

(define (%resolve-load-path path who)
  ;; Private host query, not the redefinable public directory? procedure.
  ;; Only an actual directory selects the exact initializer, once.
  (let ((full (%machine-path path))
        (url? (let loop ((i 0))
                (cond ((%fx< (%string-length path) (%fx+ i 3)) #f)
                      ((string=? (%substring path i (%fx+ i 3)) "://") #t)
                      (else (loop (%fx+ i 1)))))))
    (if (if (string=? path "") #t url?)
        path
        (if (%fx< (%directory-entry full) 0)
            path
            (let ((entry (string-append (if (string=? full "/") "" full) "/init.lisp")))
              (if (not (%fx< (%directory-entry entry) 0)) (%file-failed who -4 entry))
              entry)))))

(define (%load-file path main? who . directory-entry?)
  ;; A file of source or of compiled code, told apart by what it holds, as the
  ;; standard's load does; answers the path, as cog-lisp's load does: relative
  ;; to the file being loaded, not to the current directory.
  ;; - Source: each form in turn, at the top level. Each is eval's, so it
  ;;   needs the compiler in the session.
  ;; - Compiled code, a WebAssembly module from compile-file: linked into the
  ;;   session and run. It needs no compiler.
  ;; Either way its relative paths are relative to its folder, in full, so a
  ;; change of directory while it runs does not move them.
  (let* ((name (%string who path))
         (result (%resolve-path name))
         (source (if (if (%pair? directory-entry?) (%car directory-entry?) #t)
                     (%resolve-load-path name who) name))
         (full (%machine-path source))
         (count (%read-raw (if (string=? source name) #f who) source))
         (compiled? (%module-at? %read-at count))
         (port (if compiled? #f (%input-port (%memory-utf8 %read-at count))))
         (saved %load-dirs)
         (saved-paths %load-paths)
         (saved-main %load-main))
    (set! %load-dirs (%cons (%path-folder full) %load-dirs))
    (set! %load-paths (%cons (if (string=? source name) result full) %load-paths))
    (set! %load-main (%cons main? %load-main))
    (%protect
     (lambda ()
       (if compiled?
           (%load-compiled count)
           (let loop ()
             (let ((form (read port)))
               (if (not (eof-object? form))
                   (begin (%eval-top form) (loop)))))))
     (lambda ()
       (set! %load-dirs saved)
       (set! %load-paths saved-paths)
       (set! %load-main saved-main)))
    result))

(define (load path) (%load-file path #f "load"))

(define (run-file path) (%load-file path #t "run-file"))

;; A compiler-owned, data-only tooling entry. The compiler installs the hook;
;; ordinary read/load/compile-file never enable source analysis implicitly.
(define %source-tools #f)
(define (%install-source-tools! analyze) (set! %source-tools analyze))
(define (compiler-analyze request)
  (if (not %source-tools) (%no-compiler "compiler-analyze"))
  (if (not (hash-table? request)) (error "compiler-analyze: expected a request object"))
  (%with-source-session (lambda () (%source-tools request))))

;; require, as cog-lisp's (specs/18-library-path.md) and the reference
;; evaluator's: a symbol names a library in /lib, a string a file relative to
;; the file being loaded, and each loads once. The compiler puts a library a
;; whole program requires in place, and tells %required! so.
(define %required '())   ; the full paths require has loaded

(define (%required! path) (set! %required (%cons path %required)))

(define (require name)
  (let ((path (if (symbol? name)
                  (string-append "/lib/" (symbol->string name) ".lisp")
                  (%machine-path (%string "require" name)))))
    (if (not (member path %required))
        (begin (%required! path) (%load-file path #f "load" #f)))
    (if #f #f)))

(define (%module-at? at count)
  ;; Whether the count bytes at at are a WebAssembly module: they start with
  ;; its magic, \0asm.
  (if (%fx< count 4)
      #f
      (if (%eq? (%load-byte at) 0)
          (if (%eq? (%load-byte (%fx+ at 1)) 97)
              (if (%eq? (%load-byte (%fx+ at 2)) 115) (%eq? (%load-byte (%fx+ at 3)) 109) #f)
              #f)
          #f)))

(define (%load-compiled count)
  ;; The module read to %read-at, linked and run by the host (run_module,
  ;; 17), which copies it first. What it raises reaches load's caller; the
  ;; value it leaves is not load's.
  (let* ((saved %line-value) (status (%link-at %read-at count)))
    (set! %line-value saved)
    (if (not (%eq? status 0))
        (%fail (string-append "load: the host could not link the module: status " (number->string status))))))

(define (%eval-top form)
  (if %eval-compiler (eval form) (%no-compiler "load")))

;;; ----------------------------------------------------------- compile-file
;;;
;;; As the standard's: compile-file turns a file of source into a file of
;;; compiled code, x.lisp into x.wasm, which load loads (above). The compiled
;;; file is the source's forms compiled as one line of the session, by the
;;; compiler in it, so it links against the runtime's exports by name, and
;;; loads into any session of the same runtime.

(define %file-compiler #f)

(define (%install-compile-file! compile)
  (set! %file-compiler compile)
  (if #f #f))

(define (compile-file input . options)
  ;; Compiles input; answers the compiled file's path in full. The one option
  ;; is :output-file and its path.
  (if (not %file-compiler) (%no-compiler "compile-file"))
  (let* ((name (%string "compile-file" input))
         (output (%compile-file-output "compile-file" name options))
         (source (%read-file "compile-file" name))
         (bytes (%file-compiler source)))
    (%write-bytes "compile-file" output (if (%vector? bytes) bytes (list->vector bytes)))))

(define (compile-file-pathname input . options)
  ;; The path compile-file writes for input: its :output-file, or input
  ;; with its type made wasm.
  (%compile-file-output "compile-file-pathname" (%string "compile-file-pathname" input) options))

(define (%compile-file-output who input options)
  (cond ((%eq? options '()) (%with-type (%expand-home input) "wasm"))
        ((if (%eq? (%car options) ':output-file) (%pair? (%cdr options)) #f)
         (if (%eq? (%cdr (%cdr options)) '())
              (%expand-home (%string who (%car (%cdr options))))
             (%fail (string-append who ": :output-file is the only option"))))
        (else (%fail (string-append who ": the only option is :output-file and a path")))))

(define (%with-type path type)
  ;; path with its type, what follows the last dot of its last segment,
  ;; replaced by type, or type added when it has none.
  (let loop ((i (%fx- (%string-length path) 1)))
    (cond ((%fx< i 1) (string-append path "." type))
          ((%eq? (%code-at path i) 47) (string-append path "." type))
          ((if (%eq? (%code-at path i) 46) (not (%eq? (%code-at path (%fx- i 1)) 47)) #f)
           (string-append (%substring path 0 i) "." type))
          (else (loop (%fx- i 1))))))

(define (%write-bytes who name bytes)
  ;; The file name names made or replaced, holding the vector of byte values;
  ;; answers its path in full.
  (let* ((path (%machine-path name))
         (n (%vector-length bytes))
         (fd (%syscall 8 (%stage-path path) 14 0 0)))   ; write, create, truncate
    (if (%fx< fd 0) (%file-failed who fd name))
    (%memory-room (%fx+ %read-at n))
    (let loop ((i 0))
      (if (%fx< i n)
          (begin (%store-byte (%fx+ %read-at i) (%vector-ref bytes i)) (loop (%fx+ i 1)))))
    (let* ((written (%syscall 11 fd %read-at n 0)) (closed (%syscall 9 fd 0 0 0)))
      (cond ((%fx< written 0) (%file-failed who written name))
            ((%fx< closed 0) (%file-failed who closed name))))
    path))

;;; ------------------------------------------------------------------- eval
;;;
;;; eval compiles the datum as a line of the session and links it, as a line
;;; the REPL reads is. The compiler is lib/compiler/ itself, compiled and
;;; linked into the session, which hands the runtime its procedure through
;;; %install-eval!. The line's module goes to the host in syscall 17, the
;;; machine's run_module, which instantiates it against the runtime's exports
;;; and runs it; its value comes back through %line-value.

(define %eval-compiler #f)
(define %module-at 65536)     ; where a module's bytes are staged

(define (%install-eval! compile)
  (set! %eval-compiler compile)
  (if #f #f))

;; %global-macro?, as the reference evaluator's: whether a name is a global
;; macro. The compiler knows its session's macros, and hands the runtime its
;; question through %install-macro-query! when it joins; without it, no name
;; is one.
(define %macro-query #f)

(define (%install-macro-query! query)
  (set! %macro-query query)
  (if #f #f))

(define (%global-macro? name)
  (%symbol "%global-macro?" name)
  (if %macro-query (%macro-query name) #f))

;; The session's compiler also says what a name means as a form's head, for
;; documentation: special, (macro . documentation-or-#f), or #f.
(define %syntax-query #f)

(define (%install-syntax-query! query)
  (set! %syntax-query query)
  (if #f #f))

;; And it expands a macro use once: (expansion), or #f when form is not one.
;; Without a compiler in the session nothing is a macro use.
(define %macroexpander #f)

(define (%install-macroexpander! expand)
  (set! %macroexpander expand)
  (if #f #f))

(define (macroexpand-1 form)
  (let ((expanded (if %macroexpander (%macroexpander form) #f)))
    (if expanded (%car expanded) form)))

(define (macroexpand form)
  (let loop ((form form))
    (let ((expanded (if %macroexpander (%macroexpander form) #f)))
      (if expanded (loop (%car expanded)) form))))

;;; Documentation (TODO.md, E10), as the reference evaluator gives it: a
;;; built-in's from /lib/documentation.lisp, which the machine is seeded with
;;; and which is read the first time it is wanted; another procedure's or
;;; macro's from its own string. A name is looked up as a form's head is
;;; understood: special form, then macro, then the variable's value. A
;;; built-in is a name still bound to the runtime's own value, so a
;;; redefined car answers its own documentation, or #f.

(define %builtin-docs #f)   ; name -> #(category kind documentation), once read

(define (%builtin-doc name)
  ;; name's entry in /lib/documentation.lisp, or #f: none, or no file.
  (if (not %builtin-docs) (%read-builtin-docs! "/lib/documentation.lisp"))
  (hash-table-ref/default %builtin-docs (%symbol->string name) #f))

(define (%read-builtin-docs! path)
  ;; An entry is (name category kind call-form description), and its
  ;; documentation the call form, a newline and the description; a later
  ;; entry for a name replaces an earlier one.
  (set! %builtin-docs (make-hash-table equal?))
  (if (file-exists? path)
      (call-with-input-file path
        (lambda (port)
          (let loop ((form (read port)))
            (if (not (eof-object? form))
                (begin
                  (if (if (%pair? form) (not (%eq? (%car form) 'categories)) #f)
                      (let ((parts (list->vector form)))
                        (hash-table-set! %builtin-docs (%symbol->string (%vector-ref parts 0))
                                         (vector (%vector-ref parts 1) (%vector-ref parts 2)
                                                 (string-append (%vector-ref parts 3) "\n"
                                                                (%vector-ref parts 4))))))
                  (loop (read port)))))))))

(define (%runtime-own? name value)
  ;; Whether value is what the runtime itself binds name to.
  (if (not %cells) (%index-cells!))
  (let ((own (hash-table-ref/default %cells (string-append "%runtime." (%symbol->string name)) #f)))
    (if own (%eq? (%cell-value own) value) #f)))

(define (%global-value name)
  ;; name's value in the session, or the unbound marker.
  (if (not %cells) (%index-cells!))
  (let ((cell (hash-table-ref/default %cells (%symbol->string name) #f)))
    (if cell
        (%cell-value cell)
        (let ((own (hash-table-ref/default %cells (string-append "%runtime." (%symbol->string name)) #f)))
          (if own (%cell-value own) (%unbound))))))

(define (%procedure-builtin-doc p)
  ;; p's entry in /lib/documentation.lisp when it is a built-in, or #f.
  (let ((name (%procedure-name p)))
    (if (if (%symbol? name) (%runtime-own? name p) #f) (%builtin-doc name) #f)))

(define (%documentation-of who x)
  ;; (kind category documentation) of what x means, kind function or
  ;; variable; or #f when it has none.
  (if (%procedure? x)
      (let ((text (procedure-documentation x)) (entry (%procedure-builtin-doc x)))
        (if text (list 'function (if entry (%vector-ref entry 0) #f) text) #f))
      (let* ((name (%symbol who x)) (syntax (if %syntax-query (%syntax-query name) #f)))
        (cond ((%eq? syntax 'special)
               (let ((entry (%builtin-doc name)))
                 (if entry (list 'function (%vector-ref entry 0) (%vector-ref entry 2)) #f)))
              ((%pair? syntax) (if (%cdr syntax) (list 'function #f (%cdr syntax)) #f))
              (else
               (let ((value (%global-value name)))
                 (cond ((%eq? value (%unbound)) #f)
                       ((%procedure? value) (%documentation-of who value))
                       (else
                        (let ((entry (if (%runtime-own? name value) (%builtin-doc name) #f)))
                          (if entry (list 'variable (%vector-ref entry 0) (%vector-ref entry 2)) #f))))))))))

(define %documentation-types '(t function variable compiler-macro method-combination setf structure type))

(define (documentation x . doc-type)
  ;; Common Lisp's doc-type says which meaning of the name: function for a
  ;; special form, a macro or a procedure, variable for a variable's value,
  ;; t (or none) for either. A procedure may stand for its name.
  (let ((wanted (if (%pair? doc-type) (%symbol "documentation" (%car doc-type)) 't)))
    (if (not (memq wanted %documentation-types))
        (%fail (string-append "documentation: not a documentation type: " (%symbol->string wanted))))
    (let ((doc (%documentation-of "documentation" x)))
      (if (if doc (if (%eq? wanted 't) #t (%eq? wanted (%car doc))) #f) (%car (%cdr (%cdr doc))) #f))))

(define (documentation-category x)
  (let ((doc (%documentation-of "documentation-category" x)))
    (if doc (%car (%cdr doc)) #f)))

(define (%no-compiler who)
  (%raise-error 'LispCompileError (string-append who ": the compiler is not in the runtime") '()))

(define (eval form . environment)
  (%optional "eval" environment 1 2)
  (if (not %eval-compiler) (%no-compiler "eval"))
  (let ((saved %line-value))
    (set! %line-value (if #f #f))
    (%link-module (%eval-compiler form))
    (let ((value %line-value))
      (set! %line-value saved)
      value)))

(define (%link-module bytes)
  (let* ((bytes (if (%vector? bytes) bytes (list->vector bytes)))
         (n (%vector-length bytes))
         (end (%fx+ %module-at n))
         (have (%fx* (%memory-pages) 65536)))
    (if (%fx< have end) (%memory-grow (%fx+ 1 (%fx-quotient (%fx- end have) 65536))))
    (let loop ((i 0))
      (if (%fx< i n)
          (begin (%store-byte (%fx+ %module-at i) (%vector-ref bytes i)) (loop (%fx+ i 1)))))
    (let ((status (%link-at %module-at n)))
      (if (not (%eq? status 0))
          (%fail (string-append "the host could not link the module: status " (number->string status)))))))

;;; ------------------------------------------------------ the session's modules
;;;
;;; Every module linked into the session, in the order it was linked, which an
;;; image carries: a procedure is written as its module's place in this list,
;;; its place in that module's codes, and what it captured (docs/runtime.md,
;;; "Images"). Each module says it is linked from the top of its run, with its
;;; codes and its stamp. The runtime's and the compiler's carry no bytes: every
;;; session has them, and an image names them by their stamps.

(define %modules '())        ; newest first: #(codes stamp bytes docs), bytes a byte string or #f
(define %linking-bytes #f)   ; the bytes of the module being linked, as a byte string
(define %relinking? #f)      ; whether a restore is linking modules again, to link and not run

(define (%module-linked codes stamp docs)
  ;; From the top of a module's run: it is linked. Answers whether to run it.
  ;; docs are its documented procedures, (place . documentation), a place
  ;; being a procedure's index in codes.
  (set! %modules (%cons (vector codes stamp %linking-bytes docs) %modules))
  (set! %linking-bytes #f)
  (not %relinking?))

(define (%link-at at count)
  ;; The count bytes at at, a module, linked and run by the host (run_module,
  ;; 17); answers its status. The session keeps the bytes, for an image.
  (set! %linking-bytes (%memory-byte-string at count))
  (let ((status (%syscall 17 at count 0 0)))
    (set! %linking-bytes #f)
    status))

(define (%memory-byte-string at count)
  ;; The count bytes at at, as a string of characters 0 to 255.
  (let ((s (make-string count)))
    (let loop ((i 0))
      (if (%fx< i count)
          (begin (string-set! s i (integer->char (%load-byte (%fx+ at i)))) (loop (%fx+ i 1)))))
    s))

;;; -------------------------------------------------------- a session's cells
;;;
;;; A line links to the session's cells by name: its prologue asks
;;; %session-cell for each, with the name as a string. The runtime's own cells
;;; are in the table its start filled, %session-cell's first; the cells lines
;;; make are kept here beside them. A public name the runtime defines is a new
;;; cell set from the runtime's own value the first time a line names it, so
;;; a line that redefines car changes its own, as a whole program's does.

(define %cells #f)   ; name -> cell, every cell of the session, once a line links

(define (%session-cell name)
  (if (not %cells) (%index-cells!))
  (let ((cell (hash-table-ref/default %cells name #f)))
    (if cell
        cell
        (let* ((private (hash-table-ref/default %cells (string-append "%runtime." name) #f))
               (cell (%make-cell (if private (%cell-value private) (%unbound)) (string->symbol name))))
          (hash-table-set! %cells name cell)
          cell))))

(define (%index-cells!)
  (set! %cells (make-hash-table equal?))
  (let ((n (%table-size)))
    (let loop ((i 0))
      (if (%fx< i n)
          (let ((cell (%table-cell i)))
            (hash-table-set! %cells (%symbol->string (%cell-name cell)) cell)
             (loop (%fx+ i 1)))))))

(define (%with-source-session thunk)
  ;; Tooling declarations get private public cells. Runtime/compiler cells stay
  ;; canonical; metadata never installs helpers into the caller's namespace.
  ;; Values are not deep-copied: arbitrary macros still require an isolated VM.
  (if (not %cells) (%index-cells!))
  (let ((saved %cells) (cells (make-hash-table equal?)))
    (hash-table-walk
     saved
     (lambda (name cell)
       (hash-table-set! cells name
                        (if (and (>= (string-length name) 9) (string=? (substring name 0 9) "%runtime."))
                            cell (%make-cell (%cell-value cell) (%cell-name cell))))))
    (%protect (lambda () (set! %cells cells) (thunk))
              (lambda () (set! %cells saved)))))

(define *env* (make-hash-table eq?))
(hash-table-set! *env* 'tab-width 8)
(hash-table-set! *env* 'bitmap-limit 64)
(set! %env-table *env*)

(define (%env-symbol-ref/default env key fallback)
  ;; Host settings have exact symbol keys. Rendering must not invoke a caller's
  ;; hash-table equality procedure (even through console getState/flush).
  (if (%table? env)
      (let* ((data (%table-data env)) (entries (%vector-ref data 2)) (n (%vector-ref data 3)))
        (let loop ((i 0))
          (if (%fx< i n)
              (let ((entry (%vector-ref entries i)))
                (if (and entry (%eq? (%vector-ref entry 0) key))
                    (%vector-ref entry 1) (loop (%fx+ i 1))))
              fallback)))
      fallback))
(define (%sync-environment)
  ;; A public *env* is a session value, not the runtime's private binding.
  ;; Invalid or missing tab-width falls back to eight, leaving the table alone.
  (let* ((cell (if %cells (hash-table-ref/default %cells "*env*" #f) #f))
         (env (if cell (%cell-value cell) *env*))
         (value (%env-symbol-ref/default env 'tab-width 8))
         (width (if (and (integer? value) (exact? value) (> value 0)) (min value 1073741823) 8)))
    (set! %env-table env)
    (if (not (= width %env-width))
        (begin
          (%flush)
          (set! %env-width width)
          (%syscall 26 width 0 0 0)))))

;;; ---------------------------------------------------------------- the REPL
;;;
;;; cog-lisp's REPL, as the reference evaluator's prompt (src/cog/kernel.js)
;;; runs it: `> ' only when no datum is open; each datum run as soon as it is
;;; complete, inside an abort restart; its value written unless unspecified;
;;; a failure printed as `error: ...' with the restarts that were active where
;;; it was raised, innermost first. A read error drops what was typed.
;;;
;;; The host hands the REPL a line at a time through the module's repl export
;;; (TODO.md, E7). Until the compiler runs in the runtime (E6), a datum is
;;; compiled by the host: the REPL stages its text and makes syscall 2, link,
;;; and the host compiles it as a line module, links it, and runs it. The
;;; line's value comes back in %line-value, and what it raises reaches the
;;; REPL's handler through the host's frames.

(define %line-value (if #f #f))   ; what the last line linked answered
(define %repl-buffer "")          ; typed text not yet run: a datum left open
(define %repl-abort #f)           ; the REPL's own abort restart, while a datum runs
(define %level 0)                 ; the break level the REPL reads at; 0 at the top
(define %presentation-choice #f) ; transient REPL-owned accepted transfer only
(define %presentation-levels '()) ; restart identities and their originating break
(define %presentation-owned '()) ; only debugger-owned abort/interrupt continue
(define %report-styles '())       ; bounded transient native-trap recovery, not image state
(define %report-recovering? #f)
(define (%with-debug-restart role thunk)
  (let ((saved %presentation-owned))
    (%protect
     (lambda ()
       (if (< (length saved) 256)
           (set! %presentation-owned (cons (cons (%find-restart role) role) saved)))
       (thunk))
     (lambda () (set! %presentation-owned saved)))))
(define (%presentation-current)
  (let ((env (%cell-value (%session-cell "*env*"))))
    (if (%table? env)
        (let* ((data (%table-data env)) (entries (%vector-ref data 2)) (n (%vector-ref data 3)))
          (let loop ((i 0))
            (if (< i n)
                (let ((entry (%vector-ref entries i)))
                  (if (and entry (%eq? (%vector-ref entry 0) 'presentation))
                      (%vector-ref entry 1) (loop (+ i 1))))
                #f))) #f)))
(define (%presentation-install! settings)
  (let ((env (%table "set-console-presentation!" (%cell-value (%session-cell "*env*")))))
    (if settings (%table-put! env 'presentation settings) (%table-delete! env 'presentation)))
  (if #f #f))
(define (%restore-report-style saved)
  ;; Each restoration is independent: a refused color setter must not prevent
  ;; inverse restoration. No full state packet can rewind the caret.
  (guard (e (#t #f))
    (%console-call "report" 5 (vector-copy saved 8 16)) (console-flush))
  (guard (e (#t #f))
    (%console-call "report" 7 (vector-copy saved 16 20)) (console-flush)))
(define (%recover-report-style)
  (let loop ((xs %report-styles) (saved #f))
    (if (pair? xs) (loop (cdr xs) (car xs))
        (if saved
            (%protect
             (lambda () (set! %report-recovering? #t) (%restore-report-style saved))
             (lambda () (set! %report-recovering? #f)))))))
(define (%with-system-style role emit)
  ;; Styling failures never re-enter the debugger or repeat the report. Emit
  ;; once, after setup, restoring only colors/inverse, never the stream caret.
  (let ((output %output) (target %console-target) (saved #f) (styled? #f) (styles %report-styles))
    (%protect
     (lambda ()
       (set! %output %console) (set! %console-target -1)
       (guard (e (#t #f)) (console-flush))
       (let ((settings (%presentation-normalize (%presentation-current))))
         (if (cdr (assq 'diagnostics settings))
             (begin
               (set! saved (guard (e (#t #f)) (%console-call "report" 12 (make-vector 32 0))))
               (if (>= (length styles) 32) (set! saved #f))
               (if saved
                   (begin
                     (set! %report-styles (cons saved styles))
                     (guard (e (#t (%restore-report-style saved) #f))
                       (let* ((colors (vector-copy saved 8 16))
                              (inverse (%console-u32 saved 16))
                              (effective (if (= inverse 0) colors
                                             (vector-append (vector-copy colors 4 8) (vector-copy colors 0 4))))
                              (backdrop (if %prompt-backdrop-getter
                                            (guard (e (#t #f)) (%prompt-backdrop-getter)) #f))
                              (accent (%presentation-color role (%prompt-background-light? effective backdrop) settings)))
                         (if accent
                             (begin
                               (%console-call "report" 7 #(0 0 0 0))
                               (%console-call "report" 5
                                              (vector-append (%console-color-bytes "report" accent)
                                                             (vector-copy effective 4 8)))
                               (console-flush)
                               (set! styled? #t))))))))))
       ;; Optional success notices are omitted on a reporting fallback.
       (if (or styled? (not (memq role '(abort continue)))) (emit)))
     (lambda ()
       (if saved (%restore-report-style saved))
       (set! %report-styles styles)
       (set! %output output) (set! %console-target target)))))
(define (%system-span role text)
  (%with-system-style role (lambda () (display text))))
(define (%accepted-restart restart)
  ;; Called only at a restart target, after cleanup/transfer actually reached
  ;; it. An application's invoke-restart never installs this identity marker.
  (let ((choice %presentation-choice))
    (set! %presentation-choice #f)
    (if (and choice (%eq? restart (vector-ref choice 0)))
        (let ((role (vector-ref choice 1)))
          (if (and (memq role '(abort continue))
                   (cdr (assq 'restart-status (%presentation-normalize (%presentation-current)))))
              (guard (e (#t #f))
                (%system-span role
                              (string-append (if (eq? role 'abort) "aborted break " "continued break ")
                                             (number->string (vector-ref choice 2)) "\n"))))))))

;; Host metadata is private runtime state, never part of the serialized public
;; environment. Restore leaves it alone; a new VM starts with an honest label.
(define %prompt-home-cache "home")
;; F2 owns %console-backdrop-color. Capture its protected boot binding once,
;; before user init; missing capability stays false even if a user later defines
;; a similarly named session procedure. Neither this cache nor home metadata is
;; restored from an image.
(define %prompt-backdrop-getter #f)
(define (%prompt-home-source) (string-copy %prompt-home-cache))
(define (%set-prompt-home-source! source)
  (if (not (string? source)) (%type-error "%set-prompt-home-source!" "not a string" source))
  (set! %prompt-home-cache (string-copy source))
  (if #f #f))
(define (%prompt-home-source-entry address length)
  ;; A reentrant host bridge, not a REPL reset or a session-cell lookup.
  (%set-prompt-home-source! (%memory-utf8 address length))
  0)
(define (%prompt-symbols-entry address length)
  ;; Protected host acquisition: inspect private storage, never call a session
  ;; procedure, macro, hash equality or discovery hook. Stream small UTF-8
  ;; pieces into the worker locally; this private read_line signal never reaches
  ;; the terminal host and never arms an editor. No snapshot is image state.
  (let ((scanned 0) (sent 0) (budget 65536))
    (define (send name)
      (if (and (string? name) (> (string-length name) 0))
          (let* ((name (if (and (>= (string-length name) 9)
                                (string=? (substring name 0 9) "%runtime."))
                           (substring name 9 (string-length name)) name))
                 (n (string-length name)))
            (if (and (> n 0) (<= n 128) (< sent 2048)
                     (not (char=? (string-ref name 0) #\%)))
                (let* ((bytes (%stage-utf8 name %line-at)) (room (+ bytes 1)))
                  (if (<= room budget)
                      (begin
                        (set! sent (+ sent 1)) (set! budget (- budget room))
                        (%syscall 6 %line-at bytes -5 0))
                      (%syscall 6 %line-at -1 -5 0)))))))
    (define (names entries associations?)
      (let loop ((entries entries))
        (if (and (%pair? entries) (< scanned 8192) (< sent 2048))
            (begin
              (set! scanned (+ scanned 1))
              (let ((entry (%car entries)))
                (if associations? (if (%pair? entry) (set! entry (%car entry))))
                (if (%symbol? entry) (send (%symbol->string entry))))
              (loop (%cdr entries))))))
    (if (and %cells (not (%repl-open?)))
        (let* ((data (%table-data %cells)) (entries (%vector-ref data 2)) (n (%vector-ref data 3)))
          (let loop ((i 0))
            (if (and (< i n) (< scanned 8192) (< sent 2048))
                (begin
                  (set! scanned (+ scanned 1))
                  (let ((entry (%vector-ref entries i)))
                    (if entry
                        (let ((name (%vector-ref entry 0)) (cell (%vector-ref entry 1)))
                          (if (not (%eq? (%cell-value cell) (%unbound))) (send name))
                          (cond ((or (string=? name "%runtime.%live-macros")
                                     (string=? name "%runtime.%special-forms"))
                                 (names (%cell-value cell) #t))
                                ((string=? name "%runtime.%derived-forms")
                                 (names (%cell-value cell) #f))))))
                  (loop (+ i 1)))))))
    (if (or (>= scanned 8192) (>= sent 2048)) (%syscall 6 %line-at -1 -5 0))
    0))
(define (%prompt-presentation-entry address length)
  ;; Separate worker-local capture; preserve reentrant VM frames as the symbols
  ;; bridge does. The unread prefix is bounded before JSON allocation.
  (let* ((prefix (if (<= (string-length %repl-buffer) 8192) %repl-buffer
                     (make-string 8193 #\space)))
         (backdrop (if %prompt-backdrop-getter (guard (e (#t #f)) (%prompt-backdrop-getter)) #f))
         (wire (%presentation-wire prefix backdrop))
         (n (string-length wire)))
    ;; Keep every UTF-8 piece inside the existing line scratch area. A long
    ;; continuation must not overwrite a suspended file/binary operation's
    ;; staging memory. These calls are captured locally, never Host reads.
    (let loop ((at 0))
      (if (< at n)
          (let* ((end (min n (+ at 256)))
                 (size (%stage-utf8 (substring wire at end) %line-at)))
            (%syscall 6 %line-at size -6 0)
            (loop end)))))
  0)
(define (%prompt-current-settings)
  (let ((env (%cell-value (%session-cell "*env*"))))
    ;; Read symbol identity directly, never apply a table's equality procedure
    ;; while rendering. The table's entry array has no user-controlled spine.
    (if (%table? env)
        (let* ((data (%table-data env)) (entries (%vector-ref data 2)) (n (%vector-ref data 3)))
          (let loop ((i 0))
            (if (%fx< i n)
                (let ((entry (%vector-ref entries i)))
                  (if (and entry (%eq? (%vector-ref entry 0) 'prompt)) (%vector-ref entry 1) (loop (%fx+ i 1))))
                #f)))
        #f)))

;; A protected, shallow debugger snapshot. It never evaluates a session
;; procedure, invokes an equality callback, recursively prints a user graph,
;; resets the VM or changes terminal/input ownership. Only the worker's private
;; capture consumes stop=-7. These values are transient, never image state.
(define (%debug-prefix text limit)
  (if (> (string-length text) limit) (string-append (substring text 0 limit) "...") text))
(define (%debug-json text)
  (with-output-to-string
    (lambda ()
      (%put-code 34)
      (let loop ((i 0))
        (if (< i (string-length text))
            (let ((code (char->integer (string-ref text i))))
              (cond ((= code 34) (%put-string "\\\""))
                    ((= code 92) (%put-string "\\\\"))
                    ((< code 32)
                     (%put-string "\\u00")
                     (%put-code (char->integer (string-ref %hex-digits (quotient code 16))))
                     (%put-code (char->integer (string-ref %hex-digits (modulo code 16)))))
                    (else (%put-code code)))
              (loop (+ i 1)))))
      (%put-code 34))))
(define (%debug-kind value)
  (cond ((%eq? value (if #f #f)) "unspecified")
        ((%fixnum? value) "integer") ((%float? value) "float")
        ((%bignum? value) "integer") ((%ratio? value) "ratio")
        ((%string? value) "string") ((%symbol? value) "symbol")
        ((%char? value) "character") ((boolean? value) "boolean")
        ((null? value) "list") ((%pair? value) "pair")
        ((%vector? value) "vector") ((%record? value) "record") ((%table? value) "hash-table")
        ((procedure? value) "procedure") ((%port? value) "port") (else "value")))
(define (%debug-value value)
  (cond ((%eq? value (if #f #f)) "#<unspecified>")
        ((or (%fixnum? value) (%float? value)) (number->string value))
        ((%string? value) (with-output-to-string (lambda () (%write-string (%debug-prefix value 160)))))
        ((%symbol? value) (%debug-prefix (%symbol->string value) 160))
        ((%char? value) (string-append "#\\x" (number->string (%char->integer value) 16)))
        ((%eq? value #f) "#f") ((%eq? value #t) "#t") ((null? value) "()")
        ((%vector? value) (string-append "#<vector " (number->string (vector-length value)) ">"))
        (else (string-append "#<" (%debug-kind value) ">"))))
(define (%debug-find-cell name)
  (and (%table? %cells)
       (let* ((data (%table-data %cells)) (entries (%vector-ref data 2))
              (n (min (%vector-ref data 3) 8192)))
         (let loop ((i 0))
           (and (< i n)
                (let ((entry (%vector-ref entries i)))
                  (if (and entry (%string-same? (%vector-ref entry 0) name))
                      (%vector-ref entry 1) (loop (+ i 1)))))))))
(define (%debugger-snapshot-entry address length)
  (let ((variables '()) (frames '()) (restarts '()) (count 0)
        (level (if (and (%fixnum? %level) (<= 0 %level 256)) %level 0)))
    (if (%table? %cells)
        (let* ((data (%table-data %cells)) (entries (%vector-ref data 2))
               (n (min (%vector-ref data 3) 8192)))
          (let loop ((i 0))
            (if (and (< i n) (< count 64))
                (begin
                  (let ((entry (%vector-ref entries i)))
                    (if entry
                        (let* ((name (%vector-ref entry 0)) (cell (%vector-ref entry 1))
                               (value (%cell-value cell)))
                          (if (and (string? name) (<= 1 (string-length name) 128)
                                   (not (char=? (string-ref name 0) #\%))
                                   (not (%eq? value (%unbound))))
                              (let ((original (%debug-find-cell (string-append "%runtime." name))))
                                (if (or (not original) (not (%eq? value (%cell-value original))))
                                    (begin
                                      (set! count (+ count 1))
                                      (set! variables
                                            (cons (string-append "{\"name\":" (%debug-json name)
                                                                 ",\"type\":" (%debug-json (%debug-kind value))
                                                                 ",\"value\":" (%debug-json (%debug-value value)) "}")
                                                  variables)))))))))
                  (loop (+ i 1)))))))
    (let loop ((paths %load-paths) (n 0))
      (if (and (pair? paths) (< n 32))
          (begin (if (string? (car paths)) (set! frames (cons (%debug-json (%debug-prefix (car paths) 256)) frames)))
                 (loop (cdr paths) (+ n 1)))))
    (let loop ((items %restarts) (n 0))
      (if (and (pair? items) (< n 64))
          (begin
            (let ((item (car items)))
              (if (and (%restart? item) (%restart-active? item))
                  (set! restarts (cons (%debug-json (%debug-prefix (%symbol->string (%restart-name item)) 128)) restarts))))
            (loop (cdr items) (+ n 1)))))
    (let* ((wire (string-append "{\"version\":1,\"level\":" (number->string level)
                               ",\"frames\":[" (string-join (reverse frames) ",")
                               "],\"restarts\":[" (string-join (reverse restarts) ",")
                               "],\"variables\":[" (string-join (reverse variables) ",")
                               "],\"truncated\":" (if (= count 64) "true" "false")
                               ",\"condition\":" (if (%condition? %debugger-condition)
                                                     (string-append "{\"kind\":" (%debug-json (%debug-prefix (%symbol->string (%condition-kind %debugger-condition)) 128))
                                                                    ",\"message\":" (%debug-json (if (%string? (%condition-message %debugger-condition))
                                                                                                  (%debug-prefix (%condition-message %debugger-condition) 256) "<condition>")) "}")
                                                     "null")
                               ",\"result\":{\"type\":" (%debug-json (%debug-kind %line-value))
                               ",\"value\":" (%debug-json (%debug-value %line-value)) "}}"))
           (n (string-length wire)))
      (let loop ((at 0))
        (if (< at n)
            (let* ((end (min n (+ at 256))) (size (%stage-utf8 (substring wire at end) %line-at)))
              (%syscall 6 %line-at size -7 0)
              (loop end)))))
    0))
(define (%prompt-install-settings! settings)
  (hash-table-set! (%cell-value (%session-cell "*env*")) 'prompt settings)
  (if #f #f))

(define (%prompt-path capacity)
  ;; A bounded, unambiguous cell spelling, never terminal control text. Keep the
  ;; end of long paths so the current folder remains useful.
  (let* ((n (string-length %cwd))
         (short? (> n capacity))
         (start (if short? (- n (- capacity 3)) 0))
         (out (make-string (if short? capacity n) #\?)))
    (if short? (begin (string-set! out 0 #\.) (string-set! out 1 #\.) (string-set! out 2 #\.)))
    (let loop ((i start) (j (if short? 3 0)))
      (if (< i n)
          (let* ((ch (string-ref %cwd i)) (code (char->integer ch)))
            (string-set! out j (if (and (<= 32 code 126) (not (or (= code 91) (= code 93)))) ch #\?))
            (loop (+ i 1) (+ j 1)))))
    out))

(define (%prompt-write-plan plan saved)
  (if saved
      (let ((colors (vector-copy saved 8 16)) (inverse (vector-copy saved 16 20)))
        (%protect
         (lambda ()
           (%console-call "prompt" 7 #(0 0 0 0))
           (for-each
            (lambda (segment)
              (if (> (string-length (vector-ref segment 0)) 0)
                  (begin
                    (%console-call "prompt" 5
                                   (vector-append
                                    (if (vector-ref segment 1) (%console-color-bytes "prompt" (vector-ref segment 1))
                                        (vector-copy colors 0 4))
                                    (if (vector-ref segment 2) (%console-color-bytes "prompt" (vector-ref segment 2))
                                        (vector-copy colors 4 8))))
                    (display (vector-ref segment 0)))))
            plan))
         (lambda ()
           (%console-call "prompt" 5 colors) (%console-call "prompt" 7 inverse) (console-flush))))
      (for-each (lambda (segment) (display (vector-ref segment 0))) plan)))

(define (%prompt level)
  ;; Always the default console, even at a break inside redirected output.
  ;; Save only presentation: restoring a full console scope would rewind the
  ;; caret over the prompt. Failed capability queries keep headless REPLs plain.
  (let ((output %output) (target %console-target))
    (%protect
     (lambda ()
       (set! %output %console) (set! %console-target -1)
       (let* ((marker (if (= level 0) "> " (string-append (number->string level) "> ")))
               (saved (guard (e (#t #f)) (%console-call "prompt" 12 (make-vector 32 0))))
               (settings (%prompt-current-settings))
               (plan (if settings
                         (%prompt-plan settings %cwd (%prompt-home-source)
                                        (if saved
                                            (let ((width (%console-u32 saved 28)))
                                              (if (> width 0) (max 0 (min 80 (- width (modulo (%console-u32 saved 0) width) 1))) 0))
                                            #f)
                                       level) #f)))
         (cond (plan (%prompt-write-plan plan saved))
               (saved
             (let* ((width (%console-u32 saved 28))
                    (column (%console-u32 saved 0))
                     (room (if (> width 0) (min 32 (- width (modulo column width) 1)) 0))
                    (capacity (- room (+ 2 (string-length marker))))
                    (path (if (or (>= capacity 4) (>= capacity (string-length %cwd)))
                              (%prompt-path capacity) ""))
                    (label (if (> (string-length path) 0) (string-append "[" path "]" marker) marker))
                    (colors (vector-copy saved 8 16))
                    (inverse (vector-copy saved 16 20))
                    (backdrop (if (and (not (= (vector-ref colors 7) 255)) %prompt-backdrop-getter)
                                  (guard (e (#t #f)) (%prompt-backdrop-getter)) #f))
                    (light? (%prompt-background-light? colors backdrop))
                    (accent (vector-append
                             (if light? (if (= level 0) #(0 0 170 255) #(170 0 0 255))
                                 (if (= level 0) #(85 255 255 255) #(255 255 85 255)))
                             (vector-copy colors 4 8))))
               (%protect
                (lambda ()
                  (%console-call "prompt" 7 #(0 0 0 0))
                  (%console-call "prompt" 5 accent)
                  (display label))
                (lambda ()
                  (%console-call "prompt" 5 colors)
                  (%console-call "prompt" 7 inverse)
                   (console-flush)))))
               (else (display marker)))))
     (lambda () (set! %output output) (set! %console-target target)))))

(define (%run-script address length)
  ;; Fresh VM entry only. The host supplies one *data* list, never source to eval.
  ;; Existing run-file owns directory selection, compilation and main frames.
  (set! %script-arguments (read (%input-port (%memory-utf8 address length))))
  (set! %stdin (%open-terminal "stdin" "/dev/stdin" 1))
  (set! %output (%open-terminal "stdout" "/dev/stdout" 2))
  (set! %standard-error (%open-terminal "stderr" "/dev/stderr" 2))
  (%note-boot-objects!)
  (%cell-set! (%session-cell "*env*") (make-hash-table eq?))
  (hash-table-set! (%cell-value (%session-cell "*env*")) 'bitmap-limit 64)
  (guard (e (#t (display (condition-report e) %standard-error)
                (newline %standard-error) 1))
    (change-directory "/home")
    (for-each (lambda (name) (load (string-append "/bin/" name))) (directory-list "/bin"))
    (run-file (car %script-arguments))
    (console-flush)
    0))

(define (%repl-line address length)
  ;; The repl export: a typed line, staged at address, added to the datum
  ;; left open and every complete datum run; a negative length starts the
  ;; REPL instead. -1 starts it bare; -1 - n first loads the boot file whose
  ;; path is the n bytes at address, when it is there, as E3's prompt loads
  ;; /etc/init.lisp. Answers 1 when a datum is left open, and 0 after
  ;; printing the prompt. The header above it all is the host's, from the
  ;; app's own config: the runtime names no app.
  (cond ((%eq? length -1048576) (%repl-boot "/home/init.lisp"))
        ((%fx< length 0)
             (set! %prompt-backdrop-getter
                   (guard (e (#t #f))
                     (if (procedure? %console-backdrop-color) %console-backdrop-color #f)))
             (%note-boot-objects!)
             ;; A fresh public table must not serialize as a mutable boot object.
             (%cell-set! (%session-cell "*env*") (make-hash-table eq?))
             (%sync-environment)
             (hash-table-set! (%cell-value (%session-cell "*env*")) 'tab-width 8)
             (hash-table-set! (%cell-value (%session-cell "*env*")) 'bitmap-limit 64)
             (if (%fx< length -1) (%repl-boot (%memory-utf8 address (%fx- -1 length)))))
         (else
          (set! %repl-buffer (string-append %repl-buffer (%memory-utf8 address length) (string #\newline)))
         (%repl-run %repl-eval)))
  (if (%repl-open?) 1 (begin (%prompt 0) 0)))

;; The boot file loads as a line would, so what it prints and what it raises
;; is reported as a typed line's, and the prompt comes after.
(define (%repl-boot path)
  (let ((quoted (with-output-to-string (lambda () (write path)))))
    (%repl-eval (string-append "(if (file-exists? " quoted ") (begin (load " quoted ") (if #f #f)))"))))

(define (%repl-open?)
  ;; Whether the buffer holds anything but blanks: a datum left open.
  (let ((n (%string-length %repl-buffer)))
    (let loop ((i 0))
      (cond ((%eq? i n) #f)
            ((%space-at? %repl-buffer i) (loop (%fx+ i 1)))
            (else #t)))))

(define %repl-incomplete (%cons 'incomplete '()))
(define %repl-unreadable (%cons 'unreadable '()))

(define (%repl-run run)
  ;; Every complete datum at the front of the buffer, in turn, its text
  ;; handed to run.
  (let* ((port (%input-port %repl-buffer))
         (datum (guard (e (#t
                           (if (if (read-error? e) (%incomplete-read? e) #f)
                               %repl-incomplete
                               (begin (%report-error e) %repl-unreadable))))
                  (read port))))
    (cond ((%eq? datum %repl-incomplete) #f)
          ((if (%eq? datum %repl-unreadable) #t (eof-object? datum)) (set! %repl-buffer ""))
          (else
           (let ((end (%cdr (%port-data port))))
             (run (%substring %repl-buffer 0 end))
             (%sync-environment)
             (set! %repl-buffer (%substring %repl-buffer end (%string-length %repl-buffer)))
             (%repl-run run))))))

(define (%incomplete-read? c)
  ;; Whether a read error says the input stopped inside a datum, which the
  ;; next line may finish, as the reference evaluator's reader marks it.
  (let ((m (condition-report c)))
    (if (string-prefix? "unexpected end of input" m) #t (string-prefix? "unterminated" m))))

(define (%repl-eval text)
  ;; One datum's text: compiled, linked and run inside the REPL's abort
  ;; restart, under the handler that reports what nothing else handles.
  (set! %line-value (if #f #f))
  (if (restart-case
          (begin
            (set! %repl-abort (find-restart 'abort))
             (with-exception-handler %repl-failed
               (lambda ()
                 (%with-debug-restart 'abort (lambda () (%link-line text) (console-flush) #t)))))
        (abort () #f))
      (%repl-result %line-value)))

(define (%repl-result value)
  ;; Only a successful interactive result changes the public last-result
  ;; cell. Unspecified results, errors and intermediate eval/load values do not.
  (if (not (%eq? value (if #f #f)))
      (begin
        (%cell-set! (%session-cell "_") value)
        (write value)
        (newline))))

(define (%repl-failed c)
  ;; The REPL's handler, the outermost: the error, then the break loop where
  ;; it was raised.
  (set! %presentation-choice #f)
  (let ((saved %debugger-condition))
    (%protect (lambda () (set! %debugger-condition c) (%break (lambda () (%report-error c))))
              (lambda () (set! %debugger-condition saved)))))

(define %debugger-condition #f)

(define (%show-restarts restarts numbered?)
  ;; The restarts on offer on a line of their own, numbered at a break.
  (if (%pair? restarts)
      (%with-system-style
       'restart
       (lambda ()
          (display "restarts:")
          (let loop ((rs restarts) (i 0))
            (if (%pair? rs)
                (begin (display " ")
                       (if numbered? (begin (display "[") (display i) (display "] ")))
                       (display (restart-name (%car rs)))
                       (loop (%cdr rs) (%fx+ i 1)))))
          (newline)))))

;;; ---------------------------------------------------------- the break loop
;;;
;;; As Common Lisp's debugger, and cog-lisp's at a console: an error no
;;; handler took, or Ctrl+C, opens a REPL nested where the computation stands,
;;; with the stack still live for its restarts. Its prompt shows its level,
;;; `1> '. It lists the restarts on offer by number; a number or a restart's
;;; name chooses one, and anything else runs as at the top. Each datum, at
;;; any level, runs inside an abort restart back to its level's reader, the
;;; innermost command level, as the standard's ABORT restart has it. So
;;; (abort) in a form typed at a break ends that form, and a deeper break
;;; lists the abort back to each level above it, innermost first.
;;; Where the console gives no lines, as when input is piped, there is no
;;; break: the restarts are listed and the REPL goes back to its prompt, as
;;; cog-lisp's does.

(define %line-at 8192)            ; where a line read at a break is staged

(define (%break report)
  ;; Report, then the break loop here, until a restart leaves it. What it
  ;; changes is put back however it is left.
  ;; A fuel interrupt may arrive inside %console-call's byte-staging/copy loop.
  ;; Debugger presentation and input-mode controls use the same fixed scratch
  ;; window. Preserve it before ANY reporting, restoring on continue or unwind;
  ;; otherwise the suspended control resumes with a corrupted packet prefix.
  ;; This is transient memory only, not a replay, fd reset or extra syscall.
  (let ((output %output) (level %level) (buffer %repl-buffer) (levels %presentation-levels)
        (console-scratch (%bytes-at %console-at 3072)))
    (%protect
     (lambda ()
       (set! %output %console)
       (report)
        (let ((offered (compute-restarts)))
          (for-each
           (lambda (restart)
             (if (and (assq restart %presentation-owned)
                      (< (length %presentation-levels) 256)
                      (not (assq restart %presentation-levels)))
                 (set! %presentation-levels (cons (cons restart (+ level 1)) %presentation-levels))))
           offered)
         (if (%eq? (%syscall 6 %line-at 0 0 0) 0)
              (with-console-input-mode 'line
                (lambda ()
                  (%show-restarts offered #t)
                  (set! %level (%fx+ level 1))
                  (set! %repl-buffer "")
                  (%break-loop (%fx+ level 1) offered)))
             (begin
               (%show-restarts offered #f)
               (%to-top)))))
      (lambda ()
        (%stage-bytes console-scratch %console-at)
         (set! %output output) (set! %level level) (set! %repl-buffer buffer)
        (set! %presentation-levels levels)))))

(define (%to-top)
  ;; Back to the top level's prompt.
  (invoke-restart (if %repl-abort %repl-abort (%find-restart 'abort))))

(define (%break-loop level offered)
  ;; Lines read and run at this level, until a restart unwinds out of it. The
  ;; end of the console's lines returns to the top.
  (let loop ()
    (if (not (%repl-open?)) (%prompt level))
    (let ((line (%read-console-line #f)))
      (if line
          (begin
            (set! %repl-buffer (string-append %repl-buffer line (string #\newline)))
            (%repl-run (lambda (text) (%break-eval text offered)))
            (loop))
          (%to-top)))))

(define (%read-console-line let-stop)
  ;; A line typed at the console, a character per byte, as the repl export is
  ;; handed one; "" for one emptied with Escape; 'interrupted when Ctrl+C stopped
  ;; the wait, which only a program's read says it may by passing let-stop; #f
  ;; when the console gives none.
  (console-flush)
  (if (and let-stop (not (%fx< %console-fd 0)) (eq? (console-input-mode) 'raw))
      (%fail "read-line: terminal line input requires line mode"))
  (let ((count (%syscall 6 %line-at 4096 (if let-stop 1 0) 0)))
    (cond ((%fx< 0 count) (if let-stop (%memory-string %line-at count) (%memory-utf8 %line-at count)))
          ((%eq? count -2) "")
          ((if let-stop (%eq? (%syscall 24 0 0 0 0) 1) #f) 'interrupted)
          (else #f))))

(define (%break-eval text offered)
  ;; A datum typed at a break: a restart chosen by its number or its name, or
  ;; a form run as at the top, inside an abort restart back to this level's
  ;; reader.
  (let* ((datum (read (open-input-string text)))
         (chosen (%chosen datum offered)))
    (if chosen
        (let ((args (%restart-arguments chosen)))
          (if args
              (begin
                (set! %presentation-choice
                      (vector chosen
                              (let ((entry (assq chosen %presentation-owned)))
                                (if (and entry (assq chosen %presentation-levels)) (cdr entry) #f))
                              (let ((entry (assq chosen %presentation-levels)))
                                (if entry (cdr entry) %level))))
                (apply invoke-restart (%cons chosen args)))))
        (begin
          (set! %line-value (if #f #f))
          (if (restart-case
                  (with-exception-handler %repl-failed
                    (lambda ()
                      (%with-debug-restart 'abort
                        (lambda () (set! %line-value (eval datum)) (console-flush) #t))))
                (abort () #f))
              (%repl-result %line-value))))))

(define (%chosen datum offered)
  ;; The restart a datum typed at a break names: its number in the list, or
  ;; the first of that name; else #f.
  (cond ((%fixnum? datum)
         (if (if (%fx< datum 0) #f (%fx< datum (length offered))) (list-ref offered datum) #f))
        ((%symbol? datum)
         (let loop ((rs offered))
           (cond ((%eq? rs '()) #f)
                 ((%eq? (restart-name (%car rs)) datum) (%car rs))
                 (else (loop (%cdr rs))))))
        (else #f)))

(define (%restart-arguments r)
  ;; What a restart chosen at a break is invoked with: use-value and
  ;; store-value ask for a value, as Common Lisp's interactive restarts do,
  ;; and the rest take none. #f when no value came.
  (if (memq (restart-name r) '(use-value store-value))
      (begin
        (%system-span 'restart "value: ")
        (let ((line (%read-console-line #f)))
          (if line
              (guard (e (#t (%report-error e) #f))
                (list (eval (read (open-input-string line)))))
              #f)))
      '()))

;;; ------------------------------------------------- interrupts and traps
;;;
;;; Neither is a condition, so no handler sees either (docs/runtime.md,
;;; "Conditions"). Every procedure's entry counts down a fuel global, and
;;; when it is spent asks the host whether Ctrl+C was pressed (syscall 24,
;;; interrupted). When it was, %interrupt runs where the computation stands.
;;; A trap ends the call into the runtime with no Lisp code run; the host
;;; reports it through the reset export, %repl-reset.

(define (%interrupt)
  ;; The break loop, entered where the computation stands, with a continue
  ;; restart that returns here so the computation goes on, as SBCL's
  ;; interactive interrupt offers. With no abort to return to there is no
  ;; top level to enter, and the computation goes on.
  (if (and (not %report-recovering?) (%find-restart 'abort))
      (begin
      (restart-case
          (%with-debug-restart 'continue
            (lambda () (%break (lambda ()
                                  (%recover-report-style)
                                  (%system-span 'warning "error: interrupted") (newline)))))
        (continue () (if #f #f))))))

(define (%repl-reset address length)
  ;; The reset export: a trap ended the last call into the runtime, and the
  ;; host staged its words at address. What the trap skipped is put back as
  ;; the top level has it: no handlers, restarts or open datum, parameters as
  ;; they were, output to the console. After thunks between the trap and the
  ;; prompt do not run. The session's definitions stay. Answers 0 after
  ;; printing the report and the prompt.
  (for-each (lambda (frame) (%map2 (lambda (p v) (p %parameter-key 'set v)) (%car frame) (%cdr frame)))
            %parameterized)
  (set! %parameterized '())
  (set! %handlers '())
  (set! %restarts '())
  (set! %output %console)
  (set! %console-target -1)
  ;; Native traps skip dynamic-wind cleanup, too. Do not retain dead download
  ;; descriptors or response buffers behind the private binary roots.
  (for-each (lambda (entry)
              (%syscall 9 (vector-ref (cdr entry) 0) 0 0 0)
              (%set-cdr! (%port-data (car entry)) -1))
            %binary-ports)
  (set! %binary-ports '())
  ;; An engine trap skipped scoped cleanup. Return the input owner to line
  ;; mode directly, before the ordinary error barrier can report a refusal.
  (if (not (%fx< %console-fd 0))
      (begin
        (%store-byte %console-at 0) (%store-byte (+ %console-at 1) 0)
        (%store-byte (+ %console-at 2) 0) (%store-byte (+ %console-at 3) 0)
        (%syscall 27 %console-fd 24 %console-at 4)))
  (set! %load-dirs '())
  (set! %load-paths '())
  (set! %load-main '())
  (set! %equal-assumed #f)
  (set! %print-labels '())
  (set! %print-assigned '())
  (set! %repl-buffer "")
  (set! %repl-abort #f)
  (set! %presentation-choice #f)
  (set! %presentation-levels '())
  (set! %presentation-owned '())
  (set! %level 0)
  (set! %line-value (if #f #f))
  (guard (e (#t (%report-error e))) (console-flush))
  (%recover-report-style)
  (set! %report-styles '())
  (set! %report-recovering? #f)
  (%system-span 'error "error: ") (display (%memory-utf8 address length)) (newline)
  (%prompt 0)
  0)

(define (%link-line text)
  ;; The datum is eval's: the compiler in the session compiles it as a line,
  ;; and the host links it and runs it (run_module, 17).
  (set! %line-value (eval (read (open-input-string text)))))

(define (%memory-string address length)
  ;; The bytes at address as a string, a character per byte, as the console
  ;; hands a typed line over.
  (let ((s (%make-string length #\space)))
    (let loop ((i 0))
      (if (%fx< i length)
          (begin (%string-put! s i (%integer->char (%load-byte (%fx+ address i)))) (loop (%fx+ i 1)))
          s))))

(define (%stage-utf8 s address)
  ;; s as UTF-8 at address, the memory grown to hold it; answers the count of
  ;; bytes.
  (let* ((n (%string-length s)) (end (%fx+ address (%fx* 4 n))) (have (%fx* (%memory-pages) 65536)))
    (if (%fx< have end) (%memory-grow (%fx+ 1 (%fx-quotient (%fx- end have) 65536))))
    (let loop ((i 0) (at address))
      (if (%fx< i n)
          (loop (%fx+ i 1) (%store-code (%char->integer (%string-ref s i)) at))
          (%fx- at address)))))

(define (%store-code code at)
  ;; A code's UTF-8 at at; answers where the next goes.
  (cond ((%fx< code 128) (%store-byte at code) (%fx+ at 1))
        ((%fx< code 2048)
         (%store-byte at (%fx+ 192 (%fx-quotient code 64)))
         (%store-byte (%fx+ at 1) (%fx+ 128 (%fx-remainder code 64)))
         (%fx+ at 2))
        ((%fx< code 65536)
         (%store-byte at (%fx+ 224 (%fx-quotient code 4096)))
         (%store-byte (%fx+ at 1) (%fx+ 128 (%fx-remainder (%fx-quotient code 64) 64)))
         (%store-byte (%fx+ at 2) (%fx+ 128 (%fx-remainder code 64)))
         (%fx+ at 3))
        (else
         (%store-byte at (%fx+ 240 (%fx-quotient code 262144)))
         (%store-byte (%fx+ at 1) (%fx+ 128 (%fx-remainder (%fx-quotient code 4096) 64)))
         (%store-byte (%fx+ at 2) (%fx+ 128 (%fx-remainder (%fx-quotient code 64) 64)))
         (%store-byte (%fx+ at 3) (%fx+ 128 (%fx-remainder code 64)))
         (%fx+ at 4))))

;;; ----------------------------------------------------------------- images
;;;
;;; save writes the session to a file, and restore puts a session back from
;;; one (docs/runtime.md, "Images"). The heap is the engine's, so an image is
;;; not a copy of memory but a serialization: the modules the session linked,
;;; in order, and every value its cells hold, written as a graph that keeps
;;; shared structure and cycles. A procedure is its module, its place in that
;;; module's codes, and what it captured.
;;;
;;; What the runtime and the compiler made before any line ran is written by
;;; name, not by value: every session has its own, and a restored value must
;;; be the session's, so that (eq? p eq?) still holds for a saved eq?.

(define %image-at 1048576)   ; where an image is written and read: clear of the staging areas
(define %image-end 0)        ; the writer's next byte
(define %image-room 0)       ; how much of the memory the writer knows it has
(define %image-boot '())     ; (private cell name . its value) for what boot made
(define %image-boot-names #f); the writer's: each boot object's name, by its number
(define %image-module-numbers '()) ; the writer's: (codes . the module's number)
(define %image-open '())     ; the writer's: what is being written that cannot be made first
(define %image-objects #f)   ; the reader's: each object, by its number
(define %image-count 0)      ; the reader's: how many it has numbered
(define %image-pos 0)        ; the reader's next byte
(define %image-limit 0)      ; and its end
(define %image-codes #f)     ; the reader's: each module's codes, by its number

;; Kinds, as the image writes them.
(define %img-null 0)
(define %img-false 1)
(define %img-true 2)
(define %img-nil 3)
(define %img-unspecified 4)
(define %img-eof 5)
(define %img-unbound 6)
(define %img-fixnum 7)
(define %img-ref 8)
(define %img-boot 9)
(define %img-char 10)
(define %img-float 11)
(define %img-exact 12)       ; a bignum or a ratio, as its digits
(define %img-symbol 13)
(define %img-gensym 14)
(define %img-string 15)
(define %img-vector 16)
(define %img-list 17)
(define %img-procedure 18)
(define %img-closure 19)
(define %img-box 20)
(define %img-table 21)
(define %img-values 22)
(define %img-condition 23)
(define %img-port 24)
(define %img-cell 25)
(define %img-record 26)

(define (%private-cell-name? name)
  ;; Whether a cell's name is one of the runtime's or the compiler's own.
  (if (%fx< 9 (%string-length name)) (%string-same? (%substring name 0 9) "%runtime.") #f))

(define (%numbered? x)
  ;; Whether an image numbers x, as an object that may be shared.
  (if (%pair? x) #t
      (if (%string? x) #t
          (if (%vector? x) #t
              (if (%procedure? x) #t
                  (if (%box? x) #t
                      (if (%table? x) #t
                          (if (%values? x) #t
                              (if (%record? x) #t
                              (if (%condition? x) #t
                                  (if (%port? x) #t
                                      (if (%symbol? x) (%gensym? x) #f))))))))))))

(define (%gensym? s)
  ;; Whether the symbol s is not the one its name is interned as.
  (not (%eq? (%find-symbol (%symbol->string s)) s)))

(define (%note-boot-objects!)
  ;; What the runtime and the compiler made, now that they are both linked
  ;; and before any line runs: an image writes these by their cells' names.
  (if (not %cells) (%index-cells!))
  (set! %image-boot
        (fold (lambda (entry acc)
                (let ((name (%car entry)) (value (%cell-value (%cdr entry))))
                  (if (if (%private-cell-name? name) (%numbered? value) #f) (%cons (%cons name value) acc) acc)))
              '() (hash-table->alist %cells))))

;;; The writer

(define (%image-byte b)
  (if (not (%fx< %image-end %image-room))
      (begin (%memory-room (%fx+ %image-end 65536))
             (set! %image-room (%fx* (%memory-pages) 65536))))
  (%store-byte %image-end b)
  (set! %image-end (%fx+ %image-end 1)))

(define (%image-uint n)
  ;; A non-negative integer, seven bits a byte, lowest first.
  (if (< n 128)
      (%image-byte n)
      (begin (%image-byte (+ 128 (remainder n 128))) (%image-uint (quotient n 128)))))

(define (%image-int n) (%image-uint (if (< n 0) (- (* -2 n) 1) (* 2 n))))

(define (%image-text s)
  (let ((n (%string-length s)))
    (%image-uint n)
    (let loop ((i 0))
      (if (%fx< i n) (begin (%image-uint (%char->integer (%string-ref s i))) (loop (%fx+ i 1)))))))

(define (%image-bytes s)
  ;; A byte string's bytes, as they are.
  (let ((n (%string-length s)))
    (%image-uint n)
    (let loop ((i 0))
      (if (%fx< i n) (begin (%image-byte (%char->integer (%string-ref s i))) (loop (%fx+ i 1)))))))

(define (%image-refuse what)
  (%fail (string-append "save: " what " cannot be saved")))

(define (%image-value x)
  (cond ((%null? x) (%image-uint %img-null))
        ((%fixnum? x) (%image-uint %img-fixnum) (%image-int x))
        ((%eq? x #f) (%image-uint %img-false))
        ((%eq? x #t) (%image-uint %img-true))
        ((%eq? x '()) (%image-uint %img-nil))
        ((%eq? x (if #f #f)) (%image-uint %img-unspecified))
        ((%eq? x (%eof)) (%image-uint %img-eof))
        ((%eq? x (%unbound)) (%image-uint %img-unbound))
        ((%char? x) (%image-uint %img-char) (%image-uint (%char->integer x)))
        ((%float? x)
         (%image-uint %img-float)
         (%memory-room (%fx+ %image-end 8))
         (%store-f64 %image-end x)
         (set! %image-end (%fx+ %image-end 8)))
        ((if (%bignum? x) #t (%ratio? x)) (%image-uint %img-exact) (%image-text (number->string x)))
        ((if (%symbol? x) (not (%gensym? x)) #f)
         (%image-uint %img-symbol) (%image-text (%symbol->string x)))
        ((%cell? x) (%image-uint %img-cell) (%image-text (%symbol->string (%cell-name x))))
        ((%restart? x) (%image-refuse "a restart"))
        ((%codes? x) (%image-refuse "a module's codes"))
        ((%numbered? x)
         (let ((id (%identity x)))
           (cond ((%eq? id -1) (%image-object x))
                 ((%fx< id (%vector-length %image-boot-names))
                  (%image-uint %img-boot) (%image-text (%vector-ref %image-boot-names id)))
                 ((memq x %image-open)
                  (%image-refuse (string-append "a cycle through " (%show x))))
                 (else (%image-uint %img-ref) (%image-uint (%fx- id (%vector-length %image-boot-names)))))))
        (else (%image-refuse (%show x)))))

(define (%image-object x)
  ;; x, the first time the image meets it: numbered next, as the reader
  ;; numbers it.
  (cond ((%pair? x) (%image-list x))
        ((%string? x)
         (%image-uint %img-string) (%image-uint (if (%literal-string? x) 1 0)) (%image-text x))
        ((%symbol? x) (%image-uint %img-gensym) (%image-text (%symbol->string x)))
        ((%vector? x)
         (let ((n (%vector-length x)))
           (%image-uint %img-vector) (%image-uint (if (%literal-vector? x) 1 0)) (%image-uint n)
           (let loop ((i 0)) (if (%fx< i n) (begin (%image-value (%vector-ref x i)) (loop (%fx+ i 1)))))))
        ((%procedure? x) (%image-procedure x))
        ((%box? x) (%image-uint %img-box) (%image-value (%box-value x)))
        ((%table? x)
         ;; Made before its data, which may hold it.
         (let* ((data (%table-data x)) (n (%vector-length data)))
           (%image-uint %img-table) (%image-value (%table-equality x)) (%image-uint n)
           (let loop ((i 0)) (if (%fx< i n) (begin (%image-value (%vector-ref data i)) (loop (%fx+ i 1)))))))
        ((%values? x)
         (let* ((items (%values-items x)) (n (%vector-length items)))
           (%image-uint %img-values) (%image-uint n)
           (let loop ((i 0)) (if (%fx< i n) (begin (%image-value (%vector-ref items i)) (loop (%fx+ i 1)))))))
        ((%record? x)
           (if (or (%graphics-handle? x) (%bitmap-handle? x) (%sprite-handle? x) (%tile-set-handle? x)) (%fail "save: cannot save a graphics handle"))
           (if (%audio-voice-record? x) (%fail "save: cannot save an audio voice"))
           (if (%audio-stream-record? x) (%fail "save: cannot save an audio stream"))
         ;; Made before its type and fields, which may hold it.
         (let* ((slots (%record-slots x)) (n (%vector-length slots)))
           (%image-uint %img-record) (%image-uint n)
           (let loop ((i 0)) (if (%fx< i n) (begin (%image-value (%vector-ref slots i)) (loop (%fx+ i 1)))))))
        ((%condition? x)
         (%image-made-after x
           (lambda ()
             (%image-uint %img-condition)
             (%image-value (%condition-kind x)) (%image-value (%condition-message x))
             (%image-value (%condition-irritants x)))))
        ((%port? x)
          (if (assq x %binary-ports) (%fail "save: cannot save a live binary port; close it first"))
          (if (%terminal-state x) (%fail "save: cannot save a live terminal port; close it first"))
          (%image-made-after x
           (lambda () (%image-uint %img-port) (%image-uint (%port-kind x)) (%image-value (%port-data x)))))))

(define (%image-made-after x write)
  ;; x, which the reader makes only after what it holds: nothing it holds
  ;; may hold it.
  (set! %image-open (%cons x %image-open))
  (write)
  (set! %image-open (%cdr %image-open)))

(define (%image-list x)
  ;; A run of pairs, each the cdr of the last and seen for the first time,
  ;; numbered in turn; then their cars; then what the last one's cdr is.
  (let loop ((p (%cdr x)) (n 1))
    (if (if (%pair? p) (%eq? (%identity p) -1) #f)
        (loop (%cdr p) (%fx+ n 1))
        (begin
          (%image-uint %img-list) (%image-uint n)
          (let cars ((q x) (k 0))
            (if (%fx< k n) (begin (%image-value (%car q)) (cars (%cdr q) (%fx+ k 1)))))
          (%image-value p)))))

(define (%image-procedure p)
  (let* ((codes (%procedure-codes p))
         (entry (if (%null? codes) #f (assq codes %image-module-numbers)))
         (module (if entry (%cdr entry) #f)))
    (if (not module) (%image-refuse (string-append (%show p) ", from a module the session did not keep,")))
    (%image-uint (if (%closure? p) %img-closure %img-procedure))
    (%image-uint module)
    (%image-uint (%procedure-index p))
    (%image-uint (%procedure-arity p))
    (%image-value (%procedure-name p))
    (if (%closure? p)
        (let* ((env (%closure-environment p)) (n (%vector-length env)))
          (%image-uint (if (memq p %parameters) 1 0))
          (%image-uint n)
          (let loop ((i 0)) (if (%fx< i n) (begin (%image-value (%vector-ref env i)) (loop (%fx+ i 1)))))))))

;;; The reader

(define (%image-bad why) (%fail (string-append "restore: not an image of this session's Lisp: " why)))

(define (%image-read-byte)
  (if (not (%fx< %image-pos %image-limit)) (%image-bad "it is cut short"))
  (let ((b (%load-byte %image-pos)))
    (set! %image-pos (%fx+ %image-pos 1))
    b))

(define (%image-read-uint)
  (let loop ((scale 1) (n 0))
    (let ((b (%image-read-byte)))
      (if (%fx< b 128)
          (+ n (* b scale))
          (loop (* scale 128) (+ n (* (%fx- b 128) scale)))))))

(define (%image-read-int)
  (let ((z (%image-read-uint)))
    (if (even? z) (quotient z 2) (- 0 (quotient (+ z 1) 2)))))

(define (%image-read-text)
  (let* ((n (%image-read-uint)) (s (make-string n)))
    (let loop ((i 0))
      (if (%fx< i n) (begin (string-set! s i (integer->char (%image-read-uint))) (loop (%fx+ i 1)))))
    s))

(define (%image-number! x)
  ;; x as the next object numbered; answers it.
  (if (not (%fx< %image-count (%vector-length %image-objects)))
      (let ((more (%make-vector (%fx* 2 (%vector-length %image-objects)) #f)))
        (let loop ((i 0))
          (if (%fx< i %image-count) (begin (%vector-set! more i (%vector-ref %image-objects i)) (loop (%fx+ i 1)))))
        (set! %image-objects more)))
  (%vector-set! %image-objects %image-count x)
  (set! %image-count (%fx+ %image-count 1))
  x)

(define (%image-read-value)
  (let ((kind (%image-read-uint)))
    (cond ((%eq? kind %img-null) (%null))
          ((%eq? kind %img-false) #f)
          ((%eq? kind %img-true) #t)
          ((%eq? kind %img-nil) '())
          ((%eq? kind %img-unspecified) (if #f #f))
          ((%eq? kind %img-eof) (%eof))
          ((%eq? kind %img-unbound) (%unbound))
          ((%eq? kind %img-fixnum) (%image-read-int))
          ((%eq? kind %img-ref)
           (let ((id (%image-read-uint)))
             (if (not (%fx< id %image-count)) (%image-bad "an object is named before it is made"))
             (%vector-ref %image-objects id)))
          ((%eq? kind %img-boot)
           (let* ((name (%image-read-text)) (cell (hash-table-ref/default %cells name #f)))
             (if (not cell) (%image-bad (string-append "this Lisp has no " name)))
             (%cell-value cell)))
          ((%eq? kind %img-char) (integer->char (%image-read-uint)))
          ((%eq? kind %img-float)
           (if (%fx< %image-limit (%fx+ %image-pos 8)) (%image-bad "it is cut short"))
           (let ((x (%load-f64 %image-pos))) (set! %image-pos (%fx+ %image-pos 8)) x))
          ((%eq? kind %img-exact) (string->number (%image-read-text)))
          ((%eq? kind %img-symbol) (string->symbol (%image-read-text)))
          ((%eq? kind %img-cell) (%session-cell (%image-read-text)))
          ((%eq? kind %img-gensym) (%image-number! (%make-symbol (%make-literal-string (%image-read-text)))))
          ((%eq? kind %img-string)
           (let* ((literal? (%eq? (%image-read-uint) 1)) (s (%image-read-text)))
             (%image-number! (if literal? (%make-literal-string s) s))))
          ((%eq? kind %img-vector)
           (let* ((literal? (%eq? (%image-read-uint) 1)) (n (%image-read-uint))
                  (v (%image-number! (if literal? (%make-literal-vector n #f) (%make-vector n #f)))))
             (%image-fill! v n)
             v))
          ((%eq? kind %img-list) (%image-read-list))
          ((%eq? kind %img-procedure) (%image-read-procedure #f))
          ((%eq? kind %img-closure) (%image-read-procedure #t))
          ((%eq? kind %img-box)
           (let ((b (%image-number! (%make-box #f))))
             (%box-set! b (%image-read-value))
             b))
          ((%eq? kind %img-table)
           (let* ((equality (%image-read-value)) (n (%image-read-uint)) (data (%make-vector n #f))
                  (t (%image-number! (%make-table equality data))))
             (%image-fill! data n)
             t))
          ((%eq? kind %img-values)
           (let* ((n (%image-read-uint)) (items (%make-vector n #f))
                  (v (%image-number! (%make-values items))))
             (%image-fill! items n)
             v))
          ((%eq? kind %img-record)
           (let* ((n (%image-read-uint)) (slots (%make-vector n #f))
                  (r (%image-number! (%make-record slots))))
              (%image-fill! slots n)
              ;; Canonical identity, not its printable name or valid schema:
              ;; forged incoming tokens refuse before any image file effects.
               (if (and (> n 0) (%eq? (%vector-ref slots 0) %audio-voice-type))
                   (%image-bad "it holds an audio voice"))
               (if (and (> n 0) (%eq? (%vector-ref slots 0) %audio-stream-type))
                   (%image-bad "it holds an audio stream"))
                  (if (and (> n 0) (%eq? (%vector-ref slots 0) %sprite-type))
                     (%image-bad "it holds a sprite handle"))
                  (if (and (> n 0) (%eq? (%vector-ref slots 0) %tile-set-type))
                     (%image-bad "it holds a tile set handle"))
                  (if (and (> n 0) (%eq? (%vector-ref slots 0) %bitmap-type))
                    (%image-bad "it holds a bitmap image handle"))
               (if (and (> n 0) (or (%eq? (%vector-ref slots 0) %owned-display-type)
                                    (%eq? (%vector-ref slots 0) %display-type)))
                   (%image-bad "it holds a display handle"))
              r))
          ((%eq? kind %img-condition)
           (let* ((at (%image-reserve!)) (kind (%image-read-value)) (message (%image-read-value))
                  (irritants (%image-read-value)))
             (%image-place! at (%make-condition kind message irritants))))
          ((%eq? kind %img-port)
           (let* ((at (%image-reserve!)) (kind (%image-read-uint)) (data (%image-read-value)))
             (%image-place! at (%make-port kind data))))
          (else (%image-bad (string-append "it holds a value of kind " (number->string kind)))))))

(define (%image-fill! v n)
  (let loop ((i 0)) (if (%fx< i n) (begin (%vector-set! v i (%image-read-value)) (loop (%fx+ i 1))))))

(define (%image-reserve!)
  ;; A number for an object made after what it holds.
  (let ((at %image-count)) (%image-number! #f) at))

(define (%image-place! at x) (%vector-set! %image-objects at x) x)

(define (%image-read-list)
  (let* ((n (%image-read-uint))
         (first (%image-number! (%cons #f '()))))
    (let link ((p first) (k 1))
      (if (%fx< k n)
          (let ((next (%image-number! (%cons #f '()))))
            (%set-cdr! p next)
            (link next (%fx+ k 1)))
          (begin
            (let cars ((q first) (k 0))
              (if (%fx< k n) (begin (%set-car! q (%image-read-value)) (cars (%cdr q) (%fx+ k 1)))))
            (%set-cdr! p (%image-read-value))
            first)))))

(define (%image-read-procedure closure?)
  (let* ((module (%image-read-uint)) (index (%image-read-uint)) (arity (%image-read-uint))
         (codes (if (%fx< module (%vector-length %image-codes)) (%vector-ref %image-codes module) #f)))
    (if (if codes (%fx< index (%codes-length codes)) #f)
        #f
        (%image-bad "a procedure's code is not where it says"))
    (if closure?
        (let* ((at (%image-reserve!)) (name (%image-read-value))
               (parameter? (%eq? (%image-read-uint) 1)) (n (%image-read-uint))
               (env (%make-vector n #f))
               (p (%image-place! at (%make-closure codes index arity name env))))
          (%image-fill! env n)
          (if parameter? (set! %parameters (%cons p %parameters)))
          p)
        (let* ((at (%image-reserve!)) (name (%image-read-value)))
          (%image-place! at (%make-procedure codes index arity name))))))

;;; save and restore

(define %image-magic '(87 68 76 49))   ; WDL1
(define %image-version 1)

(define (%session-modules who)
  ;; The session's modules, oldest first: the runtime, the compiler, then
  ;; every module eval and load linked.
  (let ((all (reverse %modules)))
    (if (if %file-compiler (if (%pair? all) (%pair? (%cdr all)) #f) #f) all (%no-compiler who))))

(define (save path)
  ;; The session, to the file at path: its modules and every value its cells
  ;; hold. Says how many bytes it wrote.
  (let* ((name (%string "save" path))
         (full (%machine-path name))
         (modules (%session-modules "save"))
         (dropped 0))
    (if (%eq? %image-boot '()) (%note-boot-objects!))
    (%protect
     (lambda ()
       (%identity (%null))
       ;; Boot's objects take the first numbers, and are written by name.
       (let ((names (fold (lambda (entry acc)
                            (if (%eq? (%identity (%cdr entry)) -1) (%cons (%car entry) acc) acc))
                          '() %image-boot)))
         (set! %image-boot-names (list->vector (reverse names))))
       (set! %image-module-numbers '())
       (set! %image-open '())
       (set! %image-end %image-at)
       (set! %image-room 0)
       (for-each %image-byte %image-magic)
       (%image-uint %image-version)
       (%image-uint (%types-hash))
       (%image-uint (%vector-ref (%car modules) 1))
       (%image-uint (%vector-ref (%car (%cdr modules)) 1))
       ;; The modules: the runtime is 0, the compiler 1, and the rest in the
       ;; order they were linked. Only those with their bytes kept are written.
       (let loop ((ms modules) (k 0) (kept '()))
         (if (%pair? ms)
             (let* ((m (%car ms)) (bytes (%vector-ref m 2)))
               (cond ((%fx< k 2)
                      (set! %image-module-numbers (%cons (%cons (%vector-ref m 0) k) %image-module-numbers))
                      (loop (%cdr ms) (%fx+ k 1) kept))
                     (bytes
                      (set! %image-module-numbers (%cons (%cons (%vector-ref m 0) k) %image-module-numbers))
                      (loop (%cdr ms) (%fx+ k 1) (%cons bytes kept)))
                     (else (loop (%cdr ms) k kept))))
             (begin (%image-uint (length kept))
                    (for-each %image-bytes (reverse kept)))))
       ;; Every public cell that holds a value.
       (let ((cells (fold (lambda (entry acc)
                            (if (if (%private-cell-name? (%car entry)) #f
                                    (not (%eq? (%cell-value (%cdr entry)) (%unbound))))
                                (%cons entry acc)
                                acc))
                          '() (hash-table->alist %cells))))
         (%image-uint (length cells))
         (for-each (lambda (entry) (%image-text (%car entry)) (%image-value (%cell-value (%cdr entry))))
                   (reverse cells)))
       ;; The compiler's macros and libraries, the directory, the gensyms.
       (%image-value (%cell-value (%session-cell "%runtime.%live-macros")))
       (%image-value (%cell-value (%session-cell "%runtime.%live-libraries")))
       (%image-text %cwd)
       (%image-uint %gensym-count)
       (set! dropped (%image-files full))
       (%write-image "save" name full (%fx- %image-end %image-at)))
     (lambda ()
       (%identity (%null))
       (set! %image-boot-names #f)
       (set! %image-module-numbers '())
       (set! %image-open '())))
    (display "saved ") (display full) (display ": ")
    (display (%fx- %image-end %image-at)) (display " bytes")
    (if (> dropped 0)
        (begin (display " (") (display dropped) (display (if (= dropped 1) " file" " files"))
               (display " not carried)")))
    (newline)))

(define %image-files-room 1048576)   ; the most the files section takes: IMAGE_FILES_ROOM

(define (%image-files full)
  ;; The files the session wrote, as the host gathers them (image_files, 18),
  ;; after the session part, the image's own file left out; answers how many
  ;; the section had no room for. A session that wrote nothing adds nothing.
  (%memory-room (%fx+ %image-end %image-files-room))
  (let ((count (%syscall 18 %image-end %image-files-room (%stage-path full) 0)))
    (cond ((%fx< count 0)
           (%fail (string-append "save: the files the session wrote could not be gathered: status "
                                 (number->string count))))
          ((%eq? count 0) 0)
          (else (set! %image-end (%fx+ %image-end count))
                (%image-u32 (%fx- %image-end count))))))

(define (%image-u32 at)
  ;; The little-endian word at at, as the host writes the files section.
  (+ (%load-byte at) (* 256 (%load-byte (%fx+ at 1))) (* 65536 (%load-byte (%fx+ at 2)))
     (* 16777216 (%load-byte (%fx+ at 3)))))

(define (%image-check-files at end)
  ;; Whether the bytes from at to end are a files section as the host writes
  ;; one: the count it left out, a count of entries, then each one's kind,
  ;; path and bytes, ending at end. Answers the count it left out.
  (if (%eq? at end)
      0
      (begin
        (if (%fx< (%fx- end at) 8) (%image-bad "it is longer than it says"))
        (let loop ((k (%image-u32 (%fx+ at 4))) (p (%fx+ at 8)))
          (if (> k 0)
              (begin
                (if (< end (+ p 8)) (%image-bad "its files are cut short"))
                (let* ((kind (%image-u32 p)) (length (%image-u32 (%fx+ p 4))) (q (+ p 8)))
                  (if (if (< 2 kind) #t (%eq? length 0)) (%image-bad "its files are not as the host writes them"))
                  (if (< end (+ q length 4)) (%image-bad "its files are cut short"))
                  (let ((next (+ q length 4 (%image-u32 (+ q length)))))
                    (if (< end next) (%image-bad "its files are cut short"))
                    (loop (- k 1) next))))
              (if (not (%eq? p end)) (%image-bad "it is longer than it says"))))
        (%image-u32 at))))

(define (%write-image who name full count)
  (let ((fd (%syscall 8 (%stage-path full) 14 0 0)))   ; write, create, truncate
    (if (%fx< fd 0) (%file-failed who fd name))
    (let* ((written (%syscall 11 fd %image-at count 0)) (closed (%syscall 9 fd 0 0 0)))
      (cond ((%fx< written 0) (%file-failed who written name))
            ((%fx< closed 0) (%file-failed who closed name))))))

(define (restore path)
  ;; The session the image at path was saved from, put back in place of this
  ;; one: every public variable this session defined is unbound first, then
  ;; the image's modules are linked again, without running them, and its
  ;; values put back.
  (let* ((name (%string "restore" path))
         (full (%machine-path name))
         (modules (%session-modules "restore"))
         (count (%read-raw "restore" name %image-at))
         (dropped 0))
    (set! %image-pos %image-at)
    (set! %image-limit (%fx+ %image-at count))
    (for-each (lambda (b) (if (not (%eq? (%image-read-byte) b)) (%image-bad "it does not start as one")))
              %image-magic)
    (if (not (%eq? (%image-read-uint) %image-version)) (%image-bad "it is of another version"))
    (if (not (%eq? (%image-read-uint) (%types-hash))) (%image-bad "its types are another Lisp's"))
    (if (not (%eq? (%image-read-uint) (%vector-ref (%car modules) 1))) (%image-bad "its runtime is another"))
    (if (not (%eq? (%image-read-uint) (%vector-ref (%car (%cdr modules)) 1))) (%image-bad "its compiler is another"))
    ;; The modules, linked again in order, each found by its codes. Linking
    ;; one runs nothing and changes no variable, so an image refused after
    ;; this leaves the session as it was.
    (let ((n (%image-read-uint)))
      (set! %image-codes (%make-vector (%fx+ n 2) #f))
      (%vector-set! %image-codes 0 (%vector-ref (%car modules) 0))
      (%vector-set! %image-codes 1 (%vector-ref (%car (%cdr modules)) 0))
      (%protect
       (lambda ()
         (set! %relinking? #t)
         (let loop ((k 0))
           (if (%fx< k n)
               (let* ((length (%image-read-uint)) (at %image-pos))
                 (if (%fx< %image-limit (%fx+ at length)) (%image-bad "it is cut short"))
                 (set! %image-pos (%fx+ at length))
                 (let ((status (%link-at at length)))
                   (if (not (%eq? status 0))
                       (%fail (string-append "restore: the host could not link a module: status " (number->string status)))))
                 (%vector-set! %image-codes (%fx+ k 2) (%vector-ref (%car %modules) 0))
                 (loop (%fx+ k 1))))))
       (lambda () (set! %relinking? #f))))
    ;; The values, every one read before any is put back, so that an image
    ;; cut short or padded is refused with the session as it was.
    (set! %image-objects (%make-vector 64 #f))
    (set! %image-count 0)
    (let ((read
           (%protect
            (lambda ()
              (let* ((cells (let loop ((k (%image-read-uint)) (out '()))
                              (if (%eq? k 0)
                                  (reverse out)
                                  (let* ((cell-name (%image-read-text)) (value (%image-read-value)))
                                    (loop (- k 1) (%cons (%cons cell-name value) out))))))
                     (macros (%image-read-value))
                     (libraries (%image-read-value))
                     (cwd (%image-read-text))
                     (gensyms (%image-read-uint))
                     (dropped (%image-check-files %image-pos %image-limit)))
                (vector cells macros libraries cwd gensyms dropped %image-pos)))
            (lambda () (set! %image-objects #f) (set! %image-codes #f)))))
      ;; The files the session wrote go back into the tree first (image_apply,
      ;; 19).
      (let ((files-at (%vector-ref read 6)))
        (if (%fx< files-at %image-limit)
            (let ((status (%syscall 19 files-at (%fx- %image-limit files-at) 0 0)))
              (if (%fx< status 0)
                  (%fail (string-append "restore: the image's files could not be put back: status "
                                        (number->string status)))))
            (if (< (%syscall 31 11 0 0 0) 0) (%fail "restore: graphics cleanup refused"))))
      (set! dropped (%vector-ref read 5))
      (%start-over!)
      (display "session started over") (newline)
      (for-each (lambda (entry) (%cell-set! (%session-cell (%car entry)) (%cdr entry))) (%vector-ref read 0))
      (%cell-set! (%session-cell "%runtime.%live-macros") (%vector-ref read 1))
      (%cell-set! (%session-cell "%runtime.%live-libraries") (%vector-ref read 2))
      (set! %cwd (%vector-ref read 3))
      (set! %gensym-count (%vector-ref read 4)))
    (display "restored ") (display full) (display ": ") (display count) (display " bytes") (newline)
    (if (> dropped 0)
        (begin (display "image was saved without ") (display dropped)
               (display (if (= dropped 1) " file" " files")) (newline)))))

(define (%start-over!)
  ;; Full restore has passed file application before resetting native resources.
  (if (>= %audio-fd 0) (%syscall 9 %audio-fd 0 0 0))
  (if (and (>= %audio-query-fd 0) (not (= %audio-query-fd %audio-fd))) (%syscall 9 %audio-query-fd 0 0 0))
  (set! %audio-fd -1)
  (set! %audio-query-fd -1)
  (set! %audio-cache-clip #f)
  (set! %audio-cache-generation 0)
  (set! %audio-session (vector #f))
  ;; Every public variable as a fresh session has it: the runtime's own value
  ;; for a name the runtime defines, and unbound for any other.
  (if (not %cells) (%index-cells!))
  (for-each (lambda (entry)
              (let ((name (%car entry)))
                (if (not (%private-cell-name? name))
                    (let ((private (hash-table-ref/default %cells (string-append "%runtime." name) #f)))
                      (%cell-set! (%cdr entry) (if private (%cell-value private) (%unbound)))))))
            (hash-table->alist %cells)))

;; cog-lisp's built-in libraries, which its image loads after its core: the
;; compiler puts each in place here, so their names are the runtime's, as
;; car's is, and later require calls do nothing. The color record is shared by
;; every console/graphics library. The reference
;; evaluator loads the same files when it starts (src/cog/index.js).
(require 'format)
(require 'json)
(require 'color)
(require 'binary)
(require 'audio)
(require 'console-event)
(require 'input-event)
(require 'display)
(require 'prompt)

;; The runtime is the session's first module. It says so last of all its
;; forms, when %module-linked is defined.
(%module-linked (%own-codes) (%own-stamp) (%own-docs))
