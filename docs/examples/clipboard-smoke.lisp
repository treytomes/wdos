;;; Explicit shared-clipboard WRITE/READ test; run only with consent.
;;; Quiet load. Run-file replaces clipboard contents with a harmless sample,
;;; reads that sample (never prior contents), and leaves it there.
(require 'clipboard)
(define (demo-clipboard-smoke)
  (unless (clipboard-available?) (error "G6 smoke: clipboard backend unavailable"))
  (let ((sample (string-append "wdos-g6-safe-test\n" (string (integer->char 128578)))))
    (clipboard-write-text! sample)
    (unless (clipboard-has-text?) (error "G6 smoke: expected text"))
    (unless (equal? (clipboard-read-text) sample) (error "G6 smoke: copied Unicode text differs"))
    (display "G6 clipboard API smoke passed; harmless sample remains in the OS clipboard.")
    (newline)))
(when (main-module?) (demo-clipboard-smoke))
