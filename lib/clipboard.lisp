;;; Explicit shared OS text access. Import is quiet and performs no access.
(define (%clipboard-validate text)
  (%clipboard-preflight text))
(define (%clipboard-result who result)
  (when (exact-integer? result)
    (let ((status (list-ref '(ok unavailable permission-required refused busy limit invalid cancelled) result)))
      (error (string-append who ": clipboard " (symbol->string status)) status)))
  result)
(define (clipboard-available?)
  "(clipboard-available?)
Requires clipboard. Pure backend capability, not permission/content; never reads or prompts. Headless/initial standalone hosts return #f; native Tauri is automatic."
  (%clipboard-result "clipboard-available?" (%clipboard-exchange 0 "")))
(define (clipboard-has-text?)
  "(clipboard-has-text?)
Requires clipboard. One authorized nonempty-text snapshot, #f for empty/no text; refusal raises an error. Checking and reading are separate raced snapshots."
  (%clipboard-result "clipboard-has-text?" (%clipboard-exchange 1 "")))
(define (clipboard-read-text)
  "(clipboard-read-text)
Requires clipboard. Copied Unicode plain text, including empty, up to 65536 UTF-8 bytes; never clears/consumes or executes it. NUL and invalid Unicode refuse. Tauri uses app permissions automatically; browser requires a genuine external action."
  (%clipboard-result "clipboard-read-text" (%clipboard-exchange 2 "")))
(define (clipboard-write-text! text)
  "(clipboard-write-text! text)
Requires clipboard. Complete scalar/UTF-8 validation before replacing shared OS text; empty explicitly clears. Unspecified result, unchanged _. Refusal errors; issued native writes may finish after cancellation, with no rollback."
  (%clipboard-validate text)
  (%clipboard-result "clipboard-write-text!" (%clipboard-exchange 3 text))
  (if #f #f))
