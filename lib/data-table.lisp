;;; data-table.lisp -- a reusable, single-line CP437 table printer.
;;; Require with (require 'data-table) when installed as /lib/data-table.lisp.
;;; Loading alone prints nothing.
;;;
;;; (print-table headers rows [minimum-widths]) prints a bordered table.
;;; (table-string headers rows [minimum-widths]) returns the same text.
;;; Headers are a nonempty list; rows are a list of lists or vectors.
;;; Cells are formatted with display. Column widths include all headers/data;
;;; optional minimum-widths is one nonnegative integer per column, excluding
;;; the trailing space and borders. Tables are not clipped to screen width.
;;; Cells must be single-line text without tabs or other control characters.
;;;
;;; Example:
;;;   (require 'data-table)
;;;   (print-table '("Name" "Count") '(("apples" 12) ("pears" 3)))

(library data-table
	(export print-table table-string))

; Single-line CP437 tiles. Keep glyph indices separate from table layout.
(define table-tile-horizontal 196)
(define table-tile-vertical 179)
(define table-tile-top-left 218)
(define table-tile-top-junction 194)
(define table-tile-top-right 191)
(define table-tile-middle-left 195)
(define table-tile-crossing 197)
(define table-tile-middle-right 180)
(define table-tile-bottom-left 192)
(define table-tile-bottom-junction 193)
(define table-tile-bottom-right 217)

(define (table-cell-string value)
	(let ((text (with-output-to-string (lambda () (display value)))))
		(when (> (string-length text) 4096) (error "table: cell text limit"))
		(when (any (lambda (c)
					(let ((code (char->integer c)))
						(or (< code 32) (= code 127))))
				   (string->list text))
			(error "table: cells must not contain control characters"))
		text))

(define (table-border-string widths left join right)
	(string-append
		(string (integer->char left))
		(string-join
			(map (lambda (width) (make-string (+ width 1) (integer->char table-tile-horizontal))) widths)
			(string (integer->char join)))
		(string (integer->char right))
		"\n"))

(define (table-row-string cells widths)
	(let ((vertical (string (integer->char table-tile-vertical))))
		(string-append vertical
			(string-join
				(let columns ((remaining cells) (sizes widths))
					(if (null? remaining)
						'()
						(cons
							(string-append (car remaining)
								(make-string (+ 1 (- (car sizes) (string-length (car remaining)))) #\space))
							(columns (cdr remaining) (cdr sizes)))))
				vertical)
			vertical "\n")))

(define (table-string headers rows . options)
	"(table-string headers rows [minimum-widths]) -- a complete CP437 table string."
	(unless (and (list? headers) (not (null? headers)))
		(error "table: headers must be a nonempty list"))
	(unless (list? rows)
		(error "table: rows must be a list"))
	(when (or (> (length headers) 256) (> (length rows) 4096)
			  (> (* (+ 1 (length rows)) (length headers)) 65536))
		(error "table: row/column/cell limit"))
	(when (> (length options) 1)
		(error "table: expected at most one minimum-widths list"))
	(let* ((count (length headers))
		   (minimums (if (null? options) (map (lambda (header) 0) headers) (car options))))
		(unless (and (list? minimums) (= (length minimums) count)
					 (every (lambda (n) (and (integer? n) (exact? n) (<= 0 n 4096))) minimums))
			(error "table: minimum widths must be one nonnegative integer per column"))
		(let* ((head (map table-cell-string headers))
			   (body
					(map (lambda (row)
							(let ((cells (if (vector? row) (vector->list row) row)))
								(unless (and (list? cells) (= (length cells) count))
									(error "table: every row must have the same number of cells as the headers"))
								(map table-cell-string cells)))
						 rows))
			   (widths (list->vector minimums)))
			; Include data widths, not just headers, before emitting any output.
			(for-each
				(lambda (row)
					(let columns ((cells row) (i 0))
						(unless (null? cells)
							(vector-set! widths i
								(max (vector-ref widths i) (string-length (car cells))))
							(columns (cdr cells) (+ i 1)))))
				(cons head body))
			(let ((sizes (vector->list widths)))
				(when (> (* (+ (length rows) 4) (+ 2 (* 2 count) (apply + sizes))) 1048576)
					(error "table: output size limit"))
				(string-append
					(table-border-string sizes table-tile-top-left table-tile-top-junction table-tile-top-right)
					(table-row-string head sizes)
					(table-border-string sizes table-tile-middle-left table-tile-crossing table-tile-middle-right)
					(string-join (map (lambda (row) (table-row-string row sizes)) body) "")
					(table-border-string sizes table-tile-bottom-left table-tile-bottom-junction table-tile-bottom-right))))))

(define (print-table headers rows . options)
	"(print-table headers rows [minimum-widths]) -- validate, then print a CP437 table."
	(display (apply table-string (cons headers (cons rows options)))))
