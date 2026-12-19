;;; Quiet painter entry; parser-only consumers use markdown-rows instead.
(library console-ui-markdown
  (export ui-markdown-rows ui-write-markdown-row! ui-draw-markdown!))
(require "markdown-rows.lisp")
(require "controls.lisp")

(define (ui-write-markdown-row! rectangle row . colors)
  "(ui-write-markdown-row! rectangle row [foreground [background]])
Requires console-ui/markdown. Paint one prepared (body/heading/code text [spans])
row through ui-write!, clipping to rectangle and honoring existing UI staging.
Defaults light-gray/transparent. Code token colors use the standard CGA palette;
headings/strong are white, inline code green, emphasis cyan. No reader or screen
acquisition. Validate all spans/colors before effects; unsupported glyphs map to?.
Use rows from ui-markdown-rows or prepared single-line pretty-text-rows data."
  (when (> (length colors) 2) (error "ui-write-markdown-row!: expected foreground/background"))
  (let* ((foreground (if (null? colors) color:light-gray (car colors)))
         (background (if (and (pair? colors) (pair? (cdr colors))) (cadr colors) color:transparent)))
    (unless (and (color? foreground) (color? background)
                 (list? row) (memv (length row) '(2 3))
                 (memq (car row) '(body heading code)) (string? (cadr row))
                 (<= (string-length (cadr row)) 8192)
                 (not (string-index (cadr row) #\newline)))
      (error "ui-write-markdown-row!: invalid row/colors"))
    (let ((spans (if (= (length row) 3) (caddr row) '())))
      (unless (and (list? spans) (<= (length spans) 8192)
                   (every (lambda (span)
                     (and (list? span) (= (length span) 3)
                          (exact-integer? (car span)) (exact-integer? (cadr span))
                          (<= 0 (car span) (cadr span) (string-length (cadr row)))
                          (memq (caddr span) '(paren string number symbol literal comment code strong emphasis body))))
                          spans))
        (error "ui-write-markdown-row!: invalid scalar spans"))
      (let* ((x (vector-ref rectangle 0)) (y (vector-ref rectangle 1))
             (text (list->string
                     (map (lambda (c)
                       (cond ((or (< (char->integer c) 32) (= (char->integer c) 127)) #\space)
                             ((> (char->integer c) 255) #\?) (else c)))
                          (string->list (cadr row)))))
             (base (case (car row) ((heading) color:white) ((code) color:light-green) (else foreground))))
        (ui-write! rectangle x y text base background)
        (for-each (lambda (span)
          (when (< (car span) (cadr span))
            (ui-write! rectangle (+ x (car span)) y (substring text (car span) (cadr span))
              (case (caddr span)
                ((paren) color:light-gray) ((string code) color:light-green)
                ((number) color:light-magenta) ((symbol emphasis) color:light-cyan)
                ((literal) color:yellow) ((comment) color:dark-gray) ((strong) color:white)
                (else base))
              background))) spans)))))

(define (ui-draw-markdown! rectangle text . offsets)
  "(ui-draw-markdown! rectangle text [offset])
Requires console-ui/markdown. Parse once at rectangle width1..512, paint a clipped
row window, and return total visual rows. Offset is nonnegative (default0);
blank/unused rows are repaired. Caller owns screen/input/damage/staging, no loop
or scrolling authority is created. Existing CP437 and parser limits apply."
  (when (> (length offsets) 1) (error "ui-draw-markdown!: expected row offset"))
  (let ((offset (if (null? offsets) 0 (car offsets)))
        (width (vector-ref rectangle 2)) (height (vector-ref rectangle 3)))
    (unless (and (exact-integer? offset) (<= 0 offset)
                 (exact-integer? width) (<= 1 width 512)
                 (exact-integer? height) (<= 0 height 65536) (<= (* width height) 65536))
      (error "ui-draw-markdown!: invalid rectangle/offset"))
    (let* ((rows (ui-markdown-rows text width)) (total (length rows))
           (rest (list-tail rows (min offset total))))
      (do ((i 0 (+ i 1))) ((= i height))
        (let ((r (ui-rectangle (vector-ref rectangle 0) (+ (vector-ref rectangle 1) i) width 1)))
          (ui-write! r (vector-ref r 0) (vector-ref r 1) (make-string width #\space) color:light-gray color:transparent)
          (when (pair? rest) (ui-write-markdown-row! r (car rest)) (set! rest (cdr rest)))))
      total)))
