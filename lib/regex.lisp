;;; regex.lisp -- a regular expression library for wdos
;;;
;;; (require 'regex)
;;;
;;; A pattern is text such as "(\\d{4})-(\\d{2})", or the same pattern as data:
;;;
;;;   (rx (seq (group (between 4 digit)) "-" (group (between 2 digit))))
;;;
;;; Either reader answers one tree, and the whole library works on that tree:
;;;
;;;   (seq (group 1 (rep digit 4 4 #t)) (chr #\-)
;;;        (group 2 (rep digit 2 2 #t)))
;;;
;;; Stages 1 to 4 of TODO-REGEX.md: the tree, the two readers that build it,
;;; the compiler to instructions, the engine that walks them, the searches,
;;; replacing, splitting, regexp-quote and regexp->string. The rx macro is
;;; already here; its own tests come next.
;;;
;;; The tree, tag first:
;;;
;;;   (chr #\a)                 one character
;;;   (seq p ...)               each in turn; an empty (seq) matches the empty text
;;;   (alt p ...)               the first that matches
;;;   (rep p lo hi greedy?)     lo to hi times, hi #f for no end
;;;   (group n p)               a capturing group, numbered from 1
;;;   (group n name p)          the same, with a name that a match answers to
;;;   (nocase p)                p, with case ignored
;;;   (case p)                  p, with case kept, inside a (nocase p)
;;;   (dotall p)                p, with . taking a newline too
;;;   (set item ...)            a character in the set
;;;   (nset item ...)           a character not in the set
;;;   (range #\a #\z)           a set item, lo to hi
;;;   (not p)                   a character that p does not match
;;;   digit alpha space word any bos eos bol eol wordb nwordb
;;;
;;; A set item is (chr #\a), (range #\a #\z) or a named class, the POSIX ones
;;; included: alnum, alpha, blank, cntrl, digit, graph, lower, print, punct,
;;; space, upper and xdigit.
;;;
;;; The procedures whose names a program uses carry a documentation string;
;;; the helpers do not, and their comments say what they do.

(library regex
  (export regexp regexp? regexp-compile regexp->string regexp-quote
          regexp-matches? regexp-search regexp-search-all regexp-fold
          regexp-replace regexp-replace-all regexp-split
          rx-match? rx-match-string rx-match-start rx-match-end rx-match-count
           rx regexp-preflight regexp-bounded regexp-metadata))

;; Only the opt-in bounded entry points select this guard. Existing readers
;; retain their contracts; dynamic scope unwinds even after malformed input.
(define %bounded-read-budget (make-parameter #f))
(define (%bounded-read thunk)
  (let ((budget (%bounded-read-budget)))
    (if (not budget) (thunk)
        (dynamic-wind
          (lambda ()
            (when (>= (vector-ref budget 1) (vector-ref budget 0))
              (error "regexp-bounded: reader depth exceeds budget"))
            (vector-set! budget 1 (+ 1 (vector-ref budget 1))))
          thunk
          (lambda () (vector-set! budget 1 (- (vector-ref budget 1) 1)))))))

;;; ---------------------------------------------------------------------------
;;; Reading the tree: small tests and the one node the sequence makes

;; The tag of a list, or #f. A named class and an anchor are symbols, with no
;; tag, and stand for themselves.
(define (%tag x)
  (if (pair? x) (car x) #f))

(define (%is? x tag)
  (and (pair? x) (eq? (car x) tag)))

;; (seq-node parts) -- a sequence of the parts, with a sequence inside it
;; spliced in, and the part itself when it is alone, so "a" and (rx "a") make
;; the same tree, and so do "ab" and (seq "a" "b").
(define (%seq-node parts)
  (let ((flat (let loop ((ps parts) (out '()))
                (cond ((null? ps) (reverse out))
                      ((%is? (car ps) 'seq)
                       (loop (cdr ps) (append (reverse (cdr (car ps))) out)))
                      (else (loop (cdr ps) (cons (car ps) out)))))))
    (cond ((null? flat) (list 'seq))
          ((null? (cdr flat)) (car flat))
          (else (cons 'seq flat)))))

;; (count-groups tree) -- how many capturing groups the tree holds.
(define (%count-groups tree)
  (if (not (pair? tree))
      0
      (+ (if (eq? (car tree) 'group) 1 0)
         (let loop ((parts (cdr tree)) (n 0))
           (if (null? parts)
               n
               (loop (cdr parts) (+ n (%count-groups (car parts)))))))))

;; The pattern a group holds, and its name or #f: (group n p) has one name
;; fewer than (group n name p), which is how the two are told apart.
(define (%group-body tree)
  (if (null? (cdr (cdr (cdr tree))))
      (car (cdr (cdr tree)))
      (car (cdr (cdr (cdr tree))))))

(define (%group-name tree)
  (if (null? (cdr (cdr (cdr tree)))) #f (car (cdr (cdr tree)))))

;; A name is a letter or an underscore, then letters, digits and underscores,
;; because the text form has to read it back as it stands.
(define (%name-start? c)
  (or (char-alphabetic? c) (eq? c #\_)))

(define (%name-char? c)
  (or (char-alphabetic? c) (char-numeric? c) (eq? c #\_)))

(define (%name-ok? name)
  (and (symbol? name)
       (let* ((text (symbol->string name))
              (n (string-length text)))
         (and (> n 0)
              (%name-start? (string-ref text 0))
              (let loop ((i 1))
                (or (>= i n)
                    (and (%name-char? (string-ref text i)) (loop (+ i 1)))))))))

;;; ---------------------------------------------------------------------------
;;; Reading a text: a cursor over the pattern's characters

;; The cursor is #(characters index groups): the pattern's characters as a
;; vector, the next one to read, and how many capturing groups have opened.
(define (%p-peek st)
  (let ((i (vector-ref st 1)) (chars (vector-ref st 0)))
    (if (< i (vector-length chars)) (vector-ref chars i) #f)))

(define (%p-peek-at st k)
  (let ((i (+ (vector-ref st 1) k)) (chars (vector-ref st 0)))
    (if (< i (vector-length chars)) (vector-ref chars i) #f)))

(define (%p-pos st)
  (vector-ref st 1))

(define (%p-advance! st)
  (vector-set! st 1 (+ (vector-ref st 1) 1)))

;; The words every error the text reader gives uses, as format.lisp words its
;; own: what was wrong, and where in the pattern.
(define (%p-error text pos message)
  (error (string-append "regexp: " message " at position "
                        (number->string pos) " in \"" text "\"")))

;; The two characters that end a sequence without being part of it.
(define (%p-end? st)
  (let ((c (%p-peek st)))
    (or (not c) (eq? c #\)) (eq? c #\|))))

;; (parse-pattern text) -- the tree for a pattern's text.
(define (%parse-pattern text)
  (let* ((chars (list->vector (string->list text)))
         (st (vector chars 0 0))
         (tree (%parse-alt st text)))
    ;; The whole text must have been read: a ")" that ends no group is left
    ;; over, and it is an error, not a literal character.
    (if (%p-done? st)
        tree
        (%p-error text (%p-pos st) "unmatched )"))))

;; (parse-alt st text) -- a sequence, or several sequences joined by "|".
(define (%parse-alt st text)
  (%bounded-read (lambda () (%parse-alt-body st text))))
(define (%parse-alt-body st text)
  (let loop ((parts (list (%parse-seq st text))))
    (if (and (eq? (%p-peek st) #\|) (not (%p-done? st)))
        (begin
          (%p-advance! st)
          (loop (cons (%parse-seq st text) parts)))
        (if (null? (cdr parts))
            (car parts)
            (cons 'alt (reverse parts))))))

(define (%p-done? st)
  (not (%p-peek st)))

;; (parse-seq st text) -- terms in turn, to the end, "|" or ")".
(define (%parse-seq st text)
  (let loop ((parts '()))
    (cond ((%p-end? st) (%seq-node (reverse parts)))
          ;; (?i), (?-i) and (?s) hold from here to the end of this group.
          ((%at-spread-flag? st)
           (%seq-node (append (reverse parts)
                              (list (%parse-spread-flag st text (%at-flag? st))))))
          (else (loop (cons (%parse-term st text) parts))))))

;; (flag-form-at st k) -- the flag a pattern sets at k, as (flag on? end
;; length): #\i with case ignored or back on, #\s with . taking a newline. The
;; end is #\) for a flag that holds to the end of its group, #\: for one with a
;; group of its own, and #f for anything else. A dot-all flag has no off form,
;; so (?-s) is not read, as Perl does not read it either.
(define (%flag-form-at st k)
  (let* ((c (%p-peek-at st k))
         (off? (eq? c #\-))
         (flag (if off? (%p-peek-at st (+ k 1)) c))
         (end (if off? (%p-peek-at st (+ k 2)) (%p-peek-at st (+ k 1)))))
    (cond ((not (or (eq? flag #\i) (eq? flag #\s))) #f)
          ((not (or (eq? end #\)) (eq? end #\:))) #f)
          ((and off? (eq? flag #\s)) #f)
          (else (list flag (not off?) end (if off? (+ k 3) (+ k 2)))))))

(define (%at-flag? st)
  (and (eq? (%p-peek st) #\()
       (eq? (%p-peek-at st 1) #\?)
       (%flag-form-at st 2)))

(define (%at-spread-flag? st)
  (let ((form (%at-flag? st)))
    (and form (eq? (car (cdr (cdr form))) #\)))))

(define (%p-advance-n! st n)
  (if (> n 0)
      (begin (%p-advance! st) (%p-advance-n! st (- n 1)))
      #f))

;; (parse-spread-flag st text form) -- the flag, and the rest of the group
;; wrapped in what it says.
(define (%parse-spread-flag st text form)
  (%bounded-read (lambda () (%parse-spread-flag-body st text form))))
(define (%parse-spread-flag-body st text form)
  (let ((length (car (cdr (cdr (cdr form))))))
    (%p-advance-n! st length)
    (%flag-node (car form)
                (car (cdr form))
                (if (%p-done? st) (list 'seq) (%parse-seq st text)))))

;; (flag-node flag on? body) -- the tree a flag makes: case ignored, case kept,
;; or . taking a newline.
(define (%flag-node flag on? body)
  (cond ((not (eq? flag #\i)) (list 'dotall body))
        (on? (list 'nocase body))
        (else (list 'case body))))

;;; ---------------------------------------------------------------------------
;;; Reading one term: an atom, then its repetition when it has one

(define (%parse-term st text)
  (let ((c (%p-peek st)))
    (cond ((or (eq? c #\*) (eq? c #\+) (eq? c #\?) (eq? c #\{))
           (%p-error text (%p-pos st) "nothing to repeat"))
          (else (%parse-quantified (%parse-atom st text) st text)))))

(define (%parse-quantified tree st text)
  (let ((c (%p-peek st)))
    (cond ((not c) tree)
          ((eq? c #\*) (%p-advance! st) (%rep tree 0 #f (%greedy? st)))
          ((eq? c #\+) (%p-advance! st) (%rep tree 1 #f (%greedy? st)))
          ((eq? c #\?) (%p-advance! st) (%rep tree 0 1 (%greedy? st)))
          ((eq? c #\{) (%parse-braces tree st text))
          (else tree))))

(define (%rep tree lo hi greedy?)
  (list 'rep tree lo hi greedy?))

;; A "?" after a repetition makes it answer the shortest match; without one
;; the repetition is greedy. The flag the tree keeps says which.
(define (%greedy? st)
  (if (eq? (%p-peek st) #\?)
      (begin (%p-advance! st) #f)
      #t))

(define (%parse-braces tree st text)
  (let ((start (%p-pos st)))
    (%p-advance! st)                              ; {
    (let* ((lo (%read-count st))
           (comma? (eq? (%p-peek st) #\,))
           (_ (if comma? (%p-advance! st) #f))
           (hi (if comma? (%read-count st) lo)))
      (cond ((not lo) (%p-error text start "bad repetition"))
            ((eq? (%p-peek st) #\}) (%p-advance! st))
            (else (%p-error text start "bad repetition")))
      (if (and hi (< hi lo))
          (%p-error text start "bad repetition"))
      (if (or (> lo 1000) (and hi (> hi 1000)))
          (%p-error text start "at most 1000"))
      (%rep tree lo (if comma? (if hi hi #f) lo) (%greedy? st)))))

;; The count in a repetition, or #f when there are no digits.
(define (%read-count st)
  (let loop ((digits '()) (any #f))
    (let ((c (%p-peek st)))
      (if (and c (%decimal-digit? c))
          (begin (%p-advance! st) (loop (cons c digits) #t))
          (if any (string->number (list->string (reverse digits))) #f)))))

(define (%decimal-digit? c)
  (and (char<=? #\0 c) (char<=? c #\9)))

(define (%parse-atom st text)
  (let ((c (%p-peek st)))
    (cond ((eq? c #\() (%parse-group st text))
          ((eq? c #\[) (%parse-set st text))
          ((eq? c #\.) (%p-advance! st) 'any)
          ((eq? c #\^) (%p-advance! st) 'bol)
          ((eq? c #\$) (%p-advance! st) 'eol)
          ((eq? c #\\) (%parse-escape st text))
          (else (%p-advance! st) (list 'chr c)))))

;;; ---------------------------------------------------------------------------
;;; Groups, including the ones that do not capture and the case flag

(define (%parse-group st text)
  (let ((start (%p-pos st)))
    (%p-advance! st)                              ; (
    (if (eq? (%p-peek st) #\?)
        (begin
          (%p-advance! st)
          (let ((c (%p-peek st))
                (form (%flag-form-at st 0)))
            (cond ((and form (eq? (car (cdr (cdr form))) #\:))
                   (%p-advance-n! st (car (cdr (cdr (cdr form)))))
                   (%flag-node (car form) (car (cdr form))
                               (%parse-group-body st text start)))
                  ((eq? c #\:) (%p-advance! st)
                   (%parse-group-body st text start))
                  ((eq? c #\<) (%parse-named-group st text start))
                  (else (%p-error text start "unsupported group syntax")))))
        (let ((n (+ (vector-ref st 2) 1)))
          (vector-set! st 2 n)
          (list 'group n (%parse-group-body st text start))))))

(define (%parse-group-body st text start)
  (let ((inner (%parse-alt st text)))
    (if (eq? (%p-peek st) #\))
        (begin (%p-advance! st) inner)
        (%p-error text start "unclosed group"))))

;; (?<name>...) -- a group with a name, as the rx form (group name p) builds it.
;; (?<= and (?<! are lookbehind, which the engine does not have.
(define (%parse-named-group st text start)
  (%p-advance! st)                              ; <
  (let ((c (%p-peek st)))
    (if (or (eq? c #\=) (eq? c #\!))
        (%p-error text start "unsupported group syntax")))
  (let ((name (%parse-group-name st text start)))
    (if (eq? (%p-peek st) #\>)
        (%p-advance! st)
        (%p-error text start "unclosed group name"))
    (let ((n (+ (vector-ref st 2) 1)))
      (vector-set! st 2 n)
      (list 'group n name (%parse-group-body st text start)))))

;; The name in (?<name>, as a symbol. It is an error to start with anything but
;; a letter or an underscore, and the name has to be closed before its pattern.
(define (%parse-group-name st text start)
  (let loop ((chars '()))
    (let ((c (%p-peek st)))
      (cond ((not c) (%p-error text start "unclosed group name"))
            ((%name-char? c) (%p-advance! st) (loop (cons c chars)))
            ((null? chars) (%p-error text start "bad group name"))
            ((and (= (length chars) 1) (not (%name-start? (car chars))))
             (%p-error text start "bad group name"))
            (else (string->symbol (list->string (reverse chars))))))))

;;; ---------------------------------------------------------------------------
;;; A set in brackets: its characters, its ranges, and a class inside it

(define (%parse-set st text)
  (let ((start (%p-pos st)))
    (%p-advance! st)                              ; [
    (let ((negate? (eq? (%p-peek st) #\^)))
      (if negate? (%p-advance! st) #f)
      (let loop ((items '()) (first? #t))
        (let ((c (%p-peek st)))
          (cond ((not c) (%p-error text start "unclosed ["))
                ((and (eq? c #\]) (not first?))
                 (%p-advance! st)
                 (if negate? (cons 'nset (reverse items)) (cons 'set (reverse items))))
                ;; A "-" just before the "]" is a character, not a range.
                ((and (eq? c #\-) (eq? (%p-peek-at st 1) #\]))
                 (%p-advance! st)
                 (loop (cons (list 'chr #\-) items) #f))
                (else (loop (cons (%parse-set-unit st text) items) #f))))))))

;; One item, or a range when a "-" comes between two characters.
(define (%parse-set-unit st text)
  (let ((item (%parse-set-item st text)))
    (if (and (eq? (%p-peek st) #\-)
             (not (eq? (%p-peek-at st 1) #\]))
             (%p-peek-at st 1))
        (let ((dash (%p-pos st)))
          (%p-advance! st)
          (let ((hi (%parse-set-item st text)))
            (if (and (%is? item 'chr) (%is? hi 'chr))
                (let ((lo-char (car (cdr item))) (hi-char (car (cdr hi))))
                  (if (char<=? lo-char hi-char)
                      (list 'range lo-char hi-char)
                      (%p-error text dash "bad range")))
                (%p-error text dash "bad range"))))
        item)))

(define (%parse-set-item st text)
  (let ((c (%p-peek st)))
    (cond ((not c) (error "regexp: unclosed ["))
          ((eq? c #\\) (%parse-set-escape st text))
          ((and (eq? c #\[) (eq? (%p-peek-at st 1) #\:)) (%parse-posix-class st text))
          (else (%p-advance! st) (list 'chr c)))))

;; [[:name:]] -- a POSIX class inside a set. A name the library does not have is
;; an error that names it, at the position the class starts.
(define (%parse-posix-class st text)
  (let ((start (%p-pos st)))
    (%p-advance! st)                              ; [
    (%p-advance! st)                              ; :
    (let loop ((chars '()))
      (let ((c (%p-peek st)))
        (cond ((not c) (%p-error text start "unclosed class"))
              ((%name-char? c) (%p-advance! st) (loop (cons c chars)))
              ((not (and (pair? chars)
                         (eq? c #\:)
                         (eq? (%p-peek-at st 1) #\])))
               (%p-error text start "bad class"))
              (else
               (%p-advance! st)                   ; :
               (%p-advance! st)                   ; ]
               (let ((name (string->symbol (list->string (reverse chars)))))
                 (if (not (%posix-class? name))
                     (%p-error text start
                               (string-append "unknown class \""
                                              (symbol->string name) "\"")))
                 name)))))))

(define (%parse-set-escape st text)
  (let ((start (%p-pos st)))
    (%p-advance! st)                              ; backslash
    (let ((c (%p-peek st)))
      (cond ((not c) (%p-error text start "trailing backslash"))
            (else
             (%p-advance! st)
             (cond ((eq? c #\d) 'digit)
                   ((eq? c #\w) 'word)
                   ((eq? c #\s) 'space)
                   ((eq? c #\n) (list 'chr #\newline))
                   ((eq? c #\t) (list 'chr #\tab))
                   ((eq? c #\r) (list 'chr #\return))
                   ((eq? c #\x) (list 'chr (%parse-hex st text start)))
                   ((%decimal-digit? c) (%p-error text start "unsupported back-reference"))
                   (else (list 'chr c))))))))

;;; ---------------------------------------------------------------------------
;;; A backslash outside a set: a class, an anchor, a control character, a
;;; character by its code, or the character itself

(define (%parse-escape st text)
  (let ((start (%p-pos st)))
    (%p-advance! st)                              ; backslash
    (let ((c (%p-peek st)))
      (cond ((not c) (%p-error text start "trailing backslash"))
            (else
             (%p-advance! st)
             (cond ((eq? c #\d) 'digit)
                   ((eq? c #\D) (list 'not 'digit))
                   ((eq? c #\w) 'word)
                   ((eq? c #\W) (list 'not 'word))
                   ((eq? c #\s) 'space)
                   ((eq? c #\S) (list 'not 'space))
                   ((eq? c #\n) (list 'chr #\newline))
                   ((eq? c #\t) (list 'chr #\tab))
                   ((eq? c #\r) (list 'chr #\return))
                   ((eq? c #\f) (list 'chr (integer->char 12)))
                   ((eq? c #\A) 'bos)
                   ((eq? c #\z) 'eos)
                   ((eq? c #\b) 'wordb)
                   ((eq? c #\B) 'nwordb)
                   ((eq? c #\x) (list 'chr (%parse-hex st text start)))
                   ((and (or (eq? c #\p) (eq? c #\P)) (eq? (%p-peek st) #\{))
                    (%p-error text start "unsupported class escape"))
                   ((%decimal-digit? c) (%p-error text start "unsupported back-reference"))
                   (else (list 'chr c))))))))

;; (parse-hex st text start) -- the character \xHH or \x{H...} names.
(define (%parse-hex st text start)
  (if (eq? (%p-peek st) #\{)
      (begin
        (%p-advance! st)
        (let loop ((digits '()) (n 0))
          (let ((c (%p-peek st)))
            (cond ((not c) (%p-error text start "bad character code"))
                  ((eq? c #\})
                   (if (= n 0)
                       (%p-error text start "bad character code")
                       (begin (%p-advance! st) (%hex-char digits text start))))
                  ((%hex-digit? c)
                   (%p-advance! st)
                   (loop (cons c digits) (+ n 1)))
                  (else (%p-error text start "bad character code"))))))
      (let loop ((digits '()) (n 0))
        (cond ((= n 2) (%hex-char digits text start))
              ((and (%p-peek st) (%hex-digit? (%p-peek st)))
               (let ((c (%p-peek st)))
                 (%p-advance! st)
                 (loop (cons c digits) (+ n 1))))
              ((= n 0) (%p-error text start "bad character code"))
              (else (%hex-char digits text start))))))

(define (%hex-digit? c)
  (or (and (char<=? #\0 c) (char<=? c #\9))
      (and (char<=? #\a c) (char<=? c #\f))
      (and (char<=? #\A c) (char<=? c #\F))))

(define (%hex-char digits text start)
  (let ((code (string->number (list->string (reverse digits)) 16)))
    (if (or (not code) (> code 1114111))
        (%p-error text start "bad character code")
        (integer->char code))))

;;; ---------------------------------------------------------------------------
;;; The rx forms: the same tree, built from Lisp data

(define (%rx-named? name)
  (memq name '(digit alpha space word any bos eos bol eol wordb nwordb)))

;; (rx-tree forms) -- the tree for the forms, read in turn, with the groups
;; numbered in the order their brackets open.
(define (%rx-tree forms)
  (let ((counter (vector 0)))
    (%seq-node (map (lambda (f) (%rx-form f counter)) forms))))

(define (%rx-form form counter)
  (%bounded-read (lambda () (%rx-form-body form counter))))
(define (%rx-form-body form counter)
  (cond ((string? form)
         (%seq-node (map (lambda (c) (list 'chr c)) (string->list form))))
        ((char? form) (list 'chr form))
        ((symbol? form)
         (if (%rx-named? form) form (error "rx: unknown form" form)))
        ((not (pair? form)) (error "rx: not a pattern form" form))
        ((not (symbol? (car form)))
         (%seq-node (map (lambda (f) (%rx-form f counter)) form)))
        (else (%rx-list-form form counter))))

(define (%rx-list-form form counter)
  (let ((head (car form)) (args (cdr form)))
    (cond ((eq? head 'seq)
           (%seq-node (map (lambda (f) (%rx-form f counter)) args)))
          ((eq? head 'alt)
           (if (null? args) (error "rx: alt needs a form" form)
               (cons 'alt (map (lambda (f) (%rx-form f counter)) args))))
          ((eq? head '*) (%rep (%rx-one form args counter) 0 #f #t))
          ((eq? head '+) (%rep (%rx-one form args counter) 1 #f #t))
          ((eq? head '?) (%rep (%rx-one form args counter) 0 1 #t))
          ((eq? head 'lazy) (%rx-lazy form args counter))
          ((eq? head 'between) (%rx-between form args counter))
          ((eq? head 'char)
           (let ((c (%rx-one-value form args)))
             (if (not (char? c)) (error "rx: char takes a character" form))
             (list 'chr c)))
          ((eq? head 'range)
           (if (not (and (= (length args) 2) (char? (car args)) (char? (car (cdr args)))))
               (error "rx: range takes two characters" form))
           (if (not (char<=? (car args) (car (cdr args))))
               (error "rx: bad range" form))
           (list 'set (list 'range (car args) (car (cdr args)))))
          ((eq? head 'not) (list 'not (%rx-one form args counter)))
          ((eq? head 'group) (%rx-group form args counter))
          ((eq? head 'nocase) (list 'nocase (%rx-one form args counter)))
          (else (error "rx: unknown form" form)))))

(define (%rx-one form args counter)
  (if (not (and (pair? args) (null? (cdr args))))
      (error "rx: this form takes one pattern" form))
  (%rx-form (car args) counter))

(define (%rx-one-value form args)
  (if (not (and (pair? args) (null? (cdr args))))
      (error "rx: this form takes one value" form))
  (car args))

;; (group p) numbers the group; (group name p) names it too, and the name is a
;; symbol, written 'year or year. The group's number is taken before its
;; pattern is read, so the groups inside it are numbered after it.
(define (%rx-group form args counter)
  (let ((n (+ (vector-ref counter 0) 1)))
    (cond ((%rx-arity? args 1)
           (vector-set! counter 0 n)
           (list 'group n (%rx-form (car args) counter)))
          ((%rx-arity? args 2)
           (let ((name (%rx-name-value (car args))))
             (if (not (symbol? name))
                 (error "rx: the group's name must be a symbol" form))
             (if (not (%name-ok? name))
                 (error "rx: bad group name" form))
             (vector-set! counter 0 n)
             (list 'group n name (%rx-form (car (cdr args)) counter))))
          (else (error "rx: group takes a pattern, or a name and a pattern" form)))))

(define (%rx-arity? args n)
  (let loop ((rest args) (k n))
    (cond ((= k 0) (null? rest))
          ((null? rest) #f)
          (else (loop (cdr rest) (- k 1))))))

;; (rx-name-value form) -- the symbol a name form holds: year, or 'year.
(define (%rx-name-value form)
  (if (and (%is? form 'quote) (= (length form) 2))
      (car (cdr form))
      form))

(define (%rx-lazy form args counter)
  (let ((p (%rx-one form args counter)))
    (if (not (%is? p 'rep))
        (error "rx: bad repetition: lazy takes a repetition" form))
    (list 'rep (car (cdr p)) (car (cdr (cdr p)))
          (car (cdr (cdr (cdr p)))) #f)))

(define (%rx-between form args counter)
  (let ((n (length args)))
    (cond ((= n 2)
           (%rx-counted form (car args) (car args) (car (cdr args)) #t counter))
          ((= n 3)
           (%rx-counted form (car args) (car (cdr args)) (car (cdr (cdr args))) #t counter))
          (else (error "rx: bad repetition: between takes 2 or 3 forms" form)))))

(define (%rx-counted form lo hi p greedy? counter)
  (if (not (and (integer? lo) (integer? hi)
                (>= lo 0) (>= hi lo) (<= hi 1000)))
      (error "rx: bad repetition: between takes counts from 0 to 1000" form))
  (%rep (%rx-form p counter) lo hi greedy?))

;;; ---------------------------------------------------------------------------
;;; Compiling the tree to instructions: one vector, read front to back by the
;;; engine below

;; The instructions, tag first:
;;
;;   (char c)           c, and one character on
;;   (class spec)       a character the class or the set allows, and one on
;;   (split a b)        a, or b when a cannot finish; a is tried first
;;   (jump a)           a, with no other way on
;;   (save n)           writes the position into group slot n
;;   (bol) (eol)        the start or the end of the line
;;   (bos) (eos)        the start or the end of the string
;;   (wordb) (nwordb)   a word boundary, and not one
;;   (match)            the pattern has matched
;;
;; A class spec is a named class, or (set negate? nocase? item ...).

;; The emitter is #(instructions count): the vector holds the instructions made
;; so far, and count is the next free slot. A jump forward writes #f into its
;; target and is patched once the target's index is known.
(define (%new-emitter)
  (vector (make-vector 32 #f) 0))

(define (%emitter-count e)
  (vector-ref e 1))

(define (%emit! e inst)
  (let ((n (vector-ref e 1)))
    (if (>= n (vector-length (vector-ref e 0)))
        (%widen-emitter! e))
    (vector-set! (vector-ref e 0) n inst)
    (vector-set! e 1 (+ n 1))
    n))

(define (%widen-emitter! e)
  (let* ((old (vector-ref e 0))
         (n (vector-ref e 1))
         (new (make-vector (* 2 (vector-length old)) #f)))
    (let loop ((i 0))
      (if (< i n)
          (begin (vector-set! new i (vector-ref old i)) (loop (+ i 1)))
          #f))
    (vector-set! e 0 new)))

(define (%inst-at e i)
  (vector-ref (vector-ref e 0) i))

;; (inst-set! inst k value) -- the k-th element of an instruction.
(define (%inst-set! inst k value)
  (if (= k 1)
      (set-car! (cdr inst) value)
      (set-car! (cdr (cdr inst)) value)))

(define (%emitter-program e)
  (let* ((buf (vector-ref e 0))
         (n (vector-ref e 1))
         (out (make-vector n #f)))
    (let loop ((i 0))
      (if (< i n)
          (begin (vector-set! out i (vector-ref buf i)) (loop (+ i 1)))
          out))))

;; (compile-tree tree) -- the program for a pattern tree.
(define (%compile-tree tree)
  (let ((e (%new-emitter)))
    (%compile! tree e #f)
    (%emit! e (list 'match))
    (%emitter-program e)))

;; (program-needs program) -- for each instruction, the fewest characters a
;; thread at it must still take before the pattern can match. A thread with
;; fewer characters left than that cannot finish, so the walk drops it. A jump
;; back is a loop, whose way out needs nothing more, and 0 is always a safe
;; answer: it prunes less, never wrongly.
(define (%program-needs prog)
  (let* ((n (vector-length prog))
         (needs (make-vector n 0)))
    (let loop ((i (- n 1)))
      (if (< i 0)
          needs
          (begin
            (vector-set! needs i (%inst-need prog needs n i))
            (loop (- i 1)))))))

(define (%inst-need prog needs n i)
  (let ((inst (vector-ref prog i)))
    (cond ((eq? (car inst) 'char) (+ 1 (%need-at needs n (+ i 1))))
          ((eq? (car inst) 'class) (+ 1 (%need-at needs n (+ i 1))))
          ((eq? (car inst) 'split)
           (%min-need (%forward-need needs n i (car (cdr inst)))
                      (%forward-need needs n i (car (cdr (cdr inst))))))
          ((eq? (car inst) 'jump) (%forward-need needs n i (car (cdr inst))))
          ((eq? (car inst) 'match) 0)
          (else (%need-at needs n (+ i 1))))))

(define (%need-at needs n i)
  (if (< i n) (vector-ref needs i) 0))

(define (%forward-need needs n i target)
  (if (and (< target n) (> target i)) (vector-ref needs target) 0))

(define (%min-need a b)
  (if (< a b) a b))

;; (compile! tree e nocase?) -- the instructions for the tree, appended.
(define (%compile! tree e nocase?)
  (cond ((symbol? tree) (%compile-name! tree e))
        ((not (pair? tree)) (error "regexp-compile: bad pattern tree" tree))
        ((eq? (car tree) 'chr) (%compile-char! (car (cdr tree)) e nocase?))
        ((eq? (car tree) 'seq) (%compile-each! (cdr tree) e nocase?))
        ((eq? (car tree) 'alt) (%compile-alt! (cdr tree) e nocase?))
        ((eq? (car tree) 'rep) (%compile-rep! tree e nocase?))
        ((eq? (car tree) 'group)
         (let ((n (car (cdr tree))))
           (%emit! e (list 'save (* 2 n)))
           (%compile! (%group-body tree) e nocase?)
           (%emit! e (list 'save (+ (* 2 n) 1)))))
        ((eq? (car tree) 'nocase) (%compile! (car (cdr tree)) e #t))
        ((eq? (car tree) 'case) (%compile! (car (cdr tree)) e #f))
        ((eq? (car tree) 'dotall) (%compile! (%dotall-tree (car (cdr tree))) e nocase?))
        ((eq? (car tree) 'set)
         (%emit! e (list 'class (cons 'set (cons #f (cons nocase? (cdr tree)))))))
        ((eq? (car tree) 'nset)
         (%emit! e (list 'class (cons 'set (cons #t (cons nocase? (cdr tree)))))))
        ((eq? (car tree) 'not)
         (%emit! e (list 'class (%negate-spec (car (cdr tree)) nocase?))))
        (else (error "regexp-compile: bad pattern tree" tree))))

;; (dotall-tree tree) -- the tree with every . in it taking a newline too, as
;; the anynl class does. The tree keeps its plain ., so the printer is the same.
(define (%dotall-tree tree)
  (cond ((eq? tree 'any) 'anynl)
        ((not (pair? tree)) tree)
        (else (cons (car tree) (map %dotall-tree (cdr tree))))))

;; A character, which is a set of two cases when the case is ignored.
(define (%compile-char! c e nocase?)
  (if nocase?
      (%emit! e (list 'class (list 'set #f #t (list 'chr c))))
      (%emit! e (list 'char c))))

(define (%compile-each! parts e nocase?)
  (if (pair? parts)
      (begin (%compile! (car parts) e nocase?)
             (%compile-each! (cdr parts) e nocase?))
      #f))

(define (%compile-name! name e)
  (cond ((memq name '(digit alpha space word any anynl)) (%emit! e (list 'class name)))
        ((eq? name 'bos) (%emit! e (list 'bos)))
        ((eq? name 'eos) (%emit! e (list 'eos)))
        ((eq? name 'bol) (%emit! e (list 'bol)))
        ((eq? name 'eol) (%emit! e (list 'eol)))
        ((eq? name 'wordb) (%emit! e (list 'wordb)))
        ((eq? name 'nwordb) (%emit! e (list 'nwordb)))
        (else (error "regexp-compile: bad pattern name" name))))

;; An alternative: each branch is tried before the one after it, and every
;; branch that finishes jumps over the rest.
(define (%compile-alt! parts e nocase?)
  (cond ((null? parts) #f)
        ((null? (cdr parts)) (%compile! (car parts) e nocase?))
        (else
         (let* ((sp (%emit! e (list 'split #f #f)))
                (first (%emitter-count e)))
           (%compile! (car parts) e nocase?)
           (let ((jp (%emit! e (list 'jump #f))))
             (%inst-set! (%inst-at e sp) 1 first)
             (%inst-set! (%inst-at e sp) 2 (%emitter-count e))
             (%compile-alt! (cdr parts) e nocase?)
             (%inst-set! (%inst-at e jp) 1 (%emitter-count e)))))))

;; A repetition: its least count copied out, then the rest as choices. A copy
;; of a group saves its boundaries again, so the last copy is the one kept.
(define (%compile-rep! tree e nocase?)
  (let ((p (car (cdr tree)))
        (lo (car (cdr (cdr tree))))
        (hi (car (cdr (cdr (cdr tree)))))
        (greedy? (car (cdr (cdr (cdr (cdr tree)))))))
    (%compile-exact! p lo e nocase?)
    (cond ((and hi (= hi lo)) #f)
          ((not hi) (%compile-star! p e nocase? greedy?))
          (else (%compile-options! p (- hi lo) e nocase? greedy?)))))

(define (%compile-exact! p n e nocase?)
  (let loop ((k n))
    (if (> k 0)
        (begin (%compile! p e nocase?) (loop (- k 1)))
        #f)))

;; A loop: the choice comes first, so that the thread that leaves it is behind
;; the thread that takes it when the repetition is greedy, and before it when
;; the repetition is lazy.
(define (%compile-star! p e nocase? greedy?)
  (let* ((top (%emitter-count e))
         (sp (%emit! e (list 'split #f #f)))
         (body (%emitter-count e)))
    (%compile! p e nocase?)
    (%emit! e (list 'jump top))
    (let ((exit (%emitter-count e)))
      (%inst-set! (%inst-at e sp) 1 (if greedy? body exit))
      (%inst-set! (%inst-at e sp) 2 (if greedy? exit body)))))

;; (compile-options! p k e nocase? greedy?) -- k copies, each one optional, and
;; every choice that leaves jumps to the end of the last one.
(define (%compile-options! p k e nocase? greedy?)
  (let loop ((i k) (splits '()))
    (if (= i 0)
        (let ((end (%emitter-count e)))
          (let patch ((s splits))
            (if (pair? s)
                (begin
                  (%inst-set! (%inst-at e (car s)) (if greedy? 2 1) end)
                  (patch (cdr s)))
                #f)))
        (let ((sp (%emit! e (list 'split #f #f))))
          (let ((body (%emitter-count e)))
            (%inst-set! (%inst-at e sp) (if greedy? 1 2) body)
            (%compile! p e nocase?)
            (loop (- i 1) (cons sp splits)))))))

;; The spec of a character that p does not match, for a p that matches one
;; character.
(define (%negate-spec p nocase?)
  (cond ((memq p '(digit alpha space word any)) (list 'set #t nocase? p))
        ((not (pair? p)) (error "regexp-compile: bad not form" p))
        ((eq? (car p) 'chr) (list 'set #t nocase? p))
        ((eq? (car p) 'set) (cons 'set (cons #f (cons nocase? (cdr p)))))
        ((eq? (car p) 'nset) (cons 'set (cons #f (cons nocase? (cdr p)))))
        (else (error "regexp-compile: bad not form" p))))

;;; ---------------------------------------------------------------------------
;;; Running the program: one thread per position through the program, so a run
;;; costs time in proportion to the text's length times the program's size

;; A thread is (pc . slots), where slots holds the group boundaries: two slots
;; per group, and slots 0 and 1 hold the whole match's start and end.

;; (closure prog pc slots pos len chars seen gen) -- the threads a walk from pc
;; reaches without taking a character, in the order they must be tried. A
;; position already visited in this step is left out, so the list is finite.
;;
;; Most steps leave a thread at a character, a class or the end of the program,
;; and the answer is that one thread: the tests below keep the walk from paying
;; for a stack when there is nothing to follow.
(define (%closure prog pc slots pos len chars seen gen needs)
  (let ((inst (vector-ref prog pc)))
    (if (or (eq? (car inst) 'char)
            (eq? (car inst) 'class)
            (eq? (car inst) 'match))
        (if (or (= (vector-ref seen pc) gen)
                (> (vector-ref needs pc) (- len pos)))
            '()
            (begin (vector-set! seen pc gen) (list (cons pc slots))))
        (%closure-loop prog pc slots pos len chars seen gen needs))))

(define (%closure-loop prog pc slots pos len chars seen gen needs)
  (let loop ((stack (list (cons pc slots))) (acc '()))
    (if (null? stack)
        (reverse acc)
        (let* ((item (car stack))
               (rest (cdr stack))
               (p (car item))
               (s (cdr item)))
          (if (= (vector-ref seen p) gen)
              (loop rest acc)
              (begin
                (vector-set! seen p gen)
                (let ((inst (vector-ref prog p)))
                  (cond ((eq? (car inst) 'jump)
                         (loop (cons (cons (car (cdr inst)) s) rest) acc))
                        ((eq? (car inst) 'split)
                         (loop (cons (cons (car (cdr inst)) s)
                                     (cons (cons (car (cdr (cdr inst))) s) rest))
                               acc))
                        ((eq? (car inst) 'save)
                         (let ((s2 (vector-copy s)))
                           (vector-set! s2 (car (cdr inst)) pos)
                           (loop (cons (cons (+ p 1) s2) rest) acc)))
                        ((eq? (car inst) 'bol)
                         (if (%bol? chars pos)
                             (loop (cons (cons (+ p 1) s) rest) acc)
                             (loop rest acc)))
                        ((eq? (car inst) 'bos)
                         (if (= pos 0) (loop (cons (cons (+ p 1) s) rest) acc) (loop rest acc)))
                        ((eq? (car inst) 'eol)
                         (if (%eol? chars pos len)
                             (loop (cons (cons (+ p 1) s) rest) acc)
                             (loop rest acc)))
                        ((eq? (car inst) 'eos)
                         (if (= pos len) (loop (cons (cons (+ p 1) s) rest) acc) (loop rest acc)))
                        ((eq? (car inst) 'wordb)
                         (if (%wordb? chars pos len)
                             (loop (cons (cons (+ p 1) s) rest) acc)
                             (loop rest acc)))
                        ((eq? (car inst) 'nwordb)
                         (if (%wordb? chars pos len)
                             (loop rest acc)
                             (loop (cons (cons (+ p 1) s) rest) acc)))
                        (else
                         (if (> (vector-ref needs p) (- len pos))
                             (loop rest acc)
                             (loop rest (cons (cons p s) acc))))))))))))

;; (bol? chars pos) -- #t at the start of the text, and just after a newline.
(define (%bol? chars pos)
  (or (= pos 0) (eq? (vector-ref chars (- pos 1)) #\newline)))

;; (eol? chars pos len) -- #t at the end of the text, and just before a newline.
(define (%eol? chars pos len)
  (or (= pos len) (eq? (vector-ref chars pos) #\newline)))

;; (wordb? chars pos len) -- #t when a word character is on one side of pos and
;; not on the other, which is where a word starts or ends.
(define (%wordb? chars pos len)
  (let ((before (if (> pos 0) (%word-char? (vector-ref chars (- pos 1))) #f))
        (after (if (< pos len) (%word-char? (vector-ref chars pos)) #f)))
    (if before (not after) after)))

(define (%word-char? c)
  (or (char-alphabetic? c) (char-numeric? c) (eq? c #\_)))



;; (named-class? name c) -- #t when c is a character of that class.
;; The POSIX classes, which a set holds as a named class: [[:alpha:]] is a set
;; whose one item is alpha.
(define (%posix-class? name)
  (memq name '(alnum alpha blank cntrl digit graph lower print punct space upper xdigit)))

(define (%xdigit-char? c)
  (or (%decimal-digit? c)
      (and (char<=? #\a c) (char<=? c #\f))
      (and (char<=? #\A c) (char<=? c #\F))))

(define (%control-char? c)
  (let ((code (char->integer c)))
    (or (< code 32) (= code 127))))

(define (%named-class? name c)
  (cond         ;; POSIX's digit and space are the character procedures': every
        ;; decimal digit in Unicode, and every white space JavaScript calls
        ;; one, which is what the reference evaluator asks and what the
        ;; compiled runtime's tables answer.
        ((eq? name 'digit) (char-numeric? c))
        ((eq? name 'alpha) (char-alphabetic? c))
        ((eq? name 'space) (char-whitespace? c))
        ((eq? name 'word) (%word-char? c))
        ((eq? name 'any) (not (eq? c #\newline)))
        ((eq? name 'anynl) #t)
        ((eq? name 'alnum) (or (char-alphabetic? c) (char-numeric? c)))
        ((eq? name 'upper) (char-upper-case? c))
        ((eq? name 'lower) (char-lower-case? c))
        ((eq? name 'xdigit) (%xdigit-char? c))
        ((eq? name 'blank) (or (eq? c #\space) (eq? c #\tab)))
        ((eq? name 'cntrl) (%control-char? c))
        ((eq? name 'punct)
         (and (not (%control-char? c))
              (not (char-whitespace? c))
              (not (char-alphabetic? c))
              (not (char-numeric? c))))
        ((eq? name 'graph) (and (not (%control-char? c)) (not (char-whitespace? c))))
        ((eq? name 'print) (not (%control-char? c)))
        (else (error "regexp: bad character class" name))))

;; (class-matches? spec c) -- #t when c is a character the class allows. A
;; spec is a named class, or (set negate? nocase? item ...).
(define (%class-matches? spec c)
  (cond ((symbol? spec) (%named-class? spec c))
        ((eq? (car spec) 'set)
         (let ((in? (%set-matches? (cdr (cdr (cdr spec))) c (car (cdr (cdr spec))))))
           (if (car (cdr spec)) (not in?) in?)))
        (else (error "regexp: bad character class" spec))))

;; A set with the case ignored matches a character's two cases too, whatever
;; script they are in: the case procedures answer for every code point, so the
;; fold needs no rule of its own. A character with one case folds to itself,
;; so asking costs an answer, not a mistake, and Roman numerals, which have a
;; case and are not letters, fold as a letter would.
(define (%set-matches? items c nocase?)
  (or (%set-items-any? items c)
      (and nocase?
           (or (%set-items-any? items (char-downcase c))
               (%set-items-any? items (char-upcase c))))))

(define (%set-items-any? items c)
  (if (null? items)
      #f
      (or (%set-item? (car items) c)
          (%set-items-any? (cdr items) c))))

(define (%set-item? item c)
  (cond ((symbol? item) (%named-class? item c))
        ((eq? (car item) 'chr) (eq? (car (cdr item)) c))
        ((eq? (car item) 'range)
         (and (char<=? (car (cdr item)) c) (char<=? c (car (cdr (cdr item))))))
        (else (error "regexp: bad set item" item))))

;; (run re chars from anchored?) -- the slots of the best match at or after
;; from, or #f. With anchored? the match must start at from, which is what
;; regexp-matches? asks for.
(define (%run re chars from anchored?)
  (let* ((prog (%regexp-program re))
         (n (vector-length prog))
         (len (vector-length chars))
         (size (* 2 (+ (%regexp-groups re) 1)))
         (seen (make-vector n 0))
         (needs (%regexp-needs re))
         (start (make-vector size #f)))
    (if (> from len)
        #f
        (begin
          (vector-set! start 0 from)
          (let loop ((pos from)
                     (clist (%closure prog 0 start from len chars seen 1 needs))
                     (best #f))
            (if (> pos len)
                best
                (let ((matched #f)
                      (nlist '())
                      (gen (+ pos 2)))
                  (let walk ((ts clist))
                    (if (and (not matched) (pair? ts))
                        (let* ((t (car ts))
                               (p (car t))
                               (s (cdr t))
                               (inst (vector-ref prog p)))
                          (cond ((eq? (car inst) 'match)
                                 (let ((m (vector-copy s)))
                                   (vector-set! m 1 pos)
                                   (set! best m)
                                   (set! matched #t)))
                                ((eq? (car inst) 'char)
                                 (if (and (< pos len)
                                          (eq? (car (cdr inst)) (vector-ref chars pos)))
                                     (set! nlist
                                           (append nlist
                                                   (%closure prog (+ p 1) s (+ pos 1) len chars
                                                             seen gen needs)))))
                                ((eq? (car inst) 'class)
                                 (if (and (< pos len)
                                          (%class-matches? (car (cdr inst)) (vector-ref chars pos)))
                                     (set! nlist
                                           (append nlist
                                                   (%closure prog (+ p 1) s (+ pos 1) len chars
                                                             seen gen needs)))))
                                (else #f))
                          (walk (cdr ts)))))
                  (if (and (not anchored?) (not matched) (< pos len))
                      (let ((s2 (make-vector size #f)))
                        (vector-set! s2 0 (+ pos 1))
                        (set! nlist
                              (append nlist
                                      (%closure prog 0 s2 (+ pos 1) len chars seen gen needs)))))
                  ;; A thread left over may still finish, and an unanchored
                  ;; search starts again at the next position, so the walk goes
                  ;; on until there is nothing left to try.
                  (if (and (null? nlist) (or anchored? matched))
                      best
                      (loop (+ pos 1) nlist best)))))))))

(define (%text->chars text)
  (list->vector (string->list text)))

(define (regexp-matches? re text)
  "(regexp-matches? re text)
#t when the whole of text matches the pattern, so a search that finds an
earlier end does not count."
  (if (not (%regexp? re)) (error "regexp-matches?: not a regexp" re))
  (if (not (string? text)) (error "regexp-matches?: not a string" text))
  (let* ((chars (%text->chars text))
         (m (%run re chars 0 #t)))
    (and m (= (vector-ref m 1) (vector-length chars)))))

;;; ---------------------------------------------------------------------------
;;; The pattern: a tree, its group count, its program and its names, printed
;;; as #<regexp>

;; (collect-names tree) -- (name . group number) for every named group, left to
;; right. A name that is not a symbol of those characters, or a name used twice,
;; is an error: a match answers by number, so two groups cannot share one.
(define (%collect-names tree)
  (reverse (%walk-names tree '())))

(define (%walk-names tree out)
  (if (not (pair? tree))
      out
      (let ((out (if (eq? (car tree) 'group) (%add-name tree out) out)))
        (%walk-names-each
         (if (eq? (car tree) 'group) (list (%group-body tree)) (cdr tree))
         out))))

(define (%walk-names-each parts out)
  (if (null? parts) out (%walk-names-each (cdr parts) (%walk-names (car parts) out))))

(define (%add-name tree out)
  (let ((name (%group-name tree)))
    (if (not name)
        out
        (begin
          (if (not (%name-ok? name))
              (error "regexp-compile: bad group name" name))
          (if (assq name out)
              (error "regexp-compile: duplicate group name" name))
          (cons (cons name (car (cdr tree))) out)))))

(define-record-type <regexp>
  (%make-regexp tree groups program needs names)
  %regexp?
  (tree %regexp-tree)
  (groups %regexp-groups)
  (program %regexp-program)
  (needs %regexp-needs)
  (names %regexp-names))

(define (regexp? x)
  "(regexp? x)
#t when x is a compiled pattern."
  (%regexp? x))

(define (regexp-compile tree)
  "(regexp-compile tree)
Answers the compiled pattern for a pattern tree, as the two readers build it.
A program usually makes a pattern with (regexp text) or (rx form ...)."
  (let ((names (%collect-names tree))
        (program (%compile-tree tree)))
    (%make-regexp tree (%count-groups tree) program (%program-needs program) names)))

(define (regexp text)
  "(regexp text)
Answers the compiled pattern for text, such as \"(\\\\d{4})-(\\\\d{2})\".
A pattern that cannot be read is an error that says what is wrong and where."
  (if (not (string? text)) (error "regexp: not a string" text))
  (regexp-compile (%parse-pattern text)))

;;; Opt-in bounded declaration APIs. The first stage counts source data and
;;; parses under a reader-depth guard; the second counts the expanded program
;;; arithmetically. No emitter is acquired until both stages have passed.
(define %bounded-defaults
  '((source-scalars . 2048) (source-nodes . 4096) (depth . 32)
    (instructions . 4096) (captures . 32)))

(define (%bounded-limits arguments)
  (when (> (length arguments) 1) (error "regexp-bounded: expected at most one limits alist"))
  (let ((out (map (lambda (p) (cons (car p) (cdr p))) %bounded-defaults))
        (seen '()) (limits (if (null? arguments) '() (car arguments))))
    (let loop ((tail limits) (n 0))
      (unless (null? tail)
        (unless (and (pair? tail) (< n 5))
          (error "regexp-bounded: limits must be a proper alist of at most five keys"))
        (let* ((entry (car tail)) (key (and (pair? entry) (car entry)))
               (slot (and (symbol? key) (assq key out))) (value (and slot (cdr entry))))
          (unless slot (error "regexp-bounded: unknown limit key"))
          (when (memq key seen) (error "regexp-bounded: duplicate limit key"))
          (unless (and (exact-integer? value)
                       (<= (if (memq key '(source-scalars captures)) 0 1) value)
                       (<= value (case key ((depth) 64) ((captures) 256) (else 65536))))
            (error "regexp-bounded: invalid limit value"))
          (set-cdr! slot value) (set! seen (cons key seen)))
        (loop (cdr tail) (+ n 1))))
    out))

(define (%bounded-source source limits)
  ;; Copy only declared pattern data,never procedures/records/ports. Flat cdrs
  ;; are iterated rather than adding reader nesting; node quota terminates cycles.
  (let ((nodes 0) (scalars 0) (depth-limit (cdr (assq 'depth limits))))
    (define (node!)
      (set! nodes (+ nodes 1))
      (when (> nodes (cdr (assq 'source-nodes limits)))
        (error "regexp-bounded: source nodes exceed budget (or data is cyclic)")))
    (define (text! size)
      (set! scalars (+ scalars size))
      (when (> scalars (cdr (assq 'source-scalars limits)))
        (error "regexp-bounded: source scalars exceed budget")))
    (define (copy value depth)
      (when (> depth depth-limit) (error "regexp-bounded: source depth exceeds budget"))
      (cond
        ((pair? value)
         (let loop ((tail value) (out '()))
           (cond ((null? tail) (node!) (reverse out))
                 ((not (pair? tail)) (error "regexp-bounded: source must contain proper lists"))
                 (else (node!) (loop (cdr tail) (cons (copy (car tail) (+ depth 1)) out))))))
        ((string? value) (node!) (text! (string-length value)) (string-copy value))
        ((symbol? value) (node!) (text! (string-length (symbol->string value))) value)
        ((char? value) (node!) (text! 1) value)
        ((or (null? value) (boolean? value)
             (and (exact-integer? value) (<= 0 value 1000))) (node!) value)
        (else (error "regexp-bounded: expected plain pattern data"))))
    (unless (or (string? source) (null? source) (pair? source))
      (error "regexp-bounded: expected pattern text or a list of rx forms"))
    (let ((owned (copy source 0))) (vector owned scalars nodes))))

(define (%bounded-tree-info tree limits)
  (let ((cap (cdr (assq 'instructions limits))) (groups 0) (deepest 0))
    (define (add a b) (min (+ cap 1) (+ a b)))
    (define (multiply a b) (min (+ cap 1) (* a b)))
    (define (walk value depth nocase? dotall?)
      (when (> depth (cdr (assq 'depth limits)))
        (error "regexp-bounded: tree depth exceeds budget"))
      (set! deepest (max deepest depth))
      (let ((cost
        (cond
          ((symbol? value) 1)
          ((not (pair? value)) (error "regexp-bounded: invalid parsed tree"))
          ((memq (car value) '(chr set nset)) 1)
          ((eq? (car value) 'not)
           ;; Some syntactically valid rx forms cannot negate a single class.
           ;; Validate this before emission,including dotall's transformation.
           (%negate-spec (if dotall? (%dotall-tree (cadr value)) (cadr value)) nocase?)
           1)
          ((memq (car value) '(seq alt))
           (let loop ((parts (cdr value)) (out 0))
             (if (null? parts) out
                 (loop (cdr parts) (add out
                   (add (walk (car parts) (+ depth 1) nocase? dotall?)
                        (if (and (eq? (car value) 'alt) (pair? (cdr parts))) 2 0)))))))
          ((eq? (car value) 'group)
           (set! groups (+ groups 1))
           (when (> groups (cdr (assq 'captures limits)))
             (error "regexp-bounded: captures exceed budget"))
           (add 2 (walk (%group-body value) (+ depth 1) nocase? dotall?)))
          ((eq? (car value) 'rep)
           (let* ((body (walk (cadr value) (+ depth 1) nocase? dotall?))
                  (lo (caddr value)) (hi (cadddr value)) (exact (multiply body lo)))
             (if hi (add exact (multiply (- hi lo) (add body 1)))
                 (add exact (add body 2)))))
          ((memq (car value) '(nocase case dotall))
           (walk (cadr value) (+ depth 1)
                 (case (car value) ((nocase) #t) ((case) #f) (else nocase?))
                 (or dotall? (eq? (car value) 'dotall))))
          (else (error "regexp-bounded: unsupported parsed tree")))))
        ;; Saturate here rather than rejecting an oversized child: an enclosing
        ;; exact-zero repeat emits none of that child's instructions.
        cost))
    (let ((instructions (add (walk tree 1 #f #f) 1)))
      (when (> instructions cap) (error "regexp-bounded: expanded instructions exceed budget"))
      (vector instructions groups deepest))))

(define (%bounded-analyze source arguments)
  (let* ((limits (%bounded-limits arguments)) (owned (%bounded-source source limits))
         (tree (parameterize ((%bounded-read-budget (vector (cdr (assq 'depth limits)) 0)))
                 (if (string? (vector-ref owned 0)) (%parse-pattern (vector-ref owned 0))
                     (%rx-tree (vector-ref owned 0)))))
         (info (%bounded-tree-info tree limits)) (names (%collect-names tree)))
    (vector tree
      (list (cons 'captures (vector-ref info 1))
            (cons 'names (map (lambda (p) (cons (car p) (cdr p))) names))
            (cons 'instructions (vector-ref info 0)) (cons 'depth (vector-ref info 2))
            (cons 'source-scalars (vector-ref owned 1)) (cons 'source-nodes (vector-ref owned 2))))))

(define (regexp-preflight source . arguments)
  "(regexp-preflight source [limits])
Validate pattern text or a proper list of quoted rx forms without emitting a program.
Return owned plain captures,names,instructions,depth,source-scalars/source-nodes.
Limits: partial alist; defaults2048 source scalars,4096 nodes,depth32,4096 expanded
instructions,32 captures. Source/node/instruction maxima65536,depth64,captures256.
Reject malformed/cyclic data and excessive nested repetition before allocation.
No eval,match,cache or compiled pattern is returned; match input/rule count remain caller bounds."
  (vector-ref (%bounded-analyze source arguments) 1))

(define (regexp-bounded source . arguments)
  "(regexp-bounded source [limits])
Preflight text or quoted rx forms,then compile once into an ordinary regexp.
Same budgets/metadata as regexp-preflight; no program emission on refusal.
Existing regexp/rx entry points and matching semantics are unchanged."
  (let ((analyzed (%bounded-analyze source arguments)))
    (regexp-compile (vector-ref analyzed 0))))

(define (regexp-metadata re)
  "(regexp-metadata re)
Return owned plain captures,names (name . one-based index) and instructions.
Does not match,recompile,expose private records or mutate the regexp."
  (unless (%regexp? re) (error "regexp-metadata: not a regexp"))
  (list (cons 'captures (%regexp-groups re))
        (cons 'names (map (lambda (p) (cons (car p) (cdr p))) (%regexp-names re)))
        (cons 'instructions (vector-length (%regexp-program re)))))

(define (regexp-quote text)
  "(regexp-quote text)
Answers text as a pattern that matches only that text: every character that is
not a letter, a digit or a space gets a backslash."
  (if (not (string? text)) (error "regexp-quote: not a string" text))
  (let loop ((chars (string->list text)) (out '()))
    (if (null? chars)
        (list->string (reverse out))
        (let ((c (car chars)))
          (loop (cdr chars)
                (if (or (char-alphabetic? c) (char-numeric? c) (eq? c #\space))
                    (cons c out)
                    (cons c (cons #\\ out))))))))

;;; ---------------------------------------------------------------------------
;;; Printing the tree back to text, so that reading the text answers the same
;;; pattern: an alternative is a "|" chain, a sequence is written side by side,
;;; and a group is a bracket pair where the precedence needs one

(define (%tree->string tree)
  (%print-alt tree))

(define (%print-alt tree)
  (if (%is? tree 'alt)
      (string-join (map %print-seq (cdr tree)) "|")
      (%print-seq tree)))

(define (%print-seq tree)
  (if (%is? tree 'seq)
      (string-join (map %print-seq-part (cdr tree)) "")
      (%print-atom tree)))

(define (%print-seq-part tree)
  (if (%is? tree 'alt)
      (string-append "(?:" (%print-alt tree) ")")
      (%print-atom tree)))

(define (%print-atom tree)
  (cond ((symbol? tree) (%print-name tree))
        ((not (pair? tree)) (error "regexp->string: bad pattern tree" tree))
        ((eq? (car tree) 'chr) (%escape-char (car (cdr tree))))
        ((eq? (car tree) 'rep) (%print-rep tree))
        ((eq? (car tree) 'group)
         (string-append (if (%group-name tree)
                            (string-append "(?<" (symbol->string (%group-name tree)) ">")
                            "(")
                        (%print-alt (%group-body tree))
                        ")"))
        ((eq? (car tree) 'nocase)
         (string-append "(?i:" (%print-alt (car (cdr tree))) ")"))
        ((eq? (car tree) 'case)
         (string-append "(?-i:" (%print-alt (car (cdr tree))) ")"))
        ((eq? (car tree) 'dotall)
         (string-append "(?s:" (%print-alt (car (cdr tree))) ")"))
        ((eq? (car tree) 'set) (%print-set tree #f))
        ((eq? (car tree) 'nset) (%print-set tree #t))
        ((eq? (car tree) 'not) (%print-not tree))
        ((eq? (car tree) 'seq) (string-append "(?:" (%print-seq tree) ")"))
        ((eq? (car tree) 'alt) (string-append "(?:" (%print-alt tree) ")"))
        (else (error "regexp->string: bad pattern tree" tree))))

(define (%print-rep tree)
  (let ((p (car (cdr tree)))
        (lo (car (cdr (cdr tree))))
        (hi (car (cdr (cdr (cdr tree)))))
        (greedy? (car (cdr (cdr (cdr (cdr tree)))))))
    (string-append (%print-atom p)
                   (%quantifier lo hi)
                   (if greedy? "" "?"))))

(define (%quantifier lo hi)
  (cond ((and (= lo 0) (not hi)) "*")
        ((and (= lo 1) (not hi)) "+")
        ((and (= lo 0) (= hi 1)) "?")
        ((and hi (= lo hi)) (string-append "{" (number->string lo) "}"))
        (hi (string-append "{" (number->string lo) "," (number->string hi) "}"))
        (else (string-append "{" (number->string lo) ",}"))))

(define (%print-name name)
  (cond ((eq? name 'digit) "\\d")
        ((eq? name 'alpha) "[a-zA-Z]")
        ((eq? name 'space) "\\s")
        ((eq? name 'word) "\\w")
        ((eq? name 'any) ".")
        ((eq? name 'bos) "\\A")
        ((eq? name 'eos) "\\z")
        ((eq? name 'bol) "^")
        ((eq? name 'eol) "$")
        ((eq? name 'wordb) "\\b")
        ((eq? name 'nwordb) "\\B")
        (else (error "regexp->string: bad pattern name" name))))

(define (%print-set tree negate?)
  (string-append "[" (if negate? "^" "") (%set-items->text (cdr tree)) "]"))

(define (%set-items->text items)
  (string-join (map %set-item->text items) ""))

(define (%set-item->text item)
  (cond ((and (symbol? item) (%posix-class? item)
              (not (memq item '(digit space word))))
         (string-append "[:" (symbol->string item) ":]"))
        ((symbol? item) (%print-name item))
        ((%is? item 'chr) (%escape-class-char (car (cdr item))))
        ((%is? item 'range)
         (string-append (%escape-class-char (car (cdr item)))
                        "-"
                        (%escape-class-char (car (cdr (cdr item))))))
        (else (error "regexp->string: bad set item" item))))

(define (%print-not tree)
  (let ((p (car (cdr tree))))
    (cond ((eq? p 'digit) "\\D")
          ((eq? p 'word) "\\W")
          ((eq? p 'space) "\\S")
          ((eq? p 'alpha) "[^a-zA-Z]")
          ((%is? p 'set) (%print-set p #t))
          ((%is? p 'chr) (string-append "[^" (%escape-class-char (car (cdr p))) "]"))
          (else (error "regexp->string: bad not form" p)))))

;; A character outside a set: the short escape for a control character, and a
;; backslash only for the characters the reader would otherwise take as syntax
;; elsewhere in a pattern, which are these eleven. A "-" outside a set is a
;; character, and so are "#", "]" and "}", so they print as they stand: the
;; printer writes the plainest text that reads back to the same tree.
(define (%escape-char c)
  (let ((code (char->integer c)))
    (cond ((= code 10) "\\n")
          ((= code 9) "\\t")
          ((= code 13) "\\r")
          ((= code 12) "\\f")
          ((memq c '(#\. #\* #\+ #\? #\( #\) #\[ #\{ #\| #\^ #\$ #\\))
           (string #\\ c))
          (else (string c)))))

;; Inside a set, the same, and "]" and "^" must be escaped where they stand.
(define (%escape-class-char c)
  (let ((code (char->integer c)))
    (cond ((= code 10) "\\n")
          ((= code 9) "\\t")
          ((= code 13) "\\r")
          ((= code 12) "\\f")
          ((memq c '(#\\ #\] #\^ #\- #\[)) (string #\\ c))
          (else (string c)))))

(define (regexp->string re)
  "(regexp->string re)
Answers the pattern's text, which (regexp ...) reads back to the same pattern."
  (if (not (%regexp? re)) (error "regexp->string: not a regexp" re))
  (%tree->string (%regexp-tree re)))

;;; ---------------------------------------------------------------------------
;;; A match, and the searches that find one

;; A match is the text it was found in, the number of groups the pattern has,
;; the pattern's names, and the slots: two indexes per group, and the whole
;; match's start and end. A group that did not take part has #f in both of its
;; slots.
(define-record-type <regexp-match>
  (%make-match text groups slots names)
  %match?
  (text %match-text)
  (groups %match-groups)
  (slots %match-slots)
  (names %match-names))

(define (%match-slot m n)
  (vector-ref (%match-slots m) n))

;; (one-index who opt what) -- the optional index an argument gives, or 0, and
;; an error when it is not an index at all.
(define (%one-index who opt what)
  (let ((n (cond ((null? opt) 0)
                 ((null? (cdr opt)) (car opt))
                 (else (error (string-append who ": too many arguments") opt)))))
    (if (not (integer? n))
        (error (string-append who ": " what " must be a whole number") n))
    n))

(define (%start-index who opt len)
  (let ((n (%one-index who opt "the start")))
    (if (or (< n 0) (> n len))
        (error (string-append who ": past the end") n))
    n))

;; (group-index who opt groups names) -- the number an argument gives, whether
;; it is the number itself or a name the pattern holds. No argument is the whole
;; match, which is group 0.
(define (%group-index who opt groups names)
  (let ((x (cond ((null? opt) 0)
                 ((null? (cdr opt)) (car opt))
                 (else (error (string-append who ": too many arguments") opt)))))
    (cond ((integer? x)
           (if (or (< x 0) (> x groups))
               (error (string-append who ": no such group") x))
           x)
          ((symbol? x)
           (let ((pair (assq x names)))
             (if pair
                 (cdr pair)
                 (error (string-append who ": no such group name") x))))
          (else (error (string-append who ": the group must be a whole number or a name") x)))))

(define (rx-match? x)
  "(rx-match? x)
#t when x is a match; #f for anything else, so a search that found nothing is
one test away."
  (%match? x))

(define (rx-match-string m . opt)
  "(rx-match-string m [group])
The text of the match, or of group n or of the group named name; #f when the
group did not match."
  (if (not (%match? m)) (error "rx-match-string: not a match" m))
  (let* ((n (%group-index "rx-match-string" opt (%match-groups m) (%match-names m)))
         (start (%match-slot m (* 2 n)))
         (end (%match-slot m (+ (* 2 n) 1))))
    (if (and start end) (substring (%match-text m) start end) #f)))

(define (rx-match-start m . opt)
  "(rx-match-start m [group])
The index where the match starts, or where group n or the group named name
starts; #f when the group did not match."
  (if (not (%match? m)) (error "rx-match-start: not a match" m))
  (%match-slot m (* 2 (%group-index "rx-match-start" opt (%match-groups m) (%match-names m)))))

(define (rx-match-end m . opt)
  "(rx-match-end m [group])
The index where the match ends, or where group n or the group named name ends;
#f when the group did not match."
  (if (not (%match? m)) (error "rx-match-end: not a match" m))
  (%match-slot m (+ (* 2 (%group-index "rx-match-end" opt (%match-groups m) (%match-names m))) 1)))

(define (rx-match-count m)
  "(rx-match-count m)
How many groups the pattern has, which is the highest group number a match
answers."
  (if (not (%match? m)) (error "rx-match-count: not a match" m))
  (%match-groups m))

(define (regexp-search re text . opt)
  "(regexp-search re text [start])
The first match at or after start, as a match, or #f. The match starts at the
leftmost position that can start one, and takes the first alternative that
works."
  (if (not (%regexp? re)) (error "regexp-search: not a regexp" re))
  (if (not (string? text)) (error "regexp-search: not a string" text))
  (let* ((chars (%text->chars text))
         (start (%start-index "regexp-search" opt (vector-length chars)))
         (m (%run re chars start #f)))
    (and m (%make-match text (%regexp-groups re) m (%regexp-names re)))))

(define (regexp-search-all re text . opt)
  "(regexp-search-all re text [start])
Every match from start on, in order. A match of nothing still moves one
character on, so the walk always ends."
  (if (not (%regexp? re)) (error "regexp-search-all: not a regexp" re))
  (if (not (string? text)) (error "regexp-search-all: not a string" text))
  (let* ((chars (%text->chars text))
         (len (vector-length chars))
         (start (%start-index "regexp-search-all" opt len)))
    (let loop ((from start) (out '()))
      (let ((m (%run re chars from #f)))
        (if (not m)
            (reverse out)
            (let ((end (vector-ref m 1)))
              (loop (if (= end (vector-ref m 0)) (+ end 1) end)
                    (cons (%make-match text (%regexp-groups re) m (%regexp-names re)) out))))))))

(define (regexp-fold kons seed re text . opt)
  "(regexp-fold kons seed re text [start])
(kons match acc) for every match from start on, left to right, and answers the
last acc."
  (if (not (procedure? kons)) (error "regexp-fold: not a procedure" kons))
  (let loop ((ms (apply regexp-search-all (cons re (cons text opt)))) (acc seed))
    (if (null? ms) acc (loop (cdr ms) (kons (car ms) acc)))))

;;; ---------------------------------------------------------------------------
;;; Rewriting the text a match was found in: replacing and splitting

(define (%chars-onto s out)
  (append (reverse (string->list s)) out))

;; (replacement-name cs) -- the name in the \k<name> a character list holds from
;; just after its "<", and the characters after its ">"; #f when it has no
;; name or no ">".
(define (%replacement-name cs)
  (let loop ((rest cs) (chars '()))
    (cond ((null? rest) #f)
          ((eq? (car rest) #\>)
           (and (pair? chars)
                (cons (string->symbol (list->string (reverse chars))) (cdr rest))))
          ((%name-char? (car rest)) (loop (cdr rest) (cons (car rest) chars)))
          (else #f))))

;; (expand-replacement replacement m) -- the replacement's text for the match:
;; "&" is the whole match, "\1" to "\9" are the groups, "\k<name>" is a named
;; group, "\&" and "\\" are the characters themselves, and so is any other
;; character a backslash puts a backslash in front of.
(define (%expand-replacement replacement m)
  (let loop ((cs (string->list replacement)) (out '()))
    (cond ((null? cs) (list->string (reverse out)))
          ((eq? (car cs) #\&) (loop (cdr cs) (%chars-onto (rx-match-string m) out)))
          ((eq? (car cs) #\\)
           (let ((rest (cdr cs)))
             (cond ((null? rest) (loop '() (cons #\\ out)))
                   ((and (eq? (car rest) #\k)
                         (pair? (cdr rest))
                         (eq? (car (cdr rest)) #\<))
                    (let ((parsed (%replacement-name (cdr (cdr rest)))))
                      (if (not parsed)
                          (error "regexp: unclosed group name in the replacement" replacement))
                      (let ((pair (assq (car parsed) (%match-names m))))
                        (if (not pair)
                            (error "regexp: no such group name in the replacement" (car parsed)))
                        (loop (cdr parsed)
                              (%chars-onto (or (rx-match-string m (cdr pair)) "") out)))))
                   ((%decimal-digit? (car rest))
                    (let ((n (- (char->integer (car rest)) (char->integer #\0))))
                      (if (<= n (%match-groups m))
                          (loop (cdr rest)
                                (%chars-onto (or (rx-match-string m n) "") out))
                          ;; No such group: the two characters stand for themselves.
                          (loop (cdr rest) (cons (car rest) (cons #\\ out))))))
                   (else (loop (cdr rest) (cons (car rest) out))))))
          (else (loop (cdr cs) (cons (car cs) out))))))

(define (regexp-replace re replacement string)
  "(regexp-replace re replacement string)
string with its first match replaced. In the replacement, & is the whole match,
\\1 to \\9 a group, \\k<name> a named group, \\& a literal & and \\\\ a literal
backslash."
  (if (not (%regexp? re)) (error "regexp-replace: not a regexp" re))
  (if (not (string? replacement)) (error "regexp-replace: not a string" replacement))
  (if (not (string? string)) (error "regexp-replace: not a string" string))
  (let ((m (regexp-search re string)))
    (if (not m)
        string
        (string-append (substring string 0 (rx-match-start m))
                       (%expand-replacement replacement m)
                       (substring string (rx-match-end m) (string-length string))))))

;; (replace-pieces re replacement text split?) -- the pieces of the text, each
;; match cut out and its replacement put in its place; or, for a split, the
;; pieces between the matches. copied is where the text taken so far ends, and
;; from is where the next search starts; after a match of nothing they differ
;; by one character, which is what makes the walk end.
(define (%replace-pieces re replacement text split?)
  (let* ((chars (%text->chars text))
         (len (vector-length chars))
         (groups (%regexp-groups re))
         (names (%regexp-names re)))
    (let loop ((copied 0) (from 0) (out '()))
      (let ((slots (%run re chars from #f)))
        (if (not slots)
            (reverse (cons (substring text copied len) out))
            (let* ((m (%make-match text groups slots names))
                   (start (vector-ref slots 0))
                   (end (vector-ref slots 1))
                   (next (if (= start end) (+ end 1) end))
                   (piece (substring text copied start)))
              (if split?
                  (loop end next (cons piece out))
                  (loop end next
                        (cons (%expand-replacement replacement m)
                              (cons piece out))))))))))

(define (regexp-replace-all re replacement string)
  "(regexp-replace-all re replacement string)
string with every match replaced, the first to the last. A match of nothing
still moves one character on, so the walk ends."
  (if (not (%regexp? re)) (error "regexp-replace-all: not a regexp" re))
  (if (not (string? replacement)) (error "regexp-replace-all: not a string" replacement))
  (if (not (string? string)) (error "regexp-replace-all: not a string" string))
  (string-join (%replace-pieces re replacement string #f) ""))

(define (regexp-split re string)
  "(regexp-split re string)
The pieces between the matches, in order, with the empty pieces at the ends
kept."
  (if (not (%regexp? re)) (error "regexp-split: not a regexp" re))
  (if (not (string? string)) (error "regexp-split: not a string" string))
  (%replace-pieces re "" string #t))

;;; ---------------------------------------------------------------------------
;;; The rx macro: the forms are data, so the tree is built when rx is called

(define (%rx-forms->regexp forms)
  (regexp-compile (%rx-tree forms)))

(define-syntax rx
  "(rx form ...)
Answers a compiled pattern from the rx forms: (seq p ...), (alt p ...), (* p),
(+ p), (? p), (lazy rep), (between n m p), (char c), (range lo hi), (not p),
digit, alpha, space, word, any, bos, eos, bol, eol, wordb, nwordb, (group p),
(group name p), (nocase p). A string is its characters in turn, and #\\c is
one character."
  (syntax-rules ()
    ((_ form ...) (regex:%rx-forms->regexp (list (quote form) ...)))))
