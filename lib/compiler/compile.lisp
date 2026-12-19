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
;;; So far (E5): exact integers of any size, strings byte and wide,
;;; cog-lisp's condition protocol with guard and restart-case, and hygienic
;;; macros. Ratios and floats come next.

(load "wasm.lisp")

;;; ------------------------------------------------------------------ types

;; The one recursive type group every module carries (docs/runtime.md). Its
;; indices are part of the ABI between modules; append, never reorder.
(define %runtime-types
  '((rec (sub () (array (mut eqref)))                                 ; 0 vector
         (func (params (ref 2) i32 eqref eqref eqref eqref (ref null 0))
               (results eqref))                                       ; 1 code
         (sub () (struct (ref 1) i32 eqref (ref null 33) i32))        ; 2 procedure: code arity name codes index
         (sub final (2) (struct (ref 1) i32 eqref (ref null 33) i32 (ref 0))) ; 3 closure: and its environment
         (struct (mut eqref) (mut eqref))                             ; 4 pair
         (struct (mut eqref))                                         ; 5 box
         (struct (mut eqref) eqref)                                   ; 6 global cell: value symbol
         (array (mut i8))                                             ; 7 bytes
         (array (mut i32))                                            ; 8 wide characters
         (sub () (struct (mut arrayref)))                             ; 9 string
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
         (func (params eqref i32) (results))                          ; 26 arity error
         (sub final (0) (array (mut eqref)))                          ; 27 literal vector
         (sub final (9) (struct (mut arrayref)))                      ; 28 literal string
         (struct eqref eqref)                                         ; 29 hash table: equality data
         (func (params i32 i32) (results i32))                        ; 30 the runtime's repl entry
         (struct i32 (ref 0))                                         ; 31 bignum: sign, 15-bit limbs
         (struct eqref eqref)                                         ; 32 ratio: numerator denominator
         (array (ref 1))                                              ; 33 a module's codes, its procedures' functions
         (func (params eqref) (results i32))                          ; 34 identity
         (struct (ref 2) i32 (ref 0) (mut eqref))                     ; 35 frame: procedure site locals caller
         (struct exnref)                                              ; 36 an exception a frame saved
         (func (params i32) (results eqref))                          ; 37 resume: the depth to put back
         (func (params eqref i32) (results eqref))                    ; 38 rewound: a value, or an exception thrown
         (struct (ref 0)))                                            ; 39 record: its type, then its fields
   ;; The error tags' type, outside the group. JavaScriptCore links an import
   ;; whose tag type is a bare func type, but not one that is a rec group's
   ;; member, so this copy sits after the group (index 40): no other index
   ;; moves, and every module declares it the same way.
   (func (params eqref) (results))))                                 ; 40 the error tags'

;; The fixed globals, in index order.
(define %g-false 0)
(define %g-true 1)
(define %g-nil 2)
(define %g-unspecified 3)
(define %g-unbound 4)
(define %g-eof 5)
(define %g-out 6)
(define %g-fuel 7)        ; procedure entries left before the next interrupt poll
(define %g-depth 8)       ; the stack's weight since the outermost entry (docs/runtime.md, "Frames on the heap")
(define %g-mark 9)        ; the depth past which a call site does not call
(define %g-unwinding 10)  ; 1 while the stack unwinds into frames on the heap
(define %g-head 11)       ; the frames saved so far: the innermost
(define %g-tail 12)       ; and the outermost
(define %g-symbols 13)    ; a vector of the module's symbols, set at the start
(define %g-codes 14)      ; the module's codes (type 33): each procedure's function, in the order made
(define %g-stamp 15)      ; a fixnum that tells the module's procedures apart from another build's

;; A mark no depth reaches: the largest fixnum, as %depth-mark answers it.
;; `(%runtime.%stack-mark 1073741823)` sets it, for measuring how deep the
;; engine's own stack goes.
(define %no-mark 1073741823)

;; The mark a module starts with (docs/runtime.md, "Frames on the heap"). The
;; depth counted at the engine's own overflow is about 44,000 in Edge's
;; worker, the shallowest stack the runtime runs on, and 60,000 to 100,000 on
;; Node's main thread; past this the frames spill to the heap instead.
(define %default-mark 16000)

;; The most a trampoline's chain holds, in units of %frame-base and each
;; frame's saved locals: a recursion that would hold more raises `stack
;; overflow`, as one past the engine's stack does when no mark is set, rather
;; than filling the heap. About 2.7 million frames of a procedure that saves
;; one local, a few hundred megabytes.
(define %held-limit 24000000)

;; A frame's weight is the function's locals and this, in the units the
;; depth counts: about a minimal Wasm frame's share each.
(define %frame-base 8)

;; How many procedure entries run between two polls for an interrupt: each
;; poll is a call to the host, so it is rare, and still often enough that
;; Ctrl+C is answered at once.
(define %fuel 100000)

;; The support functions the compiler writes into every module. Functions 0
;; and 1 are imported: the machine's syscall, and the host's identity, which
;; numbers objects as it first sees them, for an image to find what it has
;; written already (docs/runtime.md, "Images").
(define %f-syscall 0)
(define %f-identity 1)
(define %f-rest-list 2)
(define %f-apply 3)
(define %f-not-applicable 4)
(define %f-unbound 5)
(define %f-put-byte 6)
(define %f-flush 7)
(define %f-overflow 8)
(define %f-arity 9)
(define %f-poll 10)
(define %f-resume 11)
(define %f-append 12)
(define %f-rewound 13)
(define %first-lambda-function 14)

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
(define %lambdas '())        ; the procedures' function indices, newest first: the codes, reversed
(define %lambda-count 0)     ; how many; a procedure's index in the codes is its place among them
(define %lambda-hash 0)      ; the stamp: a hash of each procedure's arity and name, in order
(define %lambda-docs '())    ; (place . documentation) for each documented procedure, newest first
(define %docs-global #f)     ; a module that is not a line: its global of the docs, once one is asked for

;; What kind of module is being written (docs/runtime.md, "A line's module"):
;;   whole    the runtime and a program together, as one module
;;   runtime  the runtime alone, which puts its cells in a table it exports
;;   line     one line of a session, linked against the runtime's module
;; A line's globals are mutable and filled in by its prologue: its cells
;; from the runtime's table, its symbols interned by the runtime, so that
;; they are the runtime's own objects.
(define %mode 'whole)
(define %prologue '())       ; line mode: code that fills the globals, newest first
(define %new-cells 0)        ; line mode: the cells this line adds to the table

;; What a session keeps from one line to the next.
(define %session-cells '())  ; symbol -> index of its cell in the table
(define %session-size 0)     ; the table's length

(define (%reset!)
  (set! %prologue '())
  (set! %new-cells 0)
  (if (not (eq? %mode 'line))
      (begin (set! %session-cells '())
             (set! %session-size 0)
             (set! %macros '())
             (set! %libraries '())
             (set! %libraries-in-place '())
             (set! %runtime-defined '())))
  (set! %functions '())
  (set! %next-function %first-lambda-function)
  (set! %globals '())
  (set! %next-global 0)
  (set! %symbol-globals '())
  (set! %cell-globals '())
  (set! %declared '())
  (set! %lambdas '())
  (set! %lambda-count 0)
  (set! %lambda-hash 7)
  (set! %lambda-docs '())
  (set! %docs-global #f)
  (set! %env '())
  (set! %in-eval #f)
  (set! %in-program #f)
  (set! %program-globals '())
  (if (eq? %mode 'line)
      (set! %next-global 13)         ; the fixed globals are the runtime's, imported
      (begin
        (for-each (lambda (k) (%add-global 'eqref #f (list (list 'i32.const k) '(struct.new 13))))
                  '(0 1 2 3 4 5))
        (%add-global 'i32 #t '((i32.const 0)))
        (%add-global 'i32 #t (list (list 'i32.const %fuel)))
        (%add-global 'i32 #t '((i32.const 0)))
        (%add-global 'i32 #t (list (list 'i32.const %default-mark)))
        (%add-global 'i32 #t '((i32.const 0)))
        (%add-global 'eqref #t '((ref.null eq)))
        (%add-global 'eqref #t '((ref.null eq)))))
  (%add-global 'eqref #t (list (list 'global.get %g-nil)))
  ;; The codes and the stamp, known only once every procedure is compiled:
  ;; a line sets them at the top of its run, before its prologue; another
  ;; module's are filled in then (%codes-and-stamp).
  (%add-raw-global! (if (eq? %mode 'line) '((ref null 33) #t ((ref.null 33))) '((ref 33) #f ((%codes)))))
  (%add-raw-global! (if (eq? %mode 'line) '(i32 #t ((i32.const 0))) '(i32 #f ((%stamp))))))

(define (%add-raw-global! entry)
  (set! %globals (cons entry %globals))
  (set! %next-global (+ %next-global 1)))

(define (%codes-code)
  ;; The module's codes: each procedure's function, in the order they were made.
  (let ((indices (reverse %lambdas)))
    (append (map (lambda (i) (list 'ref.func i)) indices)
            (list (list 'array.new_fixed 33 (length indices))))))

(define (%fill-codes-and-stamp!)
  ;; A module that is not a line: its codes and stamp globals' constant
  ;; expressions, now that every procedure is compiled.
  (set! %globals
        (map (lambda (g)
               (cond ((equal? (caddr g) '((%codes))) (list (car g) (cadr g) (%codes-code)))
                     ((equal? (caddr g) '((%docs))) (list (car g) (cadr g) (%flatten (%const-expr (%docs)))))
                     ((equal? (caddr g) '((%stamp))) (list (car g) (cadr g) (list (list 'i32.const %lambda-hash))))
                     (else g)))
             %globals)))

(define (%docs)
  ;; The module's documented procedures, as the runtime keeps them beside its
  ;; codes: (place . documentation), in the order they were made.
  (reverse %lambda-docs))

(define (%own-docs-code)
  ;; Code for the module's docs. A line knows them all once its forms are
  ;; compiled, where its run begins; another module fills a global in last,
  ;; as it does its codes (%fill-codes-and-stamp!).
  (if (eq? %mode 'line)
      (%gen-const (%docs))
      (begin
        (if (not %docs-global)
            (begin (set! %docs-global %next-global)
                   (%add-raw-global! '(eqref #f ((%docs))))))
        (list (list 'global.get %docs-global)))))

(define (%hash-step h x)
  ;; One step of the stamp's hash, kept within a fixnum.
  (modulo (+ (* h 31) x) 536870909))

(define (%note-lambda! index L)
  ;; L's function, as the next of the module's procedures; answers its place.
  (let ((ordinal %lambda-count) (name (%lambda-name L)))
    (set! %lambdas (cons index %lambdas))
    (set! %lambda-count (+ ordinal 1))
    (if (%lambda-doc L) (set! %lambda-docs (cons (cons ordinal (%lambda-doc L)) %lambda-docs)))
    (set! %lambda-hash (%hash-step %lambda-hash (%arity-code L)))
    (if (symbol? name)
        (for-each (lambda (c) (set! %lambda-hash (%hash-step %lambda-hash (char->integer c))))
                  (string->list (symbol->string name))))
    ordinal))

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
    (if (eq? %mode 'line)
        (let ((type (if (and (pair? type) (eq? (car type) 'ref)) (list 'ref 'null (cadr type)) type)))
          (set! %globals (cons (list type #t (list (if (pair? type) (list 'ref.null (caddr type)) '(ref.null eq))))
                               %globals))
          (set! %prologue (cons (list init (list 'global.set index)) %prologue)))
        (set! %globals (cons (list type mutable? (%flatten init)) %globals)))
    (set! %next-global (+ index 1))
    index))

(define (%alloc-function)
  (let ((index %next-function))
    (set! %next-function (+ index 1))
    index))

(define (%add-function index type locals code)
  (set! %functions (cons (list index type locals (%flatten code)) %functions)))

;; cog-lisp's map takes one list, so two lists are walked here.
(define (%map-two f a b)
  (if (pair? a) (cons (f (car a) (car b)) (%map-two f (cdr a) (cdr b))) '()))

(define (%lookup-global key alist)
  (let ((entry (assq key alist))) (and entry (cdr entry))))

;;; -------------------------------------------------------------- constants

(define (%fixnum? n)
  (and (exact-integer? n) (<= -1073741824 n 1073741823)))

;; A module's run has no parameters, and its first local, made before any
;; other, is an i32 the prologue's calls to the runtime keep the depth in
;; (%call-runtime). They run one after another, so they share it.
(define %run-depth-local 0)

(define (%string-expr s . literal)
  ;; A string's characters are bytes (type 7) when every code fits in one,
  ;; and wide (type 8) otherwise. A literal is type 28, which the runtime
  ;; will not change, as the reference evaluator will not.
  (let* ((codes (map char->integer (string->list s)))
         (wide? (let loop ((cs codes)) (and (pair? cs) (or (> (car cs) 255) (loop (cdr cs)))))))
    (list (map (lambda (c) (list 'i32.const c)) codes)
          (list 'array.new_fixed (if wide? 8 7) (length codes))
          (if (pair? literal) '(struct.new 28) '(struct.new 9)))))

(define (%symbol-global s)
  (or (%lookup-global s %symbol-globals)
      (let ((g (%add-global 'eqref #f
                            (if (eq? %mode 'line)
                                ;; The runtime's symbol of that name.
                                (%call-runtime 'string->symbol (list (%string-expr (symbol->string s) #t))
                                               %run-depth-local)
                                (list (%string-expr (symbol->string s) #t) '(struct.new 10))))))
        (set! %symbol-globals (cons (cons s g) %symbol-globals))
        g)))

(define (%cell-global s)
  (cond ((%lookup-global s %cell-globals))
        ((eq? %mode 'line)
         (let ((g (%line-cell s)))
           (set! %cell-globals (cons (cons s g) %cell-globals))
           g))
        (else (%module-cell s))))

(define (%line-cell s)
  ;; A line's global for s's cell, which the runtime's %session-cell finds
  ;; by name when the line links: the session's cell of that name, or a new
  ;; one. So a line's bytes depend on its text alone, and any compiler, the
  ;; host's or one running in the session, can link lines into it. The cell
  ;; of %session-cell itself is the table's first.
  (if (eq? s (%private-name '%session-cell))
      (%add-global '(ref 6) #f (list '(i32.const 0) '(table.get 0) '(ref.cast 6)))
      (%add-global '(ref 6) #f
                   (list (%call-runtime '%session-cell (list (%string-expr (symbol->string s) #t))
                                        %run-depth-local)
                         '(ref.cast 6)))))

(define (%module-cell s)
  (let* ((name (%symbol-global s))
         (g (%add-global '(ref 6) #f
                         (list (list 'global.get %g-unbound) (list 'global.get name)
                               '(struct.new 6)))))
    (set! %cell-globals (cons (cons s g) %cell-globals))
    g))

(define (%const-expr d)
  ;; Instructions, valid in a constant expression, that make the datum.
  (cond ((%fixnum? d) (list (list 'i32.const d) '(ref.i31)))
        ((exact-integer? d) (%bignum-expr d))
        ;; A ratio, in lowest terms with a positive denominator, as the runtime keeps one.
        ((and (number? d) (exact? d))
         (list (%const-expr (numerator d)) (%const-expr (denominator d)) '(struct.new 32)))
        ((eq? d #f) (list (list 'global.get %g-false)))
        ((eq? d #t) (list (list 'global.get %g-true)))
        ((null? d) (list (list 'global.get %g-nil)))
        ((symbol? d) (list (list 'global.get (%symbol-global d))))
        ((string? d) (%string-expr d #t))
        ((char? d) (list (list 'i32.const (char->integer d)) '(struct.new 11)))
        ((and (number? d) (inexact? d) (real? d)) (list (list 'f64.const d) '(struct.new 12)))
        ((pair? d) (list (%const-expr (car d)) (%const-expr (cdr d)) '(struct.new 4)))
        ((vector? d)
         (list (map %const-expr (vector->list d)) (list 'array.new_fixed 27 (vector-length d))))
        (else (error "compile: cannot compile the constant:" d))))

;; A bignum: its sign (1 or -1), and its magnitude as a vector of 15-bit
;; limbs, lowest first, as the runtime's arithmetic keeps it. A constant is
;; never in the fixnum range, as the runtime folds those to fixnums.
(define (%bignum-expr d)
  (let loop ((m (abs d)) (limbs '()))
    (if (= m 0)
        (let ((limbs (reverse limbs)))
          (list (list 'i32.const (if (< d 0) -1 1))
                (map (lambda (l) (list (list 'i32.const l) '(ref.i31))) limbs)
                (list 'array.new_fixed 0 (length limbs))
                '(struct.new 31)))
        (loop (quotient m 32768) (cons (remainder m 32768) limbs)))))

(define (%gen-const d)
  (cond ((%fixnum? d) (list (list 'i32.const d) '(ref.i31)))
        ((or (eq? d #f) (eq? d #t) (null? d)) (%const-expr d))
        ((symbol? d) (list (list 'global.get (%symbol-global d))))
        (else (list (list 'global.get (%add-global 'eqref #f (%const-expr d)))))))

;;; ------------------------------------------------------------- expansion

;; Core forms:
;;   (%const datum) (%unspecified) (%ref sym) (%set! sym e) (%define sym e)
;;   (%if e e e) (%begin e ...) (%call e e ...) (%intrinsic name e ...)
;;   (%let ((sym e) ...) e) (%lambda fixed-syms rest-sym-or-#f e name-or-#f doc-or-#f)
;; A %define may end in `global', for one an eval made: it may stand anywhere.
;;
;; Expansion is hygienic, as the reference evaluator's is: a syntax-rules
;; template's identifiers become aliases that mean what they meant where the
;; macro was defined. Every local variable is renamed to a fresh symbol here,
;; so in the core forms a local never collides with another or with a global,
;; and a global is its own symbol.

;;; Identifiers and what they mean

;; An alias: #(%alias serial identifier env base). It means what identifier
;; means in env; base is the symbol under all the aliasing. The serial makes
;; two aliases unequal at once, for the equal?-keyed tables of cog-lisp.
(define %alias-serial 0)

