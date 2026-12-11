;;; core.lisp -- cog-lisp's derived forms (specs/06-phase-7-macros.md section 7;
;;; hygienic since specs/15-phase-9-language.md step 9.3)
;;;
;;; Loaded into cog-lisp.image by the build, which compiles it with the seed's
;;; compiler (a seed has syntax-rules from v0.1.3). Each form is a syntax-rules
;;; macro: a name it binds cannot capture the program's, and a name it uses (if,
;;; let, memv, ...) means the global one even where the program has bound it, so
;;; (let ((memv ...)) (case x ...)) works (review C-14). They compile the compiler
;;; too. A form may use the special forms and the forms defined in this file.

;; (cond (test e ...) ... (test => f) ... (else e ...)); an else ends the clauses
(define-syntax cond
  "(cond (test e ...) ... (test => proc) ... (else e ...))
The body of the first clause whose test is true; with =>, proc called with the test value; else matches anything."
  (syntax-rules (else =>)
    ((_) (if #f #f))
    ((_ (else e ...) . ignored) (begin e ...))
    ((_ (test => f) clause ...) (let ((t test)) (if t (f t) (cond clause ...))))
    ((_ (test) clause ...) (let ((t test)) (if t t (cond clause ...))))
    ((_ (test e ...) clause ...) (if test (begin e ...) (cond clause ...)))))

;; (and e ...) -- #t when empty; otherwise the first false value, or the last value
(define-syntax and
  "(and e ...)
The first false value, or the last value; #t for none. Evaluation stops at the first false value."
  (syntax-rules ()
    ((_) #t)
    ((_ e) e)
    ((_ e rest ...) (if e (and rest ...) #f))))

;; (or e ...) -- #f when empty; otherwise the first true value
(define-syntax or
  "(or e ...)
The first true value, or #f; evaluation stops there."
  (syntax-rules ()
    ((_) #f)
    ((_ e) e)
    ((_ e rest ...) (let ((t e)) (if t t (or rest ...))))))

(define-syntax when
  "(when test body ...)
Evaluates the body when test is true."
  (syntax-rules () ((_ test e ...) (if test (begin e ...)))))

(define-syntax unless
  "(unless test body ...)
Evaluates the body when test is false."
  (syntax-rules () ((_ test e ...) (if test (if #f #f) (begin e ...)))))

;; (let* ((v e) ...) body ...) -- each binding sees the ones before it
(define-syntax let*
  "(let* ((name init) ...) body ...)
As let, but each init sees the bindings before it."
  (syntax-rules ()
    ((_ () body ...) (let () body ...))
    ((_ (binding) body ...) (let (binding) body ...))
    ((_ (binding rest ...) body ...) (let (binding) (let* (rest ...) body ...)))))

;; (letrec* ((v e) ...) body ...) -- bindings in scope everywhere, assigned in order
(define-syntax letrec*
  "(letrec* ((name init) ...) body ...)
Bindings visible to every init and the body, assigned in order: for procedures that call each other."
  (syntax-rules ()
    ((_ ((v e) ...) body ...) (let () (define v e) ... (let () body ...)))))

(define-syntax letrec
  "(letrec ((name init) ...) body ...)
As letrec*: bindings visible to every init and the body."
  (syntax-rules ()
    ((_ bindings body ...) (letrec* bindings body ...))))

;; (case key ((datum ...) e ...) ... (else e ...)) -- compares with eqv?, through
;; the global memv
(define-syntax case
  "(case key ((datum ...) e ...) ... (else e ...))
The body of the first clause with a datum eqv? to key; a clause may use => proc, called with key."
  (syntax-rules (else =>)
    ((_ "clauses" k) (if #f #f))
    ((_ "clauses" k (else => f) . ignored) (f k))
    ((_ "clauses" k (else e ...) . ignored) (begin e ...))
    ((_ "clauses" k ((datum ...) => f) clause ...)
     (if (memv k '(datum ...)) (f k) (case "clauses" k clause ...)))
    ((_ "clauses" k ((datum ...) e ...) clause ...)
     (if (memv k '(datum ...)) (begin e ...) (case "clauses" k clause ...)))
    ((_ key clause ...) (let ((k key)) (case "clauses" k clause ...)))))

;; (do ((var init step) ...) (test result ...) body ...)
(define-syntax do
  "(do ((var init step) ...) (test result ...) body ...)
A loop: binds each var to its init, then until test is true runs the body and steps each var; answers the results."
  (syntax-rules ()
    ((_ "step" var) var)
    ((_ "step" var step) step)
    ((_ ((var init step ...) ...) (test result ...) body ...)
     (let loop ((var init) ...)
       (if test
           (begin (if #f #f) result ...)
           (begin body ... (loop (do "step" var step ...) ...)))))))

;;; Multiple values (specs/15-phase-9-language.md step 9.2; values and
;;; call-with-values are primitives)

;; (let-values (((a b) e) ((c . d) f) (g h)) body ...) -- each init is evaluated
;; outside every binding, as let's are. Each formal is first bound to a fresh
;; name (x, made anew by each expansion), and the formals to those at the end.
;; (The R7RS reference definition.)
(define-syntax let-values
  "(let-values ((formals expr) ...) body ...)
Binds the values of each expr to its formals, as lambda parameters, evaluated outside the bindings."
  (syntax-rules ()
    ((_ (binding ...) body0 body ...)
     (let-values "bind" (binding ...) () (begin body0 body ...)))
    ((_ "bind" () tmps body)
     (let tmps body))
    ((_ "bind" ((formals init) binding ...) tmps body)
     (let-values "mktmp" formals init () (binding ...) tmps body))
    ((_ "mktmp" () init args bindings tmps body)
     (call-with-values (lambda () init)
       (lambda args (let-values "bind" bindings tmps body))))
    ((_ "mktmp" (a . b) init (arg ...) bindings (tmp ...) body)
     (let-values "mktmp" b init (arg ... x) bindings (tmp ... (a x)) body))
    ((_ "mktmp" a init (arg ...) bindings (tmp ...) body)
     (call-with-values (lambda () init)
       (lambda (arg ... . x) (let-values "bind" bindings (tmp ... (a x)) body))))))

;; (let*-values (((a b) e) ...) body ...) -- each init sees the bindings before it
(define-syntax let*-values
  "(let*-values ((formals expr) ...) body ...)
As let-values, but each expr sees the bindings before it."
  (syntax-rules ()
    ((_ () body ...) (let () body ...))
    ((_ (binding rest ...) body ...) (let-values (binding) (let*-values (rest ...) body ...)))))

;;; Conditions and restarts (specs/10-phase-7.7-conditions-restarts.md)

;; wdos: guard stays each evaluator's own special form. cog-lisp's %guard
;; unwinds to the guard before it tries the clauses, and raises again from
;; there when none matches; wdos's tries the clause tests where the condition
;; was raised and unwinds only to run the one that matched, so an unmatched
;; condition goes on outward from where it started, as R7RS asks. cog-lisp's
;; definition, for reference:
;;
;; ;; (guard (var clause ...) body ...) -- cond-style clauses over what was raised;
;; ;; with no matching clause it is raised again where it was first raised
;; (define-syntax guard
;;   "(guard (var clause ...) body ...)
;; Evaluates the body; if it raises, binds var to what was raised and tries the cond clauses, raising again if none matches."
;;   (syntax-rules ()
;;     ((_ (var clause ...) body ...)
;;      (%guard (lambda () body ...)
;;              (lambda (var) (cond clause ... (else (%guard-no-match))))))))

;; (restart-case form (name (param ...) body ...) ...) -- form with named restarts
(define-syntax restart-case
  "(restart-case form (name (param ...) body ...) ...)
Evaluates form with named restarts; invoking one leaves form and evaluates its body with the arguments."
  (syntax-rules ()
    ((_ form (name params body ...) ...)
     (%restart-case (lambda () form)
                    (list (cons 'name (lambda params body ...)) ...)))))

;;; Generalized set! (SRFI 17; specs/15-phase-9-language.md step 9.4)
;;;
;;; (set! (proc arg ...) value) compiles to ((setter proc) arg ... value). This is
;;; compiled by the seed, which has no generalized set!, so it is plain code: a
;;; table from each getter to its setter, keyed by the procedure itself.

(define %setters (make-hash-table eq?))
;; the built-in getters and their setters: the compiler calls these directly when
;; the getter is still the built-in one (step 9.4b), so they cannot be changed
(define %builtin-setters (make-hash-table eq?))

(define (setter proc)
  "(setter proc)
The procedure (set! (proc arg ...) value) calls, as (s arg ... value): set-car! for car, set-cdr! for cdr, vector-set! for vector-ref, string-set! for string-ref, hash-table-set! for hash-table-ref and for hash-table-ref/default, and any a program adds with (set! (setter proc) s). Signals an error if proc has none. The setters of the built-in getters cannot be changed."
  (let ((s (hash-table-ref/default %setters proc #f)))
    (if s
        s
        (error (string-append "setter: no setter for "
                              (with-output-to-string (lambda () (display proc))))))))
;; wdos: categories wait for documentation-category (TODO.md, E10): [setter category: "Control"]

(define (%builtin-setter! get set)
  (hash-table-set! %setters get set)
  (hash-table-set! %builtin-setters get set))
(%builtin-setter! car set-car!)
(%builtin-setter! cdr set-cdr!)
(%builtin-setter! vector-ref vector-set!)
(%builtin-setter! string-ref string-set!)
(%builtin-setter! hash-table-ref hash-table-set!)
(%builtin-setter! hash-table-ref/default
                  (lambda (table key default value) (hash-table-set! table key value)))
;; (set! (setter proc) s) is generalized set! too: setter's own setter adds one
(hash-table-set! %setters setter
                 (lambda (proc s)
                   (if (hash-table-contains? %builtin-setters proc)
                       ;; wdos: the name through %procedure-name, not Smalltalk's name
                       (error (string-append "setter: the setter of " (%procedure-name proc) " is built in"))
                       (hash-table-set! %setters proc s))))

(define (getter-with-setter get set)
  "(getter-with-setter get set)
A procedure that does what get does and whose setter is set, as SRFI 17 specifies: (set! ((getter-with-setter get set) x) v) calls (set x v). get itself is left as it is."
  (let ((proc (lambda args (apply get args))))
    ;; wdos: the documentation through the hooks, not Smalltalk's
    (%set-procedure-documentation! proc (procedure-documentation get))
    (hash-table-set! %setters proc set)
    proc))
;; wdos: categories wait for documentation-category (TODO.md, E10): [getter-with-setter category: "Control"]

;;; wdos: the environment, require-path, require, library and imports
;;; (specs/18-library-path.md, specs/27-namespaces.md) are left out here. Every
;;; part of them is built on Pharo: its compilation units, LispCompiler's file
;;; resolution, OSPlatform and the image's folder. wdos's evaluators give
;;; library and require themselves, with lib/ as the library path; *env*,
;;; require-path and imports are not there yet.

;;; wdos: the lists and string prefixes below are left out. wdos's built-ins
;;; give them as SRFI 1 and R7RS do in full, which these do not: fold, any,
;;; every, filter-map and append-map over several lists; an arity error for
;;; an argument too many; each c[ad]r name in its own errors. The compiled
;;; runtime gives the same (lib/compiler/runtime.lisp). cog-lisp's
;;; definitions, for reference and for their documentation strings:
;;
;; ;;; Lists: R7RS's list-ref, list-tail and c[ad]r names, and SRFI 1's filter,
;; ;;; remove, delete, delete-duplicates, fold, reduce and iota, with sort
;; ;;; (specs/22-lisp-expert-libraries.md). Compiled by the seed, so plain code.
;;
;; (define (list-tail lst k)
;;   "(list-tail list k)
;; The list after its first k elements, sharing its structure."
;;   (let loop ((l lst) (i k))
;;     (cond ((= i 0) l)
;;           ((pair? l) (loop (cdr l) (- i 1)))
;;           (else (error (string-append "list-tail: index out of range: " (number->string k)))))))
;;
;; (define (list-ref lst k)
;;   "(list-ref list k)
;; Element k of list, counting from 0."
;;   (let ((tail (list-tail lst k)))
;;     (if (pair? tail)
;;         (car tail)
;;         (error (string-append "list-ref: index out of range: " (number->string k))))))
;;
;; (define (caar x) "(caar pair)\nThe car of the car of pair." (car (car x)))
;; (define (cadr x) "(cadr pair)\nThe car of the cdr of pair: the second element of a list." (car (cdr x)))
;; (define (cdar x) "(cdar pair)\nThe cdr of the car of pair." (cdr (car x)))
;; (define (cddr x) "(cddr pair)\nThe cdr of the cdr of pair: a list without its first two elements." (cdr (cdr x)))
;; (define (caaar x) "(caaar pair)\nThe car of the car of the car of pair." (car (car (car x))))
;; (define (caadr x) "(caadr pair)\nThe car of the car of the cdr of pair." (car (car (cdr x))))
;; (define (cadar x) "(cadar pair)\nThe car of the cdr of the car of pair." (car (cdr (car x))))
;; (define (caddr x) "(caddr pair)\nThe car of the cdr of the cdr of pair: the third element of a list." (car (cdr (cdr x))))
;; (define (cdaar x) "(cdaar pair)\nThe cdr of the car of the car of pair." (cdr (car (car x))))
;; (define (cdadr x) "(cdadr pair)\nThe cdr of the car of the cdr of pair." (cdr (car (cdr x))))
;; (define (cddar x) "(cddar pair)\nThe cdr of the cdr of the car of pair." (cdr (cdr (car x))))
;; (define (cdddr x) "(cdddr pair)\nThe cdr of the cdr of the cdr of pair." (cdr (cdr (cdr x))))
;; (define (caaaar x) "(caaaar pair)\nThe car of the car of the car of the car of pair." (car (car (car (car x)))))
;; (define (caaadr x) "(caaadr pair)\nThe car of the car of the car of the cdr of pair." (car (car (car (cdr x)))))
;; (define (caadar x) "(caadar pair)\nThe car of the car of the cdr of the car of pair." (car (car (cdr (car x)))))
;; (define (caaddr x) "(caaddr pair)\nThe car of the car of the cdr of the cdr of pair." (car (car (cdr (cdr x)))))
;; (define (cadaar x) "(cadaar pair)\nThe car of the cdr of the car of the car of pair." (car (cdr (car (car x)))))
;; (define (cadadr x) "(cadadr pair)\nThe car of the cdr of the car of the cdr of pair." (car (cdr (car (cdr x)))))
;; (define (caddar x) "(caddar pair)\nThe car of the cdr of the cdr of the car of pair." (car (cdr (cdr (car x)))))
;; (define (cadddr x) "(cadddr pair)\nThe car of the cdr of the cdr of the cdr of pair: the fourth element of a list." (car (cdr (cdr (cdr x)))))
;; (define (cdaaar x) "(cdaaar pair)\nThe cdr of the car of the car of the car of pair." (cdr (car (car (car x)))))
;; (define (cdaadr x) "(cdaadr pair)\nThe cdr of the car of the car of the cdr of pair." (cdr (car (car (cdr x)))))
;; (define (cdadar x) "(cdadar pair)\nThe cdr of the car of the cdr of the car of pair." (cdr (car (cdr (car x)))))
;; (define (cdaddr x) "(cdaddr pair)\nThe cdr of the car of the cdr of the cdr of pair." (cdr (car (cdr (cdr x)))))
;; (define (cddaar x) "(cddaar pair)\nThe cdr of the cdr of the car of the car of pair." (cdr (cdr (car (car x)))))
;; (define (cddadr x) "(cddadr pair)\nThe cdr of the cdr of the car of the cdr of pair." (cdr (cdr (car (cdr x)))))
;; (define (cdddar x) "(cdddar pair)\nThe cdr of the cdr of the cdr of the car of pair." (cdr (cdr (cdr (car x)))))
;; (define (cddddr x) "(cddddr pair)\nThe cdr of the cdr of the cdr of the cdr of pair." (cdr (cdr (cdr (cdr x)))))
;;
;; (define (filter keep? lst)
;;   "(filter pred list)
;; The elements of list for which (pred element) is true, in order."
;;   (let loop ((l lst) (acc '()))
;;     (cond ((null? l) (reverse acc))
;;           ((keep? (car l)) (loop (cdr l) (cons (car l) acc)))
;;           (else (loop (cdr l) acc)))))
;;
;; (define (remove drop? lst)
;;   "(remove pred list)
;; The elements of list for which (pred element) is false, in order: filter with the test turned around (SRFI 1)."
;;   (filter (lambda (x) (not (drop? x))) lst))
;;
;; (define (delete item lst . same?)
;;   "(delete x list [=])
;; The elements of list that are not x, compared with = (equal? by default), in order."
;;   (let ((same (if (pair? same?) (car same?) equal?)))
;;     (filter (lambda (y) (not (same item y))) lst)))
;;
;; (define (delete-duplicates lst . same?)
;;   "(delete-duplicates list [=])
;; list without its repeated elements, compared with = (equal? by default): the first of each is kept, in order."
;;   (let ((same (if (pair? same?) (car same?) equal?)))
;;     (let loop ((l lst) (kept '()))
;;       (cond ((null? l) (reverse kept))
;;             ((let seen ((k kept)) (and (pair? k) (or (same (car k) (car l)) (seen (cdr k)))))
;;              (loop (cdr l) kept))
;;             (else (loop (cdr l) (cons (car l) kept)))))))
;;
;; (define (fold kons knil lst)
;;   "(fold kons knil list)
;; Combines the elements of list from the left: (kons element accumulator), starting from knil. (fold + 0 list) sums a list; (fold cons '() list) reverses it."
;;   (let loop ((l lst) (acc knil))
;;     (if (null? l) acc (loop (cdr l) (kons (car l) acc)))))
;;
;; (define (reduce f ridentity lst)
;;   "(reduce f ridentity list)
;; As fold with the first element as the start: (reduce + 0 list) sums a list, and an empty list answers ridentity."
;;   (if (null? lst) ridentity (fold f (car lst) (cdr lst))))
;;
;; (define (iota count . start-step)
;;   "(iota count [start [step]])
;; A list of count numbers: start (0 by default), then each step (1 by default) more. (iota 5) is (0 1 2 3 4); (iota 5 1) is (1 2 3 4 5)."
;;   (let ((start (if (pair? start-step) (car start-step) 0))
;;         (step (if (and (pair? start-step) (pair? (cdr start-step))) (car (cdr start-step)) 1)))
;;     (let loop ((i (- count 1)) (acc '()))
;;       (if (< i 0) acc (loop (- i 1) (cons (+ start (* i step)) acc))))))
;;
;; ;; a stable merge of two sorted lists
;; (define (%sort-merge a b less?)
;;   (let loop ((a a) (b b) (acc '()))
;;     (cond ((null? a) (append (reverse acc) b))
;;           ((null? b) (append (reverse acc) a))
;;           ((less? (car b) (car a)) (loop a (cdr b) (cons (car b) acc)))
;;           (else (loop (cdr a) b (cons (car a) acc))))))
;;
;; (define (%sort-list lst less?)
;;   (let ((n (length lst)))
;;     (if (< n 2)
;;         lst
;;         (let split ((front '()) (back lst) (i (quotient n 2)))
;;           (if (= i 0)
;;               (%sort-merge (%sort-list (reverse front) less?) (%sort-list back less?) less?)
;;               (split (cons (car back) front) (cdr back) (- i 1)))))))
;;
;; (define (sort sequence less?)
;;   "(sort sequence less?)
;; A new list (or vector, for a vector) of the elements of sequence in order by less?, stable: equal elements keep their order. (sort (list 3 1 2) <) is (1 2 3)."
;;   (if (vector? sequence)
;;       (list->vector (%sort-list (vector->list sequence) less?))
;;       (%sort-list sequence less?)))
;;
;; ;;; More of SRFI 1: any, every, find, filter-map, append-map and alist-delete
;; ;;; (specs/23-lisp-expert-review.md R-1). Each takes one list, as map does.
;;
;; (define (%not-a-list who x)
;;   (error (string-append who ": not a list: " (with-output-to-string (lambda () (write x))))))
;;
;; (define (any pred lst)
;;   "(any pred list)
;; The first true value (pred element) answers, trying the elements in order, or #f if there is none: (any (lambda (n) (and (even? n) (* n n))) (list 1 2 3)) is 4."
;;   (let loop ((l lst))
;;     (cond ((null? l) #f)
;;           ((pair? l) (or (pred (car l)) (loop (cdr l))))
;;           (else (%not-a-list "any" lst)))))
;;
;; (define (every pred lst)
;;   "(every pred list)
;; #t for an empty list; otherwise #f as soon as (pred element) is false, else the value pred answered for the last element."
;;   (let loop ((l lst) (last #t))
;;     (cond ((null? l) last)
;;           ((pair? l) (let ((v (pred (car l)))) (if v (loop (cdr l) v) #f)))
;;           (else (%not-a-list "every" lst)))))
;;
;; (define (find pred lst)
;;   "(find pred list)
;; The first element of list for which (pred element) is true, or #f if there is none."
;;   (let loop ((l lst))
;;     (cond ((null? l) #f)
;;           ((pair? l) (if (pred (car l)) (car l) (loop (cdr l))))
;;           (else (%not-a-list "find" lst)))))
;;
;; (define (filter-map f lst)
;;   "(filter-map f list)
;; The true values of (f element), in order: map, keeping only what is not #f."
;;   (let loop ((l lst) (acc '()))
;;     (cond ((null? l) (reverse acc))
;;           ((pair? l) (let ((v (f (car l)))) (loop (cdr l) (if v (cons v acc) acc))))
;;           (else (%not-a-list "filter-map" lst)))))
;;
;; (define (append-map f lst)
;;   "(append-map f list)
;; The lists (f element) answers, appended in order: (apply append (map f list)) in one step."
;;   (let loop ((l lst) (acc '()))
;;     (cond ((null? l) (apply append (reverse acc)))
;;           ((pair? l) (loop (cdr l) (cons (f (car l)) acc)))
;;           (else (%not-a-list "append-map" lst)))))
;;
;; (define (alist-delete key alist . same?)
;;   "(alist-delete key alist [=])
;; A new alist without the entries whose key is key, compared as (= key entry-key) with = (equal? by default); alist itself is unchanged."
;;   (let ((same (if (pair? same?) (car same?) equal?)))
;;     (filter (lambda (entry) (not (same key (car entry)))) alist)))
;;
;; ;; wdos: categories wait for documentation-category (TODO.md, E10):
;; ;; (for-each (lambda (p) [p category: "Lists"])
;; ;;           (list any every find filter-map append-map alist-delete))
;;
;; ;;; String prefixes and suffixes (SRFI 13's argument order; R-2)
;;
;; (define (string-prefix? prefix s)
;;   "(string-prefix? prefix string)
;; #t if string begins with prefix."
;;   (let ((n (string-length prefix)))
;;     (and (<= n (string-length s)) (string=? prefix (substring s 0 n)))))
;;
;; (define (string-suffix? suffix s)
;;   "(string-suffix? suffix string)
;; #t if string ends with suffix."
;;   (let ((n (string-length suffix)) (m (string-length s)))
;;     (and (<= n m) (string=? suffix (substring s (- m n) m)))))
;;
;; ;; wdos: categories wait for documentation-category (TODO.md, E10):
;; ;; (for-each (lambda (p) [p category: "Strings"]) (list string-prefix? string-suffix?))

;;; Parameters (R7RS 4.2.6; R-3). A parameter is a procedure answering its
;;; value; called with the private token it sets the value (one argument) or
;;; answers its converter (none). parameterize evaluates every parameter and
;;; value first, then binds them for the body, in the process that runs it
;;; (specs/37-review-2026-11.md R-4): every other process sees what it saw, and a
;;; process forked inside the body sees the parameter's global value. The
;;; binding ends however the body is left.

(define %parameter-token (list 'parameter))

(define (make-parameter value . converter)
  "(make-parameter value [converter])
A parameter: a procedure that answers its current value when called with no arguments. A converter is applied to value and to each value parameterize gives it."
  (let* ((convert (if (pair? converter) (car converter) (lambda (x) x)))
         (global (convert value))
         (key (list 'parameter)))            ; what a binding of it is kept under
    (lambda args
      (cond ((null? args) (%dynamic-ref key global))
            ((eq? (car args) %parameter-token) (cons key convert))
            (else (error "parameter: a parameter takes no arguments"))))))

(define (%parameterize params vals thunk)
  ;; each parameter's key, and its value after its converter, in order
  (let loop ((ps params) (vs vals) (keys '()) (news '()))
    (if (null? ps)
        (%dynamic-bind (reverse keys) (reverse news) thunk)
        (let ((kc ((car ps) %parameter-token)))
          (loop (cdr ps) (cdr vs) (cons (car kc) keys) (cons ((cdr kc) (car vs)) news))))))

(define-syntax parameterize
  "(parameterize ((param value) ...) body ...)
Evaluates the body with each param giving value (after its converter), and gives the old values back however the body is left: by returning, an error or a restart."
  (syntax-rules ()
    ((_ ((param value) ...) body ...)
     (%parameterize (list param ...) (list value ...) (lambda () body ...)))))

;; wdos: categories wait for documentation-category (TODO.md, E10): [make-parameter category: "Control"]

(define (documentation-categories)
  "(documentation-categories)
The sections of the reference of the built-ins, in its order: the ones documentation-category answers."
  ;; wdos: the sections of lib/documentation.lisp, in its order (TODO.md, E10):
  ;; cog-lisp's without Network, Smalltalk interop and Language server, then
  ;; wdos's own. "The compiler and reader" comes back, before Directories,
  ;; when documentation is bound. cog-lisp's list:
  ;; '("Special forms" "Derived forms" "Equality and types" "Numbers" "Lists"
  ;;   "Characters" "Strings" "Vectors" "Hash tables" "Control"
  ;;   "Conditions and restarts" "Evaluation and macros" "Output" "Ports" "Files" "Network"
  ;;   "The system" "Smalltalk interop" "Language server" "The compiler and reader")
  '("Special forms" "Derived forms" "Equality and types" "Numbers" "Lists"
    "Characters" "Strings" "Vectors" "Hash tables" "Control"
    "Conditions and restarts" "Evaluation and macros" "Output" "Ports" "Files"
    "The system" "Directories" "Compiled code" "Images"))
;; wdos: categories wait for documentation-category (TODO.md, E10): [documentation-categories category: "Evaluation and macros"]

;; wdos: categories wait for documentation-category (TODO.md, E10):
;; (for-each (lambda (p) [p category: "Lists"])
;;           (list list-tail list-ref filter remove delete delete-duplicates fold reduce iota sort
;;                 caar cadr cdar cddr caaar caadr cadar caddr cdaar cdadr cddar cdddr
;;                 caaaar caaadr caadar caaddr cadaar cadadr caddar cadddr
;;                 cdaaar cdaadr cdadar cdaddr cddaar cddadr cdddar cddddr))
