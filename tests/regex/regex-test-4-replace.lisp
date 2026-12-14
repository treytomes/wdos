;;; regex-test-4-replace.lisp -- TODO-REGEX.md, section 4: replace, split and
;;; quote
;;;
;;; What a program does with a match: it rewrites the text, cuts it, or quotes
;;; a text so that it is a pattern. The printer is here too, because its answer
;;; is text a program can keep.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-4-replace.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; Replacing, the first match or every one, with groups named in the text

(require 'regex)

(define-test replace
  (check (regexp-replace (regexp "a") "-" "banana") "b-nana")
  (check (regexp-replace-all (regexp "a") "-" "banana") "b-n-n-")
  (check (regexp-replace (regexp "z") "!" "abc") "abc")
  (check (regexp-replace-all (regexp "z") "!" "abc") "abc")
  (check (regexp-replace-all (regexp "(\\w+)@(\\w+)") "\\2:\\1" "a@b c@d") "b:a d:c")
  (check (regexp-replace-all (regexp "\\d") "<&>" "a1b22") "a<1>b<2><2>")
  (check (regexp-replace (regexp "b") "\\&" "abc") "a&c")
  (check (regexp-replace-all (regexp "a") "\\\\" "a") "\\")
  ;; A group that did not match is the empty text, and a group number the
  ;; pattern does not have stands for itself.
  (check (regexp-replace-all (regexp "(a)|(b)") "[\\1\\2]" "b") "[b]")
  (check (regexp-replace-all (regexp "a") "\\9" "a") "\\9")
  ;; A match of nothing puts its text where the match is, and the walk still
  ;; moves on: before the first character, between characters, and at the end.
  (check (regexp-replace-all (regexp "a*") "-" "bab") "-b--b-")
  (check (regexp-replace-all (regexp "x*") "-" "ab") "-a-b-")
  ;; Indexes count code points here too, so a text of two-byte characters
  ;; loses nothing around a replacement.
  (check (regexp-replace-all (regexp "λ") "!" "aλbλ") "a!b!"))

;;; ---------------------------------------------------------------------------
;;; Splitting on a pattern

(define-test split
  (check (regexp-split (regexp ",\\s*") "a, b,c") '("a" "b" "c"))
  (check (regexp-split (regexp ",") ",a,") '("" "a" ""))
  (check (regexp-split (regexp ",") "a") '("a"))
  (check (regexp-split (regexp "[,;]") "a,b;c") '("a" "b" "c"))
  (check (regexp-split (regexp "λ") "aλb") '("a" "b"))
  ;; A match of nothing cuts the text where it is, and the walk still ends.
  (check (regexp-split (regexp "a*") "abc") '("" "" "b" "c" "")))

;;; ---------------------------------------------------------------------------
;;; What regexp-quote is for: a text that must match only itself

(define-test quoted-text-matches-itself
  (check-true (regexp-matches? (regexp (regexp-quote "a.b*c")) "a.b*c"))
  (check-false (regexp-matches? (regexp (regexp-quote "a.b*c")) "axbxc"))
  (check-true (regexp-matches? (regexp (regexp-quote "λ(a)")) "λ(a)"))
  (check-true (regexp-matches? (regexp (regexp-quote "a b")) "a b")))

;;; ---------------------------------------------------------------------------
;;; A compiled pattern prints its text, and that text compiles back to a
;;; pattern that matches the same strings

(define-test printed-form-round-trips
  (let* ((re (rx (seq bos (group (+ (alt digit alpha))) eos)))
         (text (regexp->string re)))
    (check-true (regexp? (regexp text)))
    (check-true (regexp-matches? (regexp text) "a1"))
    (check-false (regexp-matches? (regexp text) "a-1"))
    (check-false (regexp-matches? (regexp text) "-a"))
    (check-true (regexp-matches? (regexp (regexp->string (regexp "[a-z]\\d{2}"))) "x99"))))

(define-test values-print
  (check-written (regexp "a") "#<regexp>")
  (check-written (regexp-search (regexp "a") "a") "#<regexp-match>"))
