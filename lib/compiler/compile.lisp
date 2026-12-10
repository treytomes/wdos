;;; compile.lisp -- cog-lisp, compiled to WebAssembly, in the Lisp that cog-lisp
;;; and wdos's reference evaluator share (TODO.md, Track E5; docs/runtime.md).
;;;
;;; `compile-program' takes a list of top-level forms (the runtime's, then a
;;; program's) and answers a module as a vector of byte values. The module
;;; imports `env.syscall', exports `memory' and `run', and runs the forms in
;;; order when `run' is called; `run' answers 0, or 1 after printing an
;;; unhandled error as `error: ...'.
;;;
;;; Three passes:
;;;   expand   source -> core forms; the derived forms are rewritten here.
;;;   resolve  core -> a tree whose variables are records, with each lambda's
;;;            free variables and each variable's assigned/captured flags.
;;;   generate the tree -> WebAssembly instructions, in docs/runtime.md's value
;;;            representation and calling convention.
;;;
;;; So far (E5): fixnums only (an overflow is an error that says bignums are
;;; not compiled yet), byte strings only, and cog-lisp's condition protocol
;;; with guard and restart-case. Macros and the rest of the numeric tower come
;;; next.

(load "wasm.lisp")

;;; ------------------------------------------------------------------ types

;; The one recursive type group every module carries (docs/runtime.md). Its
;; indices are part of the ABI between modules; append, never reorder.
(define %runtime-types
  '((rec (array (mut eqref))                                          ; 0 vector
         (func (params (ref 2) i32 eqref eqref eqref eqref (ref null 0))
               (results eqref))                                       ; 1 code
         (sub () (struct (ref 1) i32 eqref))                          ; 2 procedure: code arity name
         (sub final (2) (struct (ref 1) i32 eqref (ref 0)))           ; 3 closure: and its environment
         (struct (mut eqref) (mut eqref))                             ; 4 pair
         (struct (mut eqref))                                         ; 5 box
         (struct (mut eqref) eqref)                                   ; 6 global cell: value symbol
         (array (mut i8))                                             ; 7 bytes
         (array (mut i32))                                            ; 8 wide characters
         (struct (mut arrayref))                                      ; 9 string
         (struct (ref 9))                                             ; 10 symbol
         (struct i32)                                                 ; 11 character
         (struct f64)                                                 ; 12 float
         (struct i32)                                                 ; 13 special: #f #t () ...
         (struct (ref 0))                                             ; 14 multiple values
         (func (params) (results))                                    ; 15 thunk
         (func (params eqref) (results))                              ; 16 the error tag's
         (func (params i32 i32 i32 i32 i32) (results i32))            ; 17 syscall
         (func (params) (results i32))                                ; 18 run
         (func (params i32 i32 eqref eqref eqref eqref (ref null 0))
               (results eqref))                                       ; 19 rest list
         (func (params eqref eqref) (results eqref))                  ; 20 apply
         (func (params i32) (results))                                ; 21 put byte
         (struct eqref eqref eqref)                                   ; 22 condition: kind message irritants
         (struct i32 (mut eqref))                                     ; 23 port: kind data
         (struct eqref eqref eqref (mut i32))                         ; 24 restart: name target procedure active
         (func (params eqref) (results eqref))                        ; 25 unbound variable
         (func (params eqref i32) (results)))))                       ; 26 arity error

;; The fixed globals, in index order.
(define %g-false 0)
(define %g-true 1)
(define %g-nil 2)
(define %g-unspecified 3)
(define %g-unbound 4)
(define %g-eof 5)
(define %g-out 6)

;; The support functions the compiler writes into every module. Function 0
;; is the imported syscall.
(define %f-syscall 0)
(define %f-rest-list 1)
(define %f-apply 2)
(define %f-not-applicable 3)
(define %f-unbound 4)
(define %f-put-byte 5)
(define %f-flush 6)
(define %f-overflow 7)
(define %f-arity 8)
(define %first-lambda-function 9)

;; The exception tags, each carrying one eqref: 0 a raise no handler took, on
;; its way to the top level; 1 an unwinding to a guard or a restart-case, as
;; (target . value); 2 `exit', with its status.
(define %tag-uncaught 0)
(define %tag-unwind 1)
(define %tag-exit 2)

;;; ------------------------------------------------------------ the module

