;;; define-record-type typed at the REPL, with lib/compiler/ linked into the
;;; session, beside the reference evaluator (docs/runtime.md, "Records"): a
;;; form that does not fit is refused alike, at the prompt and in an eval.
;;; macroexpand-1 expands it in both, but not here: each names its temporaries
;;; its own way.

;;; a record type defined at the prompt is used on later lines
(define-record-type <account> (make-account owner) account? (owner account-owner) (balance account-balance set-account-balance!))
(define a (make-account "ada"))
(set-account-balance! a 100)
(write (list a (account-owner a) (account-balance a) (account? a)))
(write (eval '(account-balance a)))

;;; a form that does not fit says why
(write (guard (e (#t (condition-report e))) (eval '(define-record-type q (make-q z) q? (x q-x)))))
(write (guard (e (#t (condition-report e))) (eval '(define-record-type q (make-q) q? (x q-x) (x q-y)))))
(write (guard (e (#t (condition-report e))) (eval '(define-record-type q (make-q x x) q? (x q-x)))))
(write (guard (e (#t (condition-report e))) (eval '(define-record-type q (make-q) q? x))))
(write (guard (e (#t (condition-report e))) (eval '(define-record-type q make-q q?))))
(write (guard (e (#t (condition-report e))) (macroexpand-1 '(define-record-type q))))
