;;; regex-test-3-search.lisp -- TODO-REGEX.md, section 3: finding a match in a
;;; text
;;;
;;; The search walks the text and answers a match: where it starts, where it
;;; ends, and where its groups are. Indexes count code points, as string-ref
;;; does. Leftmost-first is the rule, so the order of the alternatives decides.
;;;
;;; Run this part alone:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test-3-search.lisp")
;;;   (run-tests)

;;; ---------------------------------------------------------------------------
;;; A match, and no match

(require 'regex)

(define-test search
  (let ((m (regexp-search (regexp "bc") "abcd")))
    (check-true (rx-match? m))
    (check (rx-match-string m) "bc")
    (check (rx-match-start m) 1)
    (check (rx-match-end m) 3)
    (check (rx-match-count m) 0))
  (check-false (regexp-search (regexp "z") "abc"))
  (check-false (rx-match? #f)))

;;; ---------------------------------------------------------------------------
;;; Leftmost first, not leftmost longest: the order of the alternatives counts

(define-test alternation-is-leftmost-first
  (check (rx-match-string (regexp-search (regexp "cat|dog") "a dog and a cat")) "dog")
  (check (rx-match-string (regexp-search (regexp "a|ab") "ab")) "a")
  (check (rx-match-string (regexp-search (regexp "ab|a") "ab")) "ab")
  (check (rx-match-string (regexp-search (regexp "a+") "baaa")) "aaa"))

;;; ---------------------------------------------------------------------------
;;; Repetition that answers the shortest match

(define-test lazy-quantifiers
  (check (rx-match-string (regexp-search (regexp "a+?") "aaa")) "a")
  (check (rx-match-string (regexp-search (regexp "<.+?>") "<b>x</b>")) "<b>")
  (check (rx-match-string (regexp-search (regexp "<.+>") "<b>x</b>")) "<b>x</b>")
  (check (rx-match-string (regexp-search (regexp "a{2,3}?") "aaaa")) "aa"))

;;; ---------------------------------------------------------------------------
;;; Groups, numbered by the order of their opening bracket

(define-test capture-groups
  (let ((m (regexp-search (regexp "(\\d{4})-(\\d{2})-(\\d{2})") "on 2026-12-13.")))
    (check (rx-match-string m) "2026-12-13")
    (check (rx-match-start m) 3)
    (check (rx-match-end m) 13)
    (check (rx-match-count m) 3)
    (check (rx-match-string m 1) "2026")
    (check (rx-match-start m 1) 3)
    (check (rx-match-end m 1) 7)
    (check (rx-match-string m 2) "12")
    (check (rx-match-string m 3) "13")))

(define-test nested-groups
  (let ((m (regexp-search (regexp "((a)(b))") "zab")))
    (check (rx-match-count m) 3)
    (check (rx-match-string m 1) "ab")
    (check (rx-match-string m 2) "a")
    (check (rx-match-string m 3) "b")))

(define-test noncapturing-groups
  (let ((m (regexp-search (regexp "(?:ab)+") "xabab")))
    (check (rx-match-count m) 0)
    (check (rx-match-string m) "abab"))
  (check (rx-match-count (regexp-search (rx (seq "ab")) "ab")) 0)
  (check (rx-match-count (regexp-search (rx (group (seq "ab"))) "ab")) 1))

;;; A group that did not take part in the match answers #f, not ""

(define-test unmatched-group-is-false
  (let ((m (regexp-search (regexp "(a)|(b)") "b")))
    (check (rx-match-string m 1) #f)
    (check (rx-match-start m 1) #f)
    (check (rx-match-end m 1) #f)
    (check (rx-match-string m 2) "b"))
  (let ((m (regexp-search (regexp "a(b)?c") "ac")))
    (check (rx-match-string m) "ac")
    (check (rx-match-string m 1) #f)))

;;; ---------------------------------------------------------------------------
;;; A search starts where it is told, and answers where it found the match

(define-test search-from-an-index
  (let ((m (regexp-search (regexp "a+") "aa b aaa" 3)))
    (check (rx-match-string m) "aaa")
    (check (rx-match-start m) 5))
  (check-false (regexp-search (regexp "z") "abc" 1))
  ;; The end of the text is a start, as far as a pattern that matches nothing
  ;; goes; one past it is not.
  (check (rx-match-start (regexp-search (regexp "a*") "abc" 3)) 3)
  (check-error (regexp-search (regexp "a") "abc" 9) "past the end"))

;;; ---------------------------------------------------------------------------
;;; Every match, in order

(define-test search-all
  (check (map (lambda (m) (rx-match-string m))
              (regexp-search-all (regexp "\\d+") "a1 b22 c333"))
         '("1" "22" "333"))
  (check (map rx-match-start (regexp-search-all (regexp "\\d+") "a1 b22 c333")) '(1 4 8))
  (check (regexp-search-all (regexp "z") "abc") '()))

;;; A pattern that can match nothing must still move forward, or search-all
;;; would never stop.

(define-test empty-match-makes-progress
  (check (map (lambda (m) (rx-match-string m))
              (regexp-search-all (regexp "a*") "bab"))
         '("" "a" "" ""))
  (check (length (regexp-search-all (regexp "") "abc")) 4)
  (check (map rx-match-start (regexp-search-all (regexp "") "abc")) '(0 1 2 3))
  ;; A match of nothing that starts after the match before it still moves on:
  ;; the walk must count from where the match starts, not from where the last
  ;; one ended.
  (check (map rx-match-string (regexp-search-all (regexp "b*") "axb"))
         '("" "" "b" "")))

;;; ---------------------------------------------------------------------------
;;; Walking the matches with one procedure

(define-test fold-counts
  (check (regexp-fold (lambda (m n) (+ n 1)) 0 (regexp "\\d") "1a2b3") 3)
  (check (regexp-fold (lambda (m acc) (cons (rx-match-string m) acc))
                      '() (regexp "\\w+") "a bb ccc")
         '("ccc" "bb" "a")))

;;; ---------------------------------------------------------------------------
;;; A pattern that cannot match at position 0 is still tried after it

(define-test a-late-start-is-tried
  ;; \z is true only at the end of the text, so the whole pattern fails at
  ;; position 0; the walk must still reach position 3.
  (check (rx-match-start (regexp-search (regexp "\\z") "abc")) 3)
  (check (rx-match-start (regexp-search (regexp "b$") "ab")) 1))

;;; ---------------------------------------------------------------------------
;;; Indexes count code points, as string-ref and substring do

(define-test code-point-indexes
  (let ((m (regexp-search (regexp "λ+") "aλλb")))
    (check (rx-match-start m) 1)
    (check (rx-match-end m) 3)
    (check (rx-match-string m) "λλ"))
  (check (rx-match-end (regexp-search (regexp "b") "λa b")) 4)
  (check-true (regexp-matches? (regexp "^λ$") "λ"))
  (check (rx-match-start (regexp-search (regexp "ß") "aß")) 1))
