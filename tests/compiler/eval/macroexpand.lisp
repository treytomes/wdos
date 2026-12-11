;;; macroexpand and macroexpand-1 answer what the reference evaluator answers
;;; (TODO.md, E10). They ask the session's compiler, so they are here, with
;;; lib/compiler/ linked into the session, beside eval. A derived form expands
;;; as lib/core.lisp's macro says, a session's macro as its own, and a special
;;; form, a call or an atom not at all. Every line is one prompt line.

;;; the derived forms, as lib/core.lisp defines them
(write (macroexpand-1 '(when a b)))
(write (macroexpand '(unless a b c)))
(write (macroexpand-1 '(cond (a 1) (else 2))))
(write (macroexpand-1 '(let* ((a 1) (b a)) b)))
(write (macroexpand-1 '(case x ((1) a) (else b))))
(write (macroexpand-1 '(do ((i 0 (+ i 1))) ((= i 3) i))))
(write (macroexpand-1 '(parameterize ((p 1)) x)))
(write (macroexpand-1 '(and a b c)))

;;; a special form, a call and an atom are left as they are
(write (macroexpand-1 '(if a b)))
(write (macroexpand '(f (when a b))))
(write (macroexpand-1 'when))
(write (macroexpand-1 5))

;;; the session's own macros, and one that expands to #f
(define-syntax my-or (syntax-rules () ((_ a b) (if a a b))))
(write (macroexpand-1 '(my-or x y)))
(define-macro (twice x) (list 'begin x x))
(write (macroexpand '(twice (f))))
(define-syntax nothing (syntax-rules () ((_) #f)))
(write (macroexpand-1 '(nothing)))

;;; macroexpand goes on while the head is a macro; macroexpand-1 stops at one
(define-syntax my-when (syntax-rules () ((_ c e) (when c e))))
(write (macroexpand-1 '(my-when a b)))
(write (macroexpand '(my-when a b)))