;; What one compilation accumulates. Reset by `compile-program'.
(define %functions '())      ; (index type locals code), any order
(define %next-function 0)
(define %globals '())        ; (type mutable? init), newest first
(define %next-global 0)
(define %symbol-globals '()) ; symbol -> global index
(define %cell-globals '())   ; symbol -> global index of its cell
(define %declared '())       ; function indices ref.func names

(define (%reset!)
  (set! %functions '())
  (set! %next-function %first-lambda-function)
  (set! %globals '())
  (set! %next-global 0)
  (set! %symbol-globals '())
  (set! %cell-globals '())
  (set! %declared '())
  (for-each (lambda (k) (%add-global 'eqref #f (list (list 'i32.const k) '(struct.new 13))))
            '(0 1 2 3 4 5))
  (%add-global 'i32 #t '((i32.const 0))))

(define (%flatten tree)
  ;; A code tree to a flat instruction list. An instruction is a list whose
  ;; car is a symbol; anything else is a sequence of trees.
  (reverse (%flatten-into tree '())))

(define (%flatten-into tree acc)
  (cond ((null? tree) acc)
        ((symbol? (car tree)) (cons tree acc))
        (else (%flatten-into (cdr tree) (%flatten-into (car tree) acc)))))

(define (%add-global type mutable? init)
  (let ((index %next-global))
    (set! %globals (cons (list type mutable? (%flatten init)) %globals))
    (set! %next-global (+ index 1))
    index))

(define (%alloc-function)
  (let ((index %next-function))
    (set! %next-function (+ index 1))
    index))

(define (%add-function index type locals code)
  (set! %functions (cons (list index type locals (%flatten code)) %functions)))

;; cog-lisp's map takes one list, so two lists are walked here.
(define (%map2 f a b)
  (if (pair? a) (cons (f (car a) (car b)) (%map2 f (cdr a) (cdr b))) '()))

(define (%lookup-global key alist)
  (let ((entry (assq key alist))) (and entry (cdr entry))))

;;; -------------------------------------------------------------- constants

(define (%fixnum? n)
  (and (exact-integer? n) (<= -1073741824 n 1073741823)))

(define (%string-bytes s)
  (map (lambda (c)
         (let ((code (char->integer c)))
           (if (> code 255) (error "compile: wide strings are not compiled yet:" s))
           code))
       (string->list s)))

(define (%string-expr s)
  (let ((bytes (%string-bytes s)))
    (list (map (lambda (b) (list 'i32.const b)) bytes)
          (list 'array.new_fixed 7 (length bytes))
          '(struct.new 9))))

(define (%symbol-global s)
  (or (%lookup-global s %symbol-globals)
      (let ((g (%add-global 'eqref #f (list (%string-expr (symbol->string s)) '(struct.new 10)))))
        (set! %symbol-globals (cons (cons s g) %symbol-globals))
        g)))

(define (%cell-global s)
  (or (%lookup-global s %cell-globals)
      (let* ((name (%symbol-global s))
             (g (%add-global '(ref 6) #f
                             (list (list 'global.get %g-unbound) (list 'global.get name)
                                   '(struct.new 6)))))
        (set! %cell-globals (cons (cons s g) %cell-globals))
        g)))

(define (%const-expr d)
  ;; Instructions, valid in a constant expression, that make the datum.
  (cond ((%fixnum? d) (list (list 'i32.const d) '(ref.i31)))
        ((exact-integer? d) (error "compile: bignums are not compiled yet:" d))
        ((eq? d #f) (list (list 'global.get %g-false)))
        ((eq? d #t) (list (list 'global.get %g-true)))
        ((null? d) (list (list 'global.get %g-nil)))
        ((symbol? d) (list (list 'global.get (%symbol-global d))))
        ((string? d) (%string-expr d))
        ((char? d) (list (list 'i32.const (char->integer d)) '(struct.new 11)))
        ((and (number? d) (inexact? d) (real? d)) (list (list 'f64.const d) '(struct.new 12)))
        ((pair? d) (list (%const-expr (car d)) (%const-expr (cdr d)) '(struct.new 4)))
        ((vector? d)
         (list (map %const-expr (vector->list d)) (list 'array.new_fixed 0 (vector-length d))))
        (else (error "compile: cannot compile the constant:" d))))

(define (%gen-const d)
  (cond ((%fixnum? d) (list (list 'i32.const d) '(ref.i31)))
        ((or (eq? d #f) (eq? d #t) (null? d)) (%const-expr d))
        ((symbol? d) (list (list 'global.get (%symbol-global d))))
        (else (list (list 'global.get (%add-global 'eqref #f (%const-expr d)))))))

;;; ------------------------------------------------------------- expansion

;; Core forms:
;;   (%const datum) (%unspecified) (%ref sym) (%set! sym e) (%define sym e)
;;   (%if e e e) (%begin e ...) (%call e e ...) (%intrinsic name e ...)
;;   (%let ((sym e) ...) e) (%lambda fixed-syms rest-sym-or-#f e name-or-#f)

(define %special-forms '())

(define (%special name expand)
  (set! %special-forms (cons (cons name expand) %special-forms)))

(define (%expand x)
  (cond ((symbol? x) (list '%ref x))
        ((pair? x)
         (let ((head (car x)))
           (cond ((and (symbol? head) (assq head %special-forms))
                  => (lambda (entry) ((cdr entry) x)))
                 ((and (symbol? head) (assq head %intrinsics))
                  => (lambda (entry)
                       (if (not (= (length (cdr x)) (cadr entry)))
                           (error "compile: wrong number of arguments to an intrinsic:" x))
                       (cons '%intrinsic (cons head (map %expand (cdr x))))))
                 ((and (pair? head) (eq? (car head) 'lambda) (pair? (cdr head))
                       (list? (cadr head)) (= (length (cadr head)) (length (cdr x))))
                  ;; ((lambda (a b) body) x y) is a let: no closure is made.
                  (%expand (cons 'let (cons (%map2 list (cadr head) (cdr x)) (cddr head)))))
                 (else (cons '%call (map %expand x))))))
        ((null? x) (error "compile: () is not an expression"))
        (else (list '%const x))))

(define (%expand-sequence forms)
  (cond ((null? forms) '(%unspecified))
        ((null? (cdr forms)) (%expand (car forms)))
        (else (cons '%begin (map %expand forms)))))

(define (%splice-begins forms)
  (cond ((null? forms) '())
        ((and (pair? (car forms)) (eq? (caar forms) 'begin))
         (append (%splice-begins (cdar forms)) (%splice-begins (cdr forms))))
        (else (cons (car forms) (%splice-begins (cdr forms))))))

(define (%definition x)
  ;; (define name value) or (define (name . params) body ...), as
  ;; (name . value-source).
  (if (pair? (cadr x))
      (cons (caadr x) (cons '%named-lambda (cons (caadr x) (cons (cdadr x) (cddr x)))))
      (cons (cadr x) (if (pair? (cddr x)) (caddr x) '(if #f #f)))))

(define (%named name source)
  ;; A lambda bound to a name is named by it, so it prints as #<procedure name>.
  (if (and (pair? source) (eq? (car source) 'lambda))
      (cons '%named-lambda (cons name (cdr source)))
      source))

(define (%body forms)
  ;; A body's leading definitions become letrec*, as in R7RS.
  (let loop ((forms (%splice-begins forms)) (definitions '()))
    (if (and (pair? forms) (pair? (car forms)) (eq? (caar forms) 'define))
        (loop (cdr forms) (cons (%definition (car forms)) definitions))
        (if (null? definitions)
            (%expand-sequence forms)
            (%expand (cons 'letrec*
                           (cons (map (lambda (d) (list (car d) (cdr d))) (reverse definitions))
                                 (if (null? forms) '((if #f #f)) forms))))))))

(define (%params p)
  ;; A parameter list as (fixed . rest), rest #f when there is none.
  (cond ((null? p) (cons '() #f))
        ((symbol? p) (cons '() p))
        ((and (pair? p) (symbol? (car p)))
         (let ((r (%params (cdr p)))) (cons (cons (car p) (car r)) (cdr r))))
        (else (error "compile: bad parameter list:" p))))

(define (%lambda-form params body name)
  (let ((p (%params params)))
    (list '%lambda (car p) (cdr p) (%body body) name)))

(%special 'quote (lambda (x) (list '%const (cadr x))))

(%special 'if
  (lambda (x)
    (list '%if (%expand (cadr x)) (%expand (caddr x))
          (if (pair? (cdddr x)) (%expand (cadddr x)) '(%unspecified)))))

(%special 'define
  (lambda (x)
    (let ((d (%definition x)))
      (list '%define (car d) (%expand (%named (car d) (cdr d)))))))

(%special 'lambda (lambda (x) (%lambda-form (cadr x) (cddr x) #f)))

(%special '%named-lambda (lambda (x) (%lambda-form (caddr x) (cdddr x) (cadr x))))

(%special 'begin (lambda (x) (%expand-sequence (cdr x))))

(define %setters
  '((car . set-car!) (cdr . set-cdr!) (vector-ref . vector-set!) (string-ref . string-set!)))

(%special 'set!
  (lambda (x)
    (let ((target (cadr x)))
      (cond ((symbol? target) (list '%set! target (%expand (caddr x))))
            ((and (pair? target) (assq (car target) %setters))
             => (lambda (s) (%expand (append (list (cdr s)) (cdr target) (list (caddr x))))))
            (else (error "compile: set!: cannot set:" target))))))

(%special 'let
  (lambda (x)
    (if (and (pair? (cdr x)) (symbol? (cadr x)))
        ;; A named let is a loop: a procedure bound by letrec, called at once.
        (let ((name (cadr x)) (bindings (caddr x)) (body (cdddr x)))
          (%expand
           (cons (list 'letrec (list (list name (cons 'lambda (cons (map car bindings) body)))) name)
                 (map cadr bindings))))
        (list '%let
              (map (lambda (b)
                     (list (car b) (%expand (%named (car b) (if (pair? (cdr b)) (cadr b) '(if #f #f))))))
                   (cadr x))
              (%body (cddr x))))))

(%special 'let*
  (lambda (x)
    (if (or (null? (cadr x)) (null? (cdadr x)))
        (%expand (cons 'let (cdr x)))
        (%expand (list 'let (list (caadr x)) (cons 'let* (cons (cdadr x) (cddr x))))))))

(define (%letrec x)
  (let ((bindings (cadr x)))
    (list '%let
          (map (lambda (b) (list (car b) '(%unspecified))) bindings)
          (cons '%begin
                (append (map (lambda (b) (list '%set! (car b) (%expand (%named (car b) (cadr b)))))
                             bindings)
                        (list (%body (cddr x))))))))

(%special 'letrec %letrec)
(%special 'letrec* %letrec)

(%special 'and
  (lambda (x)
    (cond ((null? (cdr x)) '(%const #t))
          ((null? (cddr x)) (%expand (cadr x)))
          (else (%expand (list 'if (cadr x) (cons 'and (cddr x)) #f))))))

(%special 'or
  (lambda (x)
    (cond ((null? (cdr x)) '(%const #f))
          ((null? (cddr x)) (%expand (cadr x)))
          (else
           (let ((t (gensym)))
             (%expand (list 'let (list (list t (cadr x)))
                            (list 'if t t (cons 'or (cddr x))))))))))

(%special 'when
  (lambda (x) (%expand (list 'if (cadr x) (cons 'begin (cddr x))))))

(%special 'unless
  (lambda (x) (%expand (list 'if (cadr x) '(if #f #f) (cons 'begin (cddr x))))))

(%special 'cond
  (lambda (x)
    (let loop ((clauses (cdr x)))
      (if (null? clauses)
          '(%unspecified)
          (let ((clause (car clauses)))
            (cond ((eq? (car clause) 'else) (%expand-sequence (cdr clause)))
                  ((null? (cdr clause))
                   (%expand (list 'or (car clause) (cons 'cond (cdr clauses)))))
                  ((eq? (cadr clause) '=>)
                   (let ((t (gensym)))
                     (%expand (list 'let (list (list t (car clause)))
                                    (list 'if t (list (caddr clause) t) (cons 'cond (cdr clauses)))))))
                  (else
                   (list '%if (%expand (car clause)) (%expand-sequence (cdr clause))
                         (loop (cdr clauses))))))))))

(%special 'case
  (lambda (x)
    (let ((key (gensym)))
      (%expand
       (list 'let (list (list key (cadr x)))
             (cons 'cond
                   (map (lambda (clause)
                          (if (eq? (car clause) 'else)
                              clause
                              (cons (cons 'or (map (lambda (d) (list 'eqv? key (list 'quote d)))
                                                   (car clause)))
                                    (cdr clause))))
                        (cddr x))))))))

(%special 'do
  (lambda (x)
    (let ((loop (gensym)) (specs (cadr x)) (test (caddr x)) (body (cdddr x)))
      (%expand
       (list 'let loop (map (lambda (s) (list (car s) (cadr s))) specs)
             (list 'if (car test)
                   (cons 'begin (if (null? (cdr test)) '((if #f #f)) (cdr test)))
                   (cons 'begin
                         (append body
                                 (list (cons loop (map (lambda (s) (if (pair? (cddr s)) (caddr s) (car s)))
                                                       specs)))))))))))

(define (%quasi x depth)
  ;; Source that builds a quasiquoted template.
  (cond ((not (pair? x))
         (if (vector? x)
             (list 'list->vector (%quasi (vector->list x) depth))
             (list 'quote x)))
        ((eq? (car x) 'unquote)
         (if (= depth 0)
             (cadr x)
             (list '%cons ''unquote (%quasi (cdr x) (- depth 1)))))
        ((eq? (car x) 'quasiquote)
         (list '%cons ''quasiquote (%quasi (cdr x) (+ depth 1))))
        ((and (pair? (car x)) (eq? (caar x) 'unquote-splicing) (= depth 0))
         (list '%append (cadar x) (%quasi (cdr x) depth)))
        (else (list '%cons (%quasi (car x) depth) (%quasi (cdr x) depth)))))

(%special 'quasiquote (lambda (x) (%expand (%quasi (cadr x) 0))))

(define (%guard-chooser clauses)
  ;; A guard's clauses as source, run where the condition was raised, that
  ;; answers #f when no clause matches, so the search goes on outward, or a
  ;; thunk that runs the matching clause once the guard has been unwound to.
  (if (null? clauses)
      #f
      (let ((clause (car clauses)) (t (gensym)))
        (cond ((eq? (car clause) 'else) (cons 'lambda (cons '() (cdr clause))))
              ((null? (cdr clause))
               (list 'let (list (list t (car clause)))
                     (list 'if t (list 'lambda '() t) (%guard-chooser (cdr clauses)))))
              ((eq? (cadr clause) '=>)
               (list 'let (list (list t (car clause)))
                     (list 'if t (list 'lambda '() (list (caddr clause) t))
                           (%guard-chooser (cdr clauses)))))
              (else
               (list 'if (car clause) (cons 'lambda (cons '() (cdr clause)))
                     (%guard-chooser (cdr clauses))))))))

(%special 'guard
  ;; (guard (var clause ...) body ...)
  (lambda (x)
    (%expand (list '%guard (cons 'lambda (cons '() (cddr x)))
                   (list 'lambda (list (caadr x)) (%guard-chooser (cdadr x)))))))

(%special 'restart-case
  ;; (restart-case form (name (param ...) body ...) ...)
  (lambda (x)
    (%expand (list '%restart-case (list 'lambda '() (cadr x))
                   (cons 'list (map (lambda (c)
                                      (list '%cons (list 'quote (car c))
                                            (cons '%named-lambda (cons (car c) (cdr c)))))
                                    (cddr x)))))))

(%special 'define-syntax
  (lambda (x) (error "compile: define-syntax is not compiled yet:" (cadr x))))

;;; -------------------------------------------------------------- resolution

;; A variable: #(var name owner assigned? captured? local)
(define (%make-var name owner) (vector 'var name owner #f #f #f))
(define (%var-owner v) (vector-ref v 2))
(define (%var-assigned? v) (vector-ref v 3))
(define (%var-captured? v) (vector-ref v 4))
(define (%var-local v) (vector-ref v 5))
(define (%var-boxed? v) (and (%var-assigned? v) (%var-captured? v)))
(define (%var-local! v l) (vector-set! v 5 l))

;; A lambda: #(lambda fixed rest body name frees parent)
(define (%make-lambda name parent) (vector 'lambda '() #f #f name '() parent))
(define (%lambda-fixed L) (vector-ref L 1))
(define (%lambda-rest L) (vector-ref L 2))
(define (%lambda-body L) (vector-ref L 3))
(define (%lambda-name L) (vector-ref L 4))
(define (%lambda-frees L) (vector-ref L 5))
(define (%lambda-parent L) (vector-ref L 6))

(define (%lookup sym scope)
  (let ((entry (assq sym scope))) (and entry (cdr entry))))

(define (%note-use v L)
  ;; A use of v inside L: when v belongs to an enclosing lambda, every lambda
  ;; from L out to that one captures it.
  (if (not (eq? (%var-owner v) L))
      (begin
        (vector-set! v 4 #t)
        (let loop ((L L))
          (if (not (eq? L (%var-owner v)))
              (begin
                (if (not (memq v (%lambda-frees L)))
                    (vector-set! L 5 (append (%lambda-frees L) (list v))))
                (loop (%lambda-parent L))))))))

(define (%resolve x scope L)
  (let ((r (lambda (e) (%resolve e scope L))))
    (case (car x)
      ((%const %unspecified) x)
      ((%ref)
       (let ((v (%lookup (cadr x) scope)))
         (if v
             (begin (%note-use v L) (list 'lref v))
             (list 'gref (cadr x)))))
      ((%set!)
       (let ((v (%lookup (cadr x) scope)) (e (r (caddr x))))
         (if v
             (begin (%note-use v L) (vector-set! v 3 #t) (list 'lset v e))
             (list 'gset (cadr x) e))))
      ((%define)
       (if (not (eq? (%lambda-parent L) #f))
           (error "compile: define: not at top level:" (cadr x)))
       (list 'gdef (cadr x) (r (caddr x))))
      ((%if) (list 'if (r (cadr x)) (r (caddr x)) (r (cadddr x))))
      ((%begin) (cons 'seq (map r (cdr x))))
      ((%call) (cons 'call (map r (cdr x))))
      ((%intrinsic) (cons 'intrinsic (cons (cadr x) (map r (cddr x)))))
      ((%let)
       (let* ((bindings (cadr x))
              (inits (map (lambda (b) (r (cadr b))) bindings))
              (vars (map (lambda (b) (%make-var (car b) L)) bindings))
              (inner (append (%map2 cons (map car bindings) vars) scope)))
         (list 'let vars inits (%resolve (caddr x) inner L))))
      ((%lambda)
       (let* ((fixed (cadr x))
              (rest (caddr x))
              (M (%make-lambda (list-ref x 4) L))
              (fixed-vars (map (lambda (s) (%make-var s M)) fixed))
              (rest-var (and rest (%make-var rest M)))
              (inner (append (%map2 cons fixed fixed-vars)
                             (if rest (list (cons rest rest-var)) '())
                             scope)))
         (vector-set! M 1 fixed-vars)
         (vector-set! M 2 rest-var)
         (vector-set! M 3 (%resolve (cadddr x) inner M))
         (list 'lambda M)))
      (else (error "compile: not a core form:" x)))))

;;; -------------------------------------------------------------- generation

;; A function being generated: #(kind next-local locals env-local lambda)
;; kind is code (a procedure, of type 1) or run (the module's entry).
(define (%new-local fn type)
  (let ((index (vector-ref fn 1)))
    (vector-set! fn 1 (+ index 1))
    (vector-set! fn 2 (cons (list 1 type) (vector-ref fn 2)))
    index))

(define (%index-of x l)
  (let loop ((l l) (i 0))
    (cond ((null? l) (error "compile: not found:" x))
          ((eq? (car l) x) i)
          (else (loop (cdr l) (+ i 1))))))

(define (%gen-location v fn)
  ;; Where v's value (or its box) is: a local of this function, or a slot of
  ;; its closure's environment.
  (if (eq? (%var-owner v) (vector-ref fn 4))
      (list (list 'local.get (%var-local v)))
      (list (list 'local.get (vector-ref fn 3))
            (list 'i32.const (%index-of v (%lambda-frees (vector-ref fn 4))))
            '(array.get 0))))

(define (%gen-lref v fn)
  (if (%var-boxed? v)
      (list (%gen-location v fn) '(ref.cast 5) '(struct.get 5 0))
      (%gen-location v fn)))

(define (%gen-lset v value fn)
  (if (%var-boxed? v)
      (list (%gen-location v fn) '(ref.cast 5) value '(struct.set 5 0) (list 'global.get %g-unspecified))
      (list value (list 'local.set (%var-local v)) (list 'global.get %g-unspecified))))

(define (%gen-bound-check s fn)
  ;; The cell's value. An unbound one goes to the runtime, which raises the
  ;; error with use-value and store-value on offer and answers what a restart
  ;; supplies.
  (let ((cell (%cell-global s)) (t (%new-local fn 'eqref)))
    (list (list 'global.get cell) '(struct.get 6 0) (list 'local.tee t)
          (list 'global.get %g-unbound) '(ref.eq)
          '(if eqref) (list 'global.get cell) (list 'call %f-unbound)
          '(else) (list 'local.get t) '(end))))

(define (%gen-gset s value fn)
  (list (%gen-bound-check s fn) '(drop)
        (list 'global.get (%cell-global s)) value '(struct.set 6 0)
        (list 'global.get %g-unspecified)))

(define (%gen-gdef s value)
  (list (list 'global.get (%cell-global s)) value '(struct.set 6 0)
        (list 'global.get %g-unspecified)))

(define (%gen-args args)
  ;; The first four arguments as parameters, null when absent; the rest in a
  ;; vector, null when there are none.
  (let loop ((i 0) (args args) (out '()))
    (if (< i 4)
        (if (pair? args)
            (loop (+ i 1) (cdr args) (cons (car args) out))
            (loop (+ i 1) '() (cons '(ref.null eq) out)))
        (reverse (cons (if (null? args)
                           '(ref.null 0)
                           (list args (list 'array.new_fixed 0 (length args))))
                       out)))))

(define (%gen-call f args fn tail?)
  (let ((t (%new-local fn 'eqref)))
    (list f (list 'local.set t)
          (list 'local.get t) '(ref.test 2) '(i32.eqz)
          '(if) (list 'local.get t) (list 'call %f-not-applicable) '(end)
          (list 'local.get t) '(ref.cast 2)
          (list 'i32.const (length args))
          (%gen-args args)
          (list 'local.get t) '(ref.cast 2) '(struct.get 2 0)
          (if (and tail? (eq? (vector-ref fn 0) 'code)) '(return_call_ref 1) '(call_ref 1)))))

(define (%gen-global-call s args fn)
  (%gen-call (%gen-bound-check s fn) args fn #f))

(define (%gen x fn tail?)
  (case (car x)
    ((%const) (%gen-const (cadr x)))
    ((%unspecified) (list (list 'global.get %g-unspecified)))
    ((lref) (%gen-lref (cadr x) fn))
    ((lset) (%gen-lset (cadr x) (%gen (caddr x) fn #f) fn))
    ((gref) (%gen-bound-check (cadr x) fn))
    ((gset) (%gen-gset (cadr x) (%gen (caddr x) fn #f) fn))
    ((gdef) (%gen-gdef (cadr x) (%gen (caddr x) fn #f)))
    ((if)
     ;; The binary if's first arm runs on a non-zero condition: here, on #f.
     (list (%gen (cadr x) fn #f) (list 'global.get %g-false) '(ref.eq)
           '(if eqref) (%gen (cadddr x) fn tail?) '(else) (%gen (caddr x) fn tail?) '(end)))
    ((seq)
     (let loop ((es (cdr x)) (out '()))
       (if (null? (cdr es))
           (reverse (cons (%gen (car es) fn tail?) out))
           (loop (cdr es) (cons (list (%gen (car es) fn #f) '(drop)) out)))))
    ((call)
     (%gen-call (%gen (cadr x) fn #f) (map (lambda (a) (%gen a fn #f)) (cddr x)) fn tail?))
    ((intrinsic)
     (let ((entry (assq (cadr x) %intrinsics)))
       ((caddr entry) (map (lambda (a) (%gen a fn #f)) (cddr x)) fn tail?)))
    ((let)
     (list (%map2 (lambda (v init)
                  (let ((l (%new-local fn 'eqref)) (code (%gen init fn #f)))
                    (%var-local! v l)
                    (list code (if (%var-boxed? v) '(struct.new 5) '()) (list 'local.set l))))
                (cadr x) (caddr x))
           (%gen (cadddr x) fn tail?)))
    ((lambda) (%gen-lambda (cadr x) fn))
    (else (error "compile: cannot generate:" x))))

(define (%arity-code L)
  (+ (* 2 (length (%lambda-fixed L))) (if (%lambda-rest L) 1 0)))

(define (%gen-lambda L fn)
  (let* ((index (%compile-lambda L))
         (name (if (%lambda-name L) (%gen-const (%lambda-name L)) '((ref.null none))))
         (head (list (list 'ref.func index) (list 'i32.const (%arity-code L)) name))
         (frees (%lambda-frees L)))
    (if (null? frees)
        ;; Nothing captured: one procedure, made once, as a constant.
        (list (list 'global.get (%add-global '(ref 2) #f (list head '(struct.new 2)))))
        (list head
              (map (lambda (v) (%gen-location v fn)) frees)
              (list 'array.new_fixed 0 (length frees))
              '(struct.new 3)))))

(define (%gen-params fixed rest fn)
  ;; Bind each parameter. The first four are already locals; a boxed one, and
  ;; one past the fourth, gets a local of its own.
  (let loop ((i 0) (vars fixed) (out '()))
    (if (pair? vars)
        (let ((v (car vars)))
          (if (and (< i 4) (not (%var-boxed? v)))
              (begin (%var-local! v (+ 2 i)) (loop (+ i 1) (cdr vars) out))
              (let ((l (%new-local fn 'eqref))
                    (get (if (< i 4)
                             (list (list 'local.get (+ 2 i)))
                             (list '(local.get 6) (list 'i32.const (- i 4)) '(array.get 0)))))
                (%var-local! v l)
                (loop (+ i 1) (cdr vars)
                      (cons (list get (if (%var-boxed? v) '(struct.new 5) '()) (list 'local.set l))
                            out)))))
        (reverse
         (if rest
             (let ((l (%new-local fn 'eqref)))
               (%var-local! rest l)
               (cons (list '(local.get 1) (list 'i32.const (length fixed))
                           '(local.get 2) '(local.get 3) '(local.get 4) '(local.get 5) '(local.get 6)
                           (list 'call %f-rest-list)
                           (if (%var-boxed? rest) '(struct.new 5) '())
                           (list 'local.set l))
                     out))
             out)))))

(define (%compile-lambda L)
  ;; L's code, as a function of type 1; answers its index.
  (let* ((index (%alloc-function))
         (fn (vector 'code 7 '() #f L))
         (fixed (%lambda-fixed L))
         (rest (%lambda-rest L)))
    (if (pair? (%lambda-frees L))
        (vector-set! fn 3 (%new-local fn '(ref null 0))))
    (let* ((check (list '(local.get 1) (list 'i32.const (length fixed)) (if rest '(i32.lt_s) '(i32.ne))
                        '(if) '(local.get 0) '(local.get 1) (list 'call %f-arity) '(end)))
           (env (if (vector-ref fn 3)
                    (list '(local.get 0) '(ref.cast 3) '(struct.get 3 3) (list 'local.set (vector-ref fn 3)))
                    '()))
           (params (%gen-params fixed rest fn))
           (body (%gen (%lambda-body L) fn #t)))
      (%add-function index 1 (reverse (vector-ref fn 2)) (list check env params body))
      (set! %declared (cons index %declared))
      index)))

;;; -------------------------------------------------------------- intrinsics

;; (name arity generator): the generator takes the arguments' code, the
;; function and whether the call is in tail position, and leaves an eqref.
;; Intrinsics are for the runtime's own source: they assume their arguments'
;; types, which the runtime checks first.
(define %intrinsics '())

(define (%intrinsic name arity generate)
  (set! %intrinsics (cons (list name arity generate) %intrinsics)))

(define (%bool code)
  (list code '(if eqref) (list 'global.get %g-true) '(else) (list 'global.get %g-false) '(end)))

(define (%fx code) (list code '(ref.cast i31) '(i31.get_s)))

(define %unspecified-code (list (list 'global.get %g-unspecified)))

(define (%type-test name type)
  (%intrinsic name 1 (lambda (a fn tail?) (%bool (list (car a) (list 'ref.test type))))))

(%type-test '%pair? 4)
(%type-test '%fixnum? 'i31)
(%type-test '%string? 9)
(%type-test '%symbol? 10)
(%type-test '%char? 11)
(%type-test '%float? 12)
(%type-test '%procedure? 2)
(%type-test '%vector? 0)

(%intrinsic '%eq? 2 (lambda (a fn tail?) (%bool (list (car a) (cadr a) '(ref.eq)))))
(%intrinsic '%car 1 (lambda (a fn tail?) (list (car a) '(ref.cast 4) '(struct.get 4 0))))
(%intrinsic '%cdr 1 (lambda (a fn tail?) (list (car a) '(ref.cast 4) '(struct.get 4 1))))
(%intrinsic '%cons 2 (lambda (a fn tail?) (list (car a) (cadr a) '(struct.new 4))))
(%intrinsic '%set-car! 2
  (lambda (a fn tail?) (list (car a) '(ref.cast 4) (cadr a) '(struct.set 4 0) %unspecified-code)))
(%intrinsic '%set-cdr! 2
  (lambda (a fn tail?) (list (car a) '(ref.cast 4) (cadr a) '(struct.set 4 1) %unspecified-code)))

(define (%checked-i32 op)
  ;; A fixnum operation whose i32 result may leave the 31-bit range.
  (lambda (a fn tail?)
    (let ((r (%new-local fn 'i32)))
      (list (%fx (car a)) (%fx (cadr a)) (list op) (list 'local.tee r)
            (list 'local.get r) '(i32.const 1) '(i32.shl) '(i32.const 1) '(i32.shr_s) '(i32.ne)
            '(if) (list 'call %f-overflow) '(end)
            (list 'local.get r) '(ref.i31)))))

(%intrinsic '%fx+ 2 (%checked-i32 'i32.add))
(%intrinsic '%fx- 2 (%checked-i32 'i32.sub))
(%intrinsic '%fx-quotient 2 (%checked-i32 'i32.div_s))
(%intrinsic '%fx-remainder 2
  (lambda (a fn tail?) (list (%fx (car a)) (%fx (cadr a)) '(i32.rem_s) '(ref.i31))))
(%intrinsic '%fx* 2
  (lambda (a fn tail?)
    (let ((r (%new-local fn 'i64)))
      (list (%fx (car a)) '(i64.extend_i32_s) (%fx (cadr a)) '(i64.extend_i32_s) '(i64.mul)
            (list 'local.tee r) '(i64.const -1073741824) '(i64.lt_s)
            (list 'local.get r) '(i64.const 1073741824) '(i64.ge_s) '(i32.or)
            '(if) (list 'call %f-overflow) '(end)
            (list 'local.get r) '(i32.wrap_i64) '(ref.i31)))))

(define (%compare name op)
  (%intrinsic name 2 (lambda (a fn tail?) (%bool (list (%fx (car a)) (%fx (cadr a)) (list op))))))

(%compare '%fx< 'i32.lt_s)
(%compare '%fx<= 'i32.le_s)
(%compare '%fx= 'i32.eq)

(%intrinsic '%make-vector 2
  (lambda (a fn tail?) (list (cadr a) (%fx (car a)) '(array.new 0))))
(%intrinsic '%vector-length 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 0) '(array.len) '(ref.i31))))
(%intrinsic '%vector-ref 2
  (lambda (a fn tail?) (list (car a) '(ref.cast 0) (%fx (cadr a)) '(array.get 0))))
(%intrinsic '%vector-set! 3
  (lambda (a fn tail?)
    (list (car a) '(ref.cast 0) (%fx (cadr a)) (caddr a) '(array.set 0) %unspecified-code)))

(define (%string-array code) (list code '(ref.cast 9) '(struct.get 9 0) '(ref.cast 7)))
(define (%char-code code) (list code '(ref.cast 11) '(struct.get 11 0)))

(%intrinsic '%make-string 2
  (lambda (a fn tail?) (list (%char-code (cadr a)) (%fx (car a)) '(array.new 7) '(struct.new 9))))
(%intrinsic '%string-length 1
  (lambda (a fn tail?) (list (%string-array (car a)) '(array.len) '(ref.i31))))
(%intrinsic '%string-ref 2
  (lambda (a fn tail?)
    (list (%string-array (car a)) (%fx (cadr a)) '(array.get_u 7) '(struct.new 11))))
(%intrinsic '%string-set! 3
  (lambda (a fn tail?)
    (list (%string-array (car a)) (%fx (cadr a)) (%char-code (caddr a)) '(array.set 7)
          %unspecified-code)))
(%intrinsic '%char->integer 1 (lambda (a fn tail?) (list (%char-code (car a)) '(ref.i31))))
(%intrinsic '%integer->char 1 (lambda (a fn tail?) (list (%fx (car a)) '(struct.new 11))))
(%intrinsic '%symbol->string 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 10) '(struct.get 10 0))))
(%intrinsic '%make-symbol 1 (lambda (a fn tail?) (list (car a) '(ref.cast 9) '(struct.new 10))))
(%intrinsic '%procedure-name 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 2) '(struct.get 2 2))))
(%intrinsic '%procedure-arity 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 2) '(struct.get 2 1) '(ref.i31))))
(%intrinsic '%null 0 (lambda (a fn tail?) '((ref.null none))))
(%intrinsic '%null? 1 (lambda (a fn tail?) (%bool (list (car a) '(ref.is_null)))))
(%intrinsic '%write-byte 1
  (lambda (a fn tail?) (list (%fx (car a)) (list 'call %f-put-byte) %unspecified-code)))
(%intrinsic '%apply 2
  (lambda (a fn tail?)
    (list (car a) (cadr a)
          (list (if (and tail? (eq? (vector-ref fn 0) 'code)) 'return_call 'call) %f-apply))))

(define (%struct-intrinsics type fields)
  ;; (name index): an accessor %name for each of a struct type's fields.
  (for-each (lambda (f)
              (let ((index (cadr f)))
                (%intrinsic (car f) 1
                  (lambda (a fn tail?) (list (car a) (list 'ref.cast type) (list 'struct.get type index))))))
            fields))

(%type-test '%condition? 22)
(%intrinsic '%make-condition 3
  (lambda (a fn tail?) (list (car a) (cadr a) (caddr a) '(struct.new 22))))
(%struct-intrinsics 22 '((%condition-kind 0) (%condition-message 1) (%condition-irritants 2)))

(%type-test '%port? 23)
(%intrinsic '%make-port 2
  (lambda (a fn tail?) (list (%fx (car a)) (cadr a) '(struct.new 23))))
(%intrinsic '%port-kind 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 23) '(struct.get 23 0) '(ref.i31))))
(%struct-intrinsics 23 '((%port-data 1)))

(%type-test '%restart? 24)
(%intrinsic '%make-restart 3
  (lambda (a fn tail?) (list (car a) (cadr a) (caddr a) '(i32.const 1) '(struct.new 24))))
(%struct-intrinsics 24 '((%restart-name 0) (%restart-target 1) (%restart-procedure 2)))
(%intrinsic '%restart-active? 1
  (lambda (a fn tail?) (%bool (list (car a) '(ref.cast 24) '(struct.get 24 3)))))
(%intrinsic '%restart-deactivate! 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 24) '(i32.const 0) '(struct.set 24 3) %unspecified-code)))

(%struct-intrinsics 6 '((%cell-name 1)))
(%intrinsic '%cell-set! 2
  (lambda (a fn tail?) (list (car a) '(ref.cast 6) (cadr a) '(struct.set 6 0) %unspecified-code)))

(%intrinsic '%uncaught 1 (lambda (a fn tail?) (list (car a) (list 'throw %tag-uncaught))))
(%intrinsic '%exit 1 (lambda (a fn tail?) (list (car a) (list 'throw %tag-exit))))
(%intrinsic '%throw-unwind 2
  (lambda (a fn tail?) (list (car a) (cadr a) '(struct.new 4) (list 'throw %tag-unwind))))

(%intrinsic '%catch-unwind 3
  ;; (%catch-unwind target thunk handler): the thunk's value; or, when an
  ;; unwinding to this target arrives, the handler called with its value,
  ;; outside the try. An unwinding to another target goes on outward.
  (lambda (a fn tail?)
    (let ((target (%new-local fn 'eqref)) (handler (%new-local fn 'eqref)) (p (%new-local fn 'eqref)))
      (list (car a) (list 'local.set target) (caddr a) (list 'local.set handler)
            '(block eqref) '(block eqref)
            (list 'try_table 'eqref (list 'catch %tag-unwind 0))
            (%gen-call (cadr a) '() fn #f)
            '(end) '(br 1)
            '(end)
            (list 'local.tee p) '(ref.cast 4) '(struct.get 4 0) (list 'local.get target) '(ref.eq)
            '(if eqref)
            (%gen-call (list (list 'local.get handler))
                       (list (list (list 'local.get p) '(ref.cast 4) '(struct.get 4 1))) fn #f)
            '(else) (list 'local.get p) (list 'throw %tag-unwind)
            '(end)
            '(end)))))

(%intrinsic '%protect 2
  ;; (%protect thunk after): the thunk's value, with after called however the
  ;; thunk is left: when it returns, and when an exception leaves it, which
  ;; then goes on.
  (lambda (a fn tail?)
    (let ((after (%new-local fn 'eqref)) (v (%new-local fn 'eqref)) (x (%new-local fn 'exnref)))
      (list (cadr a) (list 'local.set after)
            '(block eqref) '(block exnref)
            '(try_table eqref (catch_all_ref 0))
            (%gen-call (car a) '() fn #f)
            '(end)
            (list 'local.set v) (%gen-call (list (list 'local.get after)) '() fn #f) '(drop)
            (list 'local.get v) '(br 1)
            '(end)
            (list 'local.set x) (%gen-call (list (list 'local.get after)) '() fn #f) '(drop)
            (list 'local.get x) '(throw_ref)
            '(end)))))

;;; ------------------------------------------------------- support functions

(define (%call-runtime name args)
  ;; A support function's call to a runtime procedure, through its cell, with
  ;; up to four arguments' code. There is no bound check: the runtime defines
  ;; every name the support functions call.
  (let ((cell (%cell-global name)) (n (length args)))
    (list (list 'global.get cell) '(struct.get 6 0) '(ref.cast 2)
          (list 'i32.const n)
          args
          (let pad ((k n)) (if (< k 4) (cons '(ref.null eq) (pad (+ k 1))) '()))
          '(ref.null 0)
          (list 'global.get cell) '(struct.get 6 0) '(ref.cast 2) '(struct.get 2 0)
          '(call_ref 1))))

(define (%nth-argument k)
  ;; In the rest-list helper: argument k (local 8) of a0..a3 and the vector.
  (list '(local.get 8) '(i32.const 4) '(i32.lt_s)
        '(if eqref)
        '(local.get 8) '(i32.eqz)
        '(if eqref) '(local.get 2) '(else)
        '(local.get 8) '(i32.const 1) '(i32.eq)
        '(if eqref) '(local.get 3) '(else)
        '(local.get 8) '(i32.const 2) '(i32.eq)
        '(if eqref) '(local.get 4) '(else) '(local.get 5) '(end)
        '(end) '(end)
        '(else)
        '(local.get 6) '(local.get 8) '(i32.const 4) '(i32.sub) '(array.get 0)
        '(end)))

(define (%emit-support!)
  ;; (argc n a0 a1 a2 a3 rest) -> the list of arguments n..argc-1
  (%add-function %f-rest-list 19 '((1 eqref) (1 i32))
    (list (list 'global.get %g-nil) '(local.set 7)
          '(local.get 0) '(i32.const 1) '(i32.sub) '(local.set 8)
          '(block) '(loop)
          '(local.get 8) '(local.get 1) '(i32.lt_s) '(br_if 1)
          (%nth-argument 8)
          '(local.get 7) '(struct.new 4) '(local.set 7)
          '(local.get 8) '(i32.const 1) '(i32.sub) '(local.set 8)
          '(br 0)
          '(end) '(end)
          '(local.get 7)))
  ;; (procedure list) -> the procedure applied to the list's elements, as a tail call
  (%add-function %f-apply 20 '((1 i32) (1 eqref) (4 eqref) (1 (ref null 0)) (1 i32))
    (list '(local.get 1) '(local.set 3)
          '(block) '(loop)
          '(local.get 3) '(ref.test 4) '(i32.eqz) '(br_if 1)
          '(local.get 2) '(i32.const 1) '(i32.add) '(local.set 2)
          '(local.get 3) '(ref.cast 4) '(struct.get 4 1) '(local.set 3)
          '(br 0)
          '(end) '(end)
          '(local.get 1) '(local.set 3)
          (map (lambda (k)
                 (list '(local.get 2) (list 'i32.const k) '(i32.gt_s)
                       '(if)
                       '(local.get 3) '(ref.cast 4) '(struct.get 4 0) (list 'local.set (+ 4 k))
                       '(local.get 3) '(ref.cast 4) '(struct.get 4 1) '(local.set 3)
                       '(end)))
               '(0 1 2 3))
          '(local.get 2) '(i32.const 4) '(i32.gt_s)
          '(if)
          '(ref.null eq) '(local.get 2) '(i32.const 4) '(i32.sub) '(array.new 0) '(local.set 8)
          '(i32.const 0) '(local.set 9)
          '(block) '(loop)
          '(local.get 9) '(local.get 2) '(i32.const 4) '(i32.sub) '(i32.ge_s) '(br_if 1)
          '(local.get 8) '(local.get 9) '(local.get 3) '(ref.cast 4) '(struct.get 4 0) '(array.set 0)
          '(local.get 3) '(ref.cast 4) '(struct.get 4 1) '(local.set 3)
          '(local.get 9) '(i32.const 1) '(i32.add) '(local.set 9)
          '(br 0)
          '(end) '(end)
          '(end)
          '(local.get 0) '(ref.cast 2) '(local.get 2)
          '(local.get 4) '(local.get 5) '(local.get 6) '(local.get 7) '(local.get 8)
          '(local.get 0) '(ref.cast 2) '(struct.get 2 0) '(return_call_ref 1)))
  ;; These four raise cog-lisp's errors, through the runtime's procedures. Only
  ;; the unbound variable's returns: with what a restart supplied.
  (%add-function %f-not-applicable 16 '()
    (list (%call-runtime '%not-applicable '(((local.get 0)))) '(drop)))
  (%add-function %f-unbound 25 '()
    (%call-runtime '%unbound-variable '(((local.get 0)))))
  (%add-function %f-arity 26 '()
    (list (%call-runtime '%arity-error '(((local.get 0)) ((local.get 1) (ref.i31)))) '(drop)))
  ;; One byte into the staging area, flushed to the console when it fills.
  (%add-function %f-put-byte 21 '()
    (list (list 'global.get %g-out) '(local.get 0) '(i32.store8 0 0)
          (list 'global.get %g-out) '(i32.const 1) '(i32.add) (list 'global.set %g-out)
          (list 'global.get %g-out) '(i32.const 4096) '(i32.ge_u)
          '(if) (list 'call %f-flush) '(end)))
  ;; The staged bytes to the console: syscall 1, write(address, length).
  (%add-function %f-flush 15 '()
    (list '(i32.const 1) '(i32.const 0) (list 'global.get %g-out) '(i32.const 0) '(i32.const 0)
          (list 'call %f-syscall) '(drop)
          '(i32.const 0) (list 'global.set %g-out)))
  (%add-function %f-overflow 15 '()
    (list (%call-runtime '%overflow '()) '(drop))))

;;; ----------------------------------------------------------------- program

(define (%module-sections run-index)
  (let ((table (make-vector %next-function #f)))
    (for-each (lambda (f) (vector-set! table (car f) f)) %functions)
    (let ((functions (cdr (vector->list table))))   ; function 0 is the import
      (for-each (lambda (f) (if (not f) (error "compile: a function was never written"))) functions)
      (list (cons 'type %runtime-types)
            (list 'import (list "env" "syscall" (list 'func 17)))
            (cons 'func (map cadr functions))
            (list 'memory '(1))
            (list 'tag 16 16 16)
            (cons 'global (reverse %globals))
            (list 'export (list "run" 'func run-index) (list "memory" 'memory 0))
            (list 'elem (cons 'declare (reverse %declared)))
            (cons 'code (map (lambda (f) (list (caddr f) (cadddr f))) functions))))))

(define (compile-program forms)
  ;; A module, as a vector of byte values, that runs the forms in order.
  (%reset!)
  (let* ((top (%make-lambda 'top #f))
         (fn (vector 'run 0 '() #f top))
         (resolved (map (lambda (form) (%resolve (%expand form) '() top))
                        (%splice-begins forms)))
         (body (map (lambda (r) (list (%gen r fn #f) '(drop))) resolved))
         (payload (%new-local fn 'eqref))
         (report (%gen-global-call '%report-error (list (list (list 'local.get payload))) fn))
         ;; 0 when the forms finish; 1 after reporting a raise no handler
         ;; took; exit's status.
         (code (list '(block eqref) '(block eqref)
                     (list 'try_table '() (list 'catch %tag-uncaught 0) (list 'catch %tag-exit 1))
                     body (list 'call %f-flush) '(i32.const 0) '(return)
                     '(end) '(unreachable) '(end)
                     (list 'local.set payload) report '(drop)
                     (list 'call %f-flush) '(i32.const 1) '(return)
                     '(end)
                     (list 'local.set payload) (list 'call %f-flush)
                     (list 'local.get payload) '(ref.cast i31) '(i31.get_s)))
         (run (%alloc-function)))
    (%add-function run 18 (reverse (vector-ref fn 2)) code)
    (%emit-support!)
    (wasm-module-bytes (%module-sections run))))

(define (%read-all port)
  (let loop ((forms '()))
    (let ((form (read port)))
      (if (eof-object? form) (reverse forms) (loop (cons form forms))))))

(define (compile-files runtime-path source)
  ;; The runtime's forms, then the source text's, as one module.
  (compile-program
   (append (call-with-input-file runtime-path %read-all)
           (%read-all (open-input-string source)))))
