;;; test.lisp -- unit tests written in cog-lisp (specs/12-phase-7.9-self-hosting-groundwork.md section 8a)
;;;
;;;   (require 'test)               ; or (load "lib/test.lisp") from cog-lisp's folder
;;;   (define-test arithmetic
;;;     (check (+ 1 2) 3)
;;;     (check-true (< 1 2))
;;;     (check-error (car 5) "not a pair"))
;;;   (run-tests)
;;;
;;; Output matches the Smalltalk suites: PASS/FAIL per check, then
;;; "== RESULT: n/n checks passed ==", and run-tests exits 0 only if all passed,
;;; so tests\run-all.bat counts a LISP test file like any suite.

; The framework keeps its own references to the procedures it uses, so a test
; that redefines one (+, display, ...) cannot break the reporting. Its forms are
; syntax-rules macros (Phase 9 step 9.3), so a test may also bind lambda, if or
; let locally around a check.
;;; A library (specs/27-namespaces.md): (require 'test) brings these names in; each
;;; is also test:name everywhere, and the names not exported are private.

(library test
  (export define-test check check-true check-false check-error check-written
         check-error-class eval-all run-tests run-tests/report))

(define %+ +) (define %= =) (define %> >) (define %display display) (define %newline newline)
(define %string-append string-append) (define %equal? equal?) (define %not not)
(define %write write) (define %number->string number->string)

(define %tests '())          ; (name . thunk) in the order they were defined
(define %pass 0)
(define %total 0)
(define %current "")

;; (define-test name body ...) -- registers a test; running it runs the body.
;; The body is compiled when the test runs, not when the file loads, so a test
;; can use a macro or a library that an earlier test defined or loaded.
(define-syntax define-test
  "(define-test name body ...)
Registers a test; run-tests runs its body, compiled when it runs, so a test can use what an earlier test defined or loaded."
  (syntax-rules ()
    ((_ name body ...)
     (set! %tests (append %tests (list (cons 'name (lambda () (eval '(let () body ...))))))))))

(define (%text x)
  "(%text x)\nReturns the printed representation of a value."
  (with-output-to-string (lambda () (%write x))))

(define (%name x)
  "(%name x)\nReturns a readable test label."
  (if (symbol? x) (symbol->string x) x))

(define (%message e)
  "(%message e)\nFormats an error as a test failure message."
  (if (condition? e) (condition-report e) (%string-append "uncaught raise: " (%text e))))

(define (%report ok label detail)
  "(%report ok label detail)\nReports a test result and updates the summary."
  (set! %total (%+ %total 1))
  (%display (if ok "  PASS  " "  FAIL  "))
  (%display (%string-append %current ": " label))
  (unless ok (%display detail))
  (%newline)
  (when ok (set! %pass (%+ %pass 1))))

;; (check expr expected) -- passes when (%equal? expr expected)
(define-syntax check
  "(check expr expected)
Passes when the value of expr is equal? to expected; a failure shows both."
  (syntax-rules ()
    ((_ expr expected) (%check 'expr (lambda () expr) expected))))

(define (%check expr thunk expected)
  "(%check expr thunk expected)\nEvaluates an assertion and records whether it matches the expected value."
  (let ((actual (thunk)))
    (%report (%equal? actual expected) (%text expr)
             (%string-append "  got=" (%text actual) "  want=" (%text expected)))))

;; (check-true expr), (check-false expr)
(define-syntax check-true
  "(check-true expr)
Passes when expr is true (anything but #f)."
  (syntax-rules ()
    ((_ expr) (let ((v expr)) (%report (if v #t #f) (%text 'expr) "  got=#f")))))

(define-syntax check-false
  "(check-false expr)
Passes when expr is #f."
  (syntax-rules ()
    ((_ expr) (let ((v expr)) (%report (%not v) (%text 'expr) (%string-append "  got=" (%text v)))))))

;; (check-error expr), (check-error expr "text") -- passes when expr signals an
;; error (whose message contains text)
(define-syntax check-error
  "(check-error expr [text])
Passes when expr signals an error, whose message contains text when text is given."
  (syntax-rules ()
    ((_ expr) (%check-error 'expr (lambda () expr) #f))
    ((_ expr text) (%check-error 'expr (lambda () expr) text))))

(define (%check-error expr thunk text)
  "(%check-error expr thunk text)\nChecks that an expression raises an error containing expected text."
  (let ((outcome (guard (e (#t (list 'raised (%message e))))
                   (list 'value (thunk)))))
    (cond ((eq? (car outcome) 'value)
           (%report #f (%text expr)
                    (%string-append "  no error; got=" (%text (car (cdr outcome))))))
          ((and text (not (string-search (car (cdr outcome)) text)))
           (%report #f (%text expr)
                    (%string-append "  message=" (%text (car (cdr outcome))) "  want text " (%text text))))
          (else (%report #t (%text expr) "")))))

;; (run-tests/report) -- runs every test; answers (passed total), no exit
(define (run-tests/report)
  "(run-tests/report)\nRuns registered tests and returns a summary report."
  (for-each
    (lambda (t)
      (set! %current (%name (car t)))
      (guard (e (#t (%report #f "unexpected error" (%string-append "  " (%message e)))))
        ((cdr t))))
    %tests)
  (%newline)
  (%display (%string-append "== RESULT: " (%number->string %pass) "/" (%number->string %total)
                          " checks passed =="))
  (%newline)
  (list %pass %total))

;; (run-tests) -- runs every test, then exits 0 if all checks passed, else 1
(define (run-tests)
  "(run-tests)\nRuns registered tests and exits with a status based on the results."
  (let ((r (run-tests/report)))
    (exit (if (and (%> (car (cdr r)) 0) (%= (car r) (car (cdr r)))) 0 1))))

;;; Helpers for tests moved from the Smalltalk suites (Phase 8 step 8.1)

;; (eval-all "source") -- evaluates every form of a string at top level, in
;; order, as the Smalltalk suites' evalAll: did, so procedures keep their source
;; text; answers the last value
(define (eval-all source)
  "(eval-all source)\nEvaluates each expression in source and returns the last result."
  ; wdos: read and evaluate each form in Lisp; cog-lisp asks its Smalltalk compiler
  (let ((port (open-input-string source)))
    (let loop ((last (if #f #f)))
      (let ((form (read port)))
        (if (eof-object? form) last (loop (eval form)))))))

;; (check-written expr "text") -- passes when write prints expr's value as text
(define-syntax check-written
  "(check-written expr text)
Passes when write prints the value of expr as text."
  (syntax-rules ()
    ((_ expr text) (%check-written 'expr (lambda () expr) text))))

(define (%check-written expr thunk text)
  "(%check-written expr thunk text)\nChecks the text written by evaluating an expression."
  (let ((actual (%text (thunk))))
    (%report (%equal? actual text) (%text expr)
             (%string-append "  got=" actual "  want=" text))))

;; (check-error-class expr ClassName) -- passes when expr signals an error of that
;; Smalltalk class (LispArityError, LispUnboundError, ...)
(define-syntax check-error-class
  "(check-error-class expr class)
Passes when expr signals an error of the Smalltalk class named class, such as LispUnboundError."
  (syntax-rules ()
    ((_ expr class) (%check-error-class 'expr (lambda () expr) 'class))))

(define (%check-error-class expr thunk class)
  "(%check-error-class expr thunk class)\nChecks that an expression raises an error of the given class."
  (let ((outcome (guard (e (#t (list 'raised e))) (list 'value (thunk)))))
    (cond ((eq? (car outcome) 'value)
           (%report #f (%text expr) (%string-append "  no error; got=" (%text (car (cdr outcome))))))
          ((and (condition? (car (cdr outcome)))
                (%condition-kind? (car (cdr outcome)) class)) ; wdos: no Smalltalk classes
           (%report #t (%text expr) ""))
          (else (%report #f (%text expr)
                         (%string-append "  wrong error: " (%message (car (cdr outcome)))))))))
