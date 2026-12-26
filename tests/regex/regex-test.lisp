;;; regex-test.lisp -- the whole regexp library, one check at a time
;;;
;;; The tests are split by build stage, one file for each section of
;;; TODO-REGEX.md, so a stage can be built and tested alone:
;;;
;;;   1  the pattern tree, and reading it        regex-test-1-tree.lisp
;;;   2  what a whole string matches             regex-test-2-match.lisp
;;;   3  finding a match in a text               regex-test-3-search.lisp
;;;   4  replace, split and quote                regex-test-4-replace.lisp
;;;   5  the rx macro                            regex-test-5-rx.lisp
;;;   6  errors, and patterns that must not run away   regex-test-6-errors.lisp
;;;   7  the whole system in use                 regex-test-7-whole.lisp
;;;   8  named groups                            regex-test-8-named.lisp
;;;   9  POSIX classes in brackets               regex-test-9-posix.lisp
;;;  10  (?-i) and (?s)                           regex-test-10-flags.lisp
;;;  11  the plainest text for a pattern          regex-test-11-plain.lisp
;;;  12  case folding past Latin-1                regex-test-12-unicode.lisp
;;;  13  Unicode's digits and spaces              regex-test-13-digit-and-space.lisp
;;;  14  Bounded declarations and metadata        regex-test-14-bounds.lisp
;;;
;;; This file loads all seven in order and runs every check once, as the final
;;; test of the whole library. A part on its own is run the same way, with its
;;; own name in the load:
;;;
;;;   (require 'test)
;;;   (require 'regex)
;;;   (load "regex-test.lisp")
;;;
;;; run-tests exits 0 only when every check passes. A part requires the
;;; library itself, so it runs alone; here the runner requires it first, and
;;; each part's own require then does nothing.
;;;
;;; The rules the checks hold the library to are in TODO-REGEX.md.

(require 'test)
(require 'regex)

(load "regex-test-1-tree.lisp")
(load "regex-test-2-match.lisp")
(load "regex-test-3-search.lisp")
(load "regex-test-4-replace.lisp")
(load "regex-test-5-rx.lisp")
(load "regex-test-6-errors.lisp")
(load "regex-test-7-whole.lisp")
(load "regex-test-8-named.lisp")
(load "regex-test-9-posix.lisp")
(load "regex-test-10-flags.lisp")
(load "regex-test-11-plain.lisp")
(load "regex-test-12-unicode.lisp")
(load "regex-test-13-digit-and-space.lisp")
(load "regex-test-14-bounds.lisp")

(run-tests)
