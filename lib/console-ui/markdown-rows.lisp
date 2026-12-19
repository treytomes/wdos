;;; Parser-only bounded Markdown; no widgets, painting or input ownership.
(library console-ui-markdown-rows (export ui-markdown-rows))
(require 'pretty)

(define (%ui-md-visible text)
  (apply string-append
    (map (lambda (c)
           (cond ((char=? c #\newline) "\n") ((char=? c #\tab) "    ")
                 ((or (< (char->integer c) 32) (= (char->integer c) 127)) " ")
                 ((> (char->integer c) 255) "?") (else (string c))))
         (string->list text))))

(define (%ui-md-inline source base)
  "Return (display-text spans): flat backticks, **strong**, *emphasis*, escapes.
Unclosed/empty delimiters stay literal; no nesting or cross-line interpretation."
  (let* ((n (string-length source)) (buffer (make-string n #\space))
         (at 0) (spans '()))
    (define (emit text style)
      (let ((start at))
        (for-each (lambda (c) (string-set! buffer at c) (set! at (+ at 1))) (string->list text))
        (unless (or (eq? style 'body) (= start at))
          (if (and (pair? spans) (= (cadar spans) start) (eq? (caddar spans) style))
              (set-car! (cdar spans) at)
              (set! spans (cons (list start at style) spans))))))
    (define (has? i delimiter)
      (let ((len (string-length delimiter)))
        (and (<= (+ i len) n) (string=? (substring source i (+ i len)) delimiter))))
    (define (close start delimiter)
      (let find ((i start))
        (cond ((>= i n) #f)
              ((and (char=? (string-ref source i) #\\) (< (+ i 1) n))
               (find (+ i 2)))
              ((has? i delimiter) i)
              (else (find (+ i 1))))))
    (let loop ((i 0))
      (when (< i n)
        (let ((c (string-ref source i)))
          (cond
            ((and (char=? c #\\) (< (+ i 1) n)
                  (memv (string-ref source (+ i 1)) '(#\\ #\* #\` #\#)))
             (emit (substring source (+ i 1) (+ i 2)) base) (loop (+ i 2)))
            (else
             (let* ((delimiter (cond ((char=? c #\`) "`")
                                     ((has? i "**") "**") ((char=? c #\*) "*") (else #f)))
                    (len (if delimiter (string-length delimiter) 0))
                    (end (and delimiter (close (+ i len) delimiter))))
               (if (and end (> end (+ i len)))
                   (begin
                     (emit (substring source (+ i len) end)
                           (cond ((string=? delimiter "`") 'code)
                                 ((= len 2) 'strong) (else 'emphasis)))
                     (loop (+ end len)))
                   (begin (emit (string c) base) (loop (+ i 1))))))))))
    (list (substring buffer 0 at) (reverse spans))))

(define (%ui-md-wrap text spans width prefix preserve? role)
  "Wrap displayed cells, projecting spans in one forward pass. Hang list indents.
Only decorative prefixes can clip on tiny widths; code preserves source spaces."
  (let* ((n (string-length text))
         (indent (min (string-length prefix) (max 0 (- width 1))))
         (first-prefix (substring prefix 0 indent))
         (next-prefix (make-string indent #\space))
         (room (- width indent)) (remaining spans))
    (define (project start end)
      (let scan ((tail remaining) (out '()))
        (cond ((null? tail) (set! remaining '()) (reverse out))
              ((<= (cadar tail) start) (scan (cdr tail) out))
              ((>= (caar tail) end) (set! remaining tail) (reverse out))
              (else
               (let* ((span (car tail))
                      (part (list (+ indent (- (max start (car span)) start))
                                  (+ indent (- (min end (cadr span)) start)) (caddr span))))
                 (if (> (cadr span) end)
                     (begin (set! remaining tail) (reverse (cons part out)))
                     (scan (cdr tail) (cons part out))))))))
    (let loop ((start 0) (first? #t) (out '()))
      (let* ((start (if preserve? start
                        (let skip ((i start))
                          (if (and (< i n) (char=? (string-ref text i) #\space))
                              (skip (+ i 1)) i))))
             (stop (min n (+ start room)))
             (end (if (or preserve? (= stop n)) stop
                      (let find ((i (- stop 1)))
                        (cond ((<= i start) stop)
                              ((char=? (string-ref text i) #\space) i)
                              (else (find (- i 1)))))))
             (end (if preserve? end
                      (let trim ((i end))
                        (if (and (> i start) (char=? (string-ref text (- i 1)) #\space))
                            (trim (- i 1)) i))))
             (styles (project start end))
             (row-text (string-append (if first? first-prefix next-prefix) (substring text start end)))
             (row (if (null? styles) (list role row-text) (list role row-text styles))))
        (if (>= stop n)
            (reverse (cons row out))
            (loop (if (> end start) end stop) #f (cons row out)))))))

(define (%ui-md-heading line)
  (let ((n (string-length line)))
    (let count ((i 0))
      (if (and (< i n) (< i 3) (char=? (string-ref line i) #\#))
          (count (+ i 1))
          (and (> i 0) (< i n) (char=? (string-ref line i) #\space) (+ i 1))))))

(define (%ui-md-list-prefix line)
  (let ((n (string-length line)))
    (cond ((or (string-prefix? "- " line) (string-prefix? "* " line)) 2)
          (else
           (let digits ((i 0))
             (cond ((and (< i n) (< i 3) (char<=? #\0 (string-ref line i) #\9))
                    (digits (+ i 1)))
                   ((and (> i 0) (< (+ i 1) n)
                         (char=? (string-ref line i) #\.) (char=? (string-ref line (+ i 1)) #\space))
                    (+ i 2))
                   (else #f)))))))

(define (%ui-md-code-rows lines width syntax?)
  "Lex a whole block once, preserving multi-line strings and projecting by cells.
Oversized tab-expanded blocks retain text with plain code color, never truncate."
  (let ((text (string-join lines "\n")))
    (cond
      ((null? lines) '())
      ((and syntax? (<= (string-length text) 8192))
       (map (lambda (row)
               (if (null? (cadr row)) (list 'code (car row))
                   (cons 'code row)))
            (pretty-text-rows text width)))
      (else (apply append
              (map (lambda (line) (%ui-md-wrap line '() width "" #t 'code)) lines))))))

(define (ui-markdown-rows text width)
  "(ui-markdown-rows text width)
Return fresh (role text [spans]) console rows.
Requires console-ui/markdown-rows, console-ui/markdown or console-ui. Roles: body,heading,code.
8192 input scalars, width1..512; CP437 display mapping only. Supports #/##/###
headings, blank paragraphs, flat -/*/numbered lists, fenced code, inline backticks,
**strong**, *emphasis* and escaped punctuation. Physical newlines remain breaks.
No CommonMark claim, nested markup, HTML, link actions, syntax evaluation or I/O.
Malformed markup is literal; an unclosed fence is literal. No persistent cache."
  (unless (and (string? text) (<= (string-length text) 8192)
               (exact-integer? width) (<= 1 width 512))
    (error "ui-markdown-rows: invalid text/width"))
  (let loop ((lines (string-split (%ui-md-visible text) #\newline)) (out '()))
    (if (null? lines) (reverse out)
        (let* ((line (car lines)) (trimmed (string-trim line))
               (fence? (string-prefix? "```" trimmed))
               (closed (and fence?
                            (let find ((tail (cdr lines)))
                              (cond ((null? tail) #f)
                                    ((string=? (string-trim (car tail)) "```") tail)
                                    (else (find (cdr tail))))))))
          (if closed
              (let collect ((tail (cdr lines)) (body '()))
                (if (eq? tail closed)
                    (loop (cdr tail)
                      (append (reverse (%ui-md-code-rows (reverse body) width
                                         (member trimmed '("```" "```lisp" "```scheme" "```wdos" "```cog-lisp")))) out))
                    (collect (cdr tail) (cons (car tail) body))))
              (let* ((heading (%ui-md-heading line))
                     (bullet (and (not heading) (%ui-md-list-prefix line)))
                     (prefix (if bullet (substring line 0 bullet) ""))
                     (body (substring line (or heading bullet 0)))
                     ;; Unclosed fences are deliberately not parsed as inline code.
                     (inline (if fence? (list line '())
                                 (%ui-md-inline body (if heading 'strong 'body))))
                     (role (if heading 'heading 'body))
                     (rows (%ui-md-wrap (car inline) (cadr inline) width prefix #f role)))
                (loop (cdr lines) (append (reverse rows) out))))))))

