;;; Input string ports, read, string->number and hash tables, as the reference
;;; evaluator has them. Each program runs as core.lisp's do.

;;; read gives back what the reference evaluator's reader gives
(define p (open-input-string "(1 2 . 3) #(a \"s\\x41;\" #\\space) foo 'x `(a ,b ,@c) #;skip -17 #x1F #|c|# |a b| #0=(1 . #0#) #t #false"))
(let loop ()
  (let ((d (read p)))
    (if (eof-object? d) (write d) (begin (write d) (newline) (loop)))))

;;; a symbol read is the symbol the program names
(write (eq? (read (open-input-string "hello")) 'hello))

;;; read's errors are read errors, in the reference evaluator's words
(for-each (lambda (text)
            (guard (e (#t (write (list (read-error? e) (condition-report e))) (newline)))
              (read (open-input-string text))))
          '("(1 2" ")" "#\\bogus" "\"abc" "(1 . 2 3)" "#(1 . 2)" "#1#" "[a]"))

;;; a vector read is a literal
(guard (e (#t (write (condition-report e)))) (vector-set! (read (open-input-string "#(1)")) 0 1))

;;; characters, lines and counts
(define q (open-input-string "line one\nline two"))
(write (list (read-line q) (read-char q) (peek-char q) (read-string 3 q) (read-line q) (read-line q) (read-char q)))
(write (list (current-input-port) (open-output-string) (read (open-input-string "")) (char-ready?)))
(guard (e (#t (write (condition-report e)))) (read-char 5))

;;; string->number
(write (list (string->number "42") (string->number "-1f" 16) (string->number "#b101") (string->number "abc")
             (string->number "6/3") (string->number "1/0") (string->number "+") (string->number "#e12")))
(guard (e (#t (write (condition-report e)))) (string->number "1" 7))

;;; hash tables keep their keys in the order first put
(define t (make-hash-table))
(hash-table-set! t 'a 1)
(hash-table-set! t "b" 2)
(hash-table-set! t '(1 2) 3)
(hash-table-set! t 'a 10)
(write (list t (hash-table-ref t 'a) (hash-table-ref t "b") (hash-table-ref t (list 1 2)) (hash-table-ref/default t 'z 0)
             (hash-table-keys t) (hash-table-values t) (hash-table->alist t) (hash-table-count t)))
(hash-table-delete! t "b")
(hash-table-update! t 'a (lambda (v) (+ v 1)))
(hash-table-update!/default t 'n (lambda (v) (+ v 1)) 0)
(write (hash-table->alist t))
(set! (hash-table-ref t 'm) 5)
(set! (hash-table-ref/default t 'o 0) 6)
(write (list (hash-table-ref t 'm) (hash-table-ref t 'o)))

;;; an eq? table, a table that grows and shrinks, and the errors
(define e (make-hash-table eq?))
(hash-table-set! e "x" 1)
(write (list (hash-table-ref/default e "x" 'none) (hash-table-contains? e 'q)))
(define big (make-hash-table))
(do ((i 0 (+ i 1))) ((= i 2000)) (hash-table-set! big i (* i i)))
(do ((i 0 (+ i 2))) ((= i 2000)) (hash-table-delete! big i))
(write (list (hash-table-count big) (hash-table-ref big 1999) (list-tail (hash-table-keys big) 995)))
(guard (e (#t (write (condition-report e)))) (hash-table-ref big 'missing))
(guard (e (#t (write (condition-report e)))) (make-hash-table string=?))
(guard (e (#t (write (condition-report e)))) (hash-table-set! 5 1 2))

;;; alist->hash-table keeps the first of a key, and copies are their own
(define t (make-hash-table))
(hash-table-set! t 'k 1)
(write (list (hash-table->alist (alist->hash-table '((a . 1) (b . 2) (a . 3)))) (hash-table? t) (hash-table? (vector))))
(define c (hash-table-copy t))
(hash-table-clear! t)
(write (list (hash-table-count t) (hash-table-count c)))
(hash-table-walk c (lambda (k v) (write (list k v))))

;;; keys holding numbers past 2^26 hash, in pairs and vectors too
(define h (make-hash-table))
(hash-table-set! h (list 67108864 (vector 1073741823 -1073741824)) 'big)
(hash-table-set! h 1073741823 'top)
(write (list (hash-table-ref/default h (list 67108864 (vector 1073741823 -1073741824)) #f)
             (hash-table-ref/default h 1073741823 #f)))
