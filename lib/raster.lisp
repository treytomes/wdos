;;; raster.lisp -- drawing into pixel buffers in Lisp: (require 'raster)
;;;
;;; docs/raster.md, Part 2, is the design (TODO.md, Track I, I6). A raster is
;;; a plain record holding its size and a bytevector of premultiplied RGBA
;;; bytes, so it saves in a session image like any data; raster->image turns
;;; it into an image (rgba->image) for draw-image, sprites and tile sets.
;;;
;;; Paths are lists of absolute commands, (M x y) (L x y) (Q x1 y1 x y)
;;; (C x1 y1 x2 y2 x y) (A rx ry rotation large-arc sweep x y) (Z). They are
;;; transformed, then flattened to segments within 1/8 of a pixel, and filled
;;; by scanlines with 16 samples a pixel (4x4) or one ('crisp #t), with the
;;; nonzero or even-odd rule, compositing source-over in premultiplied sRGB.
;;; Without rotations, skews or arcs the arithmetic is the same IEEE binary64
;;; in both evaluators, so the pixels are exactly equal; sin, cos and atan may
;;; round differently, so with them a channel may differ by one.
;;;
;;; A library (specs/27-namespaces.md): (require 'raster) brings these names
;;; in; each is also raster:name everywhere, and the names not exported are
;;; private.

(library raster
  (export make-raster raster? raster-width raster-height raster-pixel raster-clear!
          raster-rgba raster->image raster-draw! raster-fill! raster-stroke!
          rect-path circle-path ellipse-path polyline-path polygon-path path-append
          transform-identity transform-translate transform-scale transform-rotate
          transform-skew-x transform-skew-y transform-multiply transform-point))

(define %raster-axis 4096)
(define %raster-pixels 4194304)
(define %raster-commands 65536)
(define %raster-vertices 262144)
(define %raster-tolerance 0.125)

(define-record-type <raster>
  (%raster-make width height data)
  %raster?
  (width %raster-w)
  (height %raster-h)
  (data %raster-data))

;; The record's own procedures have no documentation strings, so the public
;; ones below wrap them.
(define (raster? value)
  "(raster? value)
Whether value is a raster made by make-raster."
  (%raster? value))
(define (%raster who value)
  (if (not (%raster? value)) (error (string-append who ": not a raster") value))
  value)
(define (raster-width r)
  "(raster-width raster)
The raster's width in pixels."
  (%raster-w (%raster "raster-width" r)))
(define (raster-height r)
  "(raster-height raster)
The raster's height in pixels."
  (%raster-h (%raster "raster-height" r)))

(define (%raster-round x) (exact (floor (+ x 0.5))))
(define (%raster-real? v) (and (real? v) (finite? v)))
(define (%raster-number who v)
  (if (not (%raster-real? v)) (error (string-append who ": expected a finite real number") v))
  (inexact v))
(define (%raster-color who c)
  (if (not (color? c)) (error (string-append who ": expected a color") c))
  c)

;; Premultiplied bytes for a straight color: (r g b a) scaled by a/255.
(define (%raster-premultiplied c)
  (let ((a (color-alpha c)))
    (list (%raster-round (/ (* (color-red c) a) 255.))
          (%raster-round (/ (* (color-green c) a) 255.))
          (%raster-round (/ (* (color-blue c) a) 255.))
          a)))
(define (%raster-fill-bytes! data p)
  (let ((n (bytevector-length data)) (r (car p)) (g (cadr p)) (b (caddr p)) (a (cadddr p)))
    (do ((k 0 (+ k 4))) ((= k n))
      (bytevector-u8-set! data k r)
      (bytevector-u8-set! data (+ k 1) g)
      (bytevector-u8-set! data (+ k 2) b)
      (bytevector-u8-set! data (+ k 3) a))))

(define (make-raster width height . color)
  "(make-raster width height [color])
A fresh raster of width by height pixels, transparent, or filled with color. At most 4096 pixels on each side and 4194304 in all."
  (if (not (and (exact-integer? width) (exact-integer? height)
                (<= 1 width %raster-axis) (<= 1 height %raster-axis)
                (<= (* width height) %raster-pixels)))
      (error "make-raster: at most 4096 pixels on each side and 4194304 in all" width height))
  (if (and (pair? color) (pair? (cdr color))) (error "make-raster: too many arguments"))
  (let ((data (make-bytevector (* width height 4) 0)))
    (if (pair? color) (%raster-fill-bytes! data (%raster-premultiplied (%raster-color "make-raster" (car color)))))
    (%raster-make width height data)))

(define (raster-clear! r . color)
  "(raster-clear! raster [color])
Replaces every pixel with color, or with transparent."
  (%raster "raster-clear!" r)
  (if (and (pair? color) (pair? (cdr color))) (error "raster-clear!: too many arguments"))
  (%raster-fill-bytes! (%raster-data r)
                       (if (pair? color) (%raster-premultiplied (%raster-color "raster-clear!" (car color))) '(0 0 0 0))))

;; Straight channel from a premultiplied one.
(define (%raster-straight c a) (if (= a 0) 0 (min 255 (%raster-round (/ (* c 255.) a)))))

(define (raster-pixel r x y)
  "(raster-pixel raster x y)
A fresh color for the pixel at x, y, straight alpha, or #f outside the raster."
  (%raster "raster-pixel" r)
  (if (not (and (exact-integer? x) (exact-integer? y))) (error "raster-pixel: expected exact integer coordinates" x y))
  (if (and (>= x 0) (>= y 0) (< x (%raster-w r)) (< y (%raster-h r)))
      (let* ((data (%raster-data r)) (k (* 4 (+ x (* y (%raster-w r))))) (a (bytevector-u8-ref data (+ k 3))))
        (color (%raster-straight (bytevector-u8-ref data k) a)
               (%raster-straight (bytevector-u8-ref data (+ k 1)) a)
               (%raster-straight (bytevector-u8-ref data (+ k 2)) a)
               a))
      #f))

(define (raster-rgba r)
  "(raster-rgba raster)
A fresh bytevector of the raster's pixels as straight-alpha RGBA, four bytes a pixel, row by row from the top left: what rgba->image takes."
  (%raster "raster-rgba" r)
  (let* ((data (%raster-data r)) (n (bytevector-length data)) (out (make-bytevector n 0)))
    (do ((k 0 (+ k 4))) ((= k n) out)
      (let ((a (bytevector-u8-ref data (+ k 3))))
         (if (= a 255)
             (begin
               ;; Opaque premultiplied channels are already straight channels.
               (bytevector-u8-set! out k (bytevector-u8-ref data k))
               (bytevector-u8-set! out (+ k 1) (bytevector-u8-ref data (+ k 1)))
               (bytevector-u8-set! out (+ k 2) (bytevector-u8-ref data (+ k 2)))
               (bytevector-u8-set! out (+ k 3) 255))
         (if (> a 0)
            (begin
              (bytevector-u8-set! out k (%raster-straight (bytevector-u8-ref data k) a))
              (bytevector-u8-set! out (+ k 1) (%raster-straight (bytevector-u8-ref data (+ k 1)) a))
              (bytevector-u8-set! out (+ k 2) (%raster-straight (bytevector-u8-ref data (+ k 2)) a))
               (bytevector-u8-set! out (+ k 3) a))))))))

(define (raster->image r)
  "(raster->image raster)
An owned image of the raster's pixels, for draw-image, sprites and tile sets: rgba->image of raster-rgba. Release it with release-image!; the raster is unchanged."
  (%raster "raster->image" r)
  (rgba->image (%raster-w r) (%raster-h r) (raster-rgba r)))

(define (%raster-opacity who rest)
  (cond ((null? rest) 1.)
        ((pair? (cdr rest)) (error (string-append who ": too many arguments")))
        ((and (%raster-real? (car rest)) (<= 0 (car rest) 1)) (inexact (car rest)))
        (else (error (string-append who ": opacity must be a real from 0 to 1") (car rest)))))

(define (raster-draw! dest src x y . opacity)
  "(raster-draw! dest src x y [opacity])
Composites the raster src onto dest with its top left at x, y, source-over, its alpha multiplied by opacity (0 to 1, default 1). The parts outside dest are left out."
  (%raster "raster-draw!" dest)
  (%raster "raster-draw!" src)
  (if (not (and (exact-integer? x) (exact-integer? y))) (error "raster-draw!: expected exact integer coordinates" x y))
  (let* ((o (%raster-opacity "raster-draw!" opacity))
         (dw (%raster-w dest)) (dh (%raster-h dest)) (sw (%raster-w src)) (sh (%raster-h src))
         (dd (%raster-data dest)) (sd (%raster-data src))
         (x0 (max 0 x)) (y0 (max 0 y)) (x1 (min dw (+ x sw))) (y1 (min dh (+ y sh))))
    (do ((py y0 (+ py 1))) ((>= py y1))
      (do ((px x0 (+ px 1))) ((>= px x1))
        (let* ((s (* 4 (+ (- px x) (* (- py y) sw))))
               (sa (* (bytevector-u8-ref sd (+ s 3)) o)))
          (if (> sa 0)
              (let ((d (* 4 (+ px (* py dw)))) (keep (- 1 (/ sa 255.))))
                (do ((c 0 (+ c 1))) ((= c 4))
                  (bytevector-u8-set! dd (+ d c)
                    (min 255 (%raster-round (+ (* (bytevector-u8-ref sd (+ s c)) o)
                                               (* (bytevector-u8-ref dd (+ d c)) keep)))))))))))))

;;; Transforms: SVG's #(a b c d e f), mapping (x, y) to (ax+cy+e, bx+dy+f).

(define (%raster-transform who m)
  (if (not (and (vector? m) (= (vector-length m) 6)
                (let ok ((k 0)) (or (= k 6) (and (%raster-real? (vector-ref m k)) (ok (+ k 1)))))))
      (error (string-append who ": a transform is a vector of six finite reals") m))
  m)
(define (transform-identity)
  "(transform-identity)
The transform that changes nothing, #(1 0 0 1 0 0)."
  (vector 1 0 0 1 0 0))
(define (transform-multiply p q)
  "(transform-multiply a b)
The transform that applies b, then a: the matrix product a times b."
  (%raster-transform "transform-multiply" p)
  (%raster-transform "transform-multiply" q)
  (let ((a (vector-ref p 0)) (b (vector-ref p 1)) (c (vector-ref p 2))
        (d (vector-ref p 3)) (e (vector-ref p 4)) (f (vector-ref p 5))
        (a2 (vector-ref q 0)) (b2 (vector-ref q 1)) (c2 (vector-ref q 2))
        (d2 (vector-ref q 3)) (e2 (vector-ref q 4)) (f2 (vector-ref q 5)))
    (vector (+ (* a a2) (* c b2)) (+ (* b a2) (* d b2))
            (+ (* a c2) (* c d2)) (+ (* b c2) (* d d2))
            (+ (* a e2) (* c f2) e) (+ (* b e2) (* d f2) f))))
(define (transform-translate m tx ty)
  "(transform-translate m tx ty)
m, then a move by tx, ty in m's coordinates, as SVG's translate()."
  (transform-multiply m (vector 1 0 0 1 (%raster-number "transform-translate" tx) (%raster-number "transform-translate" ty))))
(define (transform-scale m sx . sy)
  "(transform-scale m sx [sy])
m, then a scale by sx and sy (sy defaults to sx), as SVG's scale()."
  (let* ((sx (%raster-number "transform-scale" sx))
         (sy (if (pair? sy) (%raster-number "transform-scale" (car sy)) sx)))
    (transform-multiply m (vector sx 0 0 sy 0 0))))
(define (%raster-radians degrees) (* (inexact degrees) (/ (* 4 (atan 1)) 180)))
(define (transform-rotate m degrees . centre)
  "(transform-rotate m degrees [cx cy])
m, then a rotation by degrees about the origin or cx, cy, clockwise on the screen because y grows down, as SVG's rotate()."
  (let* ((t (%raster-radians (%raster-number "transform-rotate" degrees)))
         (cs (cos t)) (sn (sin t))
         (r (vector cs sn (- sn) cs 0 0)))
    (cond ((null? centre) (transform-multiply m r))
          ((and (pair? (cdr centre)) (null? (cddr centre)))
           (let ((cx (%raster-number "transform-rotate" (car centre)))
                 (cy (%raster-number "transform-rotate" (cadr centre))))
             (transform-multiply (transform-multiply (transform-translate m cx cy) r)
                                 (vector 1 0 0 1 (- cx) (- cy)))))
          (else (error "transform-rotate: a centre is two numbers, cx and cy")))))
(define (transform-skew-x m degrees)
  "(transform-skew-x m degrees)
m, then a horizontal skew by degrees, as SVG's skewX()."
  (transform-multiply m (vector 1 0 (tan (%raster-radians (%raster-number "transform-skew-x" degrees))) 1 0 0)))
(define (transform-skew-y m degrees)
  "(transform-skew-y m degrees)
m, then a vertical skew by degrees, as SVG's skewY()."
  (transform-multiply m (vector 1 (tan (%raster-radians (%raster-number "transform-skew-y" degrees))) 0 1 0 0)))
(define (transform-point m x y)
  "(transform-point m x y)
The point x, y moved by the transform m, as a list (x y)."
  (%raster-transform "transform-point" m)
  (let ((x (%raster-number "transform-point" x)) (y (%raster-number "transform-point" y)))
    (list (+ (* (vector-ref m 0) x) (* (vector-ref m 2) y) (vector-ref m 4))
          (+ (* (vector-ref m 1) x) (* (vector-ref m 3) y) (vector-ref m 5)))))

;;; Path builders.

(define (%raster-points who points)
  (let ((points (if (vector? points) (vector->list points) points)))
    (if (not (list? points)) (error (string-append who ": expected a list of points") points))
    (map (lambda (p)
           (let ((p (if (vector? p) (vector->list p) p)))
             (if (not (and (list? p) (= (length p) 2) (%raster-real? (car p)) (%raster-real? (cadr p))))
                 (error (string-append who ": a point is (x y)") p))
             p))
         points)))
(define (%raster-polyline who points)
  (let ((points (%raster-points who points)))
    (if (null? points) '()
        (cons (cons 'M (car points)) (map (lambda (p) (cons 'L p)) (cdr points))))))
(define (polyline-path points)
  "(polyline-path points)
A path through points, a list of (x y), unclosed: (M ...) then (L ...) for each further point."
  (%raster-polyline "polyline-path" points))
(define (polygon-path points)
  "(polygon-path points)
A closed path through points, a list of (x y): polyline-path's, then (Z)."
  (let ((open (%raster-polyline "polygon-path" points)))
    (if (null? open) '() (append open (list '(Z))))))
(define (rect-path x y w h . radii)
  "(rect-path x y w h [rx [ry]])
A rectangle's path from x, y, w wide and h high, clockwise, with corners rounded by rx and ry as SVG's rect: one radius serves for both, and each is at most half the side. A zero width or height is the empty path."
  (for-each (lambda (v) (%raster-number "rect-path" v)) (append (list x y w h) radii))
  (if (or (< w 0) (< h 0)) (error "rect-path: a negative width or height" w h))
  (if (> (length radii) 2) (error "rect-path: too many arguments"))
  (let* ((rx (cond ((pair? radii) (car radii)) (else 0)))
         (ry (cond ((and (pair? radii) (pair? (cdr radii))) (cadr radii)) ((pair? radii) rx) (else 0)))
         (rx (min (abs rx) (/ w 2))) (ry (min (abs ry) (/ h 2))))
    (cond ((or (= w 0) (= h 0)) '())
          ((or (= rx 0) (= ry 0))
           (list (list 'M x y) (list 'L (+ x w) y) (list 'L (+ x w) (+ y h)) (list 'L x (+ y h)) '(Z)))
          (else
           (list (list 'M (+ x rx) y)
                 (list 'L (- (+ x w) rx) y) (list 'A rx ry 0 0 1 (+ x w) (+ y ry))
                 (list 'L (+ x w) (- (+ y h) ry)) (list 'A rx ry 0 0 1 (- (+ x w) rx) (+ y h))
                 (list 'L (+ x rx) (+ y h)) (list 'A rx ry 0 0 1 x (- (+ y h) ry))
                 (list 'L x (+ y ry)) (list 'A rx ry 0 0 1 (+ x rx) y)
                 '(Z))))))
(define (ellipse-path cx cy rx ry)
  "(ellipse-path cx cy rx ry)
An ellipse's path around cx, cy, clockwise from its right-hand point, as two arcs. A zero radius is the empty path."
  (for-each (lambda (v) (%raster-number "ellipse-path" v)) (list cx cy rx ry))
  (if (or (< rx 0) (< ry 0)) (error "ellipse-path: a negative radius" rx ry))
  (if (or (= rx 0) (= ry 0))
      '()
      (list (list 'M (+ cx rx) cy) (list 'A rx ry 0 1 1 (- cx rx) cy) (list 'A rx ry 0 1 1 (+ cx rx) cy) '(Z))))
(define (circle-path cx cy r)
  "(circle-path cx cy r)
A circle's path around cx, cy: ellipse-path with both radii r."
  (ellipse-path cx cy r r))
(define (path-append . paths)
  "(path-append path ...)
One path holding each path's commands in turn."
  (for-each (lambda (p) (if (not (list? p)) (error "path-append: not a path" p))) paths)
  (apply append paths))

;;; Flattening: a path becomes subpaths of device points.

(define (%raster-flag who v)
  (cond ((or (eqv? v 0) (eq? v #f)) #f)
        ((or (eqv? v 1) (eq? v #t)) #t)
        (else (error (string-append who ": an arc flag is 0 or 1") v))))

;; The arc from (x1, y1) as cubic Bezier segments in path units, each
;; (cx1 cy1 cx2 cy2 x y), following SVG's endpoint parameterization (F.6.5).
(define (%raster-arc x1 y1 rx ry degrees large sweep x2 y2)
  (let ((rx (abs rx)) (ry (abs ry)))
    (if (or (= rx 0) (= ry 0))
        (list (list 'L x2 y2))
        (let* ((phi (%raster-radians degrees)) (cs (cos phi)) (sn (sin phi))
               (hx (/ (- x1 x2) 2)) (hy (/ (- y1 y2) 2))
               (x1p (+ (* cs hx) (* sn hy))) (y1p (- (* cs hy) (* sn hx)))
               (lambda2 (+ (/ (* x1p x1p) (* rx rx)) (/ (* y1p y1p) (* ry ry))))
               (rx (if (> lambda2 1) (* rx (sqrt lambda2)) rx))
               (ry (if (> lambda2 1) (* ry (sqrt lambda2)) ry))
               (num (- (* rx rx ry ry) (* rx rx y1p y1p) (* ry ry x1p x1p)))
               (den (+ (* rx rx y1p y1p) (* ry ry x1p x1p)))
               (coef (* (if (eq? large sweep) -1 1) (sqrt (max 0 (/ num den)))))
               (cxp (/ (* coef rx y1p) ry)) (cyp (- (/ (* coef ry x1p) rx)))
               (cx (+ (- (* cs cxp) (* sn cyp)) (/ (+ x1 x2) 2)))
               (cy (+ (* sn cxp) (* cs cyp) (/ (+ y1 y2) 2)))
               (ux (/ (- x1p cxp) rx)) (uy (/ (- y1p cyp) ry))
               (vx (/ (- (- x1p) cxp) rx)) (vy (/ (- (- y1p) cyp) ry))
               (theta1 (atan uy ux))
               (pi (* 4 (atan 1)))
               (delta (let ((d (- (atan vy vx) theta1)))
                        (cond ((and (not sweep) (> d 0)) (- d (* 2 pi)))
                              ((and sweep (< d 0)) (+ d (* 2 pi)))
                              (else d))))
               (count (max 1 (exact (ceiling (- (/ (abs delta) (/ pi 2)) 1e-9)))))
               (step (/ delta count))
               (kappa (* (/ 4. 3.) (tan (/ step 4)))))
          (define (at t)
            (let ((ct (cos t)) (st (sin t)))
              (cons (+ cx (* rx cs ct) (- (* ry sn st)))
                    (+ cy (* rx sn ct) (* ry cs st)))))
          (define (slope t)
            (let ((ct (cos t)) (st (sin t)))
              (cons (- (- (* rx cs st)) (* ry sn ct))
                    (+ (- (* rx sn st)) (* ry cs ct)))))
          (let loop ((k 0) (out '()))
            (if (= k count)
                (reverse out)
                (let* ((t0 (+ theta1 (* k step))) (t1 (+ t0 step))
                       (p0 (at t0)) (p1 (if (= k (- count 1)) (cons x2 y2) (at t1)))
                       (d0 (slope t0)) (d1 (slope t1)))
                  (loop (+ k 1)
                        (cons (list 'C (+ (car p0) (* kappa (car d0))) (+ (cdr p0) (* kappa (cdr d0)))
                                    (- (car p1) (* kappa (car d1))) (- (cdr p1) (* kappa (cdr d1)))
                                    (car p1) (cdr p1))
                              out)))))))))

;; Subpaths of the path under m, each (closed? . points) with points a list
;; of (x . y), curves within tol of the true curve, at most %raster-vertices
;; points in all. A subpath is kept once a command draws: a lone M is not
;; one, and M then Z is one of a single point, which a stroke caps.
(define (%raster-flatten who path m tol)
  (if (not (list? path)) (error (string-append who ": a path is a list of commands") path))
  (if (> (length path) %raster-commands) (error (string-append who ": more than 65536 path commands")))
  (let ((ma (vector-ref m 0)) (mb (vector-ref m 1)) (mc (vector-ref m 2))
        (md (vector-ref m 3)) (me (vector-ref m 4)) (mf (vector-ref m 5))
        (subpaths '()) (points '()) (count 0)
        (px 0.) (py 0.) (sx 0.) (sy 0.) (started #f) (drawn #f))
    (define (device x y) (cons (+ (* ma x) (* mc y) me) (+ (* mb x) (* md y) mf)))
    (define (room! n)
      (set! count (+ count n))
      (if (> count %raster-vertices) (error (string-append who ": more than 262144 vertices once flattened"))))
    (define (emit! p) (room! 1) (set! points (cons p points)))
    (define (finish! closed)
      (if (and drawn (pair? points)) (set! subpaths (cons (cons closed (reverse points)) subpaths)))
      (set! points '())
      (set! drawn #f))
    (define (move! x y)
      (finish! #f)
      (set! px x) (set! py y) (set! sx x) (set! sy y) (set! started #t)
      (emit! (device x y)))
    (define (ensure!)
      ;; A drawing command right after Z starts a new subpath at its start.
      (if (null? points) (emit! (device px py)))
      (set! drawn #t))
    (define (bezier! controls)
      ;; controls: device points p0 .. pn; n segments by Wang's formula.
      (let* ((deg (- (length controls) 1))
             (second (let loop ((c controls) (most 0.))
                       (if (or (null? (cdr c)) (null? (cddr c)))
                           most
                           (let ((dx (+ (- (car (car c)) (* 2 (car (cadr c)))) (car (caddr c))))
                                 (dy (+ (- (cdr (car c)) (* 2 (cdr (cadr c)))) (cdr (caddr c)))))
                             (loop (cdr c) (max most (sqrt (+ (* dx dx) (* dy dy)))))))))
             (n (max 1 (exact (ceiling (sqrt (/ (* deg (- deg 1) second) (* 8 tol))))))))
        (if (> (+ count n) %raster-vertices) (room! n))
        (let ((last (list-ref controls deg)))
          (do ((i 1 (+ i 1))) ((> i n))
            (if (= i n)
                (emit! last)
                (let* ((t (/ (inexact i) n)) (u (- 1 t)))
                  (emit! (if (= deg 2)
                             (let ((a (* u u)) (b (* 2 u t)) (c (* t t))
                                   (p0 (car controls)) (p1 (cadr controls)) (p2 (caddr controls)))
                               (cons (+ (* a (car p0)) (* b (car p1)) (* c (car p2)))
                                     (+ (* a (cdr p0)) (* b (cdr p1)) (* c (cdr p2)))))
                             (let ((a (* u u u)) (b (* 3 u u t)) (c (* 3 u t t)) (d (* t t t))
                                   (p0 (car controls)) (p1 (cadr controls)) (p2 (caddr controls)) (p3 (cadddr controls)))
                               (cons (+ (* a (car p0)) (* b (car p1)) (* c (car p2)) (* d (car p3)))
                                     (+ (* a (cdr p0)) (* b (cdr p1)) (* c (cdr p2)) (* d (cdr p3)))))))))))))
    (define (numbers command k)
      (if (not (and (list? command) (= (length command) (+ k 1))))
          (error (string-append who ": " (symbol->string (car command)) " takes " (number->string k) " numbers") command))
      (map (lambda (v) (%raster-number who v)) (cdr command)))
    (for-each
     (lambda (command)
       (if (not (and (pair? command) (symbol? (car command))))
           (error (string-append who ": not a path command") command))
       (let ((op (car command)))
         (if (and (not started) (not (eq? op 'M)))
             (error (string-append who ": a path starts with M") command))
         (case op
           ((M) (let ((v (numbers command 2))) (move! (car v) (cadr v))))
           ((L) (let ((v (numbers command 2)))
                  (ensure!) (set! px (car v)) (set! py (cadr v)) (emit! (device px py))))
           ((Q) (let ((v (numbers command 4)))
                  (ensure!)
                  (bezier! (list (device px py) (device (car v) (cadr v)) (device (caddr v) (cadddr v))))
                  (set! px (caddr v)) (set! py (cadddr v))))
           ((C) (let ((v (numbers command 6)))
                  (ensure!)
                  (bezier! (list (device px py) (device (list-ref v 0) (list-ref v 1))
                                 (device (list-ref v 2) (list-ref v 3)) (device (list-ref v 4) (list-ref v 5))))
                  (set! px (list-ref v 4)) (set! py (list-ref v 5))))
           ((A) (if (not (and (list? command) (= (length command) 8)))
                    (error (string-append who ": A takes rx ry rotation large-arc sweep x y") command))
                (let ((rx (%raster-number who (list-ref command 1))) (ry (%raster-number who (list-ref command 2)))
                      (rot (%raster-number who (list-ref command 3)))
                      (large (%raster-flag who (list-ref command 4))) (sweep (%raster-flag who (list-ref command 5)))
                      (x (%raster-number who (list-ref command 6))) (y (%raster-number who (list-ref command 7))))
                  (ensure!)
                  (if (not (and (= x px) (= y py)))
                      (for-each (lambda (piece)
                                  (if (eq? (car piece) 'L)
                                      (emit! (device x y))
                                      (let ((v (cdr piece)))
                                        (bezier! (list (device px py) (device (list-ref v 0) (list-ref v 1))
                                                       (device (list-ref v 2) (list-ref v 3)) (device (list-ref v 4) (list-ref v 5))))
                                        (set! px (list-ref v 4)) (set! py (list-ref v 5)))))
                                (%raster-arc px py rx ry rot large sweep x y)))
                  (set! px x) (set! py y)))
           ((Z) (if (not (and (list? command) (null? (cdr command)))) (error (string-append who ": Z takes no numbers") command))
                (ensure!) (finish! #t) (set! px sx) (set! py sy))
           (else (error (string-append who ": not a path command") command)))))
     path)
    (finish! #f)
    (reverse subpaths)))

;; What a fill needs of the subpaths: their points, where there are two or more.
(define (%raster-areas subpaths)
  (let loop ((s subpaths) (out '()))
    (cond ((null? s) (reverse out))
          ((pair? (cddr (car s))) (loop (cdr s) (cons (cdr (car s)) out)))
          (else (loop (cdr s) out)))))

;;; Filling: scanlines through sample rows, coverage counted per pixel.

;; Edges #(x0 y0 x1 y1 dir dxdy) with y0 < y1, sorted by y0.
(define (%raster-edges subpaths)
  (let loop ((s subpaths) (out '()))
    (if (null? s)
        (list->vector (sort out (lambda (a b) (< (vector-ref a 1) (vector-ref b 1)))))
        (let ((first (car (car s))))
          (let walk ((p (car s)) (out out))
            (let* ((a (car p)) (b (if (null? (cdr p)) first (cadr p)))
                   (out (cond ((= (cdr a) (cdr b)) out)
                              ((< (cdr a) (cdr b))
                               (cons (vector (car a) (cdr a) (car b) (cdr b) 1
                                             (/ (- (car b) (car a)) (- (cdr b) (cdr a)))) out))
                              (else
                               (cons (vector (car b) (cdr b) (car a) (cdr a) -1
                                             (/ (- (car a) (car b)) (- (cdr a) (cdr b)))) out)))))
              (if (null? (cdr p)) (loop (cdr s) out) (walk (cdr p) out))))))))

(define (%raster-insert crossing sorted)
  (if (or (null? sorted) (< (car crossing) (car (car sorted))))
      (cons crossing sorted)
      (cons (car sorted) (%raster-insert crossing (cdr sorted)))))

(define (%raster-cover! r edges evenodd? crisp? color alpha)
  (let* ((w (%raster-w r)) (h (%raster-h r)) (data (%raster-data r))
         (n (vector-length edges))
         (red (inexact (color-red color))) (green (inexact (color-green color))) (blue (inexact (color-blue color)))
         (ri (color-red color)) (gi (color-green color)) (bi (color-blue color))
         (samples (if crisp? 1 4)) (columns (* w samples))
         ;; counts: samples in a pixel an edge passes through; runs: a
         ;; difference array of whole-pixel spans, summed along the row, so a
         ;; sample row costs its crossings, not its width.
         (counts (make-vector w 0))
         (runs (make-vector (+ w 1) 0))
         (top (if (= n 0) h (max 0 (exact (floor (vector-ref (vector-ref edges 0) 1))))))
         (bottom (if (= n 0) 0
                     (let loop ((k 1) (most (vector-ref (vector-ref edges 0) 3)))
                       (if (= k n) (min h (exact (ceiling most)))
                           (loop (+ k 1) (max most (vector-ref (vector-ref edges k) 3))))))))
    (define (span! xa xb)
      ;; Sample columns s with (s + 1/2)/samples in [xa, xb).
      (let ((s0 (max 0 (exact (ceiling (- (* xa samples) 0.5)))))
            (s1 (min (- columns 1) (- (exact (ceiling (- (* xb samples) 0.5))) 1))))
        (if (<= s0 s1)
            (let ((p0 (quotient s0 samples)) (p1 (quotient s1 samples)))
              (if (= p0 p1)
                  (vector-set! counts p0 (+ (vector-ref counts p0) (+ (- s1 s0) 1)))
                  (begin
                    (vector-set! counts p0 (+ (vector-ref counts p0) (- samples (remainder s0 samples))))
                    (if (< (+ p0 1) p1)
                        (begin
                          (vector-set! runs (+ p0 1) (+ (vector-ref runs (+ p0 1)) samples))
                          (vector-set! runs p1 (- (vector-ref runs p1) samples))))
                    (vector-set! counts p1 (+ (vector-ref counts p1) (+ (remainder s1 samples) 1)))))))))
    (let rows ((py top) (next 0) (active '()))
      (if (< py bottom)
          (let samples-loop ((j 0) (next next) (active active) (left w) (right -1))
            (if (< j samples)
                (let* ((ys (+ py (/ (+ j 0.5) samples)))
                       ;; Edges starting at or above ys join; those ending at or above leave.
                       (joined (let add ((k next) (out active))
                                 (if (and (< k n) (<= (vector-ref (vector-ref edges k) 1) ys))
                                     (add (+ k 1) (cons (vector-ref edges k) out))
                                     (cons k out))))
                       (next (car joined))
                       (active (let keep ((a (cdr joined)) (out '()))
                                 (cond ((null? a) out)
                                       ((> (vector-ref (car a) 3) ys) (keep (cdr a) (cons (car a) out)))
                                       (else (keep (cdr a) out)))))
                       (crossings (let cross ((a active) (out '()))
                                    (if (null? a) out
                                        (let ((e (car a)))
                                          (cross (cdr a)
                                                 (%raster-insert (cons (+ (vector-ref e 0) (* (- ys (vector-ref e 1)) (vector-ref e 5)))
                                                                       (vector-ref e 4))
                                                                 out)))))))
                  (let walk ((c crossings) (winding 0) (from 0.) (left left) (right right))
                    (if (null? c)
                        (samples-loop (+ j 1) next active left right)
                        (let* ((x (car (car c)))
                               (inside? (if evenodd? (odd? winding) (not (= winding 0))))
                               (winding (+ winding (cdr (car c)))))
                          (if (and inside? (< from x))
                              (begin
                                (span! from x)
                                (walk (cdr c) winding x
                                      (min left (max 0 (exact (floor from))))
                                      (max right (min (- w 1) (exact (floor x))))))
                              (walk (cdr c) winding x left right))))))
                ;; Composite the row's covered pixels, then clear their counts.
                (begin
                  (do ((px left (+ px 1)) (run 0)) ((> px right) (if (<= left right) (vector-set! runs (+ right 1) 0)))
                    (set! run (+ run (vector-ref runs px)))
                    (vector-set! runs px 0)
                    (let ((k (+ run (vector-ref counts px))))
                      (vector-set! counts px 0)
                      (if (> k 0)
                          (let ((sa (if crisp? alpha (/ (* alpha k) 16)))
                                (at (* 4 (+ px (* py w)))))
                            (if (= sa 1)
                                ;; Opaque and fully covered: the color itself, as the blend gives.
                                (begin
                                  (bytevector-u8-set! data at ri)
                                  (bytevector-u8-set! data (+ at 1) gi)
                                  (bytevector-u8-set! data (+ at 2) bi)
                                  (bytevector-u8-set! data (+ at 3) 255))
                                (let ((keep (- 1 sa)))
                                  (bytevector-u8-set! data at (%raster-round (+ (* red sa) (* (bytevector-u8-ref data at) keep))))
                                  (bytevector-u8-set! data (+ at 1) (%raster-round (+ (* green sa) (* (bytevector-u8-ref data (+ at 1)) keep))))
                                  (bytevector-u8-set! data (+ at 2) (%raster-round (+ (* blue sa) (* (bytevector-u8-ref data (+ at 2)) keep))))
                                  (bytevector-u8-set! data (+ at 3) (%raster-round (+ (* 255 sa) (* (bytevector-u8-ref data (+ at 3)) keep))))))))))
                  (rows (+ py 1) next active))))))))

;; The keyword-style options after a drawing call's required arguments.
(define (%raster-options who options allowed)
  (let loop ((o options) (out '()))
    (cond ((null? o) out)
          ((not (and (pair? o) (symbol? (car o)) (pair? (cdr o))))
           (error (string-append who ": options are name and value pairs") options))
          ((not (memq (car o) allowed)) (error (string-append who ": unknown option") (car o)))
          ((assq (car o) out) (error (string-append who ": an option given twice") (car o)))
          (else (loop (cddr o) (cons (cons (car o) (cadr o)) out))))))
(define (%raster-option options name default) (let ((o (assq name options))) (if o (cdr o) default)))

(define (raster-fill! r path color . options)
  "(raster-fill! raster path color ['rule 'nonzero] ['transform m] ['opacity o] ['crisp #t])
Fills path's inside with color, source-over. rule is nonzero, the default, or evenodd; transform maps path units to pixels; opacity, 0 to 1, multiplies the color's alpha; crisp takes one sample a pixel instead of 16, for hard pixel-art edges. Every argument is checked before anything is drawn."
  (%raster "raster-fill!" r)
  (%raster-color "raster-fill!" color)
  (let* ((options (%raster-options "raster-fill!" options '(rule transform opacity crisp)))
         (rule (%raster-option options 'rule 'nonzero))
         (m (%raster-transform "raster-fill!" (%raster-option options 'transform (transform-identity))))
         (opacity (%raster-opacity "raster-fill!" (list (%raster-option options 'opacity 1))))
         (crisp (%raster-option options 'crisp #f)))
    (if (not (memq rule '(nonzero evenodd))) (error "raster-fill!: rule is nonzero or evenodd" rule))
    (if (not (boolean? crisp)) (error "raster-fill!: crisp is #t or #f" crisp))
    (let ((edges (%raster-edges (%raster-areas (%raster-flatten "raster-fill!" path (vector-map inexact m) %raster-tolerance))))
          (alpha (* (/ (color-alpha color) 255.) opacity)))
      (if (> alpha 0)
          (%raster-cover! r edges (eq? rule 'evenodd) crisp color alpha)))))

;;; Strokes: an outline built in path units from the path flattened there,
;;; each segment a rectangle, each join and cap its own piece, every piece
;;; then transformed, turned the same way round and filled in one nonzero
;;; pass, so where pieces overlap a pixel is painted once.

;; A circle as points, with no sin or cos: the rational parametrization
;; ((1-t^2)/(1+t^2), 2t/(1+t^2)) for t from 0 to 1 is a quarter circle, and
;; the other quarters are its turns. The steps are widest at t = 0, 2/n
;; radians, so n = ceil(sqrt(r / 2tol)) keeps each chord within tol.
(define (%raster-circle cx cy r tol)
  (let* ((n (max 2 (exact (ceiling (sqrt (/ r (* 2 tol)))))))
         (quarter (let loop ((j (- n 1)) (out '()))
                    (if (< j 0) out
                        (let* ((t (/ (inexact j) n)) (q (+ 1 (* t t))))
                          (loop (- j 1) (cons (cons (* r (/ (- 1 (* t t)) q)) (* r (/ (* 2 t) q))) out)))))))
    (append (map (lambda (p) (cons (+ cx (car p)) (+ cy (cdr p)))) quarter)
            (map (lambda (p) (cons (- cx (cdr p)) (+ cy (car p)))) quarter)
            (map (lambda (p) (cons (- cx (car p)) (- cy (cdr p)))) quarter)
            (map (lambda (p) (cons (+ cx (cdr p)) (- cy (car p)))) quarter))))

;; Points with neighbours that coincide taken out; for a closed subpath, also
;; a last point back on the first.
(define (%raster-distinct points closed)
  (let loop ((p points) (out '()))
    (cond ((null? p)
           (let ((out (reverse out)))
             (if (and closed (pair? out) (pair? (cdr out))
                      (let ((last (list-ref out (- (length out) 1))))
                        (and (= (car last) (car (car out))) (= (cdr last) (cdr (car out))))))
                 (reverse (cdr (reverse out)))
                 out)))
          ((and (pair? out) (= (car (car p)) (car (car out))) (= (cdr (car p)) (cdr (car out))))
           (loop (cdr p) out))
          (else (loop (cdr p) (cons (car p) out))))))

;; The unit direction from a to b.
(define (%raster-direction a b)
  (let* ((dx (- (car b) (car a))) (dy (- (cdr b) (cdr a))) (l (sqrt (+ (* dx dx) (* dy dy)))))
    (cons (/ dx l) (/ dy l))))
(define (%raster-at p d k) (cons (+ (car p) (* k (car d))) (+ (cdr p) (* k (cdr d)))))

;; The pieces of one subpath's stroke, as lists of points in path units.
;; room is how many more points the stroke may have; the result is
;; (pieces . points they hold).
(define (%raster-stroke-pieces closed points hw join cap limit tol room)
  (let* ((points (%raster-distinct points closed)) (n (length points)) (pieces '()) (count 0))
    (define (add! piece)
      (set! count (+ count (length piece)))
      (if (> count room) (error "raster-stroke!: more than 262144 vertices once outlined"))
      (set! pieces (cons piece pieces)))
    (define (normal d) (cons (- (cdr d)) (car d)))
    (define (segment! a b)
      (let* ((d (%raster-direction a b)) (nm (normal d)))
        (add! (list (%raster-at a nm hw) (%raster-at b nm hw) (%raster-at b nm (- hw)) (%raster-at a nm (- hw))))))
    (define (join! a b c)
      (let* ((d1 (%raster-direction a b)) (d2 (%raster-direction b c))
             (cross (- (* (car d1) (cdr d2)) (* (cdr d1) (car d2))))
             (dot (+ (* (car d1) (car d2)) (* (cdr d1) (cdr d2)))))
        (cond ((eq? join 'round) (add! (%raster-circle (car b) (cdr b) hw tol)))
              ((and (= cross 0) (> dot 0)) #f)
              (else
               ;; The outer corner is on the side away from the turn.
               (let* ((s (if (> cross 0) (- hw) hw))
                      (n1 (normal d1)) (n2 (normal d2))
                      (p1 (%raster-at b n1 s)) (p2 (%raster-at b n2 s)))
                 (if (and (eq? join 'miter) (> (+ 1 dot) 0) (<= (/ 1 (sqrt (/ (+ 1 dot) 2))) limit))
                     (let ((k (/ s (+ 1 dot))))
                       (add! (list b p1 (cons (+ (car b) (* k (+ (car n1) (car n2))))
                                              (+ (cdr b) (* k (+ (cdr n1) (cdr n2)))))
                                   p2)))
                     (add! (list b p1 p2))))))))
    (define (cap! p d)
      ;; d points out of the line, away from it.
      (let ((nm (normal d)))
        (case cap
          ((round) (add! (%raster-circle (car p) (cdr p) hw tol)))
          ((square) (add! (list (%raster-at p nm hw) (%raster-at (%raster-at p nm hw) d hw)
                                (%raster-at (%raster-at p nm (- hw)) d hw) (%raster-at p nm (- hw)))))
          (else #f))))
    (cond ((= n 1)
           ;; A subpath of no length: a round cap is a dot, a square one a
           ;; square along x, as SVG draws them; butt draws nothing.
           (cap! (car points) '(1. . 0.))
           (cap! (car points) '(-1. . 0.)))
          (else
           (let ((v (list->vector points)))
             (do ((i 0 (+ i 1))) ((= i (- n 1)))
               (segment! (vector-ref v i) (vector-ref v (+ i 1))))
             (if closed
                 (begin
                   (segment! (vector-ref v (- n 1)) (vector-ref v 0))
                   (if (> n 2)
                       (do ((i 0 (+ i 1))) ((= i n))
                         (join! (vector-ref v (modulo (- i 1) n)) (vector-ref v i) (vector-ref v (modulo (+ i 1) n))))))
                 (begin
                   (do ((i 1 (+ i 1))) ((>= i (- n 1)))
                     (join! (vector-ref v (- i 1)) (vector-ref v i) (vector-ref v (+ i 1))))
                   (cap! (vector-ref v 0) (%raster-direction (vector-ref v 1) (vector-ref v 0)))
                   (cap! (vector-ref v (- n 1)) (%raster-direction (vector-ref v (- n 2)) (vector-ref v (- n 1)))))))))
    (cons pieces count)))

;; A piece moved by m and turned so its signed area is positive, or #f when
;; it has none.
(define (%raster-oriented piece m)
  (let* ((a (vector-ref m 0)) (b (vector-ref m 1)) (c (vector-ref m 2))
         (d (vector-ref m 3)) (e (vector-ref m 4)) (f (vector-ref m 5))
         (moved (map (lambda (p) (cons (+ (* a (car p)) (* c (cdr p)) e) (+ (* b (car p)) (* d (cdr p)) f))) piece))
         (area (let loop ((p moved) (sum 0.))
                 (if (null? p) sum
                     (let ((q (if (null? (cdr p)) (car moved) (cadr p))))
                       (loop (cdr p) (+ sum (- (* (car (car p)) (cdr q)) (* (car q) (cdr (car p)))))))))))
    (cond ((> area 0) moved)
          ((< area 0) (reverse moved))
          (else #f))))

(define (raster-stroke! r path color width . options)
  "(raster-stroke! raster path color width ['join 'miter] ['cap 'butt] ['miter-limit 4] ['transform m] ['opacity o] ['crisp #t])
Paints a line width wide along path, centred on it, source-over. join, where segments meet, is miter (the default), round or bevel, and a miter longer than miter-limit (at least 1, default 4) times the width becomes a bevel, as SVG's; cap, at the ends of an open subpath, is butt (the default), round or square. width is in path units, so the transform scales it with the shape. opacity and crisp are as for raster-fill!. Where the line overlaps itself it is painted once. Every argument is checked before anything is drawn."
  (%raster "raster-stroke!" r)
  (%raster-color "raster-stroke!" color)
  (if (not (and (%raster-real? width) (>= width 0))) (error "raster-stroke!: width must be a finite real of at least 0" width))
  (let* ((options (%raster-options "raster-stroke!" options '(join cap miter-limit transform opacity crisp)))
         (join (%raster-option options 'join 'miter))
         (cap (%raster-option options 'cap 'butt))
         (limit (%raster-option options 'miter-limit 4))
         (m (vector-map inexact (%raster-transform "raster-stroke!" (%raster-option options 'transform (transform-identity)))))
         (opacity (%raster-opacity "raster-stroke!" (list (%raster-option options 'opacity 1))))
         (crisp (%raster-option options 'crisp #f)))
    (if (not (memq join '(miter round bevel))) (error "raster-stroke!: join is miter, round or bevel" join))
    (if (not (memq cap '(butt round square))) (error "raster-stroke!: cap is butt, round or square" cap))
    (if (not (and (%raster-real? limit) (>= limit 1))) (error "raster-stroke!: miter-limit must be a finite real of at least 1" limit))
    (if (not (boolean? crisp)) (error "raster-stroke!: crisp is #t or #f" crisp))
    ;; Curves are flattened in path units, finely enough for the largest
    ;; stretch m can give: its entries' root sum of squares bounds that.
    (let* ((stretch (sqrt (+ (* (vector-ref m 0) (vector-ref m 0)) (* (vector-ref m 1) (vector-ref m 1))
                             (* (vector-ref m 2) (vector-ref m 2)) (* (vector-ref m 3) (vector-ref m 3)))))
           (tol (if (> stretch 0) (/ %raster-tolerance stretch) %raster-tolerance))
           (subpaths (%raster-flatten "raster-stroke!" path (transform-identity) tol))
           (alpha (* (/ (color-alpha color) 255.) opacity)))
      (if (and (> width 0) (> stretch 0) (> alpha 0))
          (let loop ((s subpaths) (pieces '()) (count 0))
            (if (null? s)
                (%raster-cover! r (%raster-edges pieces) #f crisp color alpha)
                (let* ((built (%raster-stroke-pieces (car (car s)) (cdr (car s)) (/ (inexact width) 2) join cap
                                                     (inexact limit) tol (- %raster-vertices count)))
                       (more (car built))
                       (count (+ count (cdr built))))
                  (loop (cdr s)
                        (let add ((p more) (out pieces))
                          (if (null? p) out
                              (let ((o (%raster-oriented (car p) m)))
                                (add (cdr p) (if o (cons o out) out)))))
                        count))))))))
