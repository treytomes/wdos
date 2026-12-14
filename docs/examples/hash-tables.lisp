;;; hash-tables.lisp -- hash tables: a word count
;;;
;;; Load it at the prompt with (load "/usr/examples/hash-tables.lisp"). A hash
;;; table maps keys to values and finds a key at once, however many there
;;; are. make-hash-table compares keys with equal? unless told otherwise, so
;;; two strings with the same letters are one key.

(define text "the cat saw the dog and the dog saw the cat run")

(define counts (make-hash-table))
(for-each (lambda (word) (hash-table-update!/default counts word (lambda (n) (+ n 1)) 0))
          (string-split text #\space))

(write (hash-table-count counts)) (newline)
(write (hash-table-ref/default counts "the" 0)) (newline)
(write (hash-table-ref/default counts "bird" 0)) (newline)

;; The keys come in the order they were first put, so sort them for a report.
(for-each (lambda (word)
            (display word) (display " ") (display (hash-table-ref counts word)) (newline))
          (sort (hash-table-keys counts) string<?))

;; The most common word: walk the table, keeping the best seen so far.
(define best #f)
(hash-table-walk counts
  (lambda (word n)
    (if (or (not best) (> n (cdr best))) (set! best (cons word n)))))
(write best) (newline)

;; A table from an association list, and back.
(define colours (alist->hash-table '((red . "#f00") (green . "#0f0"))))
(hash-table-set! colours 'blue "#00f")
(hash-table-delete! colours 'green)
(write (sort (map car (hash-table->alist colours))
             (lambda (a b) (string<? (symbol->string a) (symbol->string b)))))
(newline)
(write (hash-table-contains? colours 'green)) (newline)

;;; It prints:
;;;
;;;   6
;;;   4
;;;   0
;;;   and 1
;;;   cat 2
;;;   dog 2
;;;   run 1
;;;   saw 2
;;;   the 4
;;;   ("the" . 4)
;;;   (blue red)
;;;   #f
