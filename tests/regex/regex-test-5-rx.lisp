;;; regex-test-5-rx.lisp -- TODO-REGEX.md, section 5: the rx macro
;;;
;;; A pattern is data. rx makes the tree from Lisp forms and compiles it when it
;;; is called, so a program can build a pattern with the same forms it uses for
;;; every other value. These checks hold rx to the same behaviour as the text
;;; form.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-5-rx.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; The two forms build the same pattern

(require 'regex)

(define-test rx-and-text-agree
  (check-true (regexp-matches? (rx (seq "ab" digit)) "ab7"))
  (check-true (regexp-matches? (regexp "ab\\d") "ab7"))
  (check-false (regexp-matches? (rx (seq "ab" digit)) "ab"))
  (check (regexp->string (rx (seq "a" (* "b")))) "ab*")
  (check-true (regexp-matches? (regexp (regexp->string (rx (seq "a" (* "b"))))) "abbb"))
  (check (regexp->string (rx (alt "cat" "dog"))) "cat|dog")
  (check-true (regexp? (rx "a"))))

;;; ---------------------------------------------------------------------------
;;; Every form in the rx table

(define-test rx-forms
  (check-true (regexp-matches? (rx (seq bos (+ digit) eos)) "2026"))
  (check (rx-match-count
          (regexp-search (rx (seq bos (group (+ digit)) "-" (group (+ digit)) eos)) "12-13"))
         2)
  (check-true (regexp-matches? (rx (seq (? "-") (+ digit))) "-42"))
  (check-true (regexp-matches? (rx (between 2 4 alpha)) "abc"))
  (check-false (regexp-matches? (rx (between 2 4 alpha)) "a"))
  (check-true (regexp-matches? (rx (between 2 alpha)) "ab"))
  (check-false (regexp-matches? (rx (between 2 alpha)) "a"))
  (check-true (regexp-matches? (rx (alt "cat" "dog")) "dog"))
  (check-true (regexp-matches? (rx (seq (* "a") "b")) "aaab"))
  (check-true (regexp-matches? (rx (seq bos (group (* any)) eos)) "λ x"))
  (check (rx-match-string (regexp-search (rx (seq "a" wordb)) "a b")) "a")
  (check-false (regexp-search (rx (seq "a" nwordb)) "a b"))
  (check (rx-match-start (regexp-search (rx (seq bol "b")) "a\nb")) 2)
  (check (rx-match-start (regexp-search (rx eol) "a\nb")) 1)
  (check (map rx-match-start (regexp-search-all (rx bol) "a\nb")) '(0 2))
  (check (map rx-match-start (regexp-search-all (rx eol) "a\nb")) '(1 3))
  ;; The text form's ^ and $ reach the same anchors, and regexp->string prints
  ;; them back as ^ and $, so a pattern with one reads back unchanged.
  (check (rx-match-start (regexp-search (regexp "^b") "a\nb")) 2)
  (check (rx-match-string (regexp-search (regexp "a$") "a\nb")) "a")
  (check (regexp->string (regexp "^a$")) (regexp->string (rx (seq bol "a" eol))))
  (check-true (regexp-matches? (rx (nocase (seq "ab"))) "AB"))
  (check (rx-match-string (regexp-search (rx (lazy (+ "a"))) "aaa")) "a"))

;;; ---------------------------------------------------------------------------
;;; A pattern can be made by a procedure, and made again on each call

;; A word boundary, not the end of the text: the search below finds a word with
;; spaces either side of it.
(define (word-pattern)
  (rx (seq wordb (group (+ word)) wordb)))

(define-test rx-in-a-procedure
  (check (rx-match-string (regexp-search (word-pattern) "  hello  ") 1) "hello")
  (check-true (regexp-matches? (word-pattern) "a1_"))
  (check-false (regexp-matches? (word-pattern) "a b"))
  (check (rx-match-string (regexp-search (word-pattern) "one two") 1) "one"))
