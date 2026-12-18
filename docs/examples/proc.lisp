;;; proc.lisp -- running the computer's own sort, with (require 'proc)
;;;
;;; The desktop app only: the browser has no /dev/proc. Load it at the prompt
;;; with (run-file "/usr/examples/proc.lisp"). The first time, the app asks
;;; whether sort may run; choose Allow. Point /home at a folder first (host+O),
;;; since programs start in /home's folder. Chapter 17 of the manual covers the
;;; library; docs/fs.md, "The program device", the files it is made of.

(require 'proc)

;; Lines of text, as a program writes them: the last one ends in a line break,
;; and on Windows each break may be a carriage return and a line feed.
(define (lines-of text)
  (let loop ((rest (string-split text #\newline)) (out '()))
    (if (null? rest)
        (reverse out)
        (let ((line (string-trim (car rest))))
          (loop (cdr rest) (if (string=? line "") out (cons line out)))))))

;; run-program/input gives a string as the program's input and answers its
;; output once it has ended.
(define planets "Neptune\nmercury\nEarth\nvenus\nMars\n")
(display (lines-of (run-program/input planets "sort")))
(newline)

;; A program that cannot do what it was asked exits with a code other than 0,
;; and run-program says so as an error. Its words are the computer's own.
(display (guard (e ((error-object? e) 'sort-failed))
           (run-program "sort" "no-such-file.txt")))
(newline)

;; process-start answers at once, and the program's input and output are
;; ports. sort reads everything before it writes, so its output comes once
;; its input is closed.
(define p (process-start "sort"))
(for-each (lambda (word) (write-string (string-append word "\n") (process-input p)))
          '("pear" "apple" "fig"))
(close-port (process-input p))
(display (list 'first (string-trim (read-line (process-output p)))))
(newline)
(display (list 'exit (process-wait p)))
(newline)
(process-close p)

;; A program can be stopped. This sort waits for input that never comes.
(define q (process-start "sort"))
(process-kill q)
(display (list 'killed (not (process-wait q))))
(newline)
(process-close q)

;;; It prints:
;;;
;;;   (Earth Mars mercury Neptune venus)
;;;   sort-failed
;;;   (first apple)
;;;   (exit 0)
;;;   (killed #t)
