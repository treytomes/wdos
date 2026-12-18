;;; proc.lisp -- native programs, through /dev/proc's run folders
;;;
;;; Load with (require 'proc). The desktop app only: the browser has no
;;; /dev/proc. Compiled REPL only, as net and sql are, since a run is held by
;;; a port that both reads and writes (open-input-output-file).
;;;
;;; A run is a folder of files (docs/fs.md, "The program device: `/dev/proc`"):
;;; opening /dev/proc/clone makes one and reads its number, `program` and
;;; `arg` lines written to it say what to run, stdin takes its input, opening
;;; stdout starts it and reads its output as it comes, stderr reads its error
;;; output, and wait answers how it ended. This library does those steps and
;;; nothing else, so a program can always do the same by hand:
;;;
;;;   (run-program "git" "status" "--short")     ; its output, as a string
;;;   (run-program/input "b\na\n" "sort")        ; "a\nb\n"
;;;
;;;   (define p (process-start "git" "log" "--oneline"))
;;;   (read-line (process-output p))             ; the first line, as it comes
;;;   (process-wait p)                           ; 0, its exit code
;;;   (process-close p)
;;;
;;; A program runs only once a person has allowed it, in a dialog the desktop
;;; shows the first time it is asked for, and it starts in the folder /home is
;;; pointed at (host+O). It is started directly, with no shell, so each
;;; argument is one string the program sees as it is: there are no pipes, no
;;; redirections and no wildcards.

(library proc
  (export run-program run-program/input process-start process? process-name
          process-input process-output process-error process-wait process-kill
          process-close))

;; The record's own procedures are private, and the public ones below call
;; them, because a procedure define-record-type makes has no documentation
;; string, and these have one each.
(define-record-type <process>
  (%make-process name folder ctl input output error open)
  %process?
  (name %process-name)
  (folder %process-folder)
  (ctl %process-ctl)
  (input %process-input)
  (output %process-output)
  (error %process-error)
  (open %process-open %set-process-open!))

(define (%proc-line? s)
  ;; A string a ctl line can carry: no line break inside it.
  (and (string? s) (not (string-index s #\newline)) (not (string-index s #\return))))

(define (%proc-text port)
  ;; Everything a port reads, to its end, as one string.
  (let loop ((parts '()))
    (let ((part (read-string 4096 port)))
      (if (eof-object? part)
          (string-join (reverse parts) "")
          (loop (cons part parts))))))

(define (%proc-file folder file)
  ;; A small file of the run's, read whole.
  (call-with-input-file (string-append folder file) %proc-text))

(define (%proc-commands who name args)
  ;; ctl's lines for the run, as one string: one write, taken whole.
  (if (not (and (%proc-line? name) (> (string-length name) 0)))
      (error (string-append who ": the program's name must be a string on one line") name))
  (for-each (lambda (arg)
              (if (not (%proc-line? arg))
                  (error (string-append who ": an argument must be a string on one line") arg)))
            args)
  (string-append "program " name "\n"
                 (string-join (map (lambda (arg) (string-append "arg " arg "\n")) args) "")))

(define (%process-start who name args)
  (let* ((commands (%proc-commands who name args))
         (ctl (open-input-output-file "/dev/proc/clone"))
         (folder (string-append "/dev/proc/" (number->string (read ctl)) "/")))
    ;; Until the process is made, a failure lets everything opened go, which
    ;; lets the run go, which kills a program that had started.
    (let ((input #f) (output #f))
      (guard (e (#t (if output (close-port output))
                    (if input (close-port input))
                    (close-port ctl)
                    (raise e)))
        (write-string commands ctl)
        ;; An input/output port writes through, so what is written while the
        ;; program runs reaches it at once; an output file port would gather
        ;; its text and write it only at its close.
        (set! input (open-input-output-file (string-append folder "stdin")))
        ;; Opening stdout starts the program. One that did not start says
        ;; why in status, in the words of the bridge.
        (set! output
              (guard (e ((error-object? e)
                         (error (string-append who ": " name ": "
                                               (let ((why (%proc-file folder "status")))
                                                 (if (and (>= (string-length why) 6)
                                                          (string=? (substring why 0 6) "error "))
                                                     (substring why 6 (string-length why))
                                                     why))))))
                (open-input-file (string-append folder "stdout"))))
        (%make-process name folder ctl input output
                       (open-input-file (string-append folder "stderr")) #t)))))

(define (process-start name . args)
  "(process-start name arg ...)
Starts the program a person allowed as name, with each arg a string, in the
folder /home is pointed at, and answers a process. Its input, output and error
output are ports: write to (process-input p), and close it when the program
should read end of file; read (process-output p) and (process-error p) as the
program writes. (process-wait p) answers its exit code; (process-close p) lets
it go, killing it if it still runs."
  (%process-start "process-start" name args))

(define (process? x)
  "(process? x)
#t if x is a process process-start answered."
  (%process? x))

(define (%process who p)
  (if (not (%process? p)) (error (string-append who ": not a process") p))
  p)

(define (process-name p)
  "(process-name process)
The name the program was started by."
  (%process-name (%process "process-name" p)))

(define (process-input p)
  "(process-input process)
A port to the program's standard input: each write reaches the program at
once. Close it when the program should read end of file."
  (%process-input (%process "process-input" p)))

(define (process-output p)
  "(process-output process)
An input port that reads the program's output as it comes, ending when the
program closes its output."
  (%process-output (%process "process-output" p)))

(define (process-error p)
  "(process-error process)
An input port that reads the program's error output as it comes."
  (%process-error (%process "process-error" p)))

(define (process-wait p)
  "(process-wait process)
Waits until the program has ended, and answers its exit code, 0 when it says
it succeeded, or #f when it was killed. A program that reads its input to the
end waits for (process-input p) to be closed."
  (%process "process-wait" p)
  (if (not (%process-open p)) (error "process-wait: the process is closed" p))
  (let ((said (%proc-file (%process-folder p) "wait")))
    (cond ((string=? said "killed") #f)
          ((and (> (string-length said) 5) (string=? (substring said 0 5) "exit "))
           (string->number (substring said 5 (string-length said))))
          (else (error (string-append "process-wait: " said) p)))))

(define (process-kill p)
  "(process-kill process)
Stops the program and any program it started, if it still runs. Its output
ends, and (process-wait p) answers #f."
  (%process "process-kill" p)
  (when (%process-open p)
    (write-string "kill\n" (%process-ctl p)))
  #t)

(define (process-close p)
  "(process-close process)
Closes the process's ports and lets it go, killing the program if it still
runs. Closing a closed process does nothing."
  (%process "process-close" p)
  (when (%process-open p)
    (%set-process-open! p #f)
    ;; Each is closed whatever the others do, so one that fails cannot keep
    ;; the run, and its program, alive.
    (for-each (lambda (port) (guard (e (#t #f)) (close-port port)))
              (list (%process-input p) (%process-output p) (%process-error p) (%process-ctl p)))))

(define (%run-program who input name args)
  (let ((p (%process-start who name args)))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (if input (write-string input (process-input p)))
        (close-port (process-input p))
        ;; Output to its end first, then the error output, which the device
        ;; keeps meanwhile, then how the program ended.
        (let* ((out (%proc-text (process-output p)))
               (errors (%proc-text (process-error p)))
               (code (process-wait p)))
          (if (eqv? code 0)
              out
              (error (string-append who ": " name
                                    (if code
                                        (string-append " exited with " (number->string code))
                                        " was killed")
                                    (let ((said (string-trim errors)))
                                      (if (string=? said "")
                                          ""
                                          (string-append ": "
                                                         (if (> (string-length said) 500)
                                                             (string-append (substring said 0 500) "...")
                                                             said)))))
                     code errors))))
      (lambda () (process-close p)))))

(define (run-program name . args)
  "(run-program name arg ...)
Runs the program a person allowed as name, with each arg a string, in the
folder /home is pointed at, until it ends, and answers its output as a string.
Its standard input is closed, so it reads none. An exit code other than 0 is an
error that says the code and what the program wrote to its error output."
  (%run-program "run-program" #f name args))

(define (run-program/input input name . args)
  "(run-program/input input name arg ...)
As run-program, giving the program the string input on its standard input."
  (if (not (string? input)) (error "run-program/input: the input must be a string" input))
  (%run-program "run-program/input" input name args))