(define (%alias-make id env)
  (set! %alias-serial (+ %alias-serial 1))
  (vector '%alias %alias-serial id env (if (%alias? id) (%alias-base id) id)))

(define (%alias? x) (and (vector? x) (= (vector-length x) 5) (eq? (vector-ref x 0) '%alias)))
(define (%alias-id a) (vector-ref a 2))
(define (%alias-env a) (vector-ref a 3))
(define (%alias-base a) (vector-ref a 4))
(define (%identifier? x) (or (symbol? x) (%alias? x)))
(define (%id-symbol x) (if (%alias? x) (%alias-base x) x))

(define (%cl-keyword? x)
  ;; Whether x is a keyword: a symbol spelled with a leading colon. As the
  ;; standard has it, a keyword is a constant whose value is itself, so it
  ;; evaluates to itself and cannot be defined or set.
  (and (%identifier? x)
       (let ((name (symbol->string (%id-symbol x))))
         (and (> (string-length name) 1) (char=? (string-ref name 0) #\:)))))

(define (%not-a-keyword who x)
  (if (%cl-keyword? x)
      (%compile-error (string-append who ": " (symbol->string (%id-symbol x)) " is a keyword, a constant"))))

;; A meaning: a local variable #(%var symbol), a macro #(%macro kind
;; expander), or, for an identifier bound nowhere, its global symbol.
(define (%var-meaning s) (vector '%var s))
(define (%var-meaning? m) (and (vector? m) (= (vector-length m) 2) (eq? (vector-ref m 0) '%var)))
(define (%var-meaning-symbol m) (vector-ref m 1))
(define (%macro-make kind expander) (vector '%macro kind expander))
;; A macro with documentation carries it fourth; one an image saved before
;; macros had any has three.
(define (%macro? m) (and (vector? m) (memv (vector-length m) '(3 4)) (eq? (vector-ref m 0) '%macro)))
(define (%macro-doc m) (and (= (vector-length m) 4) (vector-ref m 3)))
(define (%documented-macro m doc)
  (if (string? doc) (vector '%macro (vector-ref m 1) (vector-ref m 2) doc) m))

(define %env '())     ; identifier -> meaning, innermost first: where expansion is
(define %macros '())  ; global symbol -> macro, from top-level definitions

(define (%meaning id env)
  (let ((entry (assq id env)))
    (cond (entry (cdr entry))
          ((%alias? id) (%meaning (%alias-id id) (%alias-env id)))
          (else (%unqualify id)))))

(define (%macro-of m)
  ;; The macro a meaning names, if it names one.
  (cond ((%macro? m) m)
        ((symbol? m) (%lookup-global m %macros))
        (else #f)))

(define (%special-of m)
  (and (symbol? m) (assq m %special-forms)))

(define (%keyword? x name)
  ;; Whether x is an identifier meaning the global name, as else and => must.
  (and (%identifier? x) (eq? (%meaning x %env) name)))

(define (%form-is? form name)
  (and (pair? form) (%keyword? (car form) name)))

(define %core-ids '())

(define (%k name)
  ;; An identifier that means the global name wherever it is used. The
  ;; derived forms are written with these, so a local binding of if or let
  ;; where they are used does not capture them.
  (or (%lookup-global name %core-ids)
      (let ((a (%alias-make name '())))
        (set! %core-ids (cons (cons name a) %core-ids))
        a)))

(define (%strip x)
  ;; A datum with its aliases turned back into symbols, as quote sees it.
  (cond ((%alias? x) (%alias-base x))
        ((pair? x) (cons (%strip (car x)) (%strip (cdr x))))
        ((vector? x) (list->vector (map %strip (vector->list x))))
        (else x)))

(define (%with-env env thunk)
  (let ((saved %env))
    (set! %env env)
    (let ((result (thunk)))
      (set! %env saved)
      result)))

(define (%bind-vars ids)
  ;; Each identifier bound to a fresh variable: (identifier . meaning) each.
  (map (lambda (id) (cons id (%var-meaning (gensym)))) ids))

(define (%var-symbols bindings)
  (map (lambda (b) (%var-meaning-symbol (cdr b))) bindings))

;;; Macros

(define (%expand-macro macro form)
  (%with-tool-node form
    (lambda ()
      (if (not %tooling-active) (%expand-macro-body macro form)
          (let ((saved %tooling-origin))
            (dynamic-wind
             (lambda () (set! %tooling-origin (hash-table-ref/default %tool-macro-origins macro #f)))
             (lambda ()
               (guard (e (#t (%tool-record-error e (%tool-error-message e)) (raise e)))
                 (%expand-macro-body macro form)))
             (lambda () (set! %tooling-origin saved))))))))

(define (%expand-macro-body macro form)
  ;; One expansion of a use. A syntax-rules macro gets the form and where it
  ;; is used; a define-macro gets the operands, aliases and all, as the
  ;; reference evaluator gives them.
  (let ((expander (vector-ref macro 2)))
      (let ((result (if (eq? (vector-ref macro 1) 'syntax-rules)
                      (expander form %env)
                      (apply expander (cdr form)))))
      (if %tooling-active (%tool-expansion form result macro))
      result)))

(define (%head-expand form)
  ;; The form, with a macro use at its head expanded until there is none.
  (if (and (pair? form) (%identifier? (car form)))
      (let* ((m (%meaning (car form) %env)) (macro (%macro-of m)))
        (if (and macro (not (%special-of m)))
            (%head-expand (%expand-macro macro form))
            form))
      form))

(define (%macro-definition form)
  (let ((result (%macro-definition-body form)))
    (if %tooling-active
        (let* ((node (or (%tool-node form) %tooling-current))
               (name-node (and (%tool-actual-node form) (%tool-defined-node node)))
               (location (or name-node node)))
          (if location
              (hash-table-set!
               %tool-macro-origins (cdr result)
               (%tool-object
                (list (cons "uri" (%tool-uri location)) (cons "range" (%tool-span location))
                      (cons "id" (if (null? %env) (%tool-global-id (%id-symbol (car result)))
                                     (if name-node (%tool-local-id name-node)
                                         (string-append "generated:" (%tool-local-id location) ":" (symbol->string (%id-symbol (car result)))))))))))))
    result))

(define (%macro-definition-body form)
  ;; A define-syntax or define-macro, as (identifier . macro). A define-macro's
  ;; expander is evaluated by the Lisp running the compiler, so it can use
  ;; that Lisp's procedures but not the program's.
  (if (%keyword? (car form) 'define-macro)
      (let ((head (cadr form)))
        (if (not (and (pair? head) (%identifier? (car head))))
            (error "compile: define-macro: bad syntax:" (%strip form)))
        ;; A string before at least one more form is its documentation, as
        ;; a lambda's is.
        (cons (car head)
              (%documented-macro
               (%macro-make 'define-macro
                             (%tool-transformer (cons 'lambda (cons (cdr head) (cddr form)))))
               (and (pair? (cddr form)) (pair? (cdddr form)) (caddr form)))))
      ;; (define-syntax name [documentation] transformer)
      (let ((name (cadr form)) (spec (list-ref form (- (length form) 1))))
        (if (not (and (%identifier? name) (<= 3 (length form) 4)))
            (error "compile: define-syntax: bad syntax:" (%strip form)))
        (if (not (and (pair? spec) (%keyword? (car spec) 'syntax-rules)))
            (error "compile: define-syntax: only syntax-rules transformers are compiled:"
                   (%id-symbol name)))
        (cons name (%documented-macro (%csr-make spec %env (%id-symbol name))
                                      (and (= (length form) 4) (caddr form)))))))

(define (%define-macro-form x)
  ;; A top-level define-syntax or define-macro defines a global macro.
  (let ((d (%macro-definition x)))
    (set! %macros (cons (cons (%id-symbol (car d)) (cdr d)) %macros))
    (if (and %tooling-active (not %tooling-reflective) (null? %env) (not (%tool-actual-node x)))
        (%tool-generated-definition x (%id-symbol (car d)) "macro"))
    '(%unspecified)))

;;; The expander

(define %special-forms '())

(define (%special name expand)
  (set! %special-forms (cons (cons name expand) %special-forms)))

(define %tooling-active #f)
(define %tooling-current #f)
(define %tooling-nodes #f)
(define %tooling-diagnostics '())
(define %tooling-expansions '())
(define %tooling-last-error #f)
(define %tooling-cursors #f)
(define %tooling-reflective #f)
(define %tool-generated-declarations '())
(define %tool-macro-origins #f)
(define %tooling-origin #f)

(define (%expand x)
  (if %tooling-active
      (let ((result (%with-tool-node x (lambda () (%expand-body x)))))
        (%tool-derived x)
        result)
      (%expand-body x)))

(define (%expand-body x)
  (cond ((%cl-keyword? x) (list '%const (%id-symbol x)))
        ((%identifier? x)
         (let ((m (%meaning x %env)))
           (cond ((%var-meaning? m) (list '%ref (%var-meaning-symbol m)))
                 ((%macro-of m)
                  (%compile-error (string-append (symbol->string (%id-symbol x))
                                                 ": a macro, used as a variable")))
                 ((%special-of m)
                  (%compile-error (string-append (symbol->string (%id-symbol x))
                                                 ": a special form, used as a variable")))
                 (else (list '%ref (%global-name m))))))
        ((pair? x)
         (let* ((head (car x))
                (m (if (%identifier? head) (%meaning head %env) #f)))
           (cond ((%special-of m) => (lambda (entry) ((cdr entry) x)))
                 ((%macro-of m) => (lambda (macro) (%expand (%expand-macro macro x))))
                 ;; The program reaches intrinsics only through the derived
                 ;; forms' identifiers, aliases: its own %car is its own.
                 ((and (symbol? m) (or (not %in-program) (%alias? head)) (assq m %intrinsics))
                  => (lambda (entry)
                       (if (not (= (length (cdr x)) (cadr entry)))
                           (error "compile: wrong number of arguments to an intrinsic:" (%strip x)))
                       (cons '%intrinsic (cons m (map %expand (cdr x))))))
                 ((and (pair? head) (%keyword? (car head) 'lambda) (pair? (cdr head))
                       (list? (cadr head)) (= (length (cadr head)) (length (cdr x))))
                  ;; ((lambda (a b) body) x y) is a let: no closure is made.
                  (%expand (cons (%k 'let) (cons (%map-two list (cadr head) (cdr x)) (cddr head)))))
                 (else (cons '%call (map %expand x))))))
        ((null? x) '(%const ()))   ; () evaluates to itself, as in cog-lisp
        (else (list '%const (%strip x)))))

(define (%expand-sequence forms)
  (cond ((null? forms) '(%unspecified))
        ((null? (cdr forms)) (%expand (car forms)))
        (else (cons '%begin (map %expand forms)))))

(define (%splice-begins forms)
  (cond ((null? forms) '())
        ((and (pair? (car forms)) (eq? (caar forms) 'begin))
         (append (%splice-begins (cdar forms)) (%splice-begins (cdr forms))))
        (else (cons (car forms) (%splice-begins (cdr forms))))))

(define (%unspecified-source) (list (%k 'if) #f #f))

(define (%definition x)
  ;; (define name value) or (define (name . params) body ...), as
  ;; (identifier . value-source).
  (let ((d (if (pair? (cadr x))
               (cons (caadr x)
                     (cons (%k '%named-lambda) (cons (%id-symbol (caadr x)) (cons (cdadr x) (cddr x)))))
               (cons (cadr x) (if (pair? (cddr x)) (caddr x) (%unspecified-source))))))
    (%not-a-keyword "define" (car d))
    d))

(define (%named name source)
  ;; A lambda bound to a name is named by it, so it prints as #<procedure name>.
  (if (and (pair? source) (%keyword? (car source) 'lambda))
      (cons (%k '%named-lambda) (cons (%id-symbol name) (cdr source)))
      source))

(define %def-tag (list 'definition))

(define (%body forms)
  ;; A body's definitions, wherever they stand among its forms, are variables
  ;; of the whole body, each assigned where its definition stands: the
  ;; reference evaluator's frame slots. A define-syntax or define-macro there
  ;; defines a macro for the rest of the body. `begin' splices.
  (let scan ((pending forms) (steps '()) (env %env) (defined '()))
    (if (pair? pending)
        (let ((form (%with-env env (lambda () (%head-expand (car pending))))))
          (%with-env env
            (lambda ()
              (cond ((%form-is? form 'begin)
                     (scan (append (cdr form) (cdr pending)) steps env defined))
                    ((%form-is? form 'define)
                     (let* ((d (%definition form))
                            (b (cons (car d) (%var-meaning (gensym)))))
                       (scan (cdr pending) (cons (cons %def-tag (cons b (cdr d))) steps)
                             (cons b env) (cons b defined))))
                    ((or (%form-is? form 'define-syntax) (%form-is? form 'define-macro))
                     (scan (cdr pending) steps (cons (%macro-definition form) env) defined))
                    ((%form-is? form 'define-record-type)
                     (scan (cons (%record-definitions form) (cdr pending)) steps env defined))
                    (else (scan (cdr pending) (cons form steps) env defined))))))
        (%with-env env
          (lambda ()
            (let* ((steps (reverse steps))
                   (code (map (lambda (s)
                                (if (and (pair? s) (eq? (car s) %def-tag))
                                    (let ((b (cadr s)))
                                      (list '%set! (%var-meaning-symbol (cdr b))
                                            (%expand (%named (car b) (cddr s)))))
                                    (%expand s)))
                              steps))
                   (code (if (or (null? steps)
                                 (let ((last (list-ref steps (- (length steps) 1))))
                                   (and (pair? last) (eq? (car last) %def-tag))))
                             (append code '((%unspecified)))
                             code))
                   (sequence (if (null? (cdr code)) (car code) (cons '%begin code))))
              (if (null? defined)
                  sequence
                  (list '%let (map (lambda (s) (list s '(%unspecified))) (%var-symbols (reverse defined)))
                        sequence))))))))

(define (%params p)
  ;; A parameter list as (fixed . rest), rest #f when there is none.
  (cond ((null? p) (cons '() #f))
        ((%identifier? p) (cons '() p))
        ((and (pair? p) (%identifier? (car p)))
         (let ((r (%params (cdr p)))) (cons (cons (car p) (car r)) (cdr r))))
        (else (error "compile: bad parameter list:" (%strip p)))))

(define (%lambda-form params body name)
  ;; A string before at least one more form is the procedure's documentation,
  ;; as the reference evaluator's and Common Lisp's is; it stays in the body.
  (let* ((p (%params params))
         (fixed (%bind-vars (car p)))
         (rest (if (cdr p) (%bind-vars (list (cdr p))) '())))
    (list '%lambda (%var-symbols fixed) (if (cdr p) (car (%var-symbols rest)) #f)
          (%with-env (append fixed (append rest %env)) (lambda () (%body body)))
          (and name (%id-symbol name))
          (and (pair? body) (string? (car body)) (pair? (cdr body)) (car body)))))

(%special 'quote (lambda (x) (list '%const (%strip (cadr x)))))

(%special 'if
  (lambda (x)
    (list '%if (%expand (cadr x)) (%expand (caddr x))
          (if (pair? (cdddr x)) (%expand (cadddr x)) '(%unspecified)))))

(%special 'define
  (lambda (x)
    (let* ((d (%definition x)) (source (%named (car d) (cdr d))))
      (if (and %tooling-active (null? %env) (not (%tool-actual-node x)))
          (%tool-generated-definition x (%id-symbol (car d))))
      (if (and %in-program (null? %env)) (%define-for-macros (%id-symbol (car d)) source))
      (if (not %in-program) (set! %runtime-defined (cons (%id-symbol (car d)) %runtime-defined)))
      (let ((form (list '%define (%global-name (%id-symbol (car d))) (%expand source))))
        (if %in-eval (append form '(global)) form)))))

;; Whether the forms being expanded are the program's, not the runtime's.
(define %in-program #f)
(%special '%program (lambda (x) (set! %in-program #t) '(%program-start)))

;;; The runtime's names and the program's

;; Every global the runtime defines is private to it: its code refers to its
;; own cell, under the name %private-name gives. A program that refers to one
;; of the runtime's names gets a cell of its own, set from the runtime's when
;; the program starts. So a program that redefines car or display changes its
;; own, and the runtime's error reports and printer go on using theirs, as
;; the reference evaluator's built-ins do.
(define %runtime-defined '())   ; the names the runtime defines
(define %program-globals '())   ; the global names the program refers to

(define (%private-name s)
  (string->symbol (string-append "%runtime." (symbol->string s))))

(define (%private? s) (%string-prefix? "%runtime." (symbol->string s)))

(define (%global-name s)
  ;; The cell a global name means where it is being expanded.
  (cond ((%private? s) s)
        (%in-program
         (if (not (memq s %program-globals)) (set! %program-globals (cons s %program-globals)))
         s)
        (else (%private-name s))))

(define (%program-start-forms)
  ;; At the program's start: each runtime name it refers to, set from the
  ;; runtime's own.
  (let ((copies (let loop ((names %program-globals) (out '()))
                  (cond ((null? names) out)
                        ;; In a session, %session-cell copies it, when the
                        ;; line first names it.
                        ((and (memq (car names) %runtime-defined) (not (eq? %mode 'line)))
                         (loop (cdr names)
                               (cons (list '%define (car names) (list '%ref (%private-name (car names)))) out)))
                        (else (loop (cdr names) out))))))
    (if (null? copies) '(%unspecified) (cons '%begin copies))))

;; The names %define-for-macros has defined in the Lisp running the compiler.
(define %host-defined '())

(define (%host-bound? name)
  (guard (e (#t #f)) (eval name) #t))

(define (%define-for-macros name source)
  ;; A define-macro's expander runs in the Lisp running the compiler, so a
  ;; procedure the program defines at its top level is defined there too, for
  ;; expanders to call: unless that Lisp has the name already, which the
  ;; compiler then leaves alone. Only procedures: defining one runs nothing.
  ;; Not when this compiler runs in the session it compiles for: linking the
  ;; line defines the procedure there.
  (if (and (not %live?) (%form-is? source '%named-lambda)
           (or (memq name %host-defined) (not (%host-bound? name))))
      (begin
        (eval (%strip (list 'define name (cons 'lambda (cddr source)))))
        (if (not (memq name %host-defined)) (set! %host-defined (cons name %host-defined))))))

(%special 'define-syntax %define-macro-form)
(%special 'define-macro %define-macro-form)

(%special 'syntax-rules
  (lambda (x) (error "compile: syntax-rules: only as a macro's transformer")))

(%special 'lambda (lambda (x) (%lambda-form (cadr x) (cddr x) #f)))

(%special '%named-lambda (lambda (x) (%lambda-form (caddr x) (cdddr x) (cadr x))))

(%special 'begin (lambda (x) (%expand-sequence (cdr x))))

(%special 'set!
  (lambda (x)
    (if (not (and (list? x) (= (length x) 3)))
        (%compile-error (string-append "set!: bad syntax: " (%clc-show x))))
    (let ((target (cadr x)))
      (%not-a-keyword "set!" target)
      (cond ((%identifier? target)
             (let ((m (%meaning target %env)))
               (cond ((%var-meaning? m) (list '%set! (%var-meaning-symbol m) (%expand (caddr x))))
                     ((symbol? m) (list '%set! (%global-name m) (%expand (caddr x))))
                     (else (%compile-error (string-append "set!: " (symbol->string (%id-symbol target))
                                                          " is a macro"))))))
            ((pair? target)
             ;; A place is SRFI 17's: ((setter proc) arg ... value), with
             ;; proc's value where the set! runs, so a redefined car's setter
             ;; is the one used, as in the reference evaluator.
             (%expand (append (list (list (%k 'setter) (car target))) (cdr target) (list (caddr x)))))
            (else (%compile-error (string-append "set!: bad name: " (%clc-show target))))))))

(%special 'let
  (lambda (x)
    (if (and (pair? (cdr x)) (%identifier? (cadr x)))
        ;; A named let is a loop: a procedure bound by letrec, called at once.
        (let ((name (cadr x)) (bindings (caddr x)) (body (cdddr x)))
          (%expand
           (cons (list (%k 'letrec) (list (list name (cons (%k 'lambda) (cons (map car bindings) body))))
                       name)
                 (map cadr bindings))))
        (let* ((bindings (cadr x))
               (inits (map (lambda (b)
                             (%expand (%named (car b) (if (pair? (cdr b)) (cadr b) (%unspecified-source)))))
                           bindings))
               (vars (%bind-vars (map car bindings))))
          (list '%let (%map-two list (%var-symbols vars) inits)
                (%with-env (append vars %env) (lambda () (%body (cddr x)))))))))

(%special 'let*
  (lambda (x)
    (if (or (null? (cadr x)) (null? (cdadr x)))
        (%expand (cons (%k 'let) (cdr x)))
        (%expand (list (%k 'let) (list (caadr x)) (cons (%k 'let*) (cons (cdadr x) (cddr x))))))))

(define (%letrec x)
  (let* ((bindings (cadr x))
         (vars (%bind-vars (map car bindings))))
    (%with-env (append vars %env)
      (lambda ()
        (list '%let
              (map (lambda (s) (list s '(%unspecified))) (%var-symbols vars))
              (cons '%begin
                    (append (%map-two (lambda (s b) (list '%set! s (%expand (%named (car b) (cadr b)))))
                                   (%var-symbols vars) bindings)
                            (list (%body (cddr x))))))))))

(%special 'letrec %letrec)
(%special 'letrec* %letrec)

(%special 'and
  (lambda (x)
    (cond ((null? (cdr x)) '(%const #t))
          ((null? (cddr x)) (%expand (cadr x)))
          (else (%expand (list (%k 'if) (cadr x) (cons (%k 'and) (cddr x)) #f))))))

(%special 'or
  (lambda (x)
    (cond ((null? (cdr x)) '(%const #f))
          ((null? (cddr x)) (%expand (cadr x)))
          (else
           (let ((t (gensym)))
             (%expand (list (%k 'let) (list (list t (cadr x)))
                            (list (%k 'if) t t (cons (%k 'or) (cddr x))))))))))

(%special 'when
  (lambda (x) (%expand (list (%k 'if) (cadr x) (cons (%k 'begin) (cddr x))))))

(%special 'unless
  (lambda (x) (%expand (list (%k 'if) (cadr x) (%unspecified-source) (cons (%k 'begin) (cddr x))))))

(%special 'cond
  (lambda (x)
    (let loop ((clauses (cdr x)))
      (if (null? clauses)
          '(%unspecified)
          (let ((clause (car clauses)))
            (cond ((%keyword? (car clause) 'else) (%expand-sequence (cdr clause)))
                  ((null? (cdr clause))
                   (%expand (list (%k 'or) (car clause) (cons (%k 'cond) (cdr clauses)))))
                  ((%keyword? (cadr clause) '=>)
                   (let ((t (gensym)))
                     (%expand (list (%k 'let) (list (list t (car clause)))
                                    (list (%k 'if) t (list (caddr clause) t)
                                          (cons (%k 'cond) (cdr clauses)))))))
                  (else
                   (list '%if (%expand (car clause)) (%expand-sequence (cdr clause))
                         (loop (cdr clauses))))))))))

(%special 'case
  ;; A clause's => calls its procedure with the key, as lib/core.lisp's case
  ;; and R7RS's do, after else as after a list of data.
  (lambda (x)
    (let ((key (gensym)))
      (%expand
       (list (%k 'let) (list (list key (cadr x)))
             (cons (%k 'cond)
                   (map (lambda (clause)
                          (let ((body (if (and (pair? (cdr clause)) (%keyword? (cadr clause) '=>))
                                          (list (list (caddr clause) key))
                                          (cdr clause))))
                            (if (%keyword? (car clause) 'else)
                                (cons (car clause) body)
                                (cons (cons (%k 'or)
                                            (map (lambda (d) (list (%k 'eqv?) key (list (%k 'quote) d)))
                                                 (car clause)))
                                      body))))
                        (cddr x))))))))

(%special 'do
  (lambda (x)
    (let ((loop (gensym)) (specs (cadr x)) (test (caddr x)) (body (cdddr x)))
      ;; Keep the recursive binding fresh, but the generated procedure anonymous.
      ;; Naming it after the gensym leaks process history into module bytes/stamps.
      (%expand
       (cons
        (list (%k 'letrec)
          (list (list loop
            (list (%k '%named-lambda) #f (map car specs)
              (list (%k 'if) (car test)
                    (cons (%k 'begin) (if (null? (cdr test)) (list (%unspecified-source)) (cdr test)))
                    (cons (%k 'begin)
                          (append body
                                  (list (cons loop (map (lambda (s) (if (pair? (cddr s)) (caddr s) (car s)))
                                                        specs)))))))))
          loop)
        (map cadr specs))))))

(define (%quasi x depth)
  ;; Source that builds a quasiquoted template.
  (cond ((not (pair? x))
         (if (vector? x)
             (list (%k 'list->vector) (%quasi (vector->list x) depth))
             (list (%k 'quote) x)))
        ((%keyword? (car x) 'unquote)
         (if (= depth 0)
             (cadr x)
             (list (%k '%cons) (list (%k 'quote) 'unquote) (%quasi (cdr x) (- depth 1)))))
        ((%keyword? (car x) 'quasiquote)
         (list (%k '%cons) (list (%k 'quote) 'quasiquote) (%quasi (cdr x) (+ depth 1))))
        ((and (pair? (car x)) (%keyword? (caar x) 'unquote-splicing) (= depth 0))
         (list (%k (%private-name '%append)) (cadar x) (%quasi (cdr x) depth)))
        (else (list (%k '%cons) (%quasi (car x) depth) (%quasi (cdr x) depth)))))

(%special 'quasiquote (lambda (x) (%expand (%quasi (cadr x) 0))))

;;; A whole program at once

;; The folder the file being expanded is in, for a load's relative path.
(define %source-dir "")
;; Whether the form being expanded came from a constant `eval', whose
;; definitions are global wherever the eval stands.
(define %in-eval #f)

(define (%runtime-call x)
  ;; x as a call of the global its head names.
  (cons '%call (cons (list '%ref (%global-name (%id-symbol (car x)))) (map %expand (cdr x)))))

(define (%path-dir path)
  (let loop ((i (- (string-length path) 1)))
    (cond ((< i 0) "")
          ((char=? (string-ref path i) #\/) (substring path 0 (+ i 1)))
          (else (loop (- i 1))))))

(define (%path-join dir path)
  ;; dir and a relative path as one path, its . and .. segments resolved,
  ;; so both dialects that run the compiler answer the same text.
  (let* ((raw (%path-input dir path))
         (lead (if (and (> (string-length raw) 0) (char=? (string-ref raw 0) #\/)) "/" "")))
    (let loop ((parts (%split-path raw)) (out '()))
      (cond ((null? parts)
             (let join ((out (reverse out)) (text lead))
               (cond ((null? out) text)
                     ((or (string=? text "") (string=? text "/"))
                      (join (cdr out) (string-append text (car out))))
                     (else (join (cdr out) (string-append text "/" (car out)))))))
            ((or (string=? (car parts) ".") (string=? (car parts) "")) (loop (cdr parts) out))
            ((and (string=? (car parts) "..") (pair? out) (not (string=? (car out) "..")))
             (loop (cdr parts) (cdr out)))
            ((and (string=? (car parts) "..") (string=? lead "/")) (loop (cdr parts) out))
            (else (loop (cdr parts) (cons (car parts) out)))))))

(define (%path-input dir path)
  ;; Join before normalization, so the protected loader can validate even
  ;; components that . or .. would discard. Absolute paths never use dir.
  (cond ((and (> (string-length path) 0) (char=? (string-ref path 0) #\~)
              (or (= (string-length path) 1) (char=? (string-ref path 1) #\/)))
         (string-append "/home" (substring path 1 (string-length path))))
        ((and (> (string-length path) 0) (char=? (string-ref path 0) #\/)) path)
        (else (string-append dir path))))

(define (%split-path s)
  (let loop ((i 0) (start 0) (parts '()))
    (cond ((= i (string-length s))
           (reverse (if (< start i) (cons (substring s start i) parts) parts)))
          ((char=? (string-ref s i) #\/)
           (loop (+ i 1) (+ i 1) (if (< start i) (cons (substring s start i) parts) parts)))
          (else (loop (+ i 1) start parts)))))

(%special 'load
  ;; In a whole program, a load of a literal path at the top level is the
  ;; file's forms, in place: the program and what it loads are one module. It
  ;; answers the path, as cog-lisp's load does. Any other load is a call of
  ;; the runtime's load, which reads the file when it runs: so is a load of
  ;; a file that is not there, which fails then in the reference evaluator's
  ;; words, and every load at the prompt, which reads the machine's files.
  (lambda (x)
    (if (and (not %repl-line?) (null? %env) (pair? (cdr x)) (string? (cadr x))
             (not (string=? (cadr x) "")) (null? (cddr x)))
        (let* ((raw (%path-input %source-dir (cadr x)))
               (resolved (%resolve-load-path raw "load"))
               (given (%path-join "" raw))
               (path (%path-join "" resolved)))
          (if (file-exists? path)
              (%load-in-place path given)
              (%runtime-call x)))
        (%runtime-call x))))

(define (%load-in-place path . result)
  ;; The forms of the file at path, expanded where the load of it stood.
  (let* ((forms (call-with-input-file path %read-all))
         (saved %source-dir))
    (set! %source-dir (%path-dir path))
    (let ((code (map (lambda (form) (%expand-guarded form %expand)) forms)))
      (set! %source-dir saved)
      ;; While its forms run, the file's relative paths are relative to
      ;; its folder, as they would be had it loaded when it ran.
      (cons '%begin
            (append (list (%load-dir-call '%enter-load (list (list '%const (%path-dir path)) (list '%const path))))
                    code
                    (list (%load-dir-call '%leave-load '())
                          (list '%const (if (pair? result) (car result) path))))))))

;; cog-lisp's require (specs/18-library-path.md): (require 'name) loads
;; name.lisp from the library folder, once. Common Lisp's require, deprecated
;; but still in the standard, does the same for a module name. In a whole
;; program, a require of a quoted name at the top level is the library's forms,
;; in place, as a load of a literal path is: the compiler reads lib/, where it
;; runs. Any other require is a call of the runtime's, which loads /lib/name.lisp
;; from the machine when it runs, and so is every require at the prompt.
(define %library-dir "lib/")   ; where the compiler finds a library
(define %libraries-in-place '())   ; the libraries this program has put in place

(%special 'require
  (lambda (x)
    (let ((name (and (pair? (cdr x)) (null? (cddr x))
                     (pair? (cadr x)) (eq? (car (cadr x)) 'quote)
                     (pair? (cdr (cadr x))) (symbol? (cadr (cadr x)))
                     (symbol->string (cadr (cadr x))))))
      (cond ((not (and name (not %repl-line?) (null? %env)
                       (file-exists? (string-append %library-dir name ".lisp"))))
             (%runtime-call x))
            ((member name %libraries-in-place) '(%unspecified))
            (else
             (set! %libraries-in-place (cons name %libraries-in-place))
             ;; The runtime learns it too, so a later require of it at run
             ;; time does not load it again.
             (list '%begin
                   (%load-dir-call '%required! (list (list '%const (string-append "/lib/" name ".lisp"))))
                   (%load-in-place (string-append %library-dir name ".lisp"))
                   '(%unspecified)))))))

(define (%load-dir-call name args)
  (cons '%call (cons (list '%ref (%private-name name)) args)))

;; A compiled program has one namespace, so a library declaration declares
;; only its name: lib:name, for a library lib, is name.
(define %libraries '())
(%special 'library
  (lambda (x)
    (if (not (memq (cadr x) %libraries)) (set! %libraries (cons (cadr x) %libraries)))
    '(%unspecified)))

(define (%unqualify s)
  (if (null? %libraries)
      s
      (let* ((text (symbol->string s)) (n (string-length text)))
        (let loop ((i 1))
          (cond ((>= i (- n 1)) s)
                ((and (char=? (string-ref text i) #\:)
                      (memq (string->symbol (substring text 0 i)) %libraries))
                 (string->symbol (substring text (+ i 1) n)))
                (else (loop (+ i 1))))))))

(%special 'eval
  ;; In a whole program, (eval 'datum) is the datum compiled where it stands,
  ;; in the global environment: such a program has no compiler when it runs.
  ;; Any other eval is a call, which compiles the datum when it runs, as the
  ;; standard's eval does, so a macro defined before then is used: a line of
  ;; a session always has the session's compiler to call.
  (lambda (x)
    (if (and (not (eq? %mode 'line))
             (pair? (cdr x)) (pair? (cadr x)) (%keyword? (car (cadr x)) 'quote)
             (or (null? (cddr x)) (null? (cdddr x))))
        (let ((saved %in-eval))
          (set! %in-eval #t)
          (let ((code (%with-env '() (lambda () (%expand-guarded (%strip (cadr (cadr x))) %expand)))))
            (set! %in-eval saved)
            code))
        (%runtime-call x))))

(%special 'let*-values
  (lambda (x)
    (let ((bindings (cadr x)))
      (if (null? bindings)
          (%expand (cons (%k 'let) (cons '() (cddr x))))
          (%expand (list (%k 'call-with-values)
                         (list (%k 'lambda) '() (cadr (car bindings)))
                         (list (%k 'lambda) (car (car bindings))
                               (cons (%k 'let*-values) (cons (cdr bindings) (cddr x))))))))))

(%special 'let-values
  ;; Every producer runs in the outer scope: each clause binds fresh names,
  ;; and the real names are bound only around the body.
  (lambda (x)
    (let* ((renames '())
           (fresh (lambda (f)
                    (let walk ((f f))
                      (cond ((pair? f) (cons (walk (car f)) (walk (cdr f))))
                            ((null? f) '())
                            (else (let ((temp (gensym)))
                                    (set! renames (cons (list f temp) renames))
                                    temp))))))
           (clauses (map (lambda (b) (list (fresh (car b)) (cadr b))) (cadr x))))
      (%expand (list (%k 'let*-values) clauses
                     (cons (%k 'let) (cons (reverse renames) (cddr x))))))))

;; define-record-type, as R7RS has it (docs/runtime.md, "Records"): the type,
;; its constructor, its predicate, and each field's accessor and modifier, as
;; definitions, so a body may hold one as it holds a define. Each field's place
;; is worked out here; the runtime's %record procedures check the type, and
;; say which procedure was given what. The reference evaluator expands it
;; alike (src/cog/interpreter.js).
(define (%record-definitions x)
  (let* ((bad (lambda () (%compile-error (string-append "define-record-type: bad syntax: " (%clc-show x)))))
         (ids? (lambda (l) (and (list? l) (let loop ((l l)) (or (null? l) (and (%identifier? (car l)) (loop (cdr l))))))))
         (parts (if (and (list? x) (>= (length x) 4)) (cdr x) (bad)))
         (type (car parts))
         (maker (cadr parts))
         (predicate (caddr parts))
         (specs (cdddr parts)))
    (if (not (and (%identifier? type) (pair? maker) (ids? maker) (%identifier? predicate)
                  (let loop ((s specs))
                    (or (null? s) (and (ids? (car s)) (<= 2 (length (car s)) 3) (loop (cdr s)))))))
        (bad))
    (let* ((name (%strip type))
           (fields (map (lambda (s) (%strip (car s))) specs))
           (args (map %strip (cdr maker)))
           (refuse (lambda (what f)
                     (%compile-error (string-append "define-record-type: " (symbol->string name) what
                                                    (symbol->string f))))))
      (let loop ((l fields))
        (if (pair? l) (begin (if (memq (car l) (cdr l)) (refuse ": a field twice: " (car l))) (loop (cdr l)))))
      (let loop ((l args))
        (if (pair? l)
            (begin (if (not (memq (car l) fields)) (refuse " has no field " (car l)))
                   (if (memq (car l) (cdr l)) (refuse ": a field twice: " (car l)))
                   (loop (cdr l)))))
      (let* ((params (map (lambda (a) (gensym)) args))
             (quoted (lambda (d) (list (%k 'quote) d)))
             (runtime (lambda (s) (%k (%private-name s))))
             (r (gensym))
             (v (gensym))
             (x (gensym)))
        (cons (%k 'begin)
              (append
               (list (list (%k 'define) type (list (runtime '%make-record-type) (quoted name) (quoted fields)))
                     (list (%k 'define) (cons (car maker) params)
                           (cons (runtime '%record)
                                 (cons type
                                       (map (lambda (f)
                                              (let find ((as args) (ps params))
                                                (cond ((null? as) #f)
                                                      ((eq? (car as) f) (car ps))
                                                      (else (find (cdr as) (cdr ps))))))
                                            fields))))
                     (list (%k 'define) (list predicate x) (list (runtime '%record-is?) type x)))
               (let loop ((s specs) (i 0) (out '()))
                 (if (null? s)
                     (reverse out)
                     (let* ((spec (car s))
                            (out (cons (list (%k 'define) (list (cadr spec) r)
                                             (list (runtime '%record-ref) type r i (quoted (%strip (cadr spec)))))
                                       out)))
                       (loop (cdr s) (+ i 1)
                             (if (pair? (cddr spec))
                                 (cons (list (%k 'define) (list (caddr spec) r v)
                                             (list (runtime '%record-set!) type r i v
                                                   (quoted (%strip (caddr spec)))))
                                       out)
                                 out)))))))))))

(%special 'define-record-type (lambda (x) (%expand (%record-definitions x))))

(%special 'parameterize
  (lambda (x)
    (%expand (list (%k (%private-name '%parameterize))
                   (cons (%k 'list) (map car (cadr x)))
                   (cons (%k 'list) (map cadr (cadr x)))
                   (cons (%k 'lambda) (cons '() (cddr x)))))))

(define (%let-syntax x recursive?)
  ;; (let-syntax ((name transformer) ...) body ...): the body, with the macros.
  ;; letrec-syntax's macros are defined where they see one another.
  (let* ((macros (map (lambda (b) (cons (car b) (%macro-make 'syntax-rules #f))) (cadr x)))
         (env (append macros %env)))
    (%map-two (lambda (m b)
             (let ((spec (cadr b)))
               (if (not (and (pair? spec) (%keyword? (car spec) 'syntax-rules)))
                   (error "compile: let-syntax: only syntax-rules transformers are compiled:"
                          (%id-symbol (car b))))
               (vector-set! (cdr m) 2
                            (vector-ref (%csr-make spec (if recursive? env %env) (%id-symbol (car b))) 2))))
           macros (cadr x))
    (%with-env env (lambda () (%body (cddr x))))))

(%special 'let-syntax (lambda (x) (%let-syntax x #f)))
(%special 'letrec-syntax (lambda (x) (%let-syntax x #t)))

(%special 'syntax-error
  (lambda (x)
    (%compile-error
     (let loop ((parts (cddr x))
                (text (if (string? (cadr x)) (cadr x) (%clc-show (cadr x)))))
       (if (null? parts) text (loop (cdr parts) (string-append text " " (%clc-show (car parts)))))))))

;;; Errors in the program, not the compiler

;; A form that does not compile is an error when it runs, as in the reference
;; evaluator, where a form is compiled just before it runs: what came before
;; it still runs. %compile-error raises one; %expand-guarded catches it, and
;; any other error expanding the form, and answers code that raises it.
(define %compile-error-tag (list 'compile-error))

(define (%compile-error message)
  (let ((payload (cons %compile-error-tag message)))
    (if %tooling-active (%tool-record-error payload message))
    (raise payload)))

(define (%expand-guarded form expand)
  (%with-tool-node form
    (lambda ()
      (guard (e ((and (pair? e) (eq? (car e) %compile-error-tag))
                  (%failed-form (cdr e)))
                 ((condition? e)
                  (if %tooling-active (%tool-record-error e (condition-report e)))
                  (%failed-form (condition-report e))))
        (expand form)))))

(define (%failed-form message)
  (list '%call (list '%ref (%private-name '%compile-failed)) (list '%const message)))

(define (%guard-chooser clauses)
  ;; A guard's clauses as source, run where the condition was raised, that
  ;; answers #f when no clause matches, so the search goes on outward, or a
  ;; thunk that runs the matching clause once the guard has been unwound to.
  (if (null? clauses)
      #f
      (let ((clause (car clauses)) (t (gensym)))
        (cond ((%keyword? (car clause) 'else) (cons (%k 'lambda) (cons '() (cdr clause))))
              ((null? (cdr clause))
               (list (%k 'let) (list (list t (car clause)))
                     (list (%k 'if) t (list (%k 'lambda) '() t) (%guard-chooser (cdr clauses)))))
              ((%keyword? (cadr clause) '=>)
               (list (%k 'let) (list (list t (car clause)))
                     (list (%k 'if) t (list (%k 'lambda) '() (list (caddr clause) t))
                           (%guard-chooser (cdr clauses)))))
              (else
               (list (%k 'if) (car clause) (cons (%k 'lambda) (cons '() (cdr clause)))
                     (%guard-chooser (cdr clauses))))))))

(%special 'guard
  ;; (guard (var clause ...) body ...)
  (lambda (x)
    (%expand (list (%k (%private-name '%guard)) (cons (%k 'lambda) (cons '() (cddr x)))
                   (list (%k 'lambda) (list (caadr x)) (%guard-chooser (cdadr x)))))))

(%special 'restart-case
  ;; (restart-case form (name (param ...) body ...) ...)
  (lambda (x)
    (%expand (list (%k (%private-name '%restart-case)) (list (%k 'lambda) '() (cadr x))
                   (cons (%k 'list)
                         (map (lambda (c)
                                (list (%k '%cons) (list (%k 'quote) (%id-symbol (car c)))
                                      (cons (%k '%named-lambda) (cons (%id-symbol (car c)) (cdr c)))))
                              (cddr x)))))))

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
(define (%make-lambda name parent) (vector 'lambda '() #f #f name '() parent #f))
(define (%lambda-fixed L) (vector-ref L 1))
(define (%lambda-rest L) (vector-ref L 2))
(define (%lambda-body L) (vector-ref L 3))
(define (%lambda-name L) (vector-ref L 4))
(define (%lambda-frees L) (vector-ref L 5))
(define (%lambda-parent L) (vector-ref L 6))
(define (%lambda-doc L) (vector-ref L 7))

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
       ;; One from a constant eval is global wherever the eval stands.
       (if (and (not (eq? (%lambda-parent L) #f)) (null? (cdddr x)))
           (%compile-error (string-append "define: not at the start of a body: "
                                          (symbol->string (cadr x)))))
       (list 'gdef (cadr x) (r (caddr x))))
      ((%if) (list 'if (r (cadr x)) (r (caddr x)) (r (cadddr x))))
      ((%begin) (cons 'seq (map r (cdr x))))
      ((%call) (cons 'call (map r (cdr x))))
      ((%intrinsic) (cons 'intrinsic (cons (cadr x) (map r (cddr x)))))
      ((%let)
       (let* ((bindings (cadr x))
              (inits (map (lambda (b) (r (cadr b))) bindings))
              (vars (map (lambda (b) (%make-var (car b) L)) bindings))
              (inner (append (%map-two cons (map car bindings) vars) scope)))
         (list 'let vars inits (%resolve (caddr x) inner L))))
      ((%lambda)
       (let* ((fixed (cadr x))
              (rest (caddr x))
              (M (let ((M (%make-lambda (list-ref x 4) L)))
                   (if (pair? (list-tail x 5)) (vector-set! M 7 (list-ref x 5)))
                   M))
              (fixed-vars (map (lambda (s) (%make-var s M)) fixed))
              (rest-var (and rest (%make-var rest M)))
              (inner (append (%map-two cons fixed fixed-vars)
                             (if rest (list (cons rest rest-var)) '())
                             scope)))
         (vector-set! M 1 fixed-vars)
         (vector-set! M 2 rest-var)
         (vector-set! M 3 (%resolve (cadddr x) inner M))
         (list 'lambda M)))
      (else (error "compile: not a core form:" x)))))

;;; -------------------------------------------------------------- generation

;; The type of a local whose value is never needed after a call site, or is
;; computed again when a resume rewinds past it: an eqref a frame does not
;; save (%saved-locals saves the locals typed eqref and exnref).
(define %scratch '(ref null eq))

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
  (let ((cell (%cell-global s)) (t (%new-local fn %scratch)))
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
  ;; f's code is a variable's, or an intrinsic's operand that makes no call:
  ;; a resume computes it again.
  (let ((t (%new-local fn %scratch)))
    (list f (list 'local.set t) (%gen-call-from t args fn tail?))))

(define (%gen-call-from t args fn tail?)
  ;; A call of the procedure in local t, on the arguments' code. A call not
  ;; in tail position counts its caller's frame before its arguments are
  ;; computed, so that at the mark nothing of the call has run yet.
  (let* ((tail (and tail? (eq? (vector-ref fn 0) 'code)))
         (site (if tail #f (%site-code fn))))
    (list (if site (car site) '())
          (list 'local.get t) '(ref.test 2) '(i32.eqz)
          '(if) (list 'local.get t) (list 'call %f-not-applicable) '(end)
          (list 'local.get t) '(ref.cast 2)
          (list 'i32.const (length args))
          (%gen-args args)
          (list 'local.get t) '(ref.cast 2) '(struct.get 2 0)
          (if tail '(return_call_ref 1) (list '(call_ref 1) (cdr site))))))

;;; Nothing only on the operand stack across a call (TODO.md, E11; docs/
;;; runtime.md, "Frames on the heap"). A frame on the heap holds a function's
;;; locals, not what its operand stack held when it called; a resume pushes
;;; again what it can push again, and skips what it computed. So a value an
;;; operand computed, which a later operand's call would find on the stack,
;;; goes into a local first.

(define (%site? x)
  ;; Whether x, not in tail position, makes a call a spill can unwind
  ;; through: a call, apply, or a try around one. A lambda's body is its own
  ;; function's. A call to the runtime from a support function (an unbound
  ;; variable, an overflow, an interrupt) is not one: it will resume its own
  ;; spill where it stands.
  (case (car x)
    ((%const %unspecified lref gref lambda) #f)
    ((lset gset gdef) (%site? (caddr x)))
    ((if seq) (%any-site? (cdr x)))
    ((call) #t)
    ((intrinsic) (or (and (memq (cadr x) '(%apply %catch-unwind %protect)) #t) (%any-site? (cddr x))))
    ((let) (or (%any-site? (caddr x)) (%site? (cadddr x))))
    (else #t)))

(define (%any-site? xs)
  (and (pair? xs) (or (%site? (car xs)) (%any-site? (cdr xs)))))

(define (%stable? x)
  ;; Whether x's value is the same pushed again after a resume, with nothing
  ;; done twice: a constant, or a variable nothing assigns.
  (case (car x)
    ((%const %unspecified) #t)
    ((lref) (not (%var-assigned? (cadr x))))
    (else #f)))

(define (%operands xs all? fn)
  ;; The operands' code, as (stores . codes). Before the last operand that
  ;; makes a call, or with all? every operand, one that is not stable is
  ;; computed into a local by the stores, in order, and its code reads it.
  ;; The rest are pushed where they stand.
  (let ((last (let loop ((xs xs) (i 0) (found -1))
                (cond ((null? xs) found)
                      ((%site? (car xs)) (loop (cdr xs) (+ i 1) i))
                      (else (loop (cdr xs) (+ i 1) found))))))
    (let loop ((xs xs) (i 0) (stores '()) (codes '()))
      (cond ((null? xs) (cons (reverse stores) (reverse codes)))
            ((and (or all? (< i last)) (>= last 0) (not (%stable? (car xs))))
             (let* ((code (%gen (car xs) fn #f)) (l (%new-local fn 'eqref))
                    (store (list code (list 'local.set l))))
               (loop (cdr xs) (+ i 1)
                     (cons (if (%rewinds? fn) (%unless-past store %site-count fn) store) stores)
                     (cons (list (list 'local.get l)) codes))))
            (else (loop (cdr xs) (+ i 1) stores (cons (%gen (car xs) fn #f) codes)))))))

;; The function being written: its weight's instruction, (i32.const w),
;; which every one of its non-tail calls shares and which is filled in once
;; its locals are all made (%weigh!).
(define %weight (list 'i32.const %frame-base))

;; The procedure being written: how many call sites it has so far; the i32
;; local a spill puts the site's number in, and a resume the site it goes
;; back to (0 when it is not rewinding); and the local a resume's value or
;; exception is kept in until the site takes it.
(define %site-count 0)
(define %site-local #f)
(define %resume-value #f)

(define (%rewinds? fn)
  ;; Whether fn is a procedure, whose frame a resume rewinds.
  (eq? (vector-ref fn 0) 'code))

(define (%rewind-local fn)
  (if (not %site-local) (set! %site-local (%new-local fn 'i32)))
  %site-local)

(define (%unless-past code last fn)
  ;; code, which leaves nothing, skipped while a resume rewinds to a site
  ;; after the site numbered last: what it did, its frame holds.
  (list (list 'local.get (%rewind-local fn)) (list 'i32.const last) '(i32.le_u)
        '(if) code '(end)))

(define (%site-code fn)
  ;; A non-tail call's code before and after it, as (before . after)
  ;; (docs/runtime.md, "Frames on the heap"). A call counts its caller's
  ;; frame onto the depth while it runs, from before its arguments are
  ;; computed. A call a raise leaves never takes its weight off: the catch
  ;; puts the depth back to what it was when its try began.
  ;;
  ;; In a procedure the call is a site, numbered in the order the sites are
  ;; written, which is post order: a call's own number follows its
  ;; arguments'. Past the mark the site saves its frame instead of
  ;; calling, and the save sets the unwinding flag; when the call returns
  ;; unwinding, it saves its frame too. Either way (%spill-at k) branches to the procedure's save
  ;; (%save-code), which returns. A resumed procedure (its argument count
  ;; is negative) never spills, rewinding or not, so a resume always gets
  ;; further: its callees spill instead.
  ;;
  ;; The site is a block. A resume rewinding to it stops rewinding there:
  ;; with a value (mode -1) the value is the block's, with an exception (-2)
  ;; it is thrown there, inside the try_tables the call was in, and to make
  ;; the call (-3) the site goes on as a call does.
  ;;
  ;; In a module's run, which is not a procedure and has no frame to save,
  ;; a call that returns unwinding has its value from %f-resume, which runs
  ;; the frames saved and puts back the depth the call had.
  (let ((add (list (list 'global.get %g-depth) %weight '(i32.add) (list 'global.set %g-depth)))
        (sub (list (list 'global.get %g-depth) %weight '(i32.sub) (list 'global.set %g-depth))))
    (if (%rewinds? fn)
        (let* ((r (%rewind-local fn))
               (v (or %resume-value
                      (begin (set! %resume-value (%new-local fn '(ref null eq))) %resume-value)))
               (k (begin (set! %site-count (+ %site-count 1)) %site-count)))
          (cons (list '(block eqref)
                      (list 'local.get r) (list 'i32.const k) '(i32.eq)
                      '(if) '(i32.const 0) (list 'local.set r)
                      (list 'local.get v) '(local.get 1) (list 'call %f-rewound) '(br_on_non_null 1)
                      '(end)
                      add (list 'global.get %g-depth) (list 'global.get %g-mark) '(i32.gt_u)
                      '(if)
                      '(local.get 1) '(i32.const 0) '(i32.ge_s)
                      '(if) (list '%spill-at k) '(end)
                      '(end))
                (list (list 'global.get %g-unwinding) '(if) (list '%spill-at k) '(end) sub '(end))))
        (let ((d (%new-local fn 'i32)))
          (cons (list add (list 'global.get %g-depth) (list 'local.set d))
                (list (%resume-if-unwinding d) sub))))))

(define (%resume-if-unwinding d)
  ;; After a call that leaves an eqref, where Lisp is entered and no frame
  ;; can be saved: when it returned unwinding, the value is the frames',
  ;; and the depth is put back to the one in local d.
  (list (list 'global.get %g-unwinding) '(if 25) '(drop) (list 'local.get d) (list 'call %f-resume) '(end)))

(define (%saved-locals fn)
  ;; (index . type) of each local a frame saves: the arguments' locals that
  ;; are fixed parameters' (a rest list is made into a local of its own),
  ;; and every eqref or exnref local after the rest vector. An i32 local is
  ;; not live across a call but for a try's depth, which a resume starts at
  ;; 0; the closure's environment is read again from the procedure; and a
  ;; scratch local is never needed after a site.
  (let loop ((entries (reverse (vector-ref fn 2))) (i 7)
             (out (let params ((k (min 4 (length (%lambda-fixed (vector-ref fn 4))))) (out '()))
                    (if (= k 0) out (params (- k 1) (cons (cons (+ 1 k) 'eqref) out))))))
    (if (null? entries)
        (reverse out)
        (let ((type (cadr (car entries))))
          (loop (cdr entries) (+ i 1)
                (if (memq type '(eqref exnref)) (cons (cons i type) out) out))))))

(define (%save-code saved s)
  ;; The procedure's frame onto the chain, its site in local s; then a
  ;; return, the value unused.
  (let ()
    (list '(i32.const 1) (list 'global.set %g-unwinding)
          '(local.get 0) (list 'local.get s)
          (map (lambda (e)
                 (if (eq? (cdr e) 'exnref)
                     (list (list 'local.get (car e)) '(struct.new 36))
                     (list (list 'local.get (car e)))))
               saved)
          (list 'array.new_fixed 0 (length saved))
          '(ref.null eq) '(struct.new 35)
          (list 'call %f-append)
          '(ref.null eq))))

(define (%restore-code saved r v a)
  ;; A resume's entry: the frame is argument 0 and the value or exception
  ;; argument 1. The value into local v, the site into r, and the frame's
  ;; locals back where they were, through local a.
  (list '(local.get 3) (list 'local.set v)
        '(local.get 2) '(ref.cast 35) '(struct.get 35 1) (list 'local.set r)
        '(local.get 2) '(ref.cast 35) '(struct.get 35 2) (list 'local.set a)
        (let loop ((es saved) (j 0) (out '()))
          (if (null? es)
              (reverse out)
              (loop (cdr es) (+ j 1)
                    (cons (list (list 'local.get a) (list 'i32.const j) '(array.get 0)
                                (if (eq? (cdr (car es)) 'exnref) '((ref.cast 36) (struct.get 36 0)) '())
                                (list 'local.set (car (car es))))
                          out))))))

(define (%resolve-spills instrs s)
  ;; Each (%spill-at k) of a procedure's flat code, as k into local s and a
  ;; branch to the block around its body, the outermost.
  (let loop ((is instrs) (depth 0) (out '()))
    (if (null? is)
        (reverse out)
        (let ((i (car is)))
          (case (car i)
            ((block loop if try_table) (loop (cdr is) (+ depth 1) (cons i out)))
            ((end) (loop (cdr is) (- depth 1) (cons i out)))
            ((%spill-at)
             (loop (cdr is) depth
                   (cons (list 'br (- depth 1))
                         (cons (list 'local.set s) (cons (list 'i32.const (cadr i)) out)))))
            (else (loop (cdr is) depth (cons i out))))))))

(define (%weigh! weight fn)
  ;; A function's weight, now that its locals are all made.
  (set-car! (cdr weight) (+ %frame-base (vector-ref fn 1))))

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
     ;; While a resume rewinds to a site in an arm, the test is not computed
     ;; again: the site's number says which arm.
     (let* ((test (%gen (cadr x) fn #f))
            (test-last %site-count)
            (alternative (%gen (cadddr x) fn tail?))
            (alternative-last %site-count)
            (consequent (%gen (caddr x) fn tail?))
            (condition (if (and (%rewinds? fn) (> %site-count test-last))
                           (list (list 'local.get (%rewind-local fn)) (list 'i32.const test-last) '(i32.gt_u)
                                 '(if i32)
                                 (list 'local.get (%rewind-local fn)) (list 'i32.const alternative-last) '(i32.le_u)
                                 '(else) test (list 'global.get %g-false) '(ref.eq)
                                 '(end))
                           (list test (list 'global.get %g-false) '(ref.eq)))))
       (list condition '(if eqref) alternative '(else) consequent '(end))))
    ((seq)
     (let loop ((es (cdr x)) (out '()))
       (if (null? (cdr es))
           (reverse (cons (%gen (car es) fn tail?) out))
           (let ((code (list (%gen (car es) fn #f) '(drop))))
             (loop (cdr es)
                   (cons (if (and (%rewinds? fn) (%any-site? (cdr es)))
                             (%unless-past code %site-count fn)
                             code)
                         out))))))
    ((call)
     ;; The procedure first, into its local; then the arguments. A variable's
     ;; value is read again on a resume; anything else is not computed again.
     (let* ((again? (memq (car (cadr x)) '(%const %unspecified lref gref)))
            (f (%gen (cadr x) fn #f))
            (f-last %site-count)
            (t (%new-local fn (if again? %scratch 'eqref)))
            (args (%operands (cddr x) #f fn))
            (set-f (list f (list 'local.set t))))
       (list (if (and (%rewinds? fn) (not again?) (or (not tail?) (%any-site? (cddr x))))
                 (%unless-past set-f f-last fn)
                 set-f)
             (car args) (%gen-call-from t (cdr args) fn tail?))))
    ((intrinsic)
     ;; A generator may push an argument's value before it computes the
     ;; next, compute them out of order, or use one twice: when one makes a
     ;; call, each that is not stable goes into a local first.
     (let ((entry (assq (cadr x) %intrinsics))
           (args (%operands (cddr x) (and (pair? (cddr x)) (pair? (cdddr x))) fn)))
       (list (car args) ((caddr entry) (cdr args) fn tail?))))
    ((let)
     ;; Each init into its variable's local, in order. One before a call site
     ;; is not computed again on a resume, unless both the init and its
     ;; unboxed binding are stable. An assigned binding's saved value may
     ;; differ from its init (internal definitions start as unspecified).
     (let loop ((vs (cadr x)) (inits (caddr x)) (out '()))
       (if (null? vs)
           (list (reverse out) (%gen (cadddr x) fn tail?))
           (let* ((v (car vs)) (init (car inits))
                  (l (%new-local fn 'eqref))
                  (code (%gen init fn #f))
                  (store (begin (%var-local! v l)
                                (list code (if (%var-boxed? v) '(struct.new 5) '()) (list 'local.set l)))))
             (loop (cdr vs) (cdr inits)
                   (cons (if (and (%rewinds? fn)
                                  (or (%any-site? (cdr inits)) (%site? (cadddr x)))
                                  (not (and (%stable? init) (not (%var-assigned? v)))))
                             (%unless-past store %site-count fn)
                             store)
                         out))))))
    ((lambda) (%gen-lambda (cadr x) fn))
    (else (error "compile: cannot generate:" x))))

(define (%arity-code L)
  (+ (* 2 (length (%lambda-fixed L))) (if (%lambda-rest L) 1 0)))

(define (%gen-lambda L fn)
  ;; A procedure is its function, arity and name, and where its function is:
  ;; its module's codes, and its place there, which an image writes for it.
  (let* ((compiled (%compile-lambda L))
         (index (car compiled))
         (name (if (%lambda-name L) (%gen-const (%lambda-name L)) '((ref.null none))))
         (head (list (list 'ref.func index) (list 'i32.const (%arity-code L)) name
                     (list 'global.get %g-codes) (list 'i32.const (cdr compiled))))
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
  ;; L's code, as a function of type 1; answers its index and its place in
  ;; the module's codes.
  (let* ((index (%alloc-function))
         (ordinal (%note-lambda! index L))
         (fn (vector 'code 7 '() #f L))
         (fixed (%lambda-fixed L))
         (rest (%lambda-rest L)))
    (if (pair? (%lambda-frees L))
        (vector-set! fn 3 (%new-local fn '(ref null 0))))
    (let* ((poll (list (list 'global.get %g-fuel) '(i32.const 1) '(i32.sub) (list 'global.set %g-fuel)
                       (list 'global.get %g-fuel) '(i32.eqz) '(if) (list 'call %f-poll) '(end)))
           (arity (list '(local.get 0) '(local.get 1) (list 'call %f-arity)))
           (env (if (vector-ref fn 3)
                    (list '(local.get 0) '(ref.cast 3) '(struct.get 3 5) (list 'local.set (vector-ref fn 3)))
                    '()))
           (outer %weight)
           (outer-sites %site-count)
           (outer-site-local %site-local)
           (outer-value %resume-value)
           (weight (begin (set! %weight (list 'i32.const %frame-base))
                          (set! %site-count 0)
                          (set! %site-local #f)
                          (set! %resume-value #f)
                          %weight))
           (params (%gen-params fixed rest fn))
           (body (%gen (%lambda-body L) fn #t))
           (s %site-local)
           (sites? (> %site-count 0))
           ;; With call sites, a negative argument count is a resume
           ;; (docs/runtime.md, "Frames on the heap"), which the arity check
           ;; finds: it puts the frame's locals back and skips binding the
           ;; parameters. The body is in a block that a spill branches out
           ;; of, to the frame's save.
           (a (and sites? (%new-local fn '(ref null 0))))
           (saved (and sites? (%saved-locals fn)))
           (check (list '(local.get 1) (list 'i32.const (length fixed)) (if rest '(i32.lt_s) '(i32.ne))
                        '(if)
                        (if sites?
                            (list '(local.get 1) '(i32.const 0) '(i32.lt_s)
                                  '(if) (%restore-code saved s %resume-value a) '(else) arity '(end))
                            arity)
                        '(end)))
           (code (if sites?
                     (%resolve-spills
                      (%flatten (list poll check env
                                      (if (null? params) '() (list (list 'local.get s) '(i32.eqz) '(if) params '(end)))
                                      '(block) body '(return) '(end) (%save-code saved s)))
                      s)
                     (list poll check env params body))))
      (%weigh! weight fn)
      (set! %weight outer)
      (set! %site-count outer-sites)
      (set! %site-local outer-site-local)
      (set! %resume-value outer-value)
      (%add-function index 1 (reverse (vector-ref fn 2)) code)
      (set! %declared (cons index %declared))
      (cons index ordinal))))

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
(%type-test '%closure? 3)
;; Where a procedure's function is, and a procedure made again from there:
;; what an image writes for one, and reads back.
(%intrinsic '%own-codes 0 (lambda (a fn tail?) (list (list 'global.get %g-codes))))
(%intrinsic '%own-stamp 0 (lambda (a fn tail?) (list (list 'global.get %g-stamp) '(ref.i31))))
(%intrinsic '%own-docs 0 (lambda (a fn tail?) (%own-docs-code)))
;; The stack's depth and its mark (docs/runtime.md, "Frames on the heap").
(%intrinsic '%depth 0 (lambda (a fn tail?) (list (list 'global.get %g-depth) '(ref.i31))))
(%intrinsic '%depth-mark 0 (lambda (a fn tail?) (list (list 'global.get %g-mark) '(ref.i31))))
(%intrinsic '%set-depth-mark! 1
  (lambda (a fn tail?) (list (%fx (car a)) (list 'global.set %g-mark) %unspecified-code)))
(%intrinsic '%procedure-codes 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 2) '(struct.get 2 3))))
(%intrinsic '%procedure-index 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 2) '(struct.get 2 4) '(ref.i31))))
(%intrinsic '%closure-environment 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 3) '(struct.get 3 5))))
(%intrinsic '%codes-length 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 33) '(array.len) '(ref.i31))))
(%intrinsic '%codes? 1 (lambda (a fn tail?) (%bool (list (car a) '(ref.test 33)))))
;; The host's number for an object: the order it was first seen in, or -1
;; when this is the first time; null forgets every number.
(%intrinsic '%identity 1 (lambda (a fn tail?) (list (car a) (list 'call %f-identity) '(ref.i31))))
;; A variable both captured and assigned, as a closure's environment holds it.
(%type-test '%box? 5)
(%type-test '%cell? 6)
(%intrinsic '%make-box 1 (lambda (a fn tail?) (list (car a) '(struct.new 5))))
(%intrinsic '%box-value 1 (lambda (a fn tail?) (list (car a) '(ref.cast 5) '(struct.get 5 0))))
(%intrinsic '%box-set! 2
  (lambda (a fn tail?) (list (car a) '(ref.cast 5) (cadr a) '(struct.set 5 0) %unspecified-code)))
;; A hash of the type group, which an image is refused without.
(%intrinsic '%types-hash 0 (lambda (a fn tail?) (list (list 'i32.const (%tree-hash %runtime-types 7)) '(ref.i31))))
(define (%tree-hash x h)
  (cond ((pair? x) (%tree-hash (cdr x) (%tree-hash (car x) (%hash-step h 40))))
        ((null? x) (%hash-step h 41))
        ((symbol? x)
         (let loop ((cs (string->list (symbol->string x))) (h (%hash-step h 42)))
           (if (null? cs) h (loop (cdr cs) (%hash-step h (char->integer (car cs)))))))
        ((exact-integer? x) (%hash-step h (modulo x 536870909)))
        ((eq? x #t) (%hash-step h 43))
        (else (%hash-step h 44))))
(define (%procedure-head a)
  ;; (codes index arity name): the code, arity, name, codes and index of a
  ;; procedure, as struct.new takes them.
  (let ((codes (car a)) (index (%fx (cadr a))))
    (list codes '(ref.cast 33) index '(array.get 33)
          (%fx (caddr a)) (cadddr a)
          codes '(ref.cast 33) index)))
(%intrinsic '%make-procedure 4
  (lambda (a fn tail?) (list (%procedure-head a) '(struct.new 2))))
(%intrinsic '%make-closure 5
  (lambda (a fn tail?) (list (%procedure-head a) (list-ref a 4) '(ref.cast 0) '(struct.new 3))))
(%type-test '%vector? 0)
(%type-test '%literal-vector? 27)
(%type-test '%literal-string? 28)
;; A string of the same characters that the runtime will not change.
(%intrinsic '%make-literal-string 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 9) '(struct.get 9 0) '(struct.new 28))))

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

(define (%or-false-i32 op)
  ;; A fixnum operation answering #f when its result leaves the 31-bit range,
  ;; for the runtime to go on in bignums.
  (lambda (a fn tail?)
    (let ((r (%new-local fn 'i32)))
      (list (%fx (car a)) (%fx (cadr a)) (list op) (list 'local.tee r)
            (list 'local.get r) '(i32.const 1) '(i32.shl) '(i32.const 1) '(i32.shr_s) '(i32.ne)
            '(if eqref) (list 'global.get %g-false)
            '(else) (list 'local.get r) '(ref.i31) '(end)))))

(%intrinsic '%fx+? 2 (%or-false-i32 'i32.add))
(%intrinsic '%fx-? 2 (%or-false-i32 'i32.sub))
(%intrinsic '%fx*? 2
  (lambda (a fn tail?)
    (let ((r (%new-local fn 'i64)))
      (list (%fx (car a)) '(i64.extend_i32_s) (%fx (cadr a)) '(i64.extend_i32_s) '(i64.mul)
            (list 'local.tee r) '(i64.const -1073741824) '(i64.lt_s)
            (list 'local.get r) '(i64.const 1073741824) '(i64.ge_s) '(i32.or)
            '(if eqref) (list 'global.get %g-false)
            '(else) (list 'local.get r) '(i32.wrap_i64) '(ref.i31) '(end)))))

(%type-test '%bignum? 31)
(%type-test '%ratio? 32)
(%intrinsic '%make-ratio 2 (lambda (a fn tail?) (list (car a) (cadr a) '(struct.new 32))))
(%intrinsic '%ratio-num 1 (lambda (a fn tail?) (list (car a) '(ref.cast 32) '(struct.get 32 0))))
(%intrinsic '%ratio-den 1 (lambda (a fn tail?) (list (car a) '(ref.cast 32) '(struct.get 32 1))))

;; Floats: a float is type 12, its f64 boxed.
(define (%f64 code) (list code '(ref.cast 12) '(struct.get 12 0)))
(define (%fl-binary name op)
  (%intrinsic name 2 (lambda (a fn tail?) (list (%f64 (car a)) (%f64 (cadr a)) (list op) '(struct.new 12)))))
(define (%fl-unary name op)
  (%intrinsic name 1 (lambda (a fn tail?) (list (%f64 (car a)) (list op) '(struct.new 12)))))
(define (%fl-compare name op)
  (%intrinsic name 2 (lambda (a fn tail?) (%bool (list (%f64 (car a)) (%f64 (cadr a)) (list op))))))
(%fl-binary '%fl+ 'f64.add)
(%fl-binary '%fl- 'f64.sub)
(%fl-binary '%fl* 'f64.mul)
(%fl-binary '%fl/ 'f64.div)
(%fl-unary '%fl-abs 'f64.abs)
(%fl-unary '%fl-neg 'f64.neg)
(%fl-unary '%fl-floor 'f64.floor)
(%fl-unary '%fl-ceiling 'f64.ceil)
(%fl-unary '%fl-truncate 'f64.trunc)
(%fl-unary '%fl-round 'f64.nearest)          ; ties to even, as R7RS round
(%fl-unary '%fl-sqrt 'f64.sqrt)
(%fl-compare '%fl< 'f64.lt)
(%fl-compare '%fl= 'f64.eq)
(%intrinsic '%fixnum->flonum 1
  (lambda (a fn tail?) (list (%fx (car a)) '(f64.convert_i32_s) '(struct.new 12))))
;; Only for a float the runtime knows is an integer in the fixnum range.
(%intrinsic '%flonum->fixnum 1
  (lambda (a fn tail?) (list (%f64 (car a)) '(i32.trunc_sat_f64_s) '(ref.i31))))
(%intrinsic '%make-bignum 2
  (lambda (a fn tail?) (list (%fx (car a)) (cadr a) '(ref.cast 0) '(struct.new 31))))
(%intrinsic '%bignum-sign 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 31) '(struct.get 31 0) '(ref.i31))))
(%intrinsic '%bignum-limbs 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 31) '(struct.get 31 1))))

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
(%intrinsic '%make-literal-vector 2
  (lambda (a fn tail?) (list (cadr a) (%fx (car a)) '(array.new 27))))
(%intrinsic '%vector-length 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 0) '(array.len) '(ref.i31))))
(%intrinsic '%vector-ref 2
  (lambda (a fn tail?) (list (car a) '(ref.cast 0) (%fx (cadr a)) '(array.get 0))))
(%intrinsic '%vector-set! 3
  (lambda (a fn tail?)
    (list (car a) '(ref.cast 0) (%fx (cadr a)) (caddr a) '(array.set 0) %unspecified-code)))

;; A string's characters are an array of bytes (type 7) or, once it holds a
;; code past 255, of wide characters (type 8). The intrinsics work on either;
;; the runtime widens a string before it stores a wide character in it.
(define (%string-chars code) (list code '(ref.cast 9) '(struct.get 9 0)))
(define (%gen-char-code code) (list code '(ref.cast 11) '(struct.get 11 0)))

(%intrinsic '%make-string 2
  ;; Bytes, or wide characters when the fill needs them.
  (lambda (a fn tail?)
    (let ((c (%new-local fn 'i32)) (n (%new-local fn 'i32)))
      (list (%gen-char-code (cadr a)) (list 'local.set c) (%fx (car a)) (list 'local.set n)
            (list 'local.get c) '(i32.const 255) '(i32.gt_u)
            '(if arrayref)
            (list 'local.get c) (list 'local.get n) '(array.new 8)
            '(else)
            (list 'local.get c) (list 'local.get n) '(array.new 7)
            '(end)
            '(struct.new 9)))))
(%intrinsic '%string-length 1
  (lambda (a fn tail?) (list (%string-chars (car a)) '(array.len) '(ref.i31))))
(%intrinsic '%string-wide? 1
  (lambda (a fn tail?) (%bool (list (%string-chars (car a)) '(ref.test 8)))))
(%intrinsic '%string-ref 2
  (lambda (a fn tail?)
    (let ((chars (%new-local fn 'arrayref)) (i (%new-local fn 'i32)))
      (list (%string-chars (car a)) (list 'local.set chars) (%fx (cadr a)) (list 'local.set i)
            (list 'local.get chars) '(ref.test 7)
            '(if i32)
            (list 'local.get chars) '(ref.cast 7) (list 'local.get i) '(array.get_u 7)
            '(else)
            (list 'local.get chars) '(ref.cast 8) (list 'local.get i) '(array.get 8)
            '(end)
            '(struct.new 11)))))
(%intrinsic '%string-set! 3
  ;; Into bytes, a code past 255 loses its high bits: the runtime widens first.
  (lambda (a fn tail?)
    (let ((chars (%new-local fn 'arrayref)) (i (%new-local fn 'i32)) (c (%new-local fn 'i32)))
      (list (%string-chars (car a)) (list 'local.set chars) (%fx (cadr a)) (list 'local.set i)
            (%gen-char-code (caddr a)) (list 'local.set c)
            (list 'local.get chars) '(ref.test 7)
            '(if)
            (list 'local.get chars) '(ref.cast 7) (list 'local.get i) (list 'local.get c) '(array.set 7)
            '(else)
            (list 'local.get chars) '(ref.cast 8) (list 'local.get i) (list 'local.get c) '(array.set 8)
            '(end)
            %unspecified-code))))
(%intrinsic '%string-widen! 1
  ;; The string's bytes, copied into wide characters it then holds.
  (lambda (a fn tail?)
    (let ((s (%new-local fn 'eqref)) (bytes (%new-local fn '(ref null 7)))
          (wide (%new-local fn '(ref null 8))) (i (%new-local fn 'i32)))
      (list (car a) (list 'local.tee s) '(ref.cast 9) '(struct.get 9 0) '(ref.cast 7) (list 'local.tee bytes)
            '(array.len) '(array.new_default 8) (list 'local.set wide)
            '(block) '(loop)
            (list 'local.get i) (list 'local.get bytes) '(array.len) '(i32.ge_u) '(br_if 1)
            (list 'local.get wide) (list 'local.get i)
            (list 'local.get bytes) (list 'local.get i) '(array.get_u 7) '(array.set 8)
            (list 'local.get i) '(i32.const 1) '(i32.add) (list 'local.set i)
            '(br 0)
            '(end) '(end)
            (list 'local.get s) '(ref.cast 9) (list 'local.get wide) '(struct.set 9 0)
            %unspecified-code))))
(%intrinsic '%char->integer 1 (lambda (a fn tail?) (list (%gen-char-code (car a)) '(ref.i31))))
(%intrinsic '%integer->char 1 (lambda (a fn tail?) (list (%fx (car a)) '(struct.new 11))))
(%intrinsic '%symbol->string 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 10) '(struct.get 10 0))))
(%intrinsic '%make-symbol 1 (lambda (a fn tail?) (list (car a) '(ref.cast 9) '(struct.new 10))))
(%intrinsic '%procedure-name 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 2) '(struct.get 2 2))))
(%intrinsic '%procedure-arity 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 2) '(struct.get 2 1) '(ref.i31))))
(%intrinsic '%null 0 (lambda (a fn tail?) '((ref.null none))))
(%intrinsic '%eof 0 (lambda (a fn tail?) (list (list 'global.get %g-eof))))
(%intrinsic '%unbound 0 (lambda (a fn tail?) (list (list 'global.get %g-unbound))))
;; Linear memory, which holds only what is staged for the host, and the host.
(%intrinsic '%load-byte 1 (lambda (a fn tail?) (list (%fx (car a)) '(i32.load8_u 0 0) '(ref.i31))))
(%intrinsic '%store-byte 2
  (lambda (a fn tail?) (list (%fx (car a)) (%fx (cadr a)) '(i32.store8 0 0) %unspecified-code)))
(%intrinsic '%store-f64 2
  (lambda (a fn tail?) (list (%fx (car a)) (%f64 (cadr a)) '(f64.store 3 0) %unspecified-code)))
(%intrinsic '%load-f64 1 (lambda (a fn tail?) (list (%fx (car a)) '(f64.load 3 0) '(struct.new 12))))
(%intrinsic '%memory-pages 0 (lambda (a fn tail?) '((memory.size) (ref.i31))))
(%intrinsic '%memory-grow 1 (lambda (a fn tail?) (list (%fx (car a)) '(memory.grow) '(ref.i31))))
(%intrinsic '%syscall 5
  (lambda (a fn tail?) (list (map %fx a) (list 'call %f-syscall) '(ref.i31))))
;; Every symbol the module names, for string->symbol to intern into.
(%intrinsic '%symbol-table 0 (lambda (a fn tail?) (list (list 'global.get %g-symbols))))
(%intrinsic '%null? 1 (lambda (a fn tail?) (%bool (list (car a) '(ref.is_null)))))
;; What is staged for the console, sent to it now: before the REPL waits for
;; a line, so its prompt is on the screen.
(%intrinsic '%flush 0 (lambda (a fn tail?) (list (list 'call %f-flush) %unspecified-code)))
(%intrinsic '%write-byte 1
  (lambda (a fn tail?) (list (%fx (car a)) (list 'call %f-put-byte) %unspecified-code)))
(%intrinsic '%apply 2
  (lambda (a fn tail?)
    (if (and tail? (eq? (vector-ref fn 0) 'code))
        (list (car a) (cadr a) (list 'return_call %f-apply))
        (let ((site (%site-code fn)))
          (list (car site) (car a) (cadr a) (list 'call %f-apply) (cdr site))))))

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

(%type-test '%table? 29)
(%intrinsic '%make-table 2
  (lambda (a fn tail?) (list (car a) (cadr a) '(struct.new 29))))
(%struct-intrinsics 29 '((%table-equality 0) (%table-data 1)))

;; A record of define-record-type's (docs/runtime.md, "Records").
(%type-test '%record? 39)
(%intrinsic '%make-record 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 0) '(struct.new 39))))
(%struct-intrinsics 39 '((%record-slots 0)))

(%type-test '%restart? 24)
(%intrinsic '%make-restart 3
  (lambda (a fn tail?) (list (car a) (cadr a) (caddr a) '(i32.const 1) '(struct.new 24))))
(%struct-intrinsics 24 '((%restart-name 0) (%restart-target 1) (%restart-procedure 2)))
(%intrinsic '%restart-active? 1
  (lambda (a fn tail?) (%bool (list (car a) '(ref.cast 24) '(struct.get 24 3)))))
(%intrinsic '%restart-deactivate! 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 24) '(i32.const 0) '(struct.set 24 3) %unspecified-code)))

(%type-test '%values? 14)
(%intrinsic '%make-values 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 0) '(struct.new 14))))
(%struct-intrinsics 14 '((%values-items 0)))

;; A frame on the heap (docs/runtime.md, "Frames on the heap").
(%type-test '%frame? 35)
(%struct-intrinsics 35 '((%frame-procedure 0) (%frame-locals 2) (%frame-caller 3)))
(%intrinsic '%frame-site 1
  (lambda (a fn tail?) (list (car a) '(ref.cast 35) '(struct.get 35 1) '(ref.i31))))

(%struct-intrinsics 6 '((%cell-name 1) (%cell-value 0)))
(%intrinsic '%make-cell 2 (lambda (a fn tail?) (list (car a) (cadr a) '(struct.new 6))))
(%intrinsic '%table-size 0 (lambda (a fn tail?) (list '(table.size 0) '(ref.i31))))
(%intrinsic '%table-cell 1
  (lambda (a fn tail?) (list (%fx (car a)) '(table.get 0) '(ref.cast 6))))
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
    ;; A resume rewinding to the handler's call goes past the try, as the
    ;; unwinding it caught did, with that unwinding from its frame.
    (let* ((target (%new-local fn 'eqref)) (handler (%new-local fn 'eqref)) (p (%new-local fn 'eqref))
           (depth (%new-local fn 'i32))
           (rewinds (%rewinds? fn))
           (first %site-count)
           (call (%gen-call (cadr a) '() fn #f))
           (call-last %site-count)
           (handle (%gen-call (list (list 'local.get handler))
                              (list (list (list 'local.get p) '(ref.cast 4) '(struct.get 4 1))) fn #f))
           (setup (list (car a) (list 'local.set target) (caddr a) (list 'local.set handler))))
      (list (if rewinds (%unless-past setup first fn) setup)
            (list 'global.get %g-depth) (list 'local.set depth)
            '(block eqref) '(block eqref)
            (if rewinds
                (list (list 'local.get (%rewind-local fn)) (list 'i32.const call-last) '(i32.gt_u)
                      '(if) (list 'local.get p) '(br 1) '(end))
                '())
            (list 'try_table 'eqref (list 'catch %tag-unwind 0))
            call
            '(end) '(br 1)
            '(end)
            (list 'local.get depth) (list 'global.set %g-depth)
            (list 'local.tee p) '(ref.cast 4) '(struct.get 4 0) (list 'local.get target) '(ref.eq)
            '(if eqref)
            handle
            '(else) (list 'local.get p) (list 'throw %tag-unwind)
            '(end)
            '(end)))))

(%intrinsic '%protect 2
  ;; (%protect thunk after): the thunk's value, with after called however the
  ;; thunk is left: when it returns, and when an exception leaves it, which
  ;; then goes on.
  (lambda (a fn tail?)
    ;; A resume rewinding to an after call goes past the try: with the
    ;; thunk's value, or with the exception, as its frame holds them.
    (let* ((after (%new-local fn 'eqref)) (v (%new-local fn 'eqref)) (x (%new-local fn 'exnref))
           (depth (%new-local fn 'i32))
           (rewinds (%rewinds? fn))
           (first %site-count)
           (call (%gen-call (car a) '() fn #f))
           (call-last %site-count)
           (returned (%gen-call (list (list 'local.get after)) '() fn #f))
           (returned-last %site-count)
           (raised (%gen-call (list (list 'local.get after)) '() fn #f))
           (setup (list (cadr a) (list 'local.set after))))
      (list (if rewinds (%unless-past setup first fn) setup)
            (list 'global.get %g-depth) (list 'local.set depth)
            '(block eqref) '(block exnref)
            (if rewinds
                (let ((r (%rewind-local fn)))
                  (list '(block eqref)
                        (list 'local.get r) (list 'i32.const call-last) '(i32.gt_u)
                        '(if)
                        (list 'local.get r) (list 'i32.const returned-last) '(i32.gt_u)
                        '(if) (list 'local.get x) '(br 3) '(end)
                        (list 'local.get v) '(br 1)
                        '(end)
                        '(try_table eqref (catch_all_ref 1))
                        call
                        '(end)
                        '(end)))
                (list '(try_table eqref (catch_all_ref 0))
                      call
                      '(end)))
            (list 'local.set v) returned '(drop)
            (list 'local.get v) '(br 1)
            '(end)
            (list 'local.set x) (list 'local.get depth) (list 'global.set %g-depth)
            raised '(drop)
            (list 'local.get x) '(throw_ref)
            '(end)))))

;;; ------------------------------------------------------- support functions

(define (%call-runtime name args d)
  ;; A support function's call to a runtime procedure, through its cell, with
  ;; up to four arguments' code. There is no bound check: the runtime defines
  ;; every name the support functions call. The i32 local d keeps the depth
  ;; for a spill's frames to be run at.
  (let ((cell (%cell-global (%private-name name))) (n (length args)))
    (list (list 'global.get %g-depth) (list 'local.set d)
          (list 'global.get cell) '(struct.get 6 0) '(ref.cast 2)
          (list 'i32.const n)
          args
          (let pad ((k n)) (if (< k 4) (cons '(ref.null eq) (pad (+ k 1))) '()))
          '(ref.null 0)
          (list 'global.get cell) '(struct.get 6 0) '(ref.cast 2) '(struct.get 2 0)
          '(call_ref 1)
          ;; Where Lisp is entered from a support function, a spill stops.
          (%resume-if-unwinding d))))

(define (%count-chain)
  ;; In the trampoline: what the chain saved from %g-head holds, added to
  ;; local 5, walking it through local 6.
  (list (list 'global.get %g-head) '(local.set 6)
        '(block) '(loop)
        '(local.get 6) '(ref.is_null) '(br_if 1)
        '(local.get 5) (list 'i32.const %frame-base) '(i32.add)
        '(local.get 6) '(ref.cast 35) '(struct.get 35 2) '(array.len) '(i32.add) '(local.set 5)
        '(local.get 6) '(ref.cast 35) '(struct.get 35 3) '(local.set 6)
        '(br 0)
        '(end) '(end)))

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
  (%add-function %f-not-applicable 16 '((1 i32))
    (list (%call-runtime '%not-applicable '(((local.get 0))) 1) '(drop)))
  (%add-function %f-unbound 25 '((1 i32))
    (%call-runtime '%unbound-variable '(((local.get 0))) 1))
  (%add-function %f-arity 26 '((1 i32))
    (list (%call-runtime '%arity-error '(((local.get 0)) ((local.get 1) (ref.i31))) 2) '(drop)))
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
  (%add-function %f-overflow 15 '((1 i32))
    (list (%call-runtime '%overflow '() 0) '(drop)))
  ;; A frame saved onto the chain's outer end.
  (%add-function %f-append 16 '()
    (list (list 'global.get %g-tail) '(ref.is_null)
          '(if) '(local.get 0) (list 'global.set %g-head)
          '(else) (list 'global.get %g-tail) '(ref.cast 35) '(local.get 0) '(struct.set 35 3) '(end)
          '(local.get 0) (list 'global.set %g-tail)))
  ;; A resumed site's value (mode -1), its exception thrown (-2), or null to
  ;; make its call (-3). No Lisp value is null.
  (%add-function %f-rewound 38 '()
    (list '(local.get 1) '(i32.const -2) '(i32.eq)
          '(if) '(local.get 0) '(ref.cast 36) '(struct.get 36 0) '(throw_ref) '(end)
          '(local.get 1) '(i32.const -3) '(i32.eq)
          '(if) '(ref.null eq) '(return) '(end)
          '(local.get 0)))
  ;; The trampoline (docs/runtime.md, "Frames on the heap"). Where Lisp is
  ;; entered, a call returned unwinding: the frames saved are taken off the
  ;; chain, into local 1, and run on the emptied stack, each from a depth of
  ;; 0. The innermost makes its call again (-3); each value goes to the next
  ;; frame out (-1), and an exception out of a frame goes to it as its
  ;; exception (-2). A frame that spills again puts its frames in front of
  ;; the rest. The last frame's value is the call's, or its exception goes
  ;; on, with the depth put back to argument 0.
  ;;
  ;; The trampoline counts what its chain holds (%held-limit): past the
  ;; limit, the runtime's %too-deep raises stack overflow where the
  ;; innermost frame would have made its call, and the frame gets it as its
  ;; exception, so handlers and after thunks among the frames see it.
  ;; Locals: 1 the frame, 2 the next, 3 the value or boxed exception, 4 the
  ;; mode, 5 what the chain holds, 6 a frame counted, 7 the depth a raise keeps.
  (%add-function %f-resume 37 '((3 eqref) (1 i32) (1 i32) (1 eqref) (1 i32))
    (list '(i32.const 0) (list 'global.set %g-unwinding)
          (%count-chain)
          (list 'global.get %g-head) '(local.set 1)
          '(ref.null eq) (list 'global.set %g-head) '(ref.null eq) (list 'global.set %g-tail)
          '(i32.const -3) '(local.set 4)
          '(loop)
          '(local.get 1) '(ref.cast 35) '(struct.get 35 3) '(local.set 2)
          '(i32.const 0) (list 'global.set %g-depth)
          '(block)
          '(block exnref)
          '(try_table eqref (catch_all_ref 0))
          '(local.get 4) '(i32.const -2) '(i32.ne)
          '(local.get 5) (list 'i32.const %held-limit) '(i32.gt_u) '(i32.and)
          '(if eqref)
          '(local.get 1) '(local.set 2)
          (%call-runtime '%too-deep '() 7)
          '(else)
          '(local.get 5) (list 'i32.const %frame-base) '(i32.sub)
          '(local.get 1) '(ref.cast 35) '(struct.get 35 2) '(array.len) '(i32.sub) '(local.set 5)
          '(local.get 1) '(ref.cast 35) '(struct.get 35 0)
          '(local.get 4) '(local.get 1) '(local.get 3) '(ref.null eq) '(ref.null eq) '(ref.null 0)
          '(local.get 1) '(ref.cast 35) '(struct.get 35 0) '(struct.get 2 0)
          '(call_ref 1)
          '(end)
          '(end)
          '(local.set 3)
          (list 'global.get %g-unwinding)
          '(if)
          '(i32.const 0) (list 'global.set %g-unwinding)
          (%count-chain)
          (list 'global.get %g-tail) '(ref.cast 35) '(local.get 2) '(struct.set 35 3)
          (list 'global.get %g-head) '(local.set 1)
          '(ref.null eq) (list 'global.set %g-head) '(ref.null eq) (list 'global.set %g-tail)
          '(i32.const -3) '(local.set 4)
          '(br 3)
          '(end)
          '(i32.const -1) '(local.set 4)
          '(br 1)
          '(end)
          '(struct.new 36) '(local.set 3)
          '(i32.const -2) '(local.set 4)
          '(end)
          '(local.get 2) '(ref.is_null) '(i32.eqz)
          '(if) '(local.get 2) '(local.set 1) '(br 1) '(end)
          '(end)
          '(local.get 0) (list 'global.set %g-depth)
          '(local.get 4) '(i32.const -2) '(i32.eq)
          '(if) '(local.get 3) '(ref.cast 36) '(struct.get 36 0) '(throw_ref) '(end)
          '(local.get 3)))
  ;; A procedure's entry found its fuel spent: fill it again, and ask the host
  ;; whether the machine was interrupted (24, interrupted). When it was, the
  ;; runtime's %interrupt runs here, where the computation stands.
  (%add-function %f-poll 15 '((1 i32))
    (list (list 'i32.const %fuel) (list 'global.set %g-fuel)
          '(i32.const 24) '(i32.const 0) '(i32.const 0) '(i32.const 0) '(i32.const 0)
          (list 'call %f-syscall)
          '(if) (%call-runtime '%interrupt '() 0) '(drop) '(end))))

;;; ----------------------------------------------------------------- program

(define (%module-sections run-index)
  (let ((table (make-vector %next-function #f)))
    (for-each (lambda (f) (vector-set! table (car f) f)) %functions)
    (let ((functions (cddr (vector->list table))))   ; functions 0 and 1 are the imports
      (for-each (lambda (f) (if (not f) (error "compile: a function was never written"))) functions)
      (if (eq? %mode 'line)
          ;; A line takes the runtime's table, memory, fixed globals and tags.
          (list (cons 'type %runtime-types)
                (cons 'import (append (list (list "env" "syscall" (list 'func 17))
                                            (list "env" "identity" (list 'func 34))
                                            (list "rt" "globals" '(table eqref 0))
                                            (list "rt" "memory" '(memory 1)))
                                      (map (lambda (k) (list "rt" (%shared-name "g" k) '(global eqref)))
                                           '(0 1 2 3 4 5))
                                      (map (lambda (k) (list "rt" (%shared-name "g" k) '(global i32 #t)))
                                           '(6 7 8 9 10))
                                      (map (lambda (k) (list "rt" (%shared-name "g" k) '(global eqref #t)))
                                           '(11 12))
                                      (map (lambda (k) (list "rt" (%shared-name "tag" k) '(tag 40))) '(0 1 2))))
                (cons 'func (map cadr functions))
                (cons 'global (reverse %globals))
                (list 'export (list "run" 'func run-index))
                (list 'elem (cons 'declare (reverse %declared)))
                (cons 'code (map (lambda (f) (list (caddr f) (cadddr f))) functions)))
          (list (cons 'type %runtime-types)
                (list 'import (list "env" "syscall" (list 'func 17)) (list "env" "identity" (list 'func 34)))
                (cons 'func (map cadr functions))
                (list 'table '(eqref 0))
                (list 'memory '(1))
                (list 'tag 40 40 40)
                (cons 'global (reverse %globals))
                (cons 'export
                      (append (list (list "run" 'func run-index) (list "memory" 'memory 0))
                              (if (eq? %mode 'runtime)
                                  (append (list (list "globals" 'table 0) (list "repl" 'func %repl-function)
                                                 (list "reset" 'func (+ %repl-function 1))
                                                  (list "prompt_home_source" 'func (+ %repl-function 2))
                                                   (list "prompt_symbols" 'func (+ %repl-function 3))
                                                   (list "prompt_presentation" 'func (+ %repl-function 4))
                                                    (list "debugger_snapshot" 'func (+ %repl-function 5))
                                                    (list "run_script" 'func (+ %repl-function 6)))
                                          (map (lambda (k) (list (%shared-name "g" k) 'global k)) '(0 1 2 3 4 5 6 7 8 9 10 11 12))
                                          (map (lambda (k) (list (%shared-name "tag" k) 'tag k)) '(0 1 2)))
                                  '())))
                (list 'elem (cons 'declare (reverse %declared)))
                (cons 'code (map (lambda (f) (list (caddr f) (cadddr f))) functions)))))))

(define (%shared-name prefix k) (string-append prefix (number->string k)))

(define (compile-program forms)
  ;; A module, as a vector of byte values, that runs the forms in order.
  (%reset!)
  (let* ((top (%make-lambda 'top #f))
         (fn (vector 'run 0 '() #f top))
         (run-depth (%new-local fn 'i32))   ; %run-depth-local
         (outer %weight)
         ;; Every form is expanded before any is resolved, so the program's
         ;; start knows which runtime names the program refers to.
         (cores (map (lambda (form) (%expand-guarded form %expand)) (%splice-begins forms)))
         (resolved (map (lambda (core)
                          (let ((core (if (equal? core '(%program-start)) (%program-start-forms) core)))
                            ;; A resolved tree, or the core form of a failure.
                            (let ((r (%expand-guarded core (lambda (c) (%resolve c '() top)))))
                              (if (eq? (car r) '%call) (%resolve r '() top) r))))
                        cores))
         ;; The run function's weight, made after the forms are expanded: an
         ;; expansion may compile and run code, which writes a module of its
         ;; own and leaves another weight in %weight.
         (weight (begin (set! %weight (list 'i32.const %frame-base)) %weight))
         (body (if (and (eq? %mode 'line) %repl-line?)
                   ;; The last form's value into the runtime's %line-value.
                   (let loop ((rs resolved) (out '()))
                     (cond ((null? rs) (reverse out))
                           ((null? (cdr rs))
                            (let ((t (%new-local fn 'eqref)))
                              (reverse (cons (list (%gen (car rs) fn #f) (list 'local.set t)
                                                   (list 'global.get (%cell-global (%private-name '%line-value)))
                                                   (list 'local.get t) '(struct.set 6 0))
                                             out))))
                           (else (loop (cdr rs) (cons (list (%gen (car rs) fn #f) '(drop)) out)))))
                   (map (lambda (r) (list (%gen r fn #f) '(drop))) resolved)))
         (payload (%new-local fn 'eqref))
         (depth (%new-local fn 'i32))
         (report (%gen-global-call (%private-name '%report-error) (list (list (list 'local.get payload))) fn))
         ;; 0 when the forms finish; 1 after reporting a raise no handler
         ;; took; exit's status. A raise or an exit puts the depth back.
         (code (list (list 'global.get %g-depth) (list 'local.set depth)
                     '(block eqref) '(block eqref)
                     (list 'try_table '() (list 'catch %tag-uncaught 0) (list 'catch %tag-exit 1))
                     body (list 'call %f-flush) '(i32.const 0) '(return)
                     '(end) '(unreachable) '(end)
                     (list 'local.set payload) (list 'local.get depth) (list 'global.set %g-depth)
                     report '(drop)
                     (list 'call %f-flush) '(i32.const 1) '(return)
                     '(end)
                     (list 'local.set payload) (list 'local.get depth) (list 'global.set %g-depth)
                     (list 'call %f-flush)
                     (list 'local.get payload) '(ref.cast i31) '(i31.get_s)))
         (run (%alloc-function))
         (repl (and (eq? %mode 'runtime) (%alloc-function)))
          (reset (and repl (%alloc-function)))
           (home-source (and repl (%alloc-function)))
            (prompt-symbols (and repl (%alloc-function)))
             (prompt-presentation (and repl (%alloc-function)))
              (debugger-snapshot (and repl (%alloc-function)))
              (run-script (and repl (%alloc-function))))
    (%weigh! weight fn)
    (%emit-support!)
    (if repl (%add-function repl 30 '((1 eqref) (1 i32)) (%repl-entry-code '%repl-line)))
    (if reset (%add-function reset 30 '((1 eqref) (1 i32)) (%repl-entry-code '%repl-reset)))
    (if run-script (%add-function run-script 30 '((1 eqref) (1 i32)) (%repl-entry-code '%run-script)))
    (if home-source
        (%add-function home-source 30 '((1 i32))
                       (list (%call-runtime '%prompt-home-source-entry
                                            '(((local.get 0) (ref.i31)) ((local.get 1) (ref.i31))) 2)
                              '(drop) '(i32.const 0))))
    (if prompt-symbols
        (%add-function prompt-symbols 30 '((1 i32))
                       (list (%call-runtime '%prompt-symbols-entry
                                            '(((local.get 0) (ref.i31)) ((local.get 1) (ref.i31))) 2)
                              '(drop) '(i32.const 0))))
    (if prompt-presentation
        (%add-function prompt-presentation 30 '((1 i32))
                       (list (%call-runtime '%prompt-presentation-entry
                                            '(((local.get 0) (ref.i31)) ((local.get 1) (ref.i31))) 2)
                              '(drop) '(i32.const 0))))
    (if debugger-snapshot
        (%add-function debugger-snapshot 30 '((1 i32))
                       (list (%call-runtime '%debugger-snapshot-entry
                                            '(((local.get 0) (ref.i31)) ((local.get 1) (ref.i31))) 2)
                              '(drop) '(i32.const 0))))
    (if (not (eq? %mode 'line)) (%fill-codes-and-stamp!))
    (%add-function run 18 (reverse (vector-ref fn 2))
                   (if (eq? %mode 'line)
                       ;; The codes first, which the prologue's procedures
                       ;; name; then the prologue fills the globals in the
                       ;; order they were made. Then the module is the
                       ;; session's, and the runtime says whether to run it:
                       ;; a restore links a module again without running it.
                       (let ((linked (%call-runtime '%module-linked
                                                    (list (list (list 'global.get %g-codes))
                                                          (list (list 'i32.const %lambda-hash) '(ref.i31))
                                                          (%own-docs-code))
                                                    %run-depth-local)))
                         (list (%codes-code) (list 'global.set %g-codes)
                               (list 'i32.const %lambda-hash) (list 'global.set %g-stamp)
                               (reverse %prologue)
                               linked (list 'global.get %g-false) '(ref.eq)
                               '(if) '(i32.const 0) '(return) '(end)
                               (if %repl-line? (list body '(i32.const 0)) code)))
                       ;; The symbol table last, when every symbol has its global.
                       (list (map (lambda (entry) (list 'global.get (cdr entry))) (reverse %symbol-globals))
                             (list 'array.new_fixed 0 (length %symbol-globals))
                             (list 'global.set %g-symbols)
                             (if (eq? %mode 'runtime) (%place-cells) '())
                             code)))
    (set! %repl-function repl)
    (set! %weight outer)
    (wasm-module-bytes (%module-sections run))))

(define %repl-function #f)

(define (%repl-entry-code name)
  ;; The runtime's exports repl(address, length) and reset(address, length),
  ;; which follows it: the runtime's procedure name on the bytes staged at
  ;; address, answering what it answers, or 256 plus the status when it exits.
  ;; Each is the outermost entry, so the stack is empty, the depth 0 and no
  ;; frames spilled: a trap may have left them anything.
  (list '(i32.const 0) (list 'global.set %g-depth)
        '(i32.const 0) (list 'global.set %g-unwinding)
        '(ref.null eq) (list 'global.set %g-head) '(ref.null eq) (list 'global.set %g-tail)
        '(block eqref)
        (list 'try_table '() (list 'catch %tag-exit 0))
        (%call-runtime name '(((local.get 0) (ref.i31)) ((local.get 1) (ref.i31))) 3)
        '(ref.cast i31) '(i31.get_s)
        (list 'call %f-flush) '(return)
        '(end) '(unreachable) '(end)
        '(local.set 2) (list 'call %f-flush)
        '(local.get 2) '(ref.cast i31) '(i31.get_s) '(i32.const 256) '(i32.add)))

(define (%place-cells)
  ;; The runtime's start: every cell into the table, in the order they were
  ;; made, which the session remembers for its lines.
  (let* ((all (reverse %cell-globals))
         (first (assq (%private-name '%session-cell) all))
         (cells (if first (cons first (%remove-entry first all)) all)))
    (set! %session-cells '())
    (set! %session-size 0)
    (list '(ref.null eq) (list 'i32.const (length cells)) '(table.grow 0) '(drop)
          (map (lambda (entry)
                 (let ((index %session-size))
                   (set! %session-cells (cons (cons (car entry) index) %session-cells))
                   (set! %session-size (+ index 1))
                   (list (list 'i32.const index) (list 'global.get (cdr entry)) '(table.set 0))))
               cells))))

(define (%remove-entry entry l)
  (cond ((null? l) '()) ((eq? (car l) entry) (cdr l)) (else (cons (car l) (%remove-entry entry (cdr l))))))

(define (compile-runtime runtime-path)
  ;; The runtime alone, as the module a session's lines link against. It
  ;; starts a session: the lines compiled after it are its.
  (set! %mode 'runtime)
  (compile-program (call-with-input-file runtime-path %read-all)))

;; Whether the line being compiled is the REPL's: its value goes to the
;; runtime's %line-value, and what it raises or throws is the REPL's to catch.
(define %repl-line? #f)

(define (compile-line source . dir)
  ;; One line of the session compile-runtime started, as a module that links
  ;; against the runtime's and against the lines before it.
  (%compile-line-forms '((%program)) source dir))

(define (compile-runtime-line source . dir)
  ;; A line of the runtime's own code, linked into a session as compile-line's
  ;; are: its names are the runtime's private ones, as runtime.lisp's are. So
  ;; what it defines is the runtime's, which a line naming it gets a copy of,
  ;; and what it uses is the runtime's, which no line can change. This is how
  ;; lib/compiler/ itself joins a session, as Common Lisp keeps its compiler in
  ;; a package of its own.
  (%compile-line-forms '() source dir))

(define (%compile-line-forms head source dir)
  (set! %mode 'line)
  (set! %source-dir (if (pair? dir) (car dir) ""))
  (let ((forms (%read-all (open-input-string source))))
    (compile-program
     (append head
             (if (string=? %source-dir "")
                 forms
                 ;; Its relative paths are relative to its folder while it runs.
                 (cons (list '%enter-load %source-dir) (append forms (list '(%leave-load)))))))))

(define (compile-files runtime-path source . dir)
  ;; The runtime's forms, then the source text's, as one module. dir is the
  ;; folder the source is in, ending in /, for its loads.
  (set! %mode 'whole)
  (set! %source-dir (if (pair? dir) (car dir) ""))
  ;; The program runs as a file loaded from its folder would: its relative
  ;; paths are relative to that folder.
  (compile-program
   (append (call-with-input-file runtime-path %read-all)
           (cons '(%program)
                 (if (string=? %source-dir "")
                     (%read-all (open-input-string source))
                     (cons (list '%enter-load %source-dir) (%read-all (open-input-string source))))))))

;;; ------------------------------------------------- eval in a compiled session
;;;
;;; When this compiler is itself compiled and linked into a session, the
;;; runtime's eval compiles a datum with it, as a line of that session, and
;;; links it. The compiler may be in the middle of compiling something else
;;; then, for compile-files or for an outer eval, as when a define-macro's
;;; expander is evaluated. So eval keeps the compiler's state aside and puts it
;;; back after, as Common Lisp's compile-file binds its special variables, and
;;; compiles with the live session's macros and libraries.

(define %live? #f)             ; whether compiling for the session this compiler runs in
(define %live-macros '())      ; that session's macros
(define %live-libraries '())   ; and its libraries

(define (%compiler-state)
  (vector %functions %next-function %globals %next-global %symbol-globals %cell-globals
          %declared %env %in-eval %in-program %program-globals %prologue %new-cells
          %mode %source-dir %repl-line? %repl-function %session-cells %session-size
          %macros %libraries %runtime-defined %live? %lambdas %lambda-count %lambda-hash))

(define (%set-compiler-state! v)
  (set! %functions (vector-ref v 0)) (set! %next-function (vector-ref v 1))
  (set! %globals (vector-ref v 2)) (set! %next-global (vector-ref v 3))
  (set! %symbol-globals (vector-ref v 4)) (set! %cell-globals (vector-ref v 5))
  (set! %declared (vector-ref v 6)) (set! %env (vector-ref v 7))
  (set! %in-eval (vector-ref v 8)) (set! %in-program (vector-ref v 9))
  (set! %program-globals (vector-ref v 10)) (set! %prologue (vector-ref v 11))
  (set! %new-cells (vector-ref v 12)) (set! %mode (vector-ref v 13))
  (set! %source-dir (vector-ref v 14)) (set! %repl-line? (vector-ref v 15))
  (set! %repl-function (vector-ref v 16)) (set! %session-cells (vector-ref v 17))
  (set! %session-size (vector-ref v 18)) (set! %macros (vector-ref v 19))
  (set! %libraries (vector-ref v 20)) (set! %runtime-defined (vector-ref v 21))
  (set! %live? (vector-ref v 22)) (set! %lambdas (vector-ref v 23))
  (set! %lambda-count (vector-ref v 24)) (set! %lambda-hash (vector-ref v 25)))

(define (%added now before current)
  ;; The entries now has ahead of before, which it extends, ahead of current.
  (if (or (eq? now before) (null? now)) current (cons (car now) (%added (cdr now) before current))))

(define (%eval-compiled form)
  ;; The runtime's eval: form as a line of the live session, as module bytes
  ;; whose run leaves its value in the runtime's %line-value.
  (if %tooling-active
      (let ((saved %tooling-reflective))
        (dynamic-wind (lambda () (set! %tooling-reflective #t))
                      (lambda () (%compile-live (list '(%program) form)))
                      (lambda () (set! %tooling-reflective saved))))
      (%compile-live (list '(%program) form))))

(define (%compile-file-compiled source)
  ;; The runtime's compile-file: the forms of a file's text as one line of the
  ;; live session, as module bytes, which load links when it runs. A load in
  ;; them stays a load: it reads its file when the module runs, as the
  ;; standard's compile-file leaves it, not now. Macros the file defines are
  ;; the session's from here on, as eval's are.
  (%compile-live (cons '(%program) (%read-all (open-input-string source)))))

(define (%compile-live forms)
  ;; forms as a line of the live session, compiled as the REPL's lines are:
  ;; what they raise reaches whoever runs them, and the last one's value is
  ;; left in %line-value.
  (let ((saved (%compiler-state)) (bytes #f))
    (dynamic-wind
     (lambda () #f)
     (lambda ()
       (let ((macros %live-macros) (libraries %live-libraries))
         (set! %macros macros)
         (set! %libraries libraries)
         (set! %mode 'line)
         (set! %repl-line? #t)
         (set! %source-dir "")
         (set! %live? #t)
         (set! bytes (compile-program forms))
         ;; What this compile added, ahead of what a nested eval added meanwhile.
         (set! %live-macros (%added %macros macros %live-macros))
         (set! %live-libraries (%added %libraries libraries %live-libraries))))
     (lambda () (%set-compiler-state! saved)))
    bytes))

;; The derived forms this compiler compiles itself, which lib/core.lisp
;; defines as macros: %global-macro? answers #t for them, as Common Lisp's
;; macro-function does for cond, and #f for the special forms, as for if.
(define %derived-forms
  '(and case cond define-record-type do guard let* let*-values let-values letrec
    letrec* or parameterize quasiquote restart-case unless when))

(define (%session-macro? name)
  ;; Whether name is a macro of the live session, or a derived form.
  (if (or (memq name %derived-forms) (%lookup-global name %live-macros)) #t #f))

;; macroexpand-1, as the reference evaluator answers it. There the derived
;; forms are lib/core.lisp's macros, and expand as they say; here they are
;; this compiler's special forms, which expand to core forms no one should
;; see. So a derived form expands with core.lisp's own definition, read from
;; the machine's /lib the first time one is wanted, through the same
;; syntax-rules expander; a macro of the live session with its own; and
;; anything else, a special form such as if among them, not at all, as
;; Common Lisp's macroexpand-1 leaves one.

(define %core-macros #f)   ; name -> macro: lib/core.lisp's, once read

(define (%core-macros!)
  (if (not %core-macros)
      (set! %core-macros
            (if (file-exists? "/lib/core.lisp")
                (let loop ((forms (call-with-input-file "/lib/core.lisp" %read-all)) (found '()))
                  (cond ((null? forms) found)
                        ((and (pair? (car forms)) (eq? (caar forms) 'define-syntax))
                         (let ((d (%macro-definition (car forms))))
                           (loop (cdr forms) (cons (cons (%id-symbol (car d)) (cdr d)) found))))
                        (else (loop (cdr forms) found))))
                '())))
  %core-macros)

(define (%session-macroexpand-1 form)
  ;; (expansion) when form is a use of a macro, or #f. define-record-type is
  ;; no macro of core.lisp's, so it expands as the compiler expands it, with
  ;; the runtime's names as a program spells them.
  (let ((saved %env))
    (dynamic-wind
     (lambda () (set! %env '()))
     (lambda ()
       (if (and (pair? form) (eq? (car form) 'define-record-type))
           (guard (e ((and (pair? e) (eq? (car e) %compile-error-tag)) (error (cdr e))))
             (list (%public-names (%strip (%record-definitions form)))))
           (let ((macro (and (pair? form) (symbol? (car form))
                             (or (%lookup-global (car form) %live-macros)
                                 (%lookup-global (car form) (%core-macros!))))))
             (and macro (list (%strip (%expand-macro macro form)))))))
     (lambda () (set! %env saved)))))

(define (%public-names x)
  ;; x, with each of the runtime's private names spelled as a program does.
  (cond ((and (symbol? x) (%private? x))
         (string->symbol (substring (symbol->string x) 9 (string-length (symbol->string x)))))
        ((pair? x) (cons (%public-names (car x)) (%public-names (cdr x))))
        (else x)))

(define (%session-syntax name)
  ;; What name means to this compiler as a form's head, for documentation:
  ;; special for a special form or a derived form, as the expander tries those
  ;; first; (macro . documentation-or-#f) for a macro of the live session;
  ;; #f for a variable.
  (cond ((assq name %special-forms) 'special)
        ((%lookup-global name %live-macros) => (lambda (m) (cons 'macro (%macro-doc m))))
        (else #f)))

;; In a compiled session the runtime offers %install-eval!,
;; %install-compile-file!, %install-macro-query!, %install-syntax-query! and
;; %install-macroexpander!; the reference evaluator
;; and cog-lisp, which have their own eval, do not.
(guard (e (#t #f)) (%install-eval! %eval-compiled))
(guard (e (#t #f)) (%install-compile-file! %compile-file-compiled))
(guard (e (#t #f)) (%install-macro-query! %session-macro?))
(guard (e (#t #f)) (%install-syntax-query! %session-syntax))
(guard (e (#t #f)) (%install-macroexpander! %session-macroexpand-1))

;;; ------------------------------------------------------------ syntax-rules

;; syntax-rules is lib/compiler/syntax-rules.lisp, the expander the reference
;; evaluator runs, shared rather than copied. It calls its host through lc-*
;; procedures, %make-syntax, %make-alias and %global-bound?, which both
;; dialects that run this compiler already define for their own macros. So
;; the compiler reads the file and evaluates it renamed: sr-x becomes %csr-x,
;; lc-x becomes %clc-x, and %make-syntax %make-alias %global-bound? become
;; %cmake-syntax %cmake-alias %cglobal-bound?, defined here on the compiler's
;; identifiers and environments.

(define (%clc-identifier? x) (%identifier? x))
(define (%clc-id-symbol x) (%id-symbol x))
(define (%clc-id-is? x name) (eq? (%id-symbol x) name))
(define (%clc-binding id env) (%meaning id env))
(define (%clc-items x)
  (if (list? x) x (error "compile: bad syntax: expected a list:" (%strip x))))
(define (%clc-show x)
  (let ((text (with-output-to-string (lambda () (write (%strip x))))))
    (if (> (string-length text) 60) (string-append (substring text 0 60) "...") text)))
(define (%clc-strip x) (%strip x))
(define (%clc-error message) (error message))
;; As the reference evaluator's, these take an improper list as empty.
(define (%clc-map f l) (if (list? l) (map f l) '()))
(define (%clc-map2 f a b) (if (and (list? a) (list? b)) (%map-two f a b) '()))
(define (%cmake-syntax name expander) (%macro-make 'syntax-rules expander))
(define (%cmake-alias id env) (%alias-make id env))
;; A global the program binds and one it does not are told apart only in a
;; library, which compiled programs do not have yet.
(define (%cglobal-bound? s) #f)

(define (%string-prefix? prefix s)
  (and (>= (string-length s) (string-length prefix))
       (string=? (substring s 0 (string-length prefix)) prefix)))

(define (%sr-rename x)
  (cond ((symbol? x)
         (let ((s (symbol->string x)))
           (cond ((%string-prefix? "sr-" s)
                  (string->symbol (string-append "%csr-" (substring s 3 (string-length s)))))
                 ((%string-prefix? "lc-" s)
                  (string->symbol (string-append "%clc-" (substring s 3 (string-length s)))))
                 ((memq x '(%make-syntax %make-alias %global-bound?))
                  (string->symbol (string-append "%c" (substring s 1 (string-length s)))))
                 (else x))))
        ((pair? x) (cons (%sr-rename (car x)) (%sr-rename (cdr x))))
        (else x)))

(define (%read-all port)
  (let loop ((forms '()))
    (let ((form (read port)))
      (if (eof-object? form) (reverse forms) (loop (cons form forms))))))

;; The file's definitions, renamed, in place: read when this form is expanded,
;; not when it runs, so the compiler compiled carries them and reads no file
;; when it starts (E7, the compiler in the page). The Lisp running this file
;; expands it either while loading it, where the name is found beside it, or
;; while compiling it, from the repository's root.
(define-macro (%include-syntax-rules)
  (cons 'begin
        (map %sr-rename
             (call-with-input-file
              (if (file-exists? "syntax-rules.lisp") "syntax-rules.lisp" "lib/compiler/syntax-rules.lisp")
              %read-all))))

(%include-syntax-rules)

;;; ------------------------------------------------ compiler-owned editor API
;;; These objects are transient analysis data. No runtime type/ABI indices,
;;; ordinary compile-file errors or image payloads change.

(define %tool-definitions '())
(define %tool-references '())
(define %tool-meanings '())
(define %tool-scopes '())
(define %tool-documents '())
(define %tool-visited '())
(define %tool-loading '())
(define %tool-mode "source")

(define (%tool-object entries) (alist->hash-table entries))
(define (%tool-get object key default) (hash-table-ref/default object key default))
(define (%tool-show value)
  (let ((text (with-output-to-string (lambda () (write (%strip value))))))
    (if (> (string-length text) 65536) (substring text 0 65536) text)))
(define (%tool-transformer form)
  (if (not %tooling-active)
      (eval (%strip form))
      (let ((saved %live-macros))
        (dynamic-wind (lambda () (set! %live-macros %macros))
                      (lambda () (eval form))
                      (lambda () (set! %live-macros saved))))))
(define (%tool-span node)
  (if node (vector (vector-ref node 1) (vector-ref node 2)) (vector 0 0)))
(define (%tool-uri node) (if node (vector-ref node 4) ""))
(define (%tool-node value)
  (and %tooling-nodes (pair? value) (hash-table-ref/default %tooling-nodes value #f)))
(define (%tool-actual-node value)
  (let ((node (%tool-node value))) (and node (eq? (%tool-value node) value) node)))

(define (%tool-error-message error)
  (cond ((and (pair? error) (eq? (car error) %compile-error-tag)) (cdr error))
        ((condition? error) (condition-report error))
        (else (%tool-show error))))
(define (%tool-record-error error message)
  (if (and %tooling-active (not (eq? error %tooling-last-error)))
      (begin
        (set! %tooling-last-error error)
        (set! %tooling-diagnostics
              (cons (%tool-object
                     (list (cons "uri" (%tool-uri %tooling-current))
                           (cons "range" (%tool-span %tooling-current))
                           (cons "severity" 1) (cons "code" "compiler-expansion")
                           (cons "form" (if %tooling-current (%tool-show (%tool-value %tooling-current)) ""))
                           (cons "related" (%tool-origin %tooling-current))
                           (cons "message" message)))
                    %tooling-diagnostics)))))
(define (%with-tool-node form thunk)
  (if (not %tooling-active)
      (thunk)
      (let ((saved %tooling-current))
        ;; Keep the deepest occurrence until expand-guarded records a refusal.
        ;; Analysis's outer dynamic-wind restores state on every escape; normal
        ;; returns restore here. Restoring during unwind would lose the span.
        (let* ((mapped (%tool-node form)) (node (or mapped (%tool-occurrence form saved) saved)))
          (if (and (pair? form) %tooling-cursors (or mapped (not (eq? node saved)))) (hash-table-set! %tooling-cursors node 0))
          (set! %tooling-current node))
        (let ((result (thunk))) (set! %tooling-current saved) result))))
(define (%tool-expansion form expansion . macro)
  (if %tooling-current (%tool-provenance expansion %tooling-current))
  (if (and %tooling-current (< (length %tooling-expansions) 256))
      (set! %tooling-expansions
            (cons (%tool-object
                   (list (cons "uri" (%tool-uri %tooling-current))
                         (cons "range" (%tool-span %tooling-current))
                         (cons "name" (if (%identifier? (car form)) (symbol->string (%id-symbol (car form))) ""))
                         (cons "definition" (or (and (pair? macro) (hash-table-ref/default %tool-macro-origins (car macro) #f))
                                                 (%tool-origin %tooling-current)))
                         (cons "form" (%tool-show form))
                         (cons "expansion" (%tool-show expansion))))
                  %tooling-expansions))))
(define (%tool-provenance value origin)
  (let ((seen (make-hash-table eq?)) (count 0))
    (let visit ((value value))
      (if (and (pair? value) (< count 8192) (not (hash-table-contains? seen value)))
          (begin
            (set! count (+ count 1)) (hash-table-set! seen value #t)
            (if (not (%tool-node value)) (hash-table-set! %tooling-nodes value origin))
            (visit (car value)) (visit (cdr value)))))))

(define (%tool-derived form)
  (if (and (pair? form) (%identifier? (car form))
           (memq (%id-symbol (car form)) %derived-forms)
           (%special-of (%meaning (car form) %env)))
      (let ((active %tooling-active) (current %tooling-current) (node (%tool-node form)) (expansion #f))
        (dynamic-wind
         (lambda () (set! %tooling-active #f))
         (lambda () (set! expansion (%session-macroexpand-1 form)))
         (lambda () (set! %tooling-active active)))
        (if (and node expansion)
            (begin (set! %tooling-current node) (%tool-expansion form (car expansion)) (set! %tooling-current current))))))
(define (%tool-origin node)
  (or %tooling-origin
      (and node
           (let find ((expansions %tooling-expansions))
             (and (pair? expansions)
                  (let* ((entry (car expansions)) (range (%tool-get entry "range" #(0 0))))
                    (if (and (string=? (%tool-get entry "uri" "") (%tool-uri node))
                             (<= (vector-ref range 0) (vector-ref node 1)) (<= (vector-ref node 2) (vector-ref range 1))
                             (%tool-get entry "definition" #f))
                        (%tool-get entry "definition" #f) (find (cdr expansions)))))))
      (%tool-named-origin node)))
(define (%tool-named-origin node)
  (let ((value (and node (%tool-value node))))
    (and (pair? value) (%identifier? (car value))
         (let ((name (symbol->string (%id-symbol (car value)))))
           (let find ((definitions %tool-definitions))
             (and (pair? definitions)
                  (if (and (string=? (%tool-get (car definitions) "name" "") name)
                           (string=? (%tool-get (car definitions) "kind" "") "macro"))
                      (%tool-object (list (cons "uri" (%tool-get (car definitions) "uri" ""))
                                          (cons "range" (%tool-get (car definitions) "range" #(0 0)))
                                          (cons "id" (%tool-get (car definitions) "id" ""))))
                      (find (cdr definitions)))))))))
(define (%tool-code-children node)
  (let ((value (%tool-value node)) (kids (%tool-children node)))
    (cond ((not (pair? value)) '())
          ((or (%form-is? value 'define) (%form-is? value 'lambda)) (cddr kids))
          ((%form-is? value 'quote) '())
          ((and (memq (car value) '(let let* letrec letrec*)) (%keyword? (car value) (car value)))
           (let* ((named? (%identifier? (%tool-value (cadr kids))))
                  (bindings (if named? (caddr kids) (cadr kids)))
                  (body (if named? (cdddr kids) (cddr kids))))
             (append (apply append (map (lambda (entry) (cdr (%tool-children entry))) (%tool-children bindings))) body)))
          ((and (%identifier? (car value)) (%special-of (%meaning (car value) %env))) (cdr kids))
          (else kids))))
(define (%tool-occurrence value parent)
  (and parent %tooling-cursors
       (let* ((children (%tool-code-children parent)) (start (hash-table-ref/default %tooling-cursors parent 0)))
         (let find ((rest children) (index 0) (first #f))
           (cond ((null? rest) first)
                 ((or (eq? (%tool-value (car rest)) value)
                      (and (pair? value) (pair? (%tool-value (car rest))) (equal? value (%tool-value (car rest)))))
                  (if (>= index start)
                      (begin (hash-table-set! %tooling-cursors parent (+ index 1)) (car rest))
                      (find (cdr rest) (+ index 1) (or first (car rest)))))
                 (else (find (cdr rest) (+ index 1) first)))))))

;; Completion-ordered reader occurrences become an occurrence tree, retaining
;; distinct locations even for repeated interned symbols and quoted values.
(define (%tool-trees spans uri source)
  (let loop ((spans spans) (stack '()))
    (if (null? spans)
        (reverse stack)
        (let* ((entry (car spans)) (start (cadr entry)) (end (caddr entry)))
          (let gather ((rest stack) (children '()))
            (if (and (pair? rest) (>= (vector-ref (car rest) 1) start)
                     (<= (vector-ref (car rest) 2) end))
                (gather (cdr rest) (cons (car rest) children))
                (let ((node (vector (car entry) start end children uri source)))
                  (if (pair? (car entry)) (hash-table-set! %tooling-nodes (car entry) node))
                  (loop (cdr spans) (cons node rest)))))))))
(define (%tool-children node) (vector-ref node 3))
(define (%tool-value node) (vector-ref node 0))
(define (%tool-name node)
  (let ((value (%tool-value node))) (and (%identifier? value) (%id-symbol value))))
(define (%tool-global-id name) (string-append "global:" (symbol->string (%unqualify name))))
(define (%tool-local-id node) (string-append (%tool-uri node) ":" (number->string (vector-ref node 1))))
(define (%tool-definition node kind id scope signature documentation)
  (let ((name (%tool-name node)))
    (if name
        (set! %tool-definitions
              (cons (%tool-object
                     (list (cons "id" id) (cons "name" (symbol->string name))
                           (cons "kind" kind) (cons "uri" (%tool-uri node))
                           (cons "range" (%tool-span node)) (cons "scope" (%tool-span scope))
                           (cons "source" (%tool-show (%tool-value scope)))
                           (cons "signature" signature) (cons "documentation" documentation)))
                    %tool-definitions)))))
(define (%tool-reference node)
  (let ((name (%tool-name node)))
    (if (and name (not (%cl-keyword? name)))
        (let ((meaning (%meaning name %env)))
          (if (not (%special-of meaning))
              (set! %tool-references
                    (cons (%tool-object
                           (list (cons "name" (symbol->string name)) (cons "uri" (%tool-uri node))
                                 (cons "range" (%tool-span node))
                                 (cons "binding" (if (or (%var-meaning? meaning) (%macro? meaning))
                                                    (let ((entry (assq (if (%var-meaning? meaning) (%var-meaning-symbol meaning) meaning) %tool-meanings)))
                                                      (if entry (cdr entry) #f))
                                                    (%tool-global-id (%unqualify name))))))
                          %tool-references)))))))
(define (%tool-bind nodes scope)
  (let ((bindings (%bind-vars (map %tool-value nodes))))
    (%map-two
     (lambda (node binding)
       (let ((id (%tool-local-id node)))
         (set! %tool-meanings (cons (cons (%var-meaning-symbol (cdr binding)) id) %tool-meanings))
         (%tool-definition node "variable" id scope "" "")))
     nodes bindings)
    bindings))
(define (%tool-flatten nodes)
  (apply append
         (map (lambda (node)
                (if (and (pair? (%tool-value node)) (%form-is? (%tool-value node) 'begin))
                    (%tool-flatten (cdr (%tool-children node))) (list node)))
              nodes)))
(define (%tool-defined-node node)
  (let ((kids (%tool-children node)))
    (and (pair? kids) (pair? (cdr kids))
         (if (pair? (%tool-value (cadr kids))) (car (%tool-children (cadr kids))) (cadr kids)))))
(define (%tool-body nodes scope)
  (let* ((nodes (%tool-flatten nodes))
         (definitions (filter (lambda (node)
                                (and (pair? (%tool-value node)) (%form-is? (%tool-value node) 'define))) nodes))
         (records (filter (lambda (node) (and (pair? (%tool-value node)) (%form-is? (%tool-value node) 'define-record-type))) nodes))
         (bindings (%tool-bind (append (map %tool-defined-node definitions) (apply append (map %tool-record-names records))) scope)))
    (let walk ((nodes nodes) (env (append bindings %env)))
      (if (pair? nodes)
          (%with-env env
            (lambda ()
              (let* ((node (car nodes)) (form (%tool-value node))
                     (macro? (and (pair? form) (or (%form-is? form 'define-syntax) (%form-is? form 'define-macro)))))
                (if macro?
                    (%with-tool-node form
                      (lambda ()
                        (let* ((binding (%macro-definition form)) (name-node (%tool-defined-node node)) (id (%tool-local-id name-node)))
                          (set! %tool-meanings (cons (cons (cdr binding) id) %tool-meanings))
                          (%with-env (cons binding env) (lambda () (%tool-walk node #f)))
                          (walk (cdr nodes) (cons binding env)))))
                    (begin (%tool-walk node #f) (walk (cdr nodes) env))))))))))
(define (%tool-function node name-node parameters body top? . kind)
  (let* ((name (%tool-name name-node)) (meaning (%meaning name %env))
         (id (if (and (not top?) (or (%var-meaning? meaning) (%macro? meaning)))
                 (let ((entry (assq (if (%var-meaning? meaning) (%var-meaning-symbol meaning) meaning) %tool-meanings))) (if entry (cdr entry) (%tool-local-id name-node)))
                 (%tool-global-id name)))
         (documentation (and (pair? body) (pair? (cdr body)) (string? (%tool-value (car body))) (%tool-value (car body)))))
    (%tool-definition name-node (if (pair? kind) (car kind) "function") id node
                      (%tool-show (cons name (map %tool-value parameters))) (or documentation ""))
    (let ((bindings (%tool-bind parameters node)))
      (%with-env (append bindings (if (and (pair? kind) (string=? (car kind) "macro")) '() %env))
        (lambda () (%tool-body body node))))))
(define (%tool-let node kind kids)
  (let* ((named? (%identifier? (%tool-value (cadr kids))))
         (bindings-node (if named? (caddr kids) (cadr kids)))
         (body (if named? (cdddr kids) (cddr kids)))
         (entries (%tool-children bindings-node))
         (names (map (lambda (entry) (car (%tool-children entry))) entries))
         (recursive? (memq kind '(letrec letrec*)))
         (bindings (%tool-bind names node))
         (loop-bindings (if named? (%tool-bind (list (cadr kids)) node) '())))
    (if (eq? kind 'let*)
        (let walk ((entries entries) (bindings bindings) (env %env))
          (if (null? entries)
              (%with-env env (lambda () (%tool-body body node)))
              (begin
                (%with-env env (lambda () (for-each (lambda (n) (%tool-walk n #f)) (cdr (%tool-children (car entries))))))
                (walk (cdr entries) (cdr bindings) (cons (car bindings) env)))))
        (begin
          (%with-env (if recursive? (append bindings %env) %env)
            (lambda () (for-each (lambda (entry)
                                  (for-each (lambda (n) (%tool-walk n #f)) (cdr (%tool-children entry)))) entries)))
          (%with-env (append loop-bindings (append bindings %env))
            (lambda () (%tool-body body node)))))))
(define (%tool-record node kids top?)
  (let ((add (lambda (n kind)
               (let ((name (%tool-name n)))
                 (if name
                     (let* ((meaning (%meaning name %env))
                            (entry (and (%var-meaning? meaning) (assq (%var-meaning-symbol meaning) %tool-meanings))))
                       (%tool-definition n kind (if entry (cdr entry) (%tool-global-id name)) node "" "")))))))
    (if (>= (length kids) 4)
        (begin
          (add (cadr kids) "type")
          (let ((ctor (%tool-children (caddr kids)))) (if (pair? ctor) (add (car ctor) "function")))
          (add (cadddr kids) "function")
          (for-each (lambda (field) (for-each (lambda (n) (add n "function")) (cdr (%tool-children field)))) (cddddr kids))))))
(define (%tool-record-names node)
  (let* ((kids (%tool-children node)) (ctor (%tool-children (caddr kids))))
    (append (list (cadr kids) (car ctor) (cadddr kids))
            (apply append (map (lambda (field) (cdr (%tool-children field))) (cddddr kids))))))
(define (%tool-quasiquote node depth)
  (let ((value (%tool-value node)) (kids (%tool-children node)))
    (if (pair? value)
        (cond ((%form-is? value 'quasiquote) (%tool-quasiquote (car (reverse kids)) (+ depth 1)))
              ((or (%form-is? value 'unquote) (%form-is? value 'unquote-splicing))
               (if (= depth 1) (%tool-walk (car (reverse kids)) #f)
                   (%tool-quasiquote (car (reverse kids)) (- depth 1))))
              (else (for-each (lambda (child) (%tool-quasiquote child depth)) kids))))))
(define (%tool-generated-definition form name . kind)
  (if (and (not %tooling-reflective) %tooling-current
           (not (%form-is? (%tool-value %tooling-current) 'define-record-type)))
      (set! %tool-generated-declarations (cons form %tool-generated-declarations)))
  (if %tooling-current
      (let ((id (%tool-global-id name)))
        (if (not (and (%form-is? (%tool-value %tooling-current) 'define-record-type)
                      (let find ((defs %tool-definitions))
                        (and (pair? defs) (or (string=? (%tool-get (car defs) "id" "") id) (find (cdr defs)))))))
            (set! %tool-definitions
                  (cons (%tool-object
                         (list (cons "id" id) (cons "name" (symbol->string name))
                               (cons "kind" (if (pair? kind) (car kind) "generated")) (cons "uri" (%tool-uri %tooling-current))
                               (cons "range" (%tool-span %tooling-current)) (cons "scope" (%tool-span %tooling-current))
                               (cons "source" (%tool-show form)) (cons "signature" (%tool-show form))
                               (cons "documentation" "") (cons "generated" #t)))
                        %tool-definitions))))))
(define (%tool-do node kids)
  (let* ((entries (%tool-children (cadr kids))) (names (map (lambda (entry) (car (%tool-children entry))) entries))
         (bindings (%tool-bind names node)))
    (for-each (lambda (entry) (let ((values (cdr (%tool-children entry)))) (if (pair? values) (%tool-walk (car values) #f)))) entries)
    (%with-env (append bindings %env)
      (lambda ()
        (for-each (lambda (entry) (for-each (lambda (n) (%tool-walk n #f)) (cddr (%tool-children entry)))) entries)
        (for-each (lambda (n) (%tool-walk n #f)) (cddr kids))))))
(define (%tool-values node kind kids)
  (let ((entries (%tool-children (cadr kids))))
    (let walk ((entries entries) (env %env))
      (if (null? entries)
          (%with-env env (lambda () (%tool-body (cddr kids) node)))
          (let* ((parts (%tool-children (car entries))) (names-node (car parts))
                 (names (if (%identifier? (%tool-value names-node)) (list names-node) (%tool-children names-node)))
                 (bindings (%tool-bind names node)))
            (%with-env (if (eq? kind 'let*-values) env %env) (lambda () (for-each (lambda (n) (%tool-walk n #f)) (cdr parts))))
            (walk (cdr entries) (append bindings env)))))))
(define (%tool-scope node)
  (set! %tool-scopes
        (cons (%tool-object
               (list (cons "uri" (%tool-uri node)) (cons "range" (%tool-span node))
                     (cons "bindings"
                           (list->vector
                            (filter (lambda (id) id)
                            (map (lambda (entry)
                                           (let ((meaning (cdr entry)))
                                             (and (or (%var-meaning? meaning) (%macro? meaning))
                                                  (let ((id (assq (if (%var-meaning? meaning) (%var-meaning-symbol meaning) meaning) %tool-meanings))) (and id (cdr id))))))
                                         %env))))))
              %tool-scopes)))
(define (%tool-walk node top?)
  (%tool-scope node)
  (let ((value (%tool-value node)))
    (cond ((%identifier? value) (%tool-reference node))
          ((and (pair? value) (list? value))
           (let* ((kids (%tool-children node)) (head (car value))
                  (kind (and (%identifier? head) (%id-symbol head))))
             (cond ((null? kids) #f)
                   ((%form-is? value 'quote) #f)
                   ((%form-is? value 'quasiquote) (%tool-quasiquote (car (reverse kids)) 1))
                   ((%form-is? value 'begin) (for-each (lambda (n) (%tool-walk n top?)) (cdr kids)))
                   ((%form-is? value 'define)
                    (if (pair? (%tool-value (cadr kids)))
                        (let ((declaration (%tool-children (cadr kids))))
                          (%tool-function node (car declaration) (cdr declaration) (cddr kids) top?))
                        (if (and (pair? (cddr kids)) (%form-is? (%tool-value (caddr kids)) 'lambda))
                            (let* ((lambda-node (caddr kids)) (lambda-kids (%tool-children lambda-node)) (parameter-node (cadr lambda-kids))
                                   (parameters (if (pair? (%tool-value parameter-node)) (%tool-children parameter-node)
                                                   (if (%identifier? (%tool-value parameter-node)) (list parameter-node) '()))))
                              (%tool-function node (cadr kids) parameters (cddr lambda-kids) top?))
                            (begin
                              (if top? (%tool-definition (cadr kids) "variable" (%tool-global-id (%tool-value (cadr kids))) node "" ""))
                              (for-each (lambda (n) (%tool-walk n #f)) (cddr kids))))))
                   ((%form-is? value 'lambda)
                    (let* ((parameter-node (cadr kids))
                           (parameters (if (pair? (%tool-value parameter-node)) (%tool-children parameter-node)
                                           (if (%identifier? (%tool-value parameter-node)) (list parameter-node) '())))
                           (bindings (%tool-bind parameters node)))
                      (%with-env (append bindings %env) (lambda () (%tool-body (cddr kids) node)))))
                   ((and (memq kind '(let let* letrec letrec*)) (%keyword? head kind))
                    (%tool-let node kind kids))
                   ((and (memq kind '(let-values let*-values)) (%keyword? head kind)) (%tool-values node kind kids))
                   ((%form-is? value 'do) (%tool-do node kids))
                   ((or (%form-is? value 'define-syntax) (%form-is? value 'define-macro))
                    (let ((name-node (%tool-defined-node node)))
                      (if (%form-is? value 'define-macro)
                          (%tool-function node name-node (cdr (%tool-children (cadr kids))) (cddr kids) top? "macro")
                          (let* ((meaning (%meaning (%tool-value name-node) %env)) (entry (and (%macro? meaning) (assq meaning %tool-meanings))))
                            (%tool-definition name-node "macro" (if entry (cdr entry) (%tool-global-id (%tool-value name-node))) node (%tool-show value) "")))))
                   ((%form-is? value 'define-record-type) (%tool-record node kids top?))
                   ((%form-is? value 'guard)
                    (let* ((clauses (cadr kids)) (clause-kids (%tool-children clauses))
                           (bindings (%tool-bind (list (car clause-kids)) node)))
                      (for-each (lambda (n) (%tool-walk n #f)) (cddr kids))
                      (%with-env (append bindings %env)
                        (lambda () (for-each (lambda (n) (%tool-walk n #f)) (cdr clause-kids))))))
                   ((and (%identifier? head) (%macro-of (%meaning head %env)) (not (%special-of (%meaning head %env))))
                    ;; Macro operands can be declarations or data, not calls.
                    ;; Do not invent runtime bindings for unknown operand roles.
                    (%tool-reference (car kids)))
                   (else (for-each (lambda (n) (%tool-walk n #f)) kids))))))))

(define (%tool-install-helper form)
  ;; Source/load context admits procedure declarations and literal data only.
  ;; Initializers, tests, I/O and ordinary program forms are never executed.
  (if (and (string=? %tool-mode "source") (%form-is? form 'define-record-type))
      (let ((active %tooling-active) (live-macros %live-macros) (live-libraries %live-libraries))
        (dynamic-wind (lambda () (set! %tooling-active #f) (set! %live-macros %macros) (set! %live-libraries %libraries))
                      (lambda () (eval (%strip form)))
                      (lambda () (set! %tooling-active active) (set! %live-macros live-macros) (set! %live-libraries live-libraries))))
      (if (and (string=? %tool-mode "source") (%form-is? form 'define))
      (let* ((d (%definition form)) (value (cdr d))
             (safe? (or (and (pair? value) (or (%keyword? (car value) 'lambda) (%keyword? (car value) '%named-lambda)))
                        (and (pair? value) (%keyword? (car value) 'quote))
                        (and (pair? value) (%alias? (car value))
                             (eq? (%alias-base (car value)) '%runtime.%make-record-type)
                             (let check ((args (cdr value)))
                               (or (null? args) (and (%form-is? (car args) 'quote) (check (cdr args))))))
                        (string? value) (number? value) (boolean? value) (vector? value))))
        (if safe?
            (let ((active %tooling-active) (live-macros %live-macros) (live-libraries %live-libraries))
              (dynamic-wind (lambda () (set! %tooling-active #f) (set! %live-macros %macros) (set! %live-libraries %libraries))
                            (lambda () (eval (list (%k 'define) (car d) value)))
                            (lambda () (set! %tooling-active active) (set! %live-macros live-macros) (set! %live-libraries live-libraries)))))))))
(define (%tool-document uri)
  (let loop ((docs %tool-documents))
    (and (pair? docs) (if (string=? (%tool-get (car docs) "uri" "") uri) (car docs) (loop (cdr docs))))))
(define (%tool-process document)
  (let ((uri (%tool-get document "uri" "")))
    (if (member uri %tool-loading)
        (error "compiler-analyze: dependency cycle" uri))
    (set! %tool-loading (cons uri %tool-loading))
    (for-each
     (lambda (node)
       (let ((saved-env %env))
       (dynamic-wind
        (lambda () #f)
        (lambda ()
       (set! %tooling-current node)
       (set! %tooling-last-error #f)
       (set! %tool-generated-declarations '())
       (guard (e (#t (%tool-record-error e (%tool-error-message e))))
         (let* ((form (%tool-value node))
                (import (and (pair? form) (or (%form-is? form 'require) (%form-is? form 'load))
                             (hash-table-ref/default (%tool-get document "imports" (make-hash-table)) (%tool-show form) #f))))
           (if import
               (let ((dependency (%tool-document import)))
                 (if (not dependency) (error "compiler-analyze: missing dependency" import))
                 (if (or (%form-is? form 'load) (not (member import %tool-visited)))
                     (begin (set! %tool-visited (cons import %tool-visited)) (%tool-process dependency))))
               (begin
                 (%tool-walk node #t)
                 (let* ((before %tooling-diagnostics) (core (%expand-guarded form %expand)))
                   (%expand-guarded form (lambda (ignored) (%resolve core '() (%make-lambda 'analysis #f))))
                   (if (eq? before %tooling-diagnostics)
                       (begin (%tool-install-helper form)
                              (for-each %tool-install-helper (reverse %tool-generated-declarations))))))))))
        (lambda () (set! %env saved-env)))))
     (%tool-flatten (%tool-get document "nodes" '())))
    (set! %tool-loading (cdr %tool-loading))))

(define (%compiler-analyze-source request)
  (let ((saved (%compiler-state))
        (saved-active %tooling-active) (saved-current %tooling-current) (saved-nodes %tooling-nodes)
        (saved-errors %tooling-diagnostics) (saved-expansions %tooling-expansions)
        (saved-last %tooling-last-error) (saved-cursors %tooling-cursors)
        (saved-reflective %tooling-reflective) (saved-generated %tool-generated-declarations)
        (saved-origins %tool-macro-origins) (saved-origin %tooling-origin)
        (saved-live-macros %live-macros) (saved-live-libraries %live-libraries)
        (saved-definitions %tool-definitions) (saved-references %tool-references)
        (saved-scopes %tool-scopes)
        (saved-meanings %tool-meanings) (saved-documents %tool-documents) (saved-visited %tool-visited)
        (saved-loading %tool-loading) (saved-mode %tool-mode) (saved-host %host-defined)
        (saved-docs %lambda-docs) (saved-doc-global %docs-global) (saved-libraries %libraries-in-place))
    (dynamic-wind
     (lambda () #f)
     (lambda ()
       (set! %mode 'line) (set! %repl-line? #t) (set! %live? #t)
       (set! %macros %live-macros) (set! %libraries %live-libraries)
       (%reset!) (set! %in-program #t)
       (set! %tooling-active #t) (set! %tooling-current #f) (set! %tooling-nodes (make-hash-table eq?))
       (set! %tooling-cursors (make-hash-table eq?))
       (set! %tooling-reflective #f) (set! %tool-generated-declarations '())
       (set! %tool-macro-origins (make-hash-table eq?)) (set! %tooling-origin #f)
       (set! %tooling-diagnostics '()) (set! %tooling-expansions '()) (set! %tooling-last-error #f)
       (set! %tool-definitions '()) (set! %tool-references '()) (set! %tool-meanings '())
       (set! %tool-scopes '())
       (set! %tool-documents '()) (set! %tool-visited '()) (set! %tool-loading '())
       (set! %tool-mode (%tool-get request "mode" "source"))
       (if (not (member %tool-mode '("source" "module"))) (error "compiler-analyze: unknown analysis mode"))
       (if (> (vector-length (%tool-get request "documents" #())) 200)
           (error "compiler-analyze: source snapshot exceeds 200 documents"))
       (for-each
        (lambda (input-document)
          (let* ((document (hash-table-copy input-document))
                 (uri (%tool-get document "uri" "")) (source (%tool-get document "source" ""))
                 (parsed (%read-source source))
                 (nodes (%tool-trees (cadr parsed) uri source)))
            (hash-table-set! document "nodes" nodes)
            (set! %tool-documents (cons document %tool-documents))
            (if (caddr parsed)
                (begin
                  (set! %tooling-current (vector #f (max 0 (- (cadddr parsed) 1)) (cadddr parsed) '() uri source))
                  (%tool-record-error (list 'read-error) (caddr parsed))))))
        (vector->list (%tool-get request "documents" #())))
       (let ((entry (%tool-document (%tool-get request "entry" ""))))
         (if (not entry) (error "compiler-analyze: entry is not in the source snapshot"))
         (guard (e (#t (%tool-record-error e (%tool-error-message e)))) (%tool-process entry)))
       (%tool-object
        (list (cons "version" 1) (cons "mode" %tool-mode)
              (cons "diagnostics" (list->vector (reverse %tooling-diagnostics)))
              (cons "definitions" (list->vector (reverse %tool-definitions)))
              (cons "references" (list->vector (reverse %tool-references)))
              (cons "scopes" (list->vector (reverse %tool-scopes)))
              (cons "expansions" (list->vector (reverse %tooling-expansions)))
              (cons "dependencies" (list->vector %tool-visited)))))
     (lambda ()
       (%set-compiler-state! saved)
       (set! %tooling-active saved-active) (set! %tooling-current saved-current) (set! %tooling-nodes saved-nodes)
       (set! %tooling-diagnostics saved-errors) (set! %tooling-expansions saved-expansions)
       (set! %tooling-last-error saved-last) (set! %tool-definitions saved-definitions)
       (set! %tooling-cursors saved-cursors)
       (set! %tooling-reflective saved-reflective) (set! %tool-generated-declarations saved-generated)
       (set! %tool-macro-origins saved-origins) (set! %tooling-origin saved-origin)
       (set! %live-macros saved-live-macros) (set! %live-libraries saved-live-libraries)
       (set! %tool-references saved-references) (set! %tool-meanings saved-meanings)
       (set! %tool-scopes saved-scopes)
       (set! %tool-documents saved-documents) (set! %tool-visited saved-visited)
       (set! %tool-loading saved-loading) (set! %tool-mode saved-mode)
       (set! %host-defined saved-host) (set! %lambda-docs saved-docs) (set! %docs-global saved-doc-global)
       (set! %libraries-in-place saved-libraries)))))

(guard (e (#t #f)) (%install-source-tools! %compiler-analyze-source))
