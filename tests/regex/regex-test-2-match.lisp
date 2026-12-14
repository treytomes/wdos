;;; regex-test-2-match.lisp -- TODO-REGEX.md, section 2: what a whole string
;;; matches
;;;
;;; The pattern is compiled to instructions and each instruction is exercised
;;; here through regexp-matches?, which asks for a match of the whole string.
;;; Groups and their indexes come later, in part 3.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-2-match.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; One character after another, and either side of an alternative

(require 'regex)

(define-test literal-concatenation
  (check-true (regexp-matches? (regexp "abc") "abc"))
  (check-false (regexp-matches? (regexp "abc") "ab"))
  (check-false (regexp-matches? (regexp "abc") "abcd"))
  (check-true (regexp-matches? (regexp "") ""))
  (check-false (regexp-matches? (regexp "") "a"))
  (check-true (regexp-matches? (regexp "λx") "λx")))

(define-test alternation
  (check-true (regexp-matches? (regexp "cat|dog") "cat"))
  (check-true (regexp-matches? (regexp "cat|dog") "dog"))
  (check-false (regexp-matches? (regexp "cat|dog") "cow"))
  (check-false (regexp-matches? (regexp "cat|dog") "a cat"))
  (check-true (regexp-matches? (regexp "(?:cat|dog)s") "dogs"))
  (check-true (regexp-matches? (regexp "a|bc") "bc")))

;;; ---------------------------------------------------------------------------
;;; Any character, and the ends of the string and of a line

(define-test dot-and-anchors
  (check-true (regexp-matches? (regexp "a.c") "abc"))
  (check-true (regexp-matches? (regexp "a.c") "aλc"))
  (check-false (regexp-matches? (regexp "a.c") "a\nc"))
  (check-true (regexp-matches? (regexp "^abc$") "abc"))
  (check-false (regexp-matches? (regexp "^bc") "abc"))
  (check-false (regexp-matches? (regexp "ab$") "abc"))
  (check-true (regexp-matches? (regexp "\\Aabc\\z") "abc"))
  (check-false (regexp-matches? (regexp "\\Abc") "abc"))
  (check-false (regexp-matches? (regexp "ab\\z") "abc"))
  (check-true (regexp-matches? (rx (seq bol "a" eol)) "a"))
  (check-false (regexp-matches? (rx (seq bol "a" eol)) "a\nb")))

;;; ---------------------------------------------------------------------------
;;; Repetition, greedy by default

(define-test quantifiers
  (check-true (regexp-matches? (regexp "ab*") "a"))
  (check-true (regexp-matches? (regexp "ab*") "abbb"))
  (check-false (regexp-matches? (regexp "ab*") "ac"))
  (check-false (regexp-matches? (regexp "ab+") "a"))
  (check-true (regexp-matches? (regexp "ab?") "ab"))
  (check-true (regexp-matches? (regexp "a{3}") "aaa"))
  (check-false (regexp-matches? (regexp "a{3}") "aa"))
  (check-true (regexp-matches? (regexp "a{2,}") "aaaaa"))
  (check-false (regexp-matches? (regexp "a{2,}") "a"))
  (check-true (regexp-matches? (regexp "a{0,2}b") "b"))
  (check-true (regexp-matches? (regexp "a{1,2}") "aa"))
  (check-false (regexp-matches? (regexp "a{1,2}") "aaa"))
  (check-true (regexp-matches? (regexp "a*?b") "aaab"))
  (check-true (regexp-matches? (regexp "(?:ab){2}") "abab")))

;;; ---------------------------------------------------------------------------
;;; The named classes, in both spellings

(define-test classes
  (check-true (regexp-matches? (regexp "\\d+") "2026"))
  (check-false (regexp-matches? (regexp "\\d") "λ"))
  (check-true (regexp-matches? (regexp "\\w+") "a_b9"))
  (check-false (regexp-matches? (regexp "\\w+") "a-b"))
  (check-true (regexp-matches? (regexp "\\s") " "))
  (check-true (regexp-matches? (regexp "\\s") "\t"))
  (check-false (regexp-matches? (regexp "\\S") " "))
  (check-true (regexp-matches? (regexp "\\D") "a"))
  (check-true (regexp-matches? (regexp "\\W") "-"))
  (check-true (regexp-matches? (rx (seq (+ digit))) "42"))
  (check-true (regexp-matches? (rx (seq alpha alpha)) "ab"))
  (check-true (regexp-matches? (rx any) "λ"))
  (check-false (regexp-matches? (rx any) "\n"))
  (check-true (regexp-matches? (rx (seq word (+ word))) "_x9"))
  ;; One form alone is a whole pattern, as (rx any) is: it must not be read as
  ;; a list form named by its first form.
  (check-true (regexp-matches? (rx digit) "7"))
  (check-false (regexp-matches? (rx digit) "x"))
  (check-true (regexp-matches? (rx (+ digit)) "42"))
  (check-true (regexp-matches? (rx "ab") "ab")))

;;; ---------------------------------------------------------------------------
;;; A set of characters in brackets

(define-test bracket-classes
  (check-true (regexp-matches? (regexp "[abc]+") "cab"))
  (check-false (regexp-matches? (regexp "[abc]+") "cad"))
  (check-true (regexp-matches? (regexp "[^abc]+") "xyz"))
  (check-false (regexp-matches? (regexp "[^abc]+") "xa"))
  (check-true (regexp-matches? (regexp "[a-z]+") "hello"))
  (check-false (regexp-matches? (regexp "[a-z]+") "Hello"))
  (check-true (regexp-matches? (regexp "[a-zA-Z0-9_]+") "Hello_9"))
  (check-true (regexp-matches? (regexp "[α-ω]+") "αβγ"))
  (check-true (regexp-matches? (regexp "[]]") "]"))
  (check-true (regexp-matches? (regexp "[a-]") "-"))
  (check-true (regexp-matches? (regexp "[\\d.]") "."))
  (check-true (regexp-matches? (rx (seq (char #\-))) "-"))
  (check-true (regexp-matches? (rx (seq (range #\a #\z) (+ (range #\0 #\9)))) "a12"))
  (check-true (regexp-matches? (rx (not digit)) "a"))
  (check-false (regexp-matches? (rx (not digit)) "7")))

;;; ---------------------------------------------------------------------------
;;; A backslash says the next character is itself, or a control character

(define-test escapes
  (check-true (regexp-matches? (regexp "a\\.b") "a.b"))
  (check-false (regexp-matches? (regexp "a\\.b") "axb"))
  (check-true (regexp-matches? (regexp "a\\\\b") "a\\b"))
  (check-true (regexp-matches? (regexp "a\\tb") "a\tb"))
  (check-true (regexp-matches? (regexp "a\\nb") "a\nb"))
  (check-true (regexp-matches? (regexp "\\x41") "A"))
  (check-true (regexp-matches? (regexp "\\x{3bb}") "λ"))
  (check-true (regexp-matches? (regexp "[\\x41-\\x43]+") "ABC")))

;;; ---------------------------------------------------------------------------
;;; Where a word starts and ends

(define-test word-boundaries
  (check-true (regexp-matches? (regexp "\\bfoo\\b") "foo"))
  (check-false (regexp-matches? (regexp "\\bfoo\\b") "foobar"))
  (check-false (regexp-matches? (regexp "\\bfoo\\b") "a foo b"))
  (check-true (regexp-matches? (regexp ".*\\bfoo\\b.*") "a foo b")))

;;; ---------------------------------------------------------------------------
;;; Case, for the whole pattern or one group

(define-test nocase
  (check-true (regexp-matches? (regexp "(?i)abc") "ABC"))
  (check-true (regexp-matches? (regexp "(?i)[a-z]+") "Hello"))
  (check-false (regexp-matches? (regexp "(?i)abc") "abd"))
  (check-true (regexp-matches? (rx (nocase "abc")) "AbC"))
  (check-true (regexp-matches? (regexp "(?i:ab)c") "ABc"))
  (check-false (regexp-matches? (regexp "(?i:ab)c") "ABC"))
  (check-true (regexp-matches? (regexp "(?i)λ+") "Λλ")))
