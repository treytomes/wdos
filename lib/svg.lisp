;;; svg.lisp -- standard SVG files as validated list data: (require 'svg)
;;;
;;; docs/svg.md is the design (TODO.md, Track I, I8 and I9). Text is read
;;; with (require 'xml), then validated into a normalized document: plain list
;;; data in which path data is absolute, styles are merged, colors are color
;;; records and transforms are the raster library's matrices. Holding a
;;; validated document means it will render: every refusal has already
;;; happened, loudly, naming the element.
;;;
;;; A library (specs/27-namespaces.md): (require 'svg) brings these names in;
;;; each is also svg:name everywhere, and the names not exported are private.

(library svg
  (export svg-load string->svg svg-validate svg-render svg->image))

(require 'xml)
(require 'raster)

(define %svg-uri "http://www.w3.org/2000/svg")
(define %svg-namespaces (list (cons 'svg %svg-uri) (cons 'xlink "http://www.w3.org/1999/xlink")))
(define %svg-path-commands 65536)
(define %svg-opacity-depth 8)

;;; Characters and numbers.

(define (%svg-space? c) (memv c '(#\space #\tab #\newline #\return)))
(define (%svg-digit? c) (and (char>=? c #\0) (char<=? c #\9)))

;; Skips white space and at most one comma; the index after them.
(define (%svg-skip s i)
  (let* ((n (string-length s))
         (i (let loop ((i i)) (if (and (< i n) (%svg-space? (string-ref s i))) (loop (+ i 1)) i))))
    (if (and (< i n) (char=? (string-ref s i) #\,))
        (let loop ((i (+ i 1))) (if (and (< i n) (%svg-space? (string-ref s i))) (loop (+ i 1)) i))
        i)))

;; The number SVG's grammar reads at i, as (value . next), or #f.
(define (%svg-number-at s i)
  (let* ((n (string-length s))
         (at (lambda (k) (and (< k n) (string-ref s k))))
         (digits (lambda (k) (let loop ((k k)) (if (and (at k) (%svg-digit? (at k))) (loop (+ k 1)) k))))
         (j (if (and (at i) (memv (at i) '(#\+ #\-))) (+ i 1) i))
         (whole (digits j))
         (frac (if (and (at whole) (char=? (at whole) #\.)) (digits (+ whole 1)) whole))
         (mantissa? (or (> whole j) (> frac (+ whole 1)))))
    (and mantissa?
         (let* ((e (if (and (at frac) (memv (at frac) '(#\e #\E)))
                       (let* ((k (+ frac 1))
                              (k (if (and (at k) (memv (at k) '(#\+ #\-))) (+ k 1) k))
                              (end (digits k)))
                         (if (> end k) end frac))
                       frac))
                (text (substring s i e))
                ;; "+1" and "1." read alike everywhere once normalized.
                (text (if (char=? (string-ref text 0) #\+) (substring text 1 (string-length text)) text))
                (text (if (char=? (string-ref text (- (string-length text) 1)) #\.) (string-append text "0") text))
                (text (if (char=? (string-ref text 0) #\.) (string-append "0" text)
                          (if (and (> (string-length text) 1) (char=? (string-ref text 0) #\-) (char=? (string-ref text 1) #\.))
                              (string-append "-0" (substring text 1 (string-length text)))
                              text)))
                (value (string->number text)))
           (and value (finite? value) (cons value e))))))

(define (%svg-trim s)
  (let* ((n (string-length s))
         (a (let loop ((i 0)) (if (and (< i n) (%svg-space? (string-ref s i))) (loop (+ i 1)) i)))
         (b (let loop ((i n)) (if (and (> i a) (%svg-space? (string-ref s (- i 1)))) (loop (- i 1)) i))))
    (substring s a b)))

;; All the numbers in s, separated by white space or commas, or #f if s is
;; anything else.
(define (%svg-numbers s)
  (let ((n (string-length s)))
    (let loop ((i (%svg-skip s 0)) (out '()))
      (if (>= i n)
          (reverse out)
          (let ((r (%svg-number-at s i)))
            (and r (loop (%svg-skip s (cdr r)) (cons (car r) out))))))))

;;; Where an error is: the element's name and id.

(define (%svg-local element)
  ;; svg:rect or http://www.w3.org/2000/svg:rect is rect; anything else #f.
  (let* ((name (symbol->string (xml-name element)))
         (n (string-length name)))
    (cond ((and (> n 4) (string=? (substring name 0 4) "svg:")) (string->symbol (substring name 4 n)))
          ((and (> n (+ (string-length %svg-uri) 1))
                (string=? (substring name 0 (+ (string-length %svg-uri) 1)) (string-append %svg-uri ":")))
           (string->symbol (substring name (+ (string-length %svg-uri) 1) n)))
          (else #f))))

(define (%svg-fail element what . irritants)
  (let* ((id (xml-attribute element 'id #f))
         (local (or (%svg-local element) (xml-name element)))
         (where (string-append " (" (symbol->string local) (if id (string-append " \"" id "\"") "") ")")))
    (apply error (cons (string-append "svg-validate: " what where) irritants))))

;;; Values.

(define (%svg-length element name text)
  ;; A user-unit length: a number, or one ending in px.
  (let* ((t (%svg-trim text)) (n (string-length t))
         (t (if (and (> n 2) (string=? (substring t (- n 2) n) "px")) (substring t 0 (- n 2)) t))
         (r (%svg-number-at t 0)))
    (if (not (and r (= (cdr r) (string-length t))))
        (%svg-fail element (string-append (symbol->string name) " must be a number in user units, not") text))
    (car r)))

(define %svg-named-colors
  ;; CSS's named colors, as name then six hex digits.
  "aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32")

(define (%svg-hex-digit c)
  (let ((c (char-downcase c)))
    (cond ((%svg-digit? c) (- (char->integer c) 48))
          ((and (char>=? c #\a) (char<=? c #\f)) (+ 10 (- (char->integer c) 97)))
          (else #f))))

;; Channels from hex digits: three or four digits doubled, six or eight read
;; in pairs; #f for anything else.
(define (%svg-hex text)
  (let* ((n (string-length text))
         (digits (let loop ((k 0) (out '()))
                   (if (= k n) (reverse out)
                       (let ((d (%svg-hex-digit (string-ref text k)))) (and d (loop (+ k 1) (cons d out))))))))
    (and digits
         (cond ((or (= n 3) (= n 4)) (map (lambda (d) (* 17 d)) digits))
               ((or (= n 6) (= n 8))
                (let loop ((d digits) (out '()))
                  (if (null? d) (reverse out) (loop (cddr d) (cons (+ (* 16 (car d)) (cadr d)) out)))))
               (else #f)))))

(define (%svg-named-color name)
  (let ((table %svg-named-colors) (key (string-append name " ")))
    (let loop ((i 0))
      (let ((k (%svg-search table key i)))
        (cond ((not k) #f)
              ((or (= k 0) (char=? (string-ref table (- k 1)) #\space))
               (%svg-hex (substring table (+ k (string-length key)) (+ k (string-length key) 6))))
              (else (loop (+ k 1))))))))

(define (%svg-search s key from)
  (let ((n (string-length s)) (m (string-length key)))
    (let loop ((i from))
      (cond ((> (+ i m) n) #f)
            ((string=? (substring s i (+ i m)) key) i)
            (else (loop (+ i 1)))))))

;; rgb() and rgba() arguments: numbers 0-255 or percentages, with an alpha
;; 0-1 or a percentage after a comma or a slash.
(define (%svg-rgb element args)
  (let* ((parts (let loop ((i 0) (start 0) (out '()))
                  (cond ((= i (string-length args)) (reverse (cons (substring args start i) out)))
                        ((memv (string-ref args i) '(#\, #\/)) (loop (+ i 1) (+ i 1) (cons (substring args start i) out)))
                        (else (loop (+ i 1) start out)))))
         (parts (let split ((p parts) (out '()))
                  ;; Space-separated rgb(1 2 3) has one part holding three.
                  (if (null? p) (reverse out)
                      (let ((words (%svg-words (%svg-trim (car p)))))
                        (split (cdr p) (append (reverse words) out))))))
         (channel (lambda (text scale)
                    (let* ((n (string-length text))
                           (percent (and (> n 0) (char=? (string-ref text (- n 1)) #\%)))
                           (r (%svg-number-at text 0)))
                      (if (not (and r (= (cdr r) (if percent (- n 1) n))))
                          (%svg-fail element "a color channel must be a number or a percentage, not" text))
                      (let ((v (if percent (* (car r) (/ scale 100)) (car r))))
                        (max 0 (min scale v)))))))
    (if (not (memv (length parts) '(3 4))) (%svg-fail element "rgb() takes three channels and an alpha" args))
    (append (map (lambda (p) (exact (round (channel p 255)))) (list (car parts) (cadr parts) (caddr parts)))
            (if (= (length parts) 4) (list (exact (round (* 255 (channel (cadddr parts) 1))))) '()))))

(define (%svg-words s)
  (let ((n (string-length s)))
    (let loop ((i 0) (start #f) (out '()))
      (cond ((= i n) (reverse (if start (cons (substring s start i) out) out)))
            ((%svg-space? (string-ref s i)) (loop (+ i 1) #f (if start (cons (substring s start i) out) out)))
            (else (loop (+ i 1) (or start i) out))))))

(define (%svg-color element text)
  (let* ((t (%svg-trim text)) (n (string-length t)) (lower (string-downcase t))
         (channels
          (cond ((and (> n 1) (char=? (string-ref t 0) #\#)) (%svg-hex (substring t 1 n)))
                ((and (> n 5) (string=? (substring lower 0 4) "rgb(") (char=? (string-ref t (- n 1)) #\)))
                 (%svg-rgb element (substring t 4 (- n 1))))
                ((and (> n 6) (string=? (substring lower 0 5) "rgba(") (char=? (string-ref t (- n 1)) #\)))
                 (%svg-rgb element (substring t 5 (- n 1))))
                ((string=? lower "transparent") '(0 0 0 0))
                (else (%svg-named-color lower)))))
    (if (not channels) (%svg-fail element "not a color" text))
    (apply color channels)))

;; fill and stroke: none, current-color, or a color.
(define (%svg-paint element text)
  (let ((lower (string-downcase (%svg-trim text))))
    (cond ((string=? lower "none") 'none)
          ((string=? lower "currentcolor") 'current-color)
          ((and (>= (string-length lower) 4) (string=? (substring lower 0 4) "url("))
           (%svg-fail element "paint servers (gradients and patterns, url(...)) are not in the subset:" text))
          (else (%svg-color element text)))))

(define (%svg-unit element name text)
  ;; An opacity: 0 to 1, or a percentage, clamped as CSS does.
  (let* ((t (%svg-trim text)) (n (string-length t))
         (percent (and (> n 0) (char=? (string-ref t (- n 1)) #\%)))
         (r (%svg-number-at t 0)))
    (if (not (and r (= (cdr r) (if percent (- n 1) n))))
        (%svg-fail element (string-append (symbol->string name) " must be a number from 0 to 1, not") text))
    (max 0 (min 1 (if percent (/ (car r) 100) (car r))))))

(define (%svg-keyword element name text choices)
  ;; One of choices, given as (spelling . symbol) pairs.
  (let ((hit (assoc (%svg-trim text) choices)))
    (if (not hit)
        (%svg-fail element (string-append (symbol->string name) " is not one the subset supports:") text))
    (cdr hit)))

;;; Transforms: SVG's functions, applied left to right.

(define (%svg-transform element text)
  (let ((n (string-length text)))
    (let loop ((i (%svg-skip text 0)) (m (transform-identity)))
      (if (>= i n)
          m
          (let* ((open (let find ((k i)) (cond ((>= k n) #f) ((char=? (string-ref text k) #\() k) (else (find (+ k 1))))))
                 (close (and open (let find ((k open)) (cond ((>= k n) #f) ((char=? (string-ref text k) #\)) k) (else (find (+ k 1)))))))
                 (name (and open (%svg-trim (substring text i open))))
                 (args (and close (%svg-numbers (substring text (+ open 1) close)))))
            (if (not args) (%svg-fail element "a transform is functions like translate(1 2), not" text))
            (let* ((count (length args))
                   (want (lambda (ok) (if (not (memv count ok)) (%svg-fail element (string-append name "() takes another number of arguments:") text))))
                   (next
                    (cond ((string=? name "matrix") (want '(6)) (transform-multiply m (list->vector args)))
                          ((string=? name "translate") (want '(1 2)) (transform-translate m (car args) (if (= count 2) (cadr args) 0)))
                          ((string=? name "scale") (want '(1 2)) (apply transform-scale (cons m args)))
                          ((string=? name "rotate") (want '(1 3)) (apply transform-rotate (cons m args)))
                          ((string=? name "skewX") (want '(1)) (transform-skew-x m (car args)))
                          ((string=? name "skewY") (want '(1)) (transform-skew-y m (car args)))
                          (else (%svg-fail element "not a transform function the subset supports:" name)))))
              (loop (%svg-skip text (+ close 1)) next)))))))

;;; Path data: made absolute and explicit, as the raster library takes it.

(define (%svg-path-data element text)
  (let ((n (string-length text)))
    (define (bad what) (%svg-fail element (string-append "path data: " what " at character " (number->string (+ 1 (min what-at n))))))
    (define what-at 0)
    (define (number i)
      (let ((r (%svg-number-at text i)))
        (set! what-at i)
        (if (not r) (bad "expected a number"))
        r))
    (define (flag i)
      (set! what-at i)
      (if (not (and (< i n) (memv (string-ref text i) '(#\0 #\1)))) (bad "an arc flag is 0 or 1"))
      (cons (if (char=? (string-ref text i) #\1) 1 0) (+ i 1)))
    ;; Reads count numbers from i (the arc's flags by the flag reader).
    (define (args i count arc?)
      (let loop ((k 0) (i i) (out '()))
        (if (= k count)
            (cons (reverse out) i)
            (let ((r (if (and arc? (or (= k 3) (= k 4))) (flag i) (number i))))
              (loop (+ k 1) (%svg-skip text (cdr r)) (cons (car r) out))))))
    (let loop ((i (%svg-skip text 0)) (command #f) (out '())
               (cx 0) (cy 0) (sx 0) (sy 0) (control #f) (last #f))
      (if (>= i n)
          (reverse out)
          (let* ((c (string-ref text i))
                 (letter? (memv c '(#\M #\m #\L #\l #\H #\h #\V #\v #\C #\c #\S #\s #\Q #\q #\T #\t #\A #\a #\Z #\z)))
                 (cmd (cond (letter? c)
                            ((not command) (set! what-at i) (bad "path data starts with M"))
                            ((memv command '(#\Z #\z)) (set! what-at i) (bad "expected a command"))
                            ((char=? command #\M) #\L)
                            ((char=? command #\m) #\l)
                            (else command)))
                 (i (if letter? (%svg-skip text (+ i 1)) i))
                 (rel (char-lower-case? cmd))
                 (up (char-upcase cmd))
                 (x0 (if rel cx 0)) (y0 (if rel cy 0)))
            (if (and (not command) (not (char=? up #\M))) (begin (set! what-at (- i 1)) (bad "path data starts with M")))
            (case up
              ((#\Z) (loop i cmd (cons '(Z) out) sx sy sx sy #f #\Z))
              ((#\M #\L #\T)
               (let* ((r (args i 2 #f)) (x (+ x0 (car (car r)))) (y (+ y0 (cadr (car r)))))
                 (case up
                   ((#\M) (loop (cdr r) cmd (cons (list 'M x y) out) x y x y #f #\M))
                   ((#\L) (loop (cdr r) cmd (cons (list 'L x y) out) x y sx sy #f #\L))
                   (else
                    (let* ((q (if (and control (memv last '(#\Q #\T)))
                                  (cons (- (* 2 cx) (car control)) (- (* 2 cy) (cdr control)))
                                  (cons cx cy))))
                      (loop (cdr r) cmd (cons (list 'Q (car q) (cdr q) x y) out) x y sx sy q #\T))))))
              ((#\H) (let* ((r (args i 1 #f)) (x (+ x0 (car (car r)))))
                       (loop (cdr r) cmd (cons (list 'L x cy) out) x cy sx sy #f #\L)))
              ((#\V) (let* ((r (args i 1 #f)) (y (+ y0 (car (car r)))))
                       (loop (cdr r) cmd (cons (list 'L cx y) out) cx y sx sy #f #\L)))
              ((#\C) (let* ((r (args i 6 #f)) (v (car r))
                            (x1 (+ x0 (list-ref v 0))) (y1 (+ y0 (list-ref v 1)))
                            (x2 (+ x0 (list-ref v 2))) (y2 (+ y0 (list-ref v 3)))
                            (x (+ x0 (list-ref v 4))) (y (+ y0 (list-ref v 5))))
                       (loop (cdr r) cmd (cons (list 'C x1 y1 x2 y2 x y) out) x y sx sy (cons x2 y2) #\C)))
              ((#\S) (let* ((r (args i 4 #f)) (v (car r))
                            (c1 (if (and control (memv last '(#\C #\S)))
                                    (cons (- (* 2 cx) (car control)) (- (* 2 cy) (cdr control)))
                                    (cons cx cy)))
                            (x2 (+ x0 (list-ref v 0))) (y2 (+ y0 (list-ref v 1)))
                            (x (+ x0 (list-ref v 2))) (y (+ y0 (list-ref v 3))))
                       (loop (cdr r) cmd (cons (list 'C (car c1) (cdr c1) x2 y2 x y) out) x y sx sy (cons x2 y2) #\S)))
              ((#\Q) (let* ((r (args i 4 #f)) (v (car r))
                            (x1 (+ x0 (list-ref v 0))) (y1 (+ y0 (list-ref v 1)))
                            (x (+ x0 (list-ref v 2))) (y (+ y0 (list-ref v 3))))
                       (loop (cdr r) cmd (cons (list 'Q x1 y1 x y) out) x y sx sy (cons x1 y1) #\Q)))
              (else
               (let* ((r (args i 7 #t)) (v (car r))
                      (x (+ x0 (list-ref v 5))) (y (+ y0 (list-ref v 6))))
                 (loop (cdr r) cmd (cons (list 'A (abs (list-ref v 0)) (abs (list-ref v 1)) (list-ref v 2) (list-ref v 3) (list-ref v 4) x y) out)
                       x y sx sy #f #\A)))))))))

;;; Properties.

;; Unsupported properties accepted at their initial value, and refused at any other.
(define %svg-initial
  '(("stroke-dasharray" "none") ("stroke-dashoffset" "0" "0px") ("filter" "none") ("clip-path" "none")
    ("mask" "none") ("marker" "none") ("marker-start" "none") ("marker-mid" "none") ("marker-end" "none")
    ("paint-order" "normal" "fill stroke markers" "fill" "fill stroke") ("mix-blend-mode" "normal")
    ("isolation" "auto") ("vector-effect" "none")))

;; Properties that only affect features outside the subset: ignored.
(define %svg-ignored
  '("font" "font-family" "font-size" "font-style" "font-weight" "font-variant" "font-stretch"
    "font-size-adjust" "font-kerning" "font-feature-settings" "font-variation-settings"
    "font-variant-ligatures" "font-variant-caps" "font-variant-numeric" "font-variant-east-asian"
    "font-variant-position" "font-variant-alternates" "text-align" "text-anchor" "text-decoration"
    "text-decoration-line" "text-decoration-style" "text-decoration-color" "text-indent" "text-orientation"
    "text-rendering" "text-transform" "letter-spacing" "word-spacing" "line-height" "writing-mode" "direction"
    "baseline-shift" "dominant-baseline" "alignment-baseline" "white-space" "shape-inside" "shape-padding"
    "shape-margin" "shape-subtract" "inline-size" "unicode-bidi" "kerning" "glyph-orientation-vertical"
    "glyph-orientation-horizontal" "stop-color" "stop-opacity" "solid-color" "solid-opacity"
    "color-interpolation" "color-interpolation-filters" "color-rendering" "image-rendering"
    "enable-background" "overflow" "clip-rule" "flood-color" "flood-opacity" "lighting-color"))

(define %svg-supported
  '("fill" "stroke" "color" "fill-opacity" "stroke-opacity" "opacity" "fill-rule" "stroke-width"
    "stroke-miterlimit" "stroke-linejoin" "stroke-linecap" "display" "visibility" "shape-rendering"))

(define (%svg-property-name? name)
  (or (member name %svg-supported) (assoc name %svg-initial) (member name %svg-ignored)))

;; A property's (key . value) for the style alist, or #f when it adds
;; nothing (an ignored property, an initial value, inherit).
(define (%svg-property element name value)
  (let ((v (%svg-trim value)))
    (cond ((and (> (string-length name) 0) (char=? (string-ref name 0) #\-)) #f)
          ((member name %svg-ignored) #f)
          ((string=? v "inherit") #f)
          ((assoc name %svg-initial)
           (let ((entry (assoc name %svg-initial)))
             (if (member v (cdr entry)) #f
                 (%svg-fail element (string-append name " is outside the subset, except at its initial value " (cadr entry) ":") value))))
          ((string=? name "fill") (cons 'fill (%svg-paint element v)))
          ((string=? name "stroke") (cons 'stroke (%svg-paint element v)))
          ((string=? name "color") (cons 'color (%svg-color element v)))
          ((string=? name "fill-opacity") (cons 'fill-opacity (%svg-unit element 'fill-opacity v)))
          ((string=? name "stroke-opacity") (cons 'stroke-opacity (%svg-unit element 'stroke-opacity v)))
          ((string=? name "opacity") (cons 'opacity (%svg-unit element 'opacity v)))
          ((string=? name "fill-rule") (cons 'fill-rule (%svg-keyword element 'fill-rule v '(("nonzero" . nonzero) ("evenodd" . evenodd)))))
          ((string=? name "stroke-width")
           (let ((w (%svg-length element 'stroke-width v)))
             (if (< w 0) (%svg-fail element "stroke-width must not be negative:" value))
             (cons 'stroke-width w)))
          ((string=? name "stroke-miterlimit")
           (let ((r (%svg-number-at v 0)))
             (if (not (and r (= (cdr r) (string-length v)) (>= (car r) 1)))
                 (%svg-fail element "stroke-miterlimit must be a number of at least 1:" value))
             (cons 'stroke-miterlimit (car r))))
          ((string=? name "stroke-linejoin")
           (cons 'stroke-linejoin (%svg-keyword element 'stroke-linejoin v '(("miter" . miter) ("round" . round) ("bevel" . bevel)))))
          ((string=? name "stroke-linecap")
           (cons 'stroke-linecap (%svg-keyword element 'stroke-linecap v '(("butt" . butt) ("round" . round) ("square" . square)))))
          ((string=? name "display") (and (string=? v "none") (cons 'display 'none)))
          ((string=? name "visibility")
           (cons 'visibility (%svg-keyword element 'visibility v '(("visible" . visible) ("hidden" . hidden) ("collapse" . hidden)))))
          ((string=? name "shape-rendering")
           (cons 'shape-rendering (%svg-keyword element 'shape-rendering v
                                                 '(("crispEdges" . crisp-edges) ("auto" . auto) ("optimizeSpeed" . auto) ("geometricPrecision" . auto)))))
          (else (%svg-fail element "a property outside the subset:" name)))))

;; The style attribute's declarations, as (name . value) pairs.
(define (%svg-declarations text)
  (let loop ((parts (%svg-split text #\;)) (out '()))
    (if (null? parts)
        (reverse out)
        (let* ((part (car parts)) (colon (%svg-search part ":" 0)))
          (if (not colon)
              (loop (cdr parts) out)
              (let* ((value (%svg-trim (substring part (+ colon 1) (string-length part))))
                     (bang (%svg-search value "!important" 0))
                     (value (if bang (%svg-trim (substring value 0 bang)) value)))
                (loop (cdr parts) (cons (cons (string-downcase (%svg-trim (substring part 0 colon))) value) out))))))))

(define (%svg-split s c)
  (let ((n (string-length s)))
    (let loop ((i 0) (start 0) (out '()))
      (cond ((= i n) (reverse (cons (substring s start n) out)))
            ((char=? (string-ref s i) c) (loop (+ i 1) (+ i 1) (cons (substring s start i) out)))
            (else (loop (+ i 1) start out))))))

;; The merged style: presentation attributes, then the style attribute over
;; them, as CSS says. Later declarations of a property win.
(define (%svg-style element)
  (let* ((attributes (xml-attributes element))
         (presentation
          (let loop ((a attributes) (out '()))
            (if (null? a) (reverse out)
                (let ((name (symbol->string (car (car a)))))
                  (loop (cdr a) (if (and (%svg-property-name? name) (not (string=? name "style")))
                                    (cons (cons name (cadr (car a))) out)
                                    out))))))
         (declared (let ((s (assq 'style attributes))) (if s (%svg-declarations (cadr s)) '())))
         (merged (let loop ((d (append presentation declared)) (out '()))
                   (if (null? d) out
                       (let ((p (%svg-property element (car (car d)) (cdr (car d)))))
                         (loop (cdr d) (if p (%svg-put p out) out)))))))
    merged))

;; alist with p in place of the entry for its key, or p added at the end:
;; a property keeps the place it was first given.
(define (%svg-put p alist)
  (cond ((null? alist) (list p))
        ((eq? (car (car alist)) (car p)) (cons p (cdr alist)))
        (else (cons (car alist) (%svg-put p (cdr alist))))))

;;; Elements.

(define %svg-shapes '(path rect circle ellipse line polyline polygon))
(define %svg-quiet '(defs title desc metadata))
(define %svg-refused-rendered
  '(text tspan textPath image use symbol linearGradient radialGradient pattern clipPath mask filter marker switch a svg view))
(define %svg-always-refused '(script style foreignObject animate animateMotion animateTransform animateColor set discard mpath))

;; Each attribute's length, or the default.
(define (%svg-lengths element names default)
  (map (lambda (name)
         (let ((v (xml-attribute element name #f)))
           (cons name (if v (%svg-length element name v) default))))
       names))

;; The fields of an element, by kind.
(define (%svg-geometry element kind count!)
  (case kind
    ((path)
     (let ((d (%svg-path-data element (xml-attribute element 'd ""))))
       (count! (length d))
       (list (cons 'd d))))
    ((rect)
     (let* ((f (%svg-lengths element '(x y width height) 0))
            (rx (xml-attribute element 'rx #f)) (ry (xml-attribute element 'ry #f))
            (rx (and rx (not (string=? (%svg-trim rx) "auto")) (%svg-length element 'rx rx)))
            (ry (and ry (not (string=? (%svg-trim ry) "auto")) (%svg-length element 'ry ry))))
       (if (or (< (cdr (assq 'width f)) 0) (< (cdr (assq 'height f)) 0))
           (%svg-fail element "a rect's width and height must not be negative"))
       (if (or (and rx (< rx 0)) (and ry (< ry 0))) (%svg-fail element "a rect's rx and ry must not be negative"))
       (if (or rx ry)
           (append f (list (cons 'rx (or rx ry)) (cons 'ry (or ry rx))))
           f)))
    ((circle)
     (let ((f (%svg-lengths element '(cx cy r) 0)))
       (if (< (cdr (assq 'r f)) 0) (%svg-fail element "a circle's r must not be negative"))
       f))
    ((ellipse)
     (let ((f (%svg-lengths element '(cx cy rx ry) 0)))
       (if (or (< (cdr (assq 'rx f)) 0) (< (cdr (assq 'ry f)) 0)) (%svg-fail element "an ellipse's rx and ry must not be negative"))
       f))
    ((line) (%svg-lengths element '(x1 y1 x2 y2) 0))
    (else
     (let ((numbers (%svg-numbers (xml-attribute element 'points ""))))
       (if (not (and numbers (even? (length numbers))))
           (%svg-fail element "points must be pairs of numbers"))
       (count! (quotient (length numbers) 2))
       (list (cons 'points (let loop ((p numbers) (out '()))
                             (if (null? p) (reverse out) (loop (cddr p) (cons (list (car p) (cadr p)) out))))))))))

;; Checks a subtree that is never rendered (inside defs) for the elements
;; refused everywhere.
(define (%svg-scan-quiet element)
  (let ((local (%svg-local element)))
    (if (and local (memq local %svg-always-refused))
        (%svg-fail element (string-append (symbol->string local) " is never in the subset")))
    (if local
        (for-each (lambda (child) (if (pair? child) (%svg-scan-quiet child))) (xml-children element)))))

;; The normalized node for a rendered element, or #f for one that draws
;; nothing (quiet or foreign elements).
(define (%svg-node element count! depth)
  (let ((local (%svg-local element)))
    (cond ((not local) #f)
          ((memq local %svg-always-refused)
           (%svg-fail element (string-append (symbol->string local) " is never in the subset")))
          ((memq local %svg-quiet)
           (if (eq? local 'defs) (%svg-scan-quiet element))
           #f)
          ((memq local %svg-refused-rendered)
           (%svg-fail element (string-append (symbol->string local) " is not in the subset"
                                             (if (eq? local 'svg) " inside a drawing" ""))))
          ((or (eq? local 'g) (memq local %svg-shapes))
           (let* ((style (%svg-style element))
                  (depth (if (assq 'opacity style) (+ depth 1) depth))
                  (id (xml-attribute element 'id #f))
                  (transform (let ((t (xml-attribute element 'transform #f))) (and t (%svg-transform element t))))
                  (geometry (if (eq? local 'g) '() (%svg-geometry element local count!)))
                  (fields (append (if id (list (cons 'id id)) '())
                                  geometry
                                  (if transform (list (cons 'transform transform)) '())
                                  (if (null? style) '() (list (cons 'style style))))))
             (if (> depth %svg-opacity-depth)
                 (%svg-fail element "more than 8 nested groups with opacity"))
             (if (not (eq? local 'g))
                 ;; A shape draws none of its children, but animation inside it is still refused.
                 (for-each (lambda (child) (if (and (pair? child) (not (memq (car child) '(*PI* *COMMENT*)))) (%svg-scan-quiet child)))
                           (xml-children element)))
             (cons local
                   (cons fields
                         (if (eq? local 'g) (%svg-nodes element count! depth) '())))))
          (else (%svg-fail element (string-append (symbol->string local) " is not in the subset"))))))

(define (%svg-nodes element count! depth)
  (let loop ((c (xml-children element)) (out '()))
    (cond ((null? c) (reverse out))
          ((string? (car c))
           (if (not (string=? (%svg-trim (car c)) ""))
               (%svg-fail element "text outside a text element is not in the subset:" (car c)))
           (loop (cdr c) out))
          ((memq (car (car c)) '(*PI* *COMMENT*)) (loop (cdr c) out))
          (else (let ((node (%svg-node (car c) count! depth)))
                  (loop (cdr c) (if node (cons node out) out)))))))

(define %svg-alignments
  '(("xMinYMin" x-min y-min) ("xMidYMin" x-mid y-min) ("xMaxYMin" x-max y-min)
    ("xMinYMid" x-min y-mid) ("xMidYMid" x-mid y-mid) ("xMaxYMid" x-max y-mid)
    ("xMinYMax" x-min y-max) ("xMidYMax" x-mid y-max) ("xMaxYMax" x-max y-max)))

(define (%svg-aspect element text)
  (let* ((words (%svg-words (%svg-trim text)))
         (words (if (and (pair? words) (string=? (car words) "defer")) (cdr words) words)))
    (cond ((and (= (length words) 1) (string=? (car words) "none")) '(preserve-aspect-ratio none))
          ((and (<= 1 (length words) 2) (assoc (car words) %svg-alignments)
                (or (null? (cdr words)) (member (cadr words) '("meet" "slice"))))
           (append '(preserve-aspect-ratio) (cdr (assoc (car words) %svg-alignments))
                   (list (if (and (pair? (cdr words)) (string=? (cadr words) "slice")) 'slice 'meet))))
          (else (%svg-fail element "preserveAspectRatio is an alignment with meet or slice, or none, not" text)))))

(define (svg-validate sxml)
  "(svg-validate sxml)
A fresh normalized document for an SVG document read with xml-read: (wdos-svg (format . 1) (view-box x y width height) (preserve-aspect-ratio ...) node ...), each node (kind fields child ...) with path data absolute, styles merged into one style alist, colors as color records and transforms as six-number matrices. Signals an error naming the element for anything outside the subset (chapter 20 of the manual); the input is not changed. Read with the namespace list ((svg . \"http://www.w3.org/2000/svg\")), as string->svg does."
  (let* ((root (guard (e (#t (error "svg-validate: not a document read with xml-read" sxml))) (xml-root sxml)))
         (commands 0)
         (count! (lambda (k)
                   (set! commands (+ commands k))
                   (if (> commands %svg-path-commands) (error "svg-validate: more than 65536 path commands in the document")))))
    (if (not (eq? (%svg-local root) 'svg))
        (error "svg-validate: the root must be svg in the SVG namespace (xmlns=\"http://www.w3.org/2000/svg\")" (xml-name root)))
    (let* ((view (xml-attribute root 'viewBox #f))
           (numbers (and view (%svg-numbers view))))
      (if (not view) (%svg-fail root "viewBox is required: it maps the drawing onto the pixels"))
      (if (not (and numbers (= (length numbers) 4) (> (caddr numbers) 0) (> (cadddr numbers) 0)))
          (%svg-fail root "viewBox is four numbers with a positive width and height, not" view))
      (let* ((aspect (%svg-aspect root (xml-attribute root 'preserveAspectRatio "xMidYMid meet")))
             (style (%svg-style root))
             (id (xml-attribute root 'id #f))
             (transform (let ((t (xml-attribute root 'transform #f))) (and t (%svg-transform root t))))
             (children (%svg-nodes root count! (if (assq 'opacity style) 1 0)))
             (fields (append (if id (list (cons 'id id)) '())
                             (if transform (list (cons 'transform transform)) '())
                             (if (null? style) '() (list (cons 'style style))))))
        (append (list 'wdos-svg '(format . 1) (cons 'view-box numbers) aspect)
                ;; The root's own id, transform and style make it a group.
                (if (null? fields) children (list (cons 'g (cons fields children)))))))))

(define (string->svg text)
  "(string->svg text)
The normalized document for SVG text: xml-read with the SVG namespace, then svg-validate."
  (if (not (string? text)) (error "string->svg: expected a string" text))
  (svg-validate (xml-read text %svg-namespaces 'trim)))

(define (svg-load path)
  "(svg-load path)
The normalized document for the SVG file at path, read as string->svg reads text. The file is read whole, up to the XML library's 1048576 characters, and closed on return or unwind."
  (if (not (string? path)) (error "svg-load: expected a path string" path))
  (call-with-input-file path
    (lambda (port)
      (let loop ((parts '()) (size 0))
        (let ((part (read-string 65536 port)))
          (cond ((eof-object? part) (string->svg (apply string-append (reverse parts))))
                ((> (+ size (string-length part)) 1048576) (error "svg-load: more than 1048576 characters" path))
                (else (loop (cons part parts) (+ size (string-length part))))))))))

;;; Rendering: the normalized tree drawn with the raster library (I9).

;; What the root inherits, SVG's initial values.
(define %svg-initial-style
  (list (cons 'fill (color 0 0 0)) '(fill-opacity . 1) '(fill-rule . nonzero)
        '(stroke . none) '(stroke-opacity . 1) '(stroke-width . 1) '(stroke-linejoin . miter)
        '(stroke-linecap . butt) '(stroke-miterlimit . 4) '(visibility . visible)
        '(shape-rendering . auto) (cons 'color (color 0 0 0))))

;; The properties that pass to children; opacity and display do not.
(define %svg-inherited
  '(fill fill-opacity fill-rule stroke stroke-opacity stroke-width stroke-linejoin stroke-linecap
    stroke-miterlimit visibility shape-rendering color))

(define (%svg-field node key default)
  (let ((f (assq key (cadr node)))) (if f (cdr f) default)))
(define (%svg-own node key)
  (let ((s (assq key (%svg-field node 'style '())))) (and s (cdr s))))
(define (%svg-get style key) (cdr (assq key style)))

;; The inherited style with a node's own inherited properties over it.
(define (%svg-cascade inherited node)
  (let loop ((own (%svg-field node 'style '())) (out inherited))
    (cond ((null? own) out)
          ((memq (car (car own)) %svg-inherited) (loop (cdr own) (%svg-put (car own) out)))
          (else (loop (cdr own) out)))))

;; A shape's outline as a raster path, or #f when it draws nothing.
(define (%svg-outline node)
  (let ((f (lambda (key) (%svg-field node key 0))))
    (case (car node)
      ((path) (%svg-field node 'd '()))
      ((rect) (and (> (f 'width) 0) (> (f 'height) 0)
                   (if (assq 'rx (cadr node))
                       (rect-path (f 'x) (f 'y) (f 'width) (f 'height) (f 'rx) (f 'ry))
                       (rect-path (f 'x) (f 'y) (f 'width) (f 'height)))))
      ((circle) (and (> (f 'r) 0) (circle-path (f 'cx) (f 'cy) (f 'r))))
      ((ellipse) (and (> (f 'rx) 0) (> (f 'ry) 0) (ellipse-path (f 'cx) (f 'cy) (f 'rx) (f 'ry))))
      ((line) (list (list 'M (f 'x1) (f 'y1)) (list 'L (f 'x2) (f 'y2))))
      ((polyline polygon)
       ;; Fewer than two points draw nothing, as SVG says.
       (let ((points (%svg-field node 'points '())))
         (and (pair? points) (pair? (cdr points))
              (if (eq? (car node) 'polygon) (polygon-path points) (polyline-path points)))))
      (else #f))))

;; A paint as a color, or #f for none.
(define (%svg-paint-color paint style)
  (cond ((eq? paint 'none) #f)
        ((eq? paint 'current-color) (%svg-get style 'color))
        (else paint)))

;; A shape's fill, then its stroke; extra multiplies both opacities (an
;; element opacity folded in where that is exact: one paint).
(define (%svg-draw-shape! r node m style extra)
  (let ((path (%svg-outline node))
        (crisp (eq? (%svg-get style 'shape-rendering) 'crisp-edges)))
    (if (and path (pair? path) (eq? (%svg-get style 'visibility) 'visible))
        (let ((fill (and (not (eq? (car node) 'line)) (%svg-paint-color (%svg-get style 'fill) style)))
              (stroke (%svg-paint-color (%svg-get style 'stroke) style))
              (width (%svg-get style 'stroke-width)))
          (if fill
              (raster-fill! r path fill 'rule (%svg-get style 'fill-rule) 'transform m
                            'opacity (* extra (%svg-get style 'fill-opacity)) 'crisp crisp))
          (if (and stroke (> width 0))
              (raster-stroke! r path stroke width
                              'join (%svg-get style 'stroke-linejoin) 'cap (%svg-get style 'stroke-linecap)
                              'miter-limit (%svg-get style 'stroke-miterlimit) 'transform m
                              'opacity (* extra (%svg-get style 'stroke-opacity)) 'crisp crisp))))))

;; Draws node onto r. line is #f to draw everything, or the nodes from this
;; one down to the one 'id chose: along it display and visibility are
;; overridden and siblings left out (svg.md, Decision 1).
(define (%svg-draw! r node m inherited line)
  (if (or line (not (eq? (%svg-own node 'display) 'none)))
      (let* ((m (let ((t (%svg-field node 'transform #f))) (if t (transform-multiply m t) m)))
             (style (%svg-cascade inherited node))
             (style (if line (%svg-put '(visibility . visible) style) style))
             (opacity (or (%svg-own node 'opacity) 1))
             (one-paint (and (not (eq? (car node) 'g))
                             (or (eq? (car node) 'line)
                                 (not (%svg-paint-color (%svg-get style 'fill) style))
                                 (not (%svg-paint-color (%svg-get style 'stroke) style))))))
        (cond ((= opacity 0) #f)
              ((or (= opacity 1) one-paint) (%svg-draw-body! r node m style line opacity))
              (else
               ;; Drawn on its own, then blended once: SVG's group opacity.
               (let ((layer (make-raster (raster-width r) (raster-height r))))
                 (%svg-draw-body! layer node m style line 1)
                 (raster-draw! r layer 0 0 opacity)))))))

(define (%svg-draw-body! r node m style line extra)
  (if (eq? (car node) 'g)
      (let ((rest (and line (cdr line))))
        (for-each (lambda (child)
                    (cond ((or (not rest) (null? rest)) (%svg-draw! r child m style #f))
                          ((eq? child (car rest)) (%svg-draw! r child m style rest))))
                  (cddr node)))
      (%svg-draw-shape! r node m style extra)))

;; The nodes from one of nodes down to the one whose id is id, or #f.
(define (%svg-line nodes id)
  (let loop ((n nodes))
    (cond ((null? n) #f)
          ((equal? (%svg-field (car n) 'id #f) id) (list (car n)))
          ((eq? (car (car n)) 'g)
           (let ((below (%svg-line (cddr (car n)) id)))
             (if below (cons (car n) below) (loop (cdr n)))))
          (else (loop (cdr n))))))

;; The viewBox onto width by height pixels, as preserveAspectRatio says.
(define (%svg-viewport view aspect width height)
  (let* ((vx (car view)) (vy (cadr view)) (vw (caddr view)) (vh (cadddr view))
         (sx (/ width vw)) (sy (/ height vh)))
    (if (eq? (cadr aspect) 'none)
        (vector sx 0 0 sy (- (* vx sx)) (- (* vy sy)))
        (let* ((s (if (eq? (cadddr aspect) 'slice) (max sx sy) (min sx sy)))
               (spare-x (- width (* vw s))) (spare-y (- height (* vh s)))
               (ax (case (cadr aspect) ((x-min) 0) ((x-mid) (/ spare-x 2)) (else spare-x)))
               (ay (case (caddr aspect) ((y-min) 0) ((y-mid) (/ spare-y 2)) (else spare-y))))
          (vector s 0 0 s (+ ax (- (* vx s))) (+ ay (- (* vy s))))))))

(define (%svg-document who doc)
  (if (not (and (pair? doc) (eq? (car doc) 'wdos-svg) (list? doc) (>= (length doc) 4)
                (equal? (cadr doc) '(format . 1))))
      (error (string-append who ": not a document svg-validate returned") doc))
  doc)

(define (svg-render doc width height . options)
  "(svg-render doc width height ['id \"name\"] ['view-box x y w h])
A fresh raster of width by height pixels holding the validated document doc drawn by the raster library: its viewBox mapped onto the pixels as preserveAspectRatio says, styles inherited, group opacity composited, crispEdges drawn hard. 'id draws only the element with that id, under its ancestors' transforms and styles, shown even if hidden; 'view-box draws that region instead of the document's. Touches no device."
  (%svg-document "svg-render" doc)
  (let loop ((o options) (id #f) (view #f))
    (cond ((null? o)
           (let* ((r (make-raster width height))
                  (view (or view (cdr (list-ref doc 2))))
                  (m (%svg-viewport view (list-ref doc 3) width height))
                  (nodes (list-tail doc 4))
                  (line (and id (or (%svg-line nodes id) (error "svg-render: no element has the id" id)))))
             (for-each (lambda (node)
                         (cond ((not line) (%svg-draw! r node m %svg-initial-style #f))
                               ((eq? node (car line)) (%svg-draw! r node m %svg-initial-style line))))
                       nodes)
             r))
          ((and (eq? (car o) 'id) (pair? (cdr o)) (string? (cadr o)) (not id))
           (loop (cddr o) (cadr o) view))
          ((and (eq? (car o) 'view-box) (not view) (list? o) (>= (length o) 5)
                (let ((v (list (list-ref o 1) (list-ref o 2) (list-ref o 3) (list-ref o 4))))
                  (and (let ok ((v v)) (or (null? v) (and (real? (car v)) (finite? (car v)) (ok (cdr v)))))
                       (> (list-ref o 3) 0) (> (list-ref o 4) 0))))
           (loop (list-tail o 5) id (list (list-ref o 1) (list-ref o 2) (list-ref o 3) (list-ref o 4))))
          (else (error "svg-render: options are 'id \"name\" and 'view-box x y width height, each once" options)))))

(define (svg->image doc width height . options)
  "(svg->image doc width height ['id \"name\"] ['view-box x y w h])
An owned image of svg-render's raster, for draw-image, sprites and tile sets; release it with release-image!."
  (raster->image (apply svg-render (append (list doc width height) options))))
