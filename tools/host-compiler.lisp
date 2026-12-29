;;; Initial host-JS target. The existing compiler owns reader/expansion/hygiene.
;;; This emitter is Lisp source; the Node entry is a transitional build bootstrap.
;;; Profile: definitions, fixed lambdas, lexical mutation, if/begin/let and calls.
;;; Literals: booleans, exact integers and immutable strings.
;;; Foreign operations are explicit imports.

(define %host-js-next 0)
(define %host-js-globals '())
(define %host-js-foreign '())
(define %host-js-literals '())
(define %host-js-origins '())
(define %host-js-literal-origins '())
(define %host-js-current-origin #f)
(define %host-js-line-origins '())
(define %host-js-optimize #f)
(define %host-js-fuse-data-methods #t)
(define %host-js-hoist-data-methods #f)
;; #f outside generated procedure bodies; a fresh list for every lambda frame.
(define %host-js-call-temporaries #f)
(define %host-js-builtins
  '((values . "values") (call-with-values . "callWithValues") (dynamic-wind . "dynamicWind")
    (list . "list") (cons . "cons") (car . "car") (cdr . "cdr")
    (set-car! . "setCar") (set-cdr! . "setCdr")
    (null? . "isNull") (pair? . "isPair") (list? . "isList") (apply . "apply")
    (+ . "numberAdd") (- . "numberSubtract") (* . "numberMultiply") (/ . "numberDivide")
    (= . "numberEqual") (< . "numberLess") (> . "numberGreater") (<= . "numberLessEqual") (>= . "numberGreaterEqual")
    (number? . "numberIs") (integer? . "numberIsInteger") (rational? . "numberIsRational")
    (real? . "numberIs") (complex? . "numberIs")
    (exact? . "numberIsExact") (inexact? . "numberIsInexact")
    (exact-integer? . "numberIsExactInteger") (exact-rational? . "numberIsExactRational")
    (nan? . "numberIsNaN") (infinite? . "numberIsInfinite") (finite? . "numberIsFinite")
    (zero? . "numberIsZero") (positive? . "numberIsPositive") (negative? . "numberIsNegative")
    (inexact . "numberInexact") (exact->inexact . "numberExactToInexact")
    (exact . "numberExact") (inexact->exact . "numberInexactToExact")))
;; This closed contract covers the canonical host runtime's receiver-independent
;; exports, never arbitrary imports. Data exemptions match its private registry.
(define %host-js-data-exports
  '("hostGet" "hostObject" "hostFreeze" "hostBindMethod" "hostBindDataMethod"
    "hostMap" "hostCallback" "hostArray" "hostIndex" "hostDataView"
    "hostApplyData" "hostMath" "hostArrayCopy" "hostEach" "hostTextEncoder"
    "hostObjectCopy" "hostEntries" "hostSet" "hostJson" "hostJsonParse"
    "hostTextDecoder" "hostByteBuffer" "hostErrorMessage" "hostNullish" "hostRegExp" "hostSetCollection"
    "hostNativeString" "hostBindSpreadDataMethod" "hostBtoa" "hostAtob" "hostDivide" "hostUndefinedValue"
    "hostNativeArray" "hostArrayPrepend" "hostNamedCallback"
    "hostObjectKeys" "hostNativeByteArray" "hostCrypto" "hostMultiply" "hostJobEach"
    "hostAbortController" "hostTimeout" "hostClearTimeout" "hostURL" "hostNumberValue" "hostThrow"
    "hostJobAwaitCall"
    "hostNativePromise"
    "hostTryData"
    "hostErrorIs"
    "hostUnpack" "hostNativeBoolean" "hostBitOr" "hostErrorValue" "hostOptionalDataCall" "hostConstructData" "hostNativeSet"
    "hostJobData" "hostJobCall" "hostJobAttempt" "hostJobThen" "hostJobCatch" "hostJobFinally" "hostJobIs"))
(define %host-js-checked-exports
  '("hostNumber" "hostSafeInteger" "hostPositive" "hostText" "hostObjectLike"
    "hostNonemptyString" "hostString" "hostTruth" "hostTypeof" "hostEqual"
    "hostInteger" "hostTemplate" "hostConcat" "hostError" "hostTypeError" "hostLess" "hostHas" "hostLessEqual" "hostNumberInteger"
    "hostNull" "hostUndefined" "hostPower" "hostGreater" "hostGreaterEqual" "hostRangeError" "hostArrayIs" "hostAdd"
    "hostSubtract" "hostStringValue" "hostNullValue"))

(define (host-js-fail text) (error (string-append "host-js: " text)))
(define (host-js-id)
  (let ((id (string-append "$v" (number->string %host-js-next))))
    (set! %host-js-next (+ %host-js-next 1))
    id))
(define (host-js-quote text)
  (with-output-to-string (lambda () (json-write text))))
(define (host-js-literal value)
  (let ((found (assq value %host-js-literals)))
    (if found (cdr found)
        (let ((id (host-js-id)))
          (set! %host-js-literals (append %host-js-literals (list (cons value id))))
          (set! %host-js-literal-origins
                (cons (cons value %host-js-current-origin) %host-js-literal-origins))
           id))))
(define (host-js-literal-code value)
  (if (string? value)
      (string-append "$host.literalString(" (host-js-quote value) ")")
      (string-append "$host.literalRatio(" (number->string (numerator value)) "n,"
                     (number->string (denominator value)) "n)")))
(define (host-js-float value)
  (cond ((nan? value) "NaN")
        ((infinite? value) (if (negative? value) "-Infinity" "Infinity"))
        (else (number->string value))))
(define (host-js-check-source datum)
  (cond
    ((symbol? datum)
     (let ((name (symbol->string datum)))
       (if (or (and (> (string-length name) 0) (char=? (string-ref name 0) #\%))
               (memq datum '(load run-file require eval compile-file define-macro library
                            let-syntax letrec-syntax letrec letrec*)))
           (host-js-fail (string-append "unsupported source identifier " name)))))
    ((pair? datum)
     (if (eq? (car datum) 'define-syntax)
         (if (not (and (list? datum) (= (length datum) 3)
                       (pair? (caddr datum)) (eq? (car (caddr datum)) 'syntax-rules)))
             (host-js-fail "only literal syntax-rules transformers are supported")))
     (host-js-check-source (car datum)) (host-js-check-source (cdr datum)))))

(define (host-js-tops cores origin)
  (if (null? cores) '()
      (let ((core (car cores)))
        (cond
          ((eq? (car core) '%begin)
            (append (host-js-tops (cdr core) origin) (host-js-tops (cdr cores) origin)))
          ((eq? (car core) '%unspecified) (host-js-tops (cdr cores) origin))
          ((eq? (car core) '%define)
           (set! %host-js-origins (cons (cons core origin) %host-js-origins))
           (cons core (host-js-tops (cdr cores) origin)))
          (else (host-js-fail "top level must contain definitions or syntax-rules declarations"))))))
(define (host-js-expand forms origin)
  (if (null? forms) '()
      (let ((tops (host-js-tops (list (%expand (car forms))) origin)))
        (append tops (host-js-expand (cdr forms) (+ origin 1))))))
(define (host-js-origin name tops)
  (if (null? tops) #f
      (if (eq? name (cadar tops)) (cdr (assq (car tops) %host-js-origins))
          (host-js-origin name (cdr tops)))))

(define (host-js-binding name env)
  (or (assq name env) (assq name %host-js-globals)))
(define (host-js-ref name env)
  (let ((local (assq name env)) (global (assq name %host-js-globals))
        (foreign (assq name %host-js-foreign)) (builtin (assq name %host-js-builtins)))
    (cond
      ;; Accepted lambda/ordinary-let slots are always initialized, even when
      ;; their foreign data equals the private global sentinel. Recursive and
      ;; internal placeholders remain refused rather than dropping their checks.
      (local (cdr local))
      (global (string-append "$host.value(" (cdr global) ")"))
       (foreign (string-append "$host[" (host-js-quote (cdr foreign)) "]"))
       (builtin (string-append "$host[" (host-js-quote (cdr builtin)) "]"))
      (else (host-js-fail (string-append "unbound identifier " (symbol->string name)))))))
(define (host-js-bind names)
  (map (lambda (name) (cons name (host-js-id))) names))
(define (host-js-parameters locals)
  (string-join (map (lambda (binding) (string-append "/** @type {any} */" (cdr binding))) locals) ","))
(define (host-js-arguments count)
  (let loop ((i 0) (out '()))
    (if (= i count) (reverse out)
        (loop (+ i 1) (cons (string-append "$a" (number->string i)) out)))))
(define (host-js-expressions forms env tail?)
  (if (null? forms) "$host.unspecified"
      (if (null? (cdr forms)) (host-js-expr (car forms) env tail?)
          (string-append "(" (host-js-expr (car forms) env #f) ","
                          (host-js-expressions (cdr forms) env tail?) ")"))))

(define (host-js-foreign-export core env)
  (and (eq? (car core) '%ref)
       (not (host-js-binding (cadr core) env))
       (let ((foreign (assq (cadr core) %host-js-foreign)))
          (and foreign (cdr foreign)))))
(define (host-js-fused-data-method core env)
  (let* ((factory (cadr core))
         (receiver (host-js-id))
         (method (host-js-id)))
    ;; One lexical scope captures the receiver before key evaluation/lookup,
    ;; and lookup before any outer arguments. Reflect.apply validates afterward.
    ;; These compiler-owned bindings cannot shadow source names.
    (if (and %host-js-hoist-data-methods %host-js-call-temporaries)
        (begin
          (set! %host-js-call-temporaries
            (append %host-js-call-temporaries (list receiver method)))
          (string-append "(" receiver "=" (host-js-expr (caddr factory) env #f) ","
            method "=$host.hostGet(" receiver "," (host-js-expr (cadddr factory) env #f) "),"
            "$host.applyDataReceiver(" method "," receiver ",["
            (string-join (map (lambda (arg) (host-js-expr arg env #f)) (cddr core)) ",") "]))"))
        (string-append
      "((/** @type {any} */" receiver ")=>{const " method "=$host.hostGet("
      receiver "," (host-js-expr (cadddr factory) env #f) ");return "
      "$host.applyDataReceiver(" method "," receiver ",["
      (string-join (map (lambda (arg) (host-js-expr arg env #f)) (cddr core)) ",")
       "]);})(" (host-js-expr (caddr factory) env #f) ")"))))
(define (host-js-safe-literal name args)
  (and (pair? args)
       (null? (cdr args))
       (pair? (car args))
       (eq? (car (car args)) '%const)
       (pair? (cdr (car args)))
       (null? (cdr (cdr (car args))))
       (let ((v (cadr (car args))))
         (cond
           ((and (string? name) (equal? name "hostInteger"))
            (and (integer? v)
                 (exact? v)
                 (<= -9007199254740991 v)
                 (<= v 9007199254740991)
                 (number->string v)))
           ((and (string? name) (equal? name "hostText"))
            (and (string? v)
                 (host-js-quote v)))
           (else #f)))))
(define %host-js-fold #f)
(define (host-js-infix name args emit)
  (cond
    ((and (equal? name "hostAdd")
          (pair? args)
          (pair? (cdr args))
          (null? (cddr args)))
     (let* ((left (emit (car args)))
            (right (emit (cadr args))))
       (string-append "((" left ")+(" right "))")))
    ((and (equal? name "hostSubtract")
          (pair? args)
          (pair? (cdr args))
          (null? (cddr args)))
     (let* ((left (emit (car args)))
            (right (emit (cadr args))))
       (string-append "((" left ")-(" right "))")))
    ((and (equal? name "hostGreater")
          (pair? args)
          (pair? (cdr args))
          (null? (cddr args)))
     (let* ((left (emit (car args)))
            (right (emit (cadr args))))
       (string-append "((" left ")>(" right "))")))
    ((and (equal? name "hostLess")
          (pair? args)
          (pair? (cdr args))
          (null? (cddr args)))
     (let* ((left (emit (car args)))
            (right (emit (cadr args))))
       (string-append "((" left ")<(" right "))")))
    ((and (equal? name "hostLessEqual")
          (pair? args)
          (pair? (cdr args))
          (null? (cddr args)))
     (let* ((left (emit (car args)))
            (right (emit (cadr args))))
       (string-append "((" left ")<=(" right "))")))
    ((and (equal? name "hostGreaterEqual")
          (pair? args)
          (pair? (cdr args))
          (null? (cddr args)))
     (let* ((left (emit (car args)))
            (right (emit (cadr args))))
       (string-append "((" left ")>=(" right "))")))
    (else #f)))
;; Only an unshadowed call converting a literal string can skip hostGet key checks.
(define (host-js-static-get args env)
  (and (= (length args) 2)
       (let ((key (cadr args)))
         (and (eq? (car key) '%call)
              (equal? (host-js-foreign-export (cadr key) env) "hostText")
              (let ((text (host-js-safe-literal "hostText" (cddr key))))
                (and text (string-append "((" (host-js-expr (car args) env #f) ")[" text "])")))))))

(define (host-js-call core env tail?)
  (let* ((fn (cadr core))
         (foreign (host-js-foreign-export fn env))
         ;; A known data-method constructor returns a receiver-capturing native
         ;; wrapper. Calling it directly still evaluates capture before args.
         (data-method (and %host-js-optimize (eq? (car fn) '%call)
                           (equal? (host-js-foreign-export (cadr fn) env) "hostBindDataMethod")))
         (data (and %host-js-optimize foreign (member foreign %host-js-data-exports)))
         (checked (and %host-js-optimize foreign (member foreign %host-js-checked-exports))))
    (or (and checked %host-js-fold (host-js-safe-literal foreign (cddr core)))
        (and checked %host-js-fold (host-js-infix foreign (cddr core) (lambda (x) (host-js-expr x env #f))))
        (and data %host-js-fold (equal? foreign "hostGet") (host-js-static-get (cddr core) env))
    (if (and data-method %host-js-fuse-data-methods (= (length fn) 4))
        (host-js-fused-data-method core env)
        (if (or data-method data checked)
        (let ((call (string-append
                     (if data-method
                         (string-append "(" (host-js-expr fn env #f) ")")
                         ;; Preserve a bare call's undefined receiver, not the
                         ;; module namespace as accidental `this`.
                         (string-append "(0,$host[" (host-js-quote foreign) "])"))
                     "(" (string-join (map (lambda (arg) (host-js-expr arg env #f)) (cddr core)) ",") ")")))
          (if checked (string-append "$host.foreignResult(" call ")") call))
        (string-append (if tail? "$host.tail(" "$host.invoke(")
                       (host-js-expr fn env #f) ",["
                        (string-join (map (lambda (arg) (host-js-expr arg env #f)) (cddr core)) ",") "])"))))))

(define (host-js-expr core env tail?)
  (case (car core)
    ((%const)
     (let ((value (cadr core)))
         (cond ((eq? value #f) "false") ((eq? value #t) "true")
               ((null? value) "$host.nil")
               ((string? value) (host-js-literal value))
               ((and (integer? value) (exact? value)) (string-append (number->string value) "n"))
               ((and (number? value) (exact? value)) (host-js-literal value))
               ((and (number? value) (inexact? value)) (host-js-float value))
                (else (host-js-fail "unsupported literal (only booleans, empty list, numbers and strings in profile1)")))))
    ((%unspecified) "$host.unspecified")
    ((%ref) (host-js-ref (cadr core) env))
    ((%if)
     (string-append "(" (host-js-expr (cadr core) env #f) "!==false?"
                    (host-js-expr (caddr core) env tail?) ":"
                    (host-js-expr (cadddr core) env tail?) ")"))
    ((%begin) (host-js-expressions (cdr core) env tail?))
    ((%set!)
     (let ((binding (host-js-binding (cadr core) env)))
       (if (not binding) (host-js-fail "assignment to an unbound or foreign binding"))
       (string-append "((" (cdr binding) "=" (host-js-expr (caddr core) env #f) "),$host.unspecified)")))
    ((%let)
     (let* ((bindings (cadr core)) (locals (host-js-bind (map car bindings))))
       ;; The canonical expander uses unspecified placeholders for letrec and
       ;; internal definitions; do not pretend they are ordinary initialized lets.
       (for-each (lambda (binding)
                   (if (equal? (cadr binding) '(%unspecified))
                       (host-js-fail "recursive/internal placeholder bindings are not supported")))
                 bindings)
       (string-append "((" (host-js-parameters locals) ")=>"
                      (host-js-expr (caddr core) (append locals env) tail?) ")("
                      (string-join (map (lambda (binding) (host-js-expr (cadr binding) env #f)) bindings) ",") ")")))
    ((%lambda)
      (let* ((locals (host-js-bind (cadr core)))
             (rest (and (caddr core) (cons (caddr core) (host-js-id))))
             (args (and rest (host-js-id)))
             (outer-temporaries %host-js-call-temporaries))
         (set! %host-js-call-temporaries '())
         (let* ((body (host-js-expr (cadddr core) (append locals (if rest (list rest) '()) env) #t))
                (temporaries %host-js-call-temporaries))
           (set! %host-js-call-temporaries outer-temporaries)
           (string-append "$host.procedure(function(" (host-js-parameters locals)
                       (if rest (string-append (if (null? locals) "" ",") "/** @type {any[]} */..." args) "") "){"
                       (if rest "$host.minArity(arguments.length," "$host.arity(arguments.length,")
                       (number->string (length locals)) ");"
                       (if rest (string-append "let /** @type {any} */" (cdr rest) "=$host.restList(" args ");") "")
                        (if (null? temporaries) ""
                            (string-append "let /** @type {any} */" (string-join temporaries ",") ";"))
                        "return " body ";})"))))
    ((%call)
      (host-js-call core env tail?))
    (else (host-js-fail (string-append "unsupported expanded form " (symbol->string (car core)))))))

(define (host-js-compile forms exports foreign)
  (for-each host-js-check-source forms)
  (%reset!)
  (set! %in-program #t)
  (set! %live? #t) ; never install source procedures into the build interpreter
  (set! %host-js-next 0)
  (set! %host-js-globals '())
  (set! %host-js-foreign foreign)
  (set! %host-js-literals '())
  (set! %host-js-origins '())
  (set! %host-js-literal-origins '())
  (set! %host-js-current-origin #f)
  (set! %host-js-call-temporaries #f)
  (set! %host-js-line-origins '())
  (let ((tops (host-js-expand forms 0)))
    (for-each
      (lambda (core)
        (let ((name (cadr core)))
          (if (or (assq name %host-js-globals) (assq name foreign))
              (host-js-fail (string-append "duplicate or foreign definition " (symbol->string name))))
          (set! %host-js-globals (append %host-js-globals (list (cons name (host-js-id)))))))
      tops)
    (let* ((body
            (map (lambda (core)
                   (let ((origin (cdr (assq core %host-js-origins))))
                     (set! %host-js-current-origin origin)
                     (cons (string-append (cdr (assq (cadr core) %host-js-globals)) "="
                                          (host-js-expr (caddr core) '() #f) ";") origin))) tops))
           (exports-lines
            (map (lambda (entry)
               (let ((binding (assq (car entry) %host-js-globals)))
                 (if (not binding) (host-js-fail "export must name a source definition"))
                 (cons (if (vector? (cdr entry))
                     (let* ((spec (cdr entry)) (args (host-js-arguments (vector-ref spec 1))))
                       (string-append "export function " (vector-ref spec 0) "("
                                      (string-join (map (lambda (arg) (string-append "/** @type {any} */" arg)) args) ",")
                                       "){return $host.invoke(" (cdr binding) ",[" (string-join args ",") "]);}"
                                       (if (= (vector-length spec) 3)
                                           (string-append "Object.defineProperty(" (vector-ref spec 0)
                                             ",\"length\",{value:" (number->string (vector-ref spec 2)) "});")
                                           "")))
                     (string-append "export {" (cdr binding) " as " (cdr entry) "};"))
                       (host-js-origin (car entry) tops)))) exports))
           (lines
            (append
             (map (lambda (binding)
                    (cons (string-append "/** @type {any} */let " (cdr binding) "=$host.unassigned;")
                          (host-js-origin (car binding) tops))) %host-js-globals)
             (map (lambda (entry)
                     (cons (string-append "const " (cdr entry) "="
                                          (host-js-literal-code (car entry)) ";")
                          (cdr (assq (car entry) %host-js-literal-origins)))) %host-js-literals)
             body exports-lines)))
      (set! %host-js-line-origins (map cdr lines))
      (if (null? lines) "" (string-append (string-join (map car lines) "\n") "\n")))))
