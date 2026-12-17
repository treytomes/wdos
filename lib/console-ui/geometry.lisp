;; Absolute console-cell geometry. No drawing or device operations on import.
(define (ui-rectangle x y width height)
  "(ui-rectangle x y width height)
Requires console-ui. Construct absolute console-cell geometry with exact coordinates and width/height0..65536. Pure data; not a pixel rectangle or display capability."
  (unless (and (every exact-integer? (list x y width height))
               (<= 0 width 65536) (<= 0 height 65536))
    (error "ui-rectangle: invalid cell geometry"))
  (vector x y width height))
(define (ui-contains? rectangle point)
  (and point
       (<= (vector-ref rectangle 0) (car point))
       (< (car point) (+ (vector-ref rectangle 0) (vector-ref rectangle 2)))
       (<= (vector-ref rectangle 1) (cadr point))
       (< (cadr point) (+ (vector-ref rectangle 1) (vector-ref rectangle 3)))))
(define (ui-intersection a b)
  (let* ((x (max (vector-ref a 0) (vector-ref b 0)))
         (y (max (vector-ref a 1) (vector-ref b 1)))
         (right (min (+ (vector-ref a 0) (vector-ref a 2)) (+ (vector-ref b 0) (vector-ref b 2))))
         (bottom (min (+ (vector-ref a 1) (vector-ref a 3)) (+ (vector-ref b 1) (vector-ref b 3)))))
    (and (> right x) (> bottom y) (ui-rectangle x y (- right x) (- bottom y)))))
(define (ui-union a b)
  (let ((x (min (vector-ref a 0) (vector-ref b 0)))
        (y (min (vector-ref a 1) (vector-ref b 1))))
    (ui-rectangle x y
      (- (max (+ (vector-ref a 0) (vector-ref a 2)) (+ (vector-ref b 0) (vector-ref b 2))) x)
      (- (max (+ (vector-ref a 1) (vector-ref a 3)) (+ (vector-ref b 1) (vector-ref b 3))) y))))
(define (ui-damage-add damage rectangle surface)
  ;; At most 32 regions; overflow deliberately becomes one full repaint.
  (if (eq? damage #t) #t
      (let ((rectangle (ui-intersection rectangle surface)))
        (if (not rectangle) damage
            (let loop ((rest damage) (box rectangle) (kept '()))
              (if (null? rest)
                  (if (>= (length kept) 32) #t (cons box (reverse kept)))
                  (if (ui-intersection box (car rest))
                      ;; Restart to merge regions touched by the enlarged union.
                      (loop (append (reverse kept) (cdr rest)) (ui-union box (car rest)) '())
                       (loop (cdr rest) box (cons (car rest) kept)))))))))
