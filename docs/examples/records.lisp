;;; records.lisp -- records: a type of your own, with define-record-type
;;;
;;; Load it at the prompt with (load "/usr/examples/records.lisp"). A record has
;;; named fields and a type of its own: it is not a vector or a list, so
;;; nothing mistakes it for one, and its accessors refuse anything else.
;;; docs/runtime.md, "Records", says how they work.

;; The type, its constructor, a predicate, and for each field an accessor
;; and, if it may change, a modifier. A field the constructor does not name
;; starts as #f.
(define-record-type <account>
  (make-account owner balance)
  account?
  (owner account-owner)
  (balance account-balance set-account-balance!)
  (history account-history set-account-history!))

(define (deposit! account amount)
  (set-account-balance! account (+ (account-balance account) amount))
  (set-account-history! account (cons amount (or (account-history account) '()))))

(define ada (make-account "ada" 100))
(deposit! ada 50)
(deposit! ada -30)

(write (list (account-owner ada) (account-balance ada) (account-history ada))) (newline)

;; A record prints as its type's name, and is no vector.
(write ada) (newline)
(write (list (account? ada) (account? "ada") (vector? ada))) (newline)

;; Two records are equal? only when they are the same record.
(write (equal? (make-account "x" 1) (make-account "x" 1))) (newline)

;; An accessor given something else says which accessor, and what it got.
(write (guard (e (#t (condition-report e))) (account-balance "ada"))) (newline)

;; Records work in lists and tables like any value.
(define accounts (list ada (make-account "grace" 70) (make-account "alan" 120)))
(write (map account-owner (sort accounts (lambda (a b) (> (account-balance a) (account-balance b))))))
(newline)

;;; It prints:
;;;
;;;   ("ada" 120 (-30 50))
;;;   #<account>
;;;   (#t #f #f)
;;;   #f
;;;   "account-balance: not a record of type account: \"ada\""
;;;   ("ada" "alan" "grace")
