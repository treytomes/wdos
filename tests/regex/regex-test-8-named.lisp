;;; regex-test-8-named.lisp -- TODO-REGEX.md, the next stage, task 8: named
;;; groups
;;;
;;; A group can carry a name, in the text form (?<year>\d{4}) and in the rx
;;; form (group 'year (between 4 digit)), and a match answers the name where it
;;; answers the number. The name travels with the pattern, so printing it and
;;; reading it back gives the same pattern, and a replacement writes \k<name>.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-8-named.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; The two readers, and the printer that reads back

(require 'regex)

(define-test reads-a-name
  (check-true (regexp? (regexp "(?<year>\\d{4})")))
  (check (regexp->string (regexp "(?<year>\\d{4})/(?<month>\\d{2})"))
         "(?<year>\\d{4})/(?<month>\\d{2})")
  (check (regexp->string (regexp "(?<a>a)(b)")) "(?<a>a)(b)")
  ;; The rx form builds the same pattern, and prints the same text.
  (check (regexp->string
          (rx (seq (group 'year (between 4 digit)) "/"
                   (group 'month (between 2 digit)))))
         "(?<year>\\d{4})/(?<month>\\d{2})")
  (check (regexp->string (rx (seq (group year "a") (group "b")))) "(?<year>a)(b)")
  ;; Printing a pattern and reading it back does not change it.
  (check (regexp->string (regexp (regexp->string (regexp "(?<x>a)|(?<y>b)*"))))
         "(?<x>a)|(?<y>b)*")
  (check-true (regexp? (regexp (regexp->string (rx (group 'n (+ digit))))))))

;;; ---------------------------------------------------------------------------
;;; A match answers a group by its name, by its number, or with nothing at all

(define-test names-answer-the-groups
  (let ((m (regexp-search (regexp "(?<year>\\d{4})-(?<month>\\d{2})-(\\d{2})")
                          "on 2026-12-13")))
    (check-true (rx-match? m))
    (check (rx-match-string m) "2026-12-13")
    (check (rx-match-string m 'year) "2026")
    (check (rx-match-string m 'month) "12")
    (check (rx-match-string m 3) "13")
    (check (rx-match-string m 'year) (rx-match-string m 1))
    (check (rx-match-start m 'year) 3)
    (check (rx-match-end m 'year) 7)
    (check (rx-match-start m 'month) 8)
    (check (rx-match-end m 'month) 10)
    (check (rx-match-count m) 3)))

(define-test a-group-that-did-not-match
  (let ((m (regexp-search (regexp "(?<a>a)|(?<b>b)") "b")))
    (check (rx-match-string m 'b) "b")
    (check-false (rx-match-string m 'a))
    (check-false (rx-match-start m 'a))
    (check-false (rx-match-end m 'a))
    (check (rx-match-string m 'a) (rx-match-string m 1))))

(define-test names-nest-and-count-with-the-numbers
  (let ((m (regexp-search (regexp "(?<whole>(?<first>a)(?<second>b))") "ab")))
    (check (rx-match-string m 'whole) "ab")
    (check (rx-match-string m 'first) "a")
    (check (rx-match-string m 'second) "b")
    (check (rx-match-string m 2) (rx-match-string m 'first))
    (check (rx-match-count m) 3)))

(define-test every-match-carries-the-names
  (check (map (lambda (m) (rx-match-string m 'word))
              (regexp-search-all (regexp "(?<word>\\w+)") "a bb ccc"))
         '("a" "bb" "ccc")))

;;; ---------------------------------------------------------------------------
;;; A replacement writes the whole match, a number, or a name

(define-test replacement-takes-a-name
  (check (regexp-replace (regexp "(?<y>\\d{4})-(?<m>\\d{2})") "\\k<m>/\\k<y>" "2026-12")
         "12/2026")
  (check (regexp-replace-all (regexp "(?<w>\\w+)") "[\\k<w>]" "a bb") "[a] [bb]")
  ;; A number and a name answer the same group.
  (check (regexp-replace (regexp "(?<y>\\d{4})-(?<m>\\d{2})") "\\k<y> \\1" "2026-12")
         "2026 2026")
  ;; A named group that did not match is the empty text, as an unnamed one is.
  (check (regexp-replace-all (regexp "(?<a>a)|(?<b>b)") "\\k<a>\\k<b>" "ab") "ab")
  ;; & is still the whole match, beside a name.
  (check (regexp-replace-all (regexp "(?<d>\\d)") "<&:\\k<d>>" "a1") "a<1:1>"))

;;; ---------------------------------------------------------------------------
;;; A name that cannot be read, or cannot be kept, is an error with its words

(define-test bad-names-say-where
  (check-error (regexp "(?<1abc>x)") "bad group name")
  (check-error (regexp "(?<>x)") "bad group name")
  ;; The reader stops a name at the first character it cannot hold, so "a-b"
  ;; leaves a "-" where the ">" should be.
  (check-error (regexp "(?<a-b>x)") "unclosed group name")
  (check-error (regexp "(?<abc>x") "unclosed group")
  (check-error (regexp "(?<abc") "unclosed group name"))

(define-test a-name-used-twice
  (check-error (regexp "(?<a>x)(?<a>y)") "duplicate group name")
  (check-error (rx (seq (group 'a "x") (group 'a "y"))) "duplicate group name")
  (check-error (regexp-compile
                (list 'seq (list 'group 1 'n (list 'chr #\a))
                      (list 'group 2 'n (list 'chr #\b))))
               "duplicate group name"))

(define-test the-rx-form-checks-its-own-forms
  (check-error (rx (group "year" "x")) "must be a symbol")
  (check-error (rx (group '1abc "x")) "bad group name")
  (check-error (rx (group 'a-b "x")) "bad group name")
  (check-error (rx (group)) "takes a pattern")
  (check-error (rx (group 'a "x" "y")) "takes a pattern"))

(define-test a-name-the-pattern-does-not-have
  (let ((m (regexp-search (regexp "(?<year>\\d{4})") "2026")))
    (check-error (rx-match-string m 'month) "no such group name")
    (check-error (rx-match-start m 'month) "no such group name")
    (check-error (rx-match-end m 'month) "no such group name")
    ;; A name is a symbol, so a string is not one.
    (check-error (rx-match-string m "year") "whole number or a name"))
  (check-error (regexp-replace (regexp "(?<year>\\d{4})") "\\k<month>" "2026")
               "no such group name in the replacement")
  (check-error (regexp-replace (regexp "(?<year>\\d{4})") "\\k<year" "2026")
               "unclosed group name in the replacement"))
