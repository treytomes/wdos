;;; Borrowed program-layer handles; display remains the printing procedure.
(define %display-procedures
  (let ()
    (define-record-type <display> (%make id) %display? (id %id))
    (vector <display> %make %display? %id)))
(define %display-type (vector-ref %display-procedures 0))
(define %make-display (vector-ref %display-procedures 1))
(define %borrowed-display? (vector-ref %display-procedures 2))
(define %borrowed-display-id (vector-ref %display-procedures 3))
(define %owned-display-procedures
  (let ()
    (define-record-type <owned-display> (%make id) %owned? (id %id))
    (vector <owned-display> %make %owned? %id)))
(define %owned-display-type (vector-ref %owned-display-procedures 0))
(define %make-owned-display (vector-ref %owned-display-procedures 1))
(define %owned-display? (vector-ref %owned-display-procedures 2))
(define %owned-display-id (vector-ref %owned-display-procedures 3))
(define (%graphics-handle? value) (or (%borrowed-display? value) (%owned-display? value)))
(define (%display-id value)
  (if (%owned-display? value) (%owned-display-id value) (%borrowed-display-id value)))

(define (display? value) (%graphics-handle? value))
(define (owned-display? value)
  "Canonical owned-display predicate, including stale aliases; not a liveness query."
  (%owned-display? value))
(define (display-slot-unused? n)
  "Whether a non-console slot is off with no hidden non-off or owned reserve; ordered read-only query."
  (%display-slot "display-slot-unused?" n)
  (if (= n 3) (error "display-slot-unused?: protected console layer"))
  (= 1 (%display-u32 (%graphics-text-call 1 507
                       (vector-append (%display-i32 n) (make-vector 4 0))) 4)))
(define (%owned-display-handle who value)
  (if (not (owned-display? value)) (error (string-append who ": not an owned display")))
  (%display-handle who value))
(define (make-display mode)
  "Create an owned uninstalled display. Explicitly size it before capture; release with release-display!."
  (let ((modes '(off solid-color text pixel tile sprite)))
    (if (not (memq mode modes)) (error "make-display: unknown mode"))
    (let ((bytes (%graphics-text-call 1 500
                   (vector-append (%display-i32 (cond ((eq? mode 'off) 0) ((eq? mode 'solid-color) 1)
                     ((eq? mode 'text) 2) ((eq? mode 'pixel) 3) ((eq? mode 'tile) 4) (else 5)))
                     (make-vector 4 0)))))
      (%make-owned-display (%display-u32 bytes 4)))))
(define (display-pixel-size display)
  "Explicit owned surface size in logical pixels, initially (0 0); not page geometry or text cells."
  (let ((bytes (%graphics-text-call (%owned-display-handle "display-pixel-size" display) 501 (make-vector 8 0))))
    (list (%display-u32 bytes 0) (%display-u32 bytes 4))))
(define (resize-display! display width height)
  "Resize an independent owned display. Positive bounded dimensions; uninstall reservations first."
  (%image-size "resize-display!" width height)
  (%graphics-text-call (%owned-display-handle "resize-display!" display) 502
    (vector-append (%display-i32 width) (%display-i32 height)))
  (if #f #f))
(define (install-display! display n)
  "Install one owned display in a non-console slot, following the actual page size thereafter."
  (%display-slot "install-display!" n)
  (if (= n 3) (error "install-display!: protected console layer"))
  (%graphics-text-call (%owned-display-handle "install-display!" display) 503 (%display-i32 n))
  (if #f #f))
(define (uninstall-display! display)
  "Remove this owned display from its active or hidden reserve; retain its last size and content."
  (%graphics-text-call (%owned-display-handle "uninstall-display!" display) 504 (vector))
  (if #f #f))
(define (release-display! display)
  "Invalidate all owned aliases. Existing manager reserves retain backing until replacement/reset."
  (%graphics-text-call (%owned-display-handle "release-display!" display) 505 (vector))
  (if #f #f))
(define (%display-handle who value)
  (if (not (display? value)) (error (string-append who ": not a display handle")))
  (let ((id (%display-id value)))
    (if (not (and (integer? id) (exact? id) (<= 1 id 4294967295)))
        (error (string-append who ": invalid display handle ID")))
    (if (if (owned-display? value) (not (<= 268435456 id 536870911)) (>= id 268435456))
        (error (string-append who ": wrong display handle ID range")))
    id))
(define (%display-slot who n)
  (if (not (and (integer? n) (exact? n) (<= 0 n 7)))
      (error (string-append who ": layer must be an exact integer from 0 to 7")))
  n)
(define (display-layer n)
  (%display-slot "display-layer" n)
  (if (= n 3) (error "display-layer: protected console layer"))
  (%make-display (%graphics-call 0 n 0)))
(define (display-mode n)
  (list-ref '(off solid-color text pixel tile sprite)
            (%graphics-call 1 (%display-slot "display-mode" n) 0)))
(define (set-display-mode! n mode)
  (%display-slot "set-display-mode!" n)
  (if (= n 3) (error "set-display-mode!: protected console layer"))
  (if (not (memq mode '(off solid-color text pixel tile sprite)))
      (error "set-display-mode!: expected off, solid-color, text, pixel, tile or sprite"))
  (%graphics-call 2 n (cond ((eq? mode 'off) 0) ((eq? mode 'solid-color) 1) ((eq? mode 'text) 2) ((eq? mode 'pixel) 3) ((eq? mode 'tile) 4) (else 5))))
(define (display-alpha handle)
  (%graphics-call 3 (%display-handle "display-alpha" handle) 0))
(define (set-display-alpha! handle alpha)
  (let ((id (%display-handle "set-display-alpha!" handle)))
    (if (not (and (real? alpha) (<= 0 alpha 1)))
        (error "set-display-alpha!: alpha must be a real number from 0 to 1"))
    (%graphics-call 4 id alpha)))
(define (display-color handle)
  (let ((bytes (%graphics-call 5 (%display-handle "display-color" handle) 0)))
    (color (vector-ref bytes 0) (vector-ref bytes 1) (vector-ref bytes 2) (vector-ref bytes 3))))
(define (set-display-color! handle value)
  (let ((id (%display-handle "set-display-color!" handle)))
    (if (not (color? value)) (error "set-display-color!: not a color"))
     (%graphics-call 6 id (vector (color-red value) (color-green value) (color-blue value) (color-alpha value)))))

;; Pure packet helpers shared by the reference and compiled evaluators.
(define (%display-coordinate who value)
  (if (not (and (integer? value) (exact? value) (<= -2147483648 value 2147483647)))
      (error (string-append who ": expected a signed 32-bit exact integer")))
  value)
(define (%display-dimension who value)
  (%display-coordinate who value)
  (if (< value 0) (error (string-append who ": dimension must be non-negative")))
  value)
(define (%display-i32 value)
  (let ((n (modulo value 4294967296)))
    (vector (modulo n 256) (modulo (quotient n 256) 256)
            (modulo (quotient n 65536) 256) (quotient n 16777216))))
(define (%display-u32 bytes at)
  (+ (vector-ref bytes at) (* 256 (vector-ref bytes (+ at 1)))
     (* 65536 (vector-ref bytes (+ at 2))) (* 16777216 (vector-ref bytes (+ at 3)))))
(define (%display-color-bytes who value)
  (if (not (color? value)) (error (string-append who ": not a color")))
  (vector (color-red value) (color-green value) (color-blue value) (color-alpha value)))
(define (%display-color-value bytes at)
  (%make-color (vector-ref bytes at) (vector-ref bytes (+ at 1))
               (vector-ref bytes (+ at 2)) (vector-ref bytes (+ at 3))))
(define (%display-drawing-colors who colors)
  (if (> (length colors) 2) (error (string-append who ": too many arguments")))
  (vector-append (%display-i32 (if (null? colors) 0 (if (null? (cdr colors)) 1 3)))
                 (if (null? colors) (make-vector 4 0) (%display-color-bytes who (car colors)))
                 (if (or (null? colors) (null? (cdr colors))) (make-vector 4 0)
                     (%display-color-bytes who (cadr colors)))))
(define (%display-text who handle operation bytes)
  (%graphics-text-call (%display-handle who handle) operation bytes))
(define (display-dimensions handle)
  (let ((bytes (%display-text "display-dimensions" handle 1 (make-vector 8 0))))
    (list (%display-u32 bytes 0) (%display-u32 bytes 4))))
(define (display-colors handle)
  (let ((bytes (%display-text "display-colors" handle 4 (make-vector 8 0))))
    (list (%display-color-value bytes 0) (%display-color-value bytes 4))))
(define (set-display-colors! handle foreground background)
  (let ((id (%display-handle "set-display-colors!" handle))
        (bytes (vector-append (%display-color-bytes "set-display-colors!" foreground)
                              (%display-color-bytes "set-display-colors!" background))))
    (%graphics-text-call id 5 bytes)))
(define (display-inverse? handle)
  (= 1 (%display-u32 (%display-text "display-inverse?" handle 6 (make-vector 4 0)) 0)))
(define (set-display-inverse! handle value)
  (let ((id (%display-handle "set-display-inverse!" handle)))
    (if (not (boolean? value)) (error "set-display-inverse!: not a boolean"))
    (%graphics-text-call id 7 (%display-i32 (if value 1 0)))))
(define (display-clear! handle)
  (%display-text "display-clear!" handle 0 (vector)))
(define (display-clear-region! handle column row width height)
  (let ((id (%display-handle "display-clear-region!" handle)))
    (%display-coordinate "display-clear-region!" column)
    (%display-coordinate "display-clear-region!" row)
    (%display-dimension "display-clear-region!" width)
    (%display-dimension "display-clear-region!" height)
    (%graphics-text-call id 15
      (vector-append (%display-i32 column) (%display-i32 row) (%display-i32 width) (%display-i32 height)))))
(define (display-scroll! handle lines)
  (let ((id (%display-handle "display-scroll!" handle)))
    (%display-coordinate "display-scroll!" lines)
    (%graphics-text-call id 16 (%display-i32 lines))))
(define (display-cell handle column row)
  (let ((id (%display-handle "display-cell" handle)))
    (%display-coordinate "display-cell" column)
    (%display-coordinate "display-cell" row)
    (let ((bytes (%graphics-text-call id 18
                   (vector-append (%display-i32 column) (%display-i32 row) (make-vector 8 0)))))
      (if (= 0 (%display-u32 bytes 0)) #f
          (list (%display-u32 bytes 4) (%display-color-value bytes 8) (%display-color-value bytes 12))))))
(define (set-display-cell! handle column row glyph . colors)
  (let ((id (%display-handle "set-display-cell!" handle))
        (selected (%display-drawing-colors "set-display-cell!" colors)))
    (%display-coordinate "set-display-cell!" column)
    (%display-coordinate "set-display-cell!" row)
    (%display-dimension "set-display-cell!" glyph)
    (if (> glyph 255) (error "set-display-cell!: glyph must be an integer from 0 to 255"))
    (%graphics-text-call id 19
      (vector-append (%display-i32 column) (%display-i32 row) (%display-i32 glyph) selected))))
(define (display-write-at! handle column row text . colors)
  (let ((id (%display-handle "display-write-at!" handle))
        (selected (%display-drawing-colors "display-write-at!" colors)))
    (%display-coordinate "display-write-at!" column)
    (%display-coordinate "display-write-at!" row)
    (if (not (string? text)) (error "display-write-at!: not a string"))
    ;; Scan the full source, including invisible suffixes, without materializing
    ;; an offscreen copy or sending any drawing prefix.
    (let validate ((i 0))
      (if (< i (string-length text))
          (let ((code (char->integer (string-ref text i))))
            (if (or (= code 10) (= code 13)) (error "display-write-at!: expected a single-row string"))
            (validate (+ i 1)))))
    (let* ((size (display-dimensions handle)) (width (car size))
           (bytes (%graphics-text-call id 20 (make-vector 8 0)))
           (tab (+ (%display-u32 bytes 0) (* 4294967296 (%display-u32 bytes 4)))))
      (if (not (<= 1 tab 9007199254740991)) (error "display-write-at!: invalid tab width"))
      (if (and (<= 0 row) (< row (cadr size)))
          (let loop ((i 0) (at column) (start (max 0 column)) (out '()) (count 0))
            (if (or (= i (string-length text)) (>= at width))
                (if (> count 0)
                    (%graphics-text-call id 17
                      (vector-append (%display-i32 start) (%display-i32 row) selected
                                     (list->vector (reverse out)))))
                (let* ((code (char->integer (string-ref text i)))
                       (end (+ at (if (= code 9) (- tab (modulo at tab)) 1)))
                       (glyph (if (= code 9) 32 (if (> code 255) 63 code))))
                  ;; Materialize at most 1024 visible cells per packet. Even a
                  ;; huge tab interval or far-negative origin takes no padding.
                  (let pad ((x (max 0 at)) (start start) (out out) (count count))
                    (if (>= x (min width end))
                        (loop (+ i 1) end start out count)
                        (let ((out (cons glyph out)) (count (+ count 1)))
                          (if (= count 1024)
                              (begin
                                (%graphics-text-call id 17
                                  (vector-append (%display-i32 start) (%display-i32 row) selected
                                                 (list->vector (reverse out))))
                                (pad (+ x 1) (+ x 1) '() 0))
                              (pad (+ x 1) start out count))))))))))
    (if #f #f)))

;; Pixel primitives use the same owned, bounded command envelope as text.
(define (%pixel-color who colors)
  (if (> (length colors) 1) (error (string-append who ": too many colors")))
  (vector-append (%display-i32 (if (null? colors) 0 1))
    (if (null? colors) (make-vector 4 0) (%display-color-bytes who (car colors)))))
(define (%pixel-coordinates who coordinates)
  (list->vector
    (apply append
      (map (lambda (n) (%display-coordinate who n) (vector->list (%display-i32 n))) coordinates))))
(define (pixel-dimensions handle)
  (let ((bytes (%display-text "pixel-dimensions" handle 101 (make-vector 8 0))))
    (list (%display-u32 bytes 0) (%display-u32 bytes 4))))
(define (pen-color handle)
  (%display-color-value (%display-text "pen-color" handle 102 (make-vector 4 0)) 0))
(define (set-pen-color! handle value)
  (%display-text "set-pen-color!" handle 103 (%display-color-bytes "set-pen-color!" value)))
(define (clear! handle . colors)
  (%display-text "clear!" handle 100 (%pixel-color "clear!" colors)))
(define (pixel handle x y)
  (let ((bytes (%display-text "pixel" handle 104
                 (vector-append (%pixel-coordinates "pixel" (list x y)) (make-vector 8 0)))))
    (if (= (%display-u32 bytes 8) 0) #f (%display-color-value bytes 12))))
(define (set-pixel! handle x y . colors)
  (%display-text "set-pixel!" handle 105
    (vector-append (%pixel-coordinates "set-pixel!" (list x y)) (%pixel-color "set-pixel!" colors))))
(define (%pixel-shape who handle operation x0 y0 x1 y1 colors)
  (let ((coordinates (%pixel-coordinates who (list x0 y0 x1 y1)))
        (selected (%pixel-color who colors)))
    (if (and (= operation 106) (> (max (abs (- x1 x0)) (abs (- y1 y0))) 65536))
        (error "draw-line: span exceeds 65536 pixels"))
    (%display-text who handle operation (vector-append coordinates selected))))
(define (draw-line handle x0 y0 x1 y1 . colors)
  (%pixel-shape "draw-line" handle 106 x0 y0 x1 y1 colors))
(define (draw-rect handle x0 y0 x1 y1 . colors)
  (%pixel-shape "draw-rect" handle 107 x0 y0 x1 y1 colors))
(define (fill-rect handle x0 y0 x1 y1 . colors)
  (%pixel-shape "fill-rect" handle 108 x0 y0 x1 y1 colors))
(define (draw-ellipse handle x0 y0 x1 y1 . colors)
  (%pixel-shape "draw-ellipse" handle 111 x0 y0 x1 y1 colors))
(define (fill-ellipse handle x0 y0 x1 y1 . colors)
  (%pixel-shape "fill-ellipse" handle 112 x0 y0 x1 y1 colors))
(define (%pixel-polygon who handle operation vertices colors)
  (let ((selected (%pixel-color who colors)))
    (if (vector? vertices)
        (begin
          (if (> (vector-length vertices) 128) (error (string-append who ": at most 128 vertices")))
          (set! vertices (vector->list vertices))))
    (if (not (list? vertices)) (error (string-append who ": expected a proper list or vector")))
    (if (> (length vertices) 128) (error (string-append who ": at most 128 vertices")))
    (let ((points
            (map (lambda (point)
                   (if (vector? point)
                       (begin
                         (if (not (= (vector-length point) 2)) (error (string-append who ": expected exact x/y pairs")))
                         (set! point (vector->list point))))
                   (if (not (and (list? point) (= (length point) 2)))
                       (error (string-append who ": expected exact x/y pairs")))
                   (%pixel-coordinates who point))
                 vertices)))
      (%display-text who handle operation
        (apply vector-append (cons (%display-i32 (length vertices)) (cons selected points)))))))
(define (draw-poly handle vertices . colors)
  (%pixel-polygon "draw-poly" handle 109 vertices colors))
(define (fill-poly handle vertices . colors)
  (%pixel-polygon "fill-poly" handle 110 vertices colors))
(define (scroll-x! handle amount)
  (%display-text "scroll-x!" handle 113 (%pixel-coordinates "scroll-x!" (list amount))))
(define (scroll-y! handle amount)
  (%display-text "scroll-y!" handle 114 (%pixel-coordinates "scroll-y!" (list amount))))

;;; Immutable bitmap images are owned Host resources, not saved VM sessions.
(define %bitmap-procedures
  (let ()
    (define-record-type <bitmap-image> (%make id) %image? (id %id))
    (vector <bitmap-image> %make %image? %id)))
(define %bitmap-type (vector-ref %bitmap-procedures 0))
(define %make-bitmap (vector-ref %bitmap-procedures 1))
(define %bitmap-handle? (vector-ref %bitmap-procedures 2))
(define %bitmap-id (vector-ref %bitmap-procedures 3))
(define (image? value) (%bitmap-handle? value))
(define (%image-handle who value)
  (if (not (image? value)) (error (string-append who ": not a bitmap image")))
  (let ((id (%bitmap-id value)))
    (if (not (and (integer? id) (exact? id) (<= 1 id 4294967295)))
        (error (string-append who ": invalid bitmap image ID")))
    id))
(define (%image-size who width height)
  (%display-dimension who width)
  (%display-dimension who height)
  (if (not (and (<= 1 width 4096) (<= 1 height 4096) (<= (* width height) 4194304)))
      (error (string-append who ": expected positive dimensions, at most 4096/axis and 4194304 pixels"))))
(define (make-image width height . colors)
  "Create an immutable owned bitmap, transparent by default. Release with release-image!."
  (%image-size "make-image" width height)
  (if (> (length colors) 1) (error "make-image: too many colors"))
  (let ((bytes (%graphics-text-call 1 200
                 (vector-append (%display-i32 width) (%display-i32 height)
                   (if (null? colors) (make-vector 4 0) (%display-color-bytes "make-image" (car colors)))
                   (make-vector 4 0)))))
    (%make-bitmap (%display-u32 bytes 12))))
(define (%image-dimensions who image)
  (if (owned-display? image) (display-pixel-size image)
      (let ((bytes (%graphics-text-call (%image-handle who image) 201 (make-vector 8 0))))
        (list (%display-u32 bytes 0) (%display-u32 bytes 4)))))
(define (image-width image)
  "Width in bitmap pixels; a stale/released image is an error."
  (car (%image-dimensions "image-width" image)))
(define (image-height image)
  "Height in bitmap pixels; a stale/released image is an error."
  (cadr (%image-dimensions "image-height" image)))
(define (image-pixel image x y)
  "Return a fresh color, or #f outside the bitmap. Does not mutate the source."
  (if (owned-display? image)
      (begin
        (%pixel-coordinates "image-pixel" (list x y))
        (%with-image-source "image-pixel" image (lambda (bitmap) (image-pixel bitmap x y))))
      (let ((id (%image-handle "image-pixel" image))
        (coordinates (%pixel-coordinates "image-pixel" (list x y))))
    (let ((bytes (%graphics-text-call id 202 (vector-append coordinates (make-vector 8 0)))))
      (if (= (%display-u32 bytes 8) 0) #f (%display-color-value bytes 12))))))
(define (image-region source x y width height)
  "Fresh bitmap snapshot of a bitmap, borrowed pixel or owned portable display. Outside pixels are transparent."
  (%image-size "image-region" width height)
  (let ((coordinates (%pixel-coordinates "image-region" (list x y width height)))
        (id (if (image? source) (%image-handle "image-region" source)
                 (%display-handle "image-region" source))))
    (if (owned-display? source) (%require-display-source "image-region" source))
    (let ((bytes (%graphics-text-call id (if (image? source) 203 204)
                   (vector-append coordinates (make-vector 4 0)))))
      (%make-bitmap (%display-u32 bytes 16)))))
(define (%require-display-source who source)
  (let ((status (%display-u32
                  (%graphics-text-call (%owned-display-handle who source) 506 (make-vector 4 0)) 0)))
    (cond ((= status 0) #t)
          ((= status 1) (error (string-append who ": explicit source dimensions required")))
          ((= status 2) (error (string-append who ": CPU CP437 atlas unavailable")))
          ((= status 3) (error (string-append who ": CPU source image data or raster limits unavailable")))
          (else (error (string-append who ": invalid source capability reply"))))))
(define (release-image! image)
  "Flush earlier drawing, then release this ownership reference and invalidate all aliases."
  (%graphics-text-call (%image-handle "release-image!" image) 205 (make-vector 4 0))
  (if #f #f))
(define (load-image path)
  "Load an owned immutable PNG bitmap through the restricted VM tree. Release with release-image!."
  (%make-bitmap (%bitmap-file-call 207 1 path)))
(define (save-image image path)
  "Encode an immutable bitmap completely before writing PNG through the restricted VM tree. Return byte count."
  (if (owned-display? image)
      (begin
        (%owned-display-handle "save-image" image)
        (if (not (string? path)) (error "save-image: not a string"))))
  (%with-image-source "save-image" image
    (lambda (bitmap) (%bitmap-file-call 208 (%image-handle "save-image" bitmap) path))))
(define (%with-image-source who source procedure)
  (if (image? source) (procedure source)
      (begin
        (%owned-display-handle who source)
        (let ((snapshot #f) (size (display-pixel-size source)))
          (dynamic-wind
            (lambda () #f)
            (lambda ()
              (set! snapshot (image-region source 0 0 (car size) (cadr size)))
              (procedure snapshot))
            (lambda ()
              (if snapshot
                  ;; A refused deferred consumer is reported by release's
                  ;; barrier before ownership is consumed. Retry cleanup once
                  ;; after that first error has been consumed, then re-raise it.
                  (guard (e (else (release-image! snapshot) (raise e)))
                    (release-image! snapshot)))))))))
(define (draw-image handle image x y . rectangles)
  "Draw a bitmap or portable snapshot of an owned display; source edits cannot change delivered pixels."
  (%display-handle "draw-image" handle)
  (%pixel-coordinates "draw-image" (list x y))
  (if (not (memv (length rectangles) '(0 2 6))) (error "draw-image: invalid rectangle arity"))
  (if (not (null? rectangles))
      (begin
        (%image-size "draw-image" (car rectangles) (cadr rectangles))
        (if (= (length rectangles) 6)
            (begin
              (%display-dimension "draw-image" (list-ref rectangles 2))
              (%display-dimension "draw-image" (list-ref rectangles 3))
              (%image-size "draw-image" (list-ref rectangles 4) (list-ref rectangles 5))))))
  (if (owned-display? image) (pen-color handle))
  (%with-image-source "draw-image" image
    (lambda (bitmap) (apply %draw-bitmap-image (append (list handle bitmap x y) rectangles)))))
(define (%draw-bitmap-image handle image x y . rectangles)
  "Draw a bitmap onto a pixel display, nearest-neighbor/source-over. Optional w h [sx sy sw sh]."
  (let ((target (%display-handle "draw-image" handle))
        (id (%image-handle "draw-image" image))
        (count (length rectangles)))
    (if (not (memv count '(0 2 6))) (error "draw-image: expected x y, x y w h, or x y w h sx sy sw sh"))
    ;; Only the short form needs a dimension query; full rectangle draws batch.
    (if (= count 0) (set! rectangles (%image-dimensions "draw-image" image)))
    (let* ((width (car rectangles)) (height (cadr rectangles))
           (sx (if (= count 6) (list-ref rectangles 2) 0))
           (sy (if (= count 6) (list-ref rectangles 3) 0))
           (sw (if (= count 6) (list-ref rectangles 4) (image-width image)))
           (sh (if (= count 6) (list-ref rectangles 5) (image-height image))))
      (%image-size "draw-image" width height)
      (%image-size "draw-image" sw sh)
      (%display-dimension "draw-image" sx)
      (%display-dimension "draw-image" sy)
      (%graphics-text-call target 206
        (vector-append (%display-i32 id)
          (%pixel-coordinates "draw-image" (list x y width height sx sy sw sh)))))))

;; Internal prompt contrast contract: no public display-color call, handle or
;; image root. Construct the canonical color through its private boot binding.
(define (%console-backdrop-color)
  (let ((bytes (%graphics-call 7 0 0)))
     (%make-color (vector-ref bytes 0) (vector-ref bytes 1) (vector-ref bytes 2) (vector-ref bytes 3))))

;;; Owned sprites retain immutable image backing independently of attachment.
(define %sprite-procedures
  (let ()
    (define-record-type <sprite> (%make id) %sprite? (id %id))
    (vector <sprite> %make %sprite? %id)))
(define %sprite-type (vector-ref %sprite-procedures 0))
(define %make-sprite (vector-ref %sprite-procedures 1))
(define %sprite-handle? (vector-ref %sprite-procedures 2))
(define %sprite-id (vector-ref %sprite-procedures 3))
(define (sprite? value)
  "Canonical sprite wrapper predicate, including stale values; not a liveness test."
  (%sprite-handle? value))
(define (%sprite-handle who value)
  (if (not (sprite? value)) (error (string-append who ": not a sprite")))
  (let ((id (%sprite-id value)))
    (if (not (and (integer? id) (exact? id) (<= 1 id 4294967295)))
        (error (string-append who ": invalid sprite ID")))
    id))
(define (%sprite-call who sprite op bytes)
  (%graphics-text-call (%sprite-handle who sprite) op bytes))
(define (%sprite-number who value limit positive)
  (if (not (and (real? value) (<= (- limit) value limit) (or (not positive) (> value 0))))
      (error (string-append who ": scalar outside finite sprite limits")))
  (%audio-f64 value))
(define (%sprite-boolean who value)
  (if (not (boolean? value)) (error (string-append who ": not a boolean")))
  (%display-i32 (if value 1 0)))
(define (make-sprite image)
  "Create a detached sprite from shared bitmap backing or an immutable owned-display snapshot. Release explicitly."
  (let ((resource #f) (transferred? #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (%with-image-source "make-sprite" image
          (lambda (bitmap)
            (let ((bytes (%graphics-text-call 1 300
                           (vector-append (%display-i32 (%image-handle "make-sprite" bitmap)) (make-vector 4 0)))))
              ;; Track before the temporary source's yielding release barrier.
              (set! resource (%make-sprite (%display-u32 bytes 4)))
              resource)))
        (set! transferred? #t)
        resource)
      (lambda () (if (and resource (not transferred?)) (release-sprite! resource))))))
(define (%sprite-state who sprite)
  (%sprite-call who sprite 301 (make-vector 48 0)))
(define (sprite-x sprite)
  "Sprite centre x in CSS pixels."
  (%sprite-f64 (%sprite-state "sprite-x" sprite) 0))
(define (sprite-y sprite)
  "Sprite centre y in CSS pixels."
  (%sprite-f64 (%sprite-state "sprite-y" sprite) 8))
(define (sprite-scale sprite)
  "Positive uniform scale around the centre."
  (%sprite-f64 (%sprite-state "sprite-scale" sprite) 16))
(define (sprite-rotation sprite)
  "Clockwise degrees, without angle normalization."
  (%sprite-f64 (%sprite-state "sprite-rotation" sprite) 24))
(define (sprite-image sprite)
  "An alias of the source image authority, possibly stale after image release; not a new ownership reference."
  (%make-bitmap (%display-u32 (%sprite-state "sprite-image" sprite) 32)))
(define (sprite-visible? sprite)
  "Whether native rendering includes this sprite. Bounds ignore visibility."
  (= 1 (%display-u32 (%sprite-state "sprite-visible?" sprite) 36)))
(define (sprite-tint sprite)
  "Fresh RGBA color or #f for unchanged pixels."
  (let ((bytes (%sprite-state "sprite-tint" sprite)))
    (if (= 0 (%display-u32 bytes 40)) #f (%display-color-value bytes 44))))
(define (set-sprite-x! sprite value)
  "Set centre x, finite real within +/-1048576 CSS pixels."
  (%sprite-call "set-sprite-x!" sprite 302 (%sprite-number "set-sprite-x!" value 1048576 #f)))
(define (set-sprite-y! sprite value)
  "Set centre y, finite real within +/-1048576 CSS pixels."
  (%sprite-call "set-sprite-y!" sprite 303 (%sprite-number "set-sprite-y!" value 1048576 #f)))
(define (set-sprite-scale! sprite value)
  "Set positive uniform scale, at most1024; zero refuses."
  (%sprite-call "set-sprite-scale!" sprite 304 (%sprite-number "set-sprite-scale!" value 1024 #t)))
(define (set-sprite-rotation! sprite value)
  "Set clockwise degrees, finite real within +/-1048576."
  (%sprite-call "set-sprite-rotation!" sprite 305 (%sprite-number "set-sprite-rotation!" value 1048576 #f)))
(define (set-sprite-tint! sprite value)
  "Set a channel-multiplying RGBA color, or #f for no tint."
  (%sprite-call "set-sprite-tint!" sprite 306
    (vector-append (%display-i32 (if (eq? value #f) 0 1))
      (if (eq? value #f) (make-vector 4 0) (%display-color-bytes "set-sprite-tint!" value)))))
(define (set-sprite-visible! sprite value)
  "Set drawing visibility, not attachment or geometric overlap."
  (%sprite-call "set-sprite-visible!" sprite 307 (%sprite-boolean "set-sprite-visible!" value)))
(define (set-sprite-image! sprite image)
  "Retain a live new image before dropping the old dependency; no pixel copy."
  (%sprite-handle "set-sprite-image!" sprite)
  (if (owned-display? image) (%sprite-state "set-sprite-image!" sprite))
  (%with-image-source "set-sprite-image!" image
    (lambda (bitmap)
      (%sprite-call "set-sprite-image!" sprite 308 (%display-i32 (%image-handle "set-sprite-image!" bitmap))))))
(define (set-sprite-position! sprite x y)
  "Set both CSS centre coordinates atomically.100 moves use one2800-byte post."
  (%sprite-call "set-sprite-position!" sprite 309
    (vector-append (%sprite-number "set-sprite-position!" x 1048576 #f)
                   (%sprite-number "set-sprite-position!" y 1048576 #f))))
(define (sprite-bounds sprite)
  "Native conservative radius-square as (left top right bottom); not pixel-perfect or tight rotated bounds."
  (let ((bytes (%sprite-call "sprite-bounds" sprite 310 (make-vector 32 0))))
    (map (lambda (at) (%sprite-f64 bytes at)) '(0 8 16 24))))
(define (sprite-overlap? sprite other)
  "Native radius-square AABB intersection, including touching edges, independent of visibility or attachment."
  (let ((bytes (%sprite-call "sprite-overlap?" sprite 311
                 (vector-append (%display-i32 (%sprite-handle "sprite-overlap?" other)) (make-vector 4 0)))))
    (= 1 (%display-u32 bytes 4))))
(define (display-add-sprite! handle sprite)
  "Append a sprite; duplicate add is a no-op, cross-display ownership refuses."
  (%display-text "display-add-sprite!" handle 312 (%display-i32 (%sprite-handle "display-add-sprite!" sprite)))
  (if #f #f))
(define (display-remove-sprite! handle sprite)
  "Detach a live sprite, returning whether it was present. Ownership remains until release."
  (let ((bytes (%display-text "display-remove-sprite!" handle 313
                 (vector-append (%display-i32 (%sprite-handle "display-remove-sprite!" sprite)) (make-vector 4 0)))))
    (= 1 (%display-u32 bytes 4))))
(define (display-sort-by-y? handle)
  "Sort visible sprites by ascending centre y at render time; equal-y insertion order is stable."
  (= 1 (%display-u32 (%display-text "display-sort-by-y?" handle 314 (make-vector 4 0)) 0)))
(define (set-display-sort-by-y! handle value)
  "Set stable y sorting on a sprite display; does not rearrange its owned list."
  (%display-text "set-display-sort-by-y!" handle 315 (%sprite-boolean "set-display-sort-by-y!" value)))
(define (display-clear-sprites! handle)
  "Detach all sprites, collecting released dependencies and conversion caches. Live owned sprites remain usable."
  (%display-text "display-clear-sprites!" handle 317 (vector))
  (if #f #f))
(define (release-sprite! sprite)
  "Invalidate every alias. Existing display attachments retain backing until clear/reset; detached sprites dispose immediately."
  (%sprite-call "release-sprite!" sprite 316 (vector))
  (if #f #f))

;;; F6: tile sets are immutable retained bitmap dependencies, not F7 displays.
(define %tile-set-procedures
  (let ()
    (define-record-type <tile-set> (%make id) %set? (id %id))
    (vector <tile-set> %make %set? %id)))
(define %tile-set-type (vector-ref %tile-set-procedures 0))
(define %make-tile-set (vector-ref %tile-set-procedures 1))
(define %tile-set-handle? (vector-ref %tile-set-procedures 2))
(define %tile-set-id (vector-ref %tile-set-procedures 3))
(define (tile-set? value)
  "Canonical tile-set wrapper predicate, including stale values; not liveness."
  (%tile-set-handle? value))
(define (%tile-set-handle who value)
  (if (not (tile-set? value)) (error (string-append who ": not a tile set")))
  (let ((id (%tile-set-id value)))
    (if (not (and (integer? id) (exact? id) (<= 1 id 4294967295)))
        (error (string-append who ": invalid tile set ID")))
    id))
(define (make-tile-set image width height)
  "Retain a bitmap or immutable owned-display snapshot with exact source tile size; release explicitly."
  (%image-size "make-tile-set" width height)
  (let ((resource #f) (transferred? #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (%with-image-source "make-tile-set" image
          (lambda (bitmap)
            (let ((bytes (%graphics-text-call 1 400
                           (vector-append (%display-i32 (%image-handle "make-tile-set" bitmap))
                             (%display-i32 width) (%display-i32 height) (make-vector 4 0)))))
              (set! resource (%make-tile-set (%display-u32 bytes 12)))
              resource)))
        (set! transferred? #t)
        resource)
      (lambda () (if (and resource (not transferred?)) (release-tile-set! resource))))))
(define (%tile-set-state who value)
  (%graphics-text-call (%tile-set-handle who value) 401 (make-vector 20 0)))
(define (tile-set-image value)
  "Source image authority alias, possibly stale after release-image!."
  (%make-bitmap (%display-u32 (%tile-set-state "tile-set-image" value) 0)))
(define (tile-size value)
  "Fresh (width height) tile size in image pixels."
  (let ((bytes (%tile-set-state "tile-size" value)))
    (list (%display-u32 bytes 4) (%display-u32 bytes 8))))
(define (tile-set-dimensions value)
  "Fresh (columns rows) of whole source tiles, each at least one."
  (let ((bytes (%tile-set-state "tile-set-dimensions" value)))
    (list (%display-u32 bytes 12) (%display-u32 bytes 16))))
(define (release-tile-set! value)
  "Invalidate aliases. Attached tile reserves retain backing until replacement/reset."
  (%graphics-text-call (%tile-set-handle "release-tile-set!" value) 402 (vector))
  (if #f #f))
(define (display-tile-set handle)
  "Alias of the attached tile set, possibly released, or #f; no new ownership."
  (let ((id (%display-u32 (%display-text "display-tile-set" handle 404 (make-vector 4 0)) 0)))
    (if (= id 0) #f (%make-tile-set id))))
(define (set-display-tile-set! handle value)
  "Attach a live set or #f, preserving cells/cell-size. Replacing drops the old dependency."
  (%display-text "set-display-tile-set!" handle 403
    (%display-i32 (if (eq? value #f) 0 (%tile-set-handle "set-display-tile-set!" value))))
  (if #f #f))
(define (cell-size handle)
  "Fresh (width height) in drawable CSS pixels, initially (16 16)."
  (let ((bytes (%display-text "cell-size" handle 405 (make-vector 8 0))))
    (list (%display-u32 bytes 0) (%display-u32 bytes 4))))
(define (set-cell-size! handle width height)
  "Set positive exact cell dimensions, without changing tile size or map."
  (%image-size "set-cell-size!" width height)
  (%display-text "set-cell-size!" handle 406 (vector-append (%display-i32 width) (%display-i32 height)))
  (if #f #f))
(define (tile-dimensions handle)
  "Fresh visible (columns rows), minimum (1 1); does not measure stored map extent."
  (let ((bytes (%display-text "tile-dimensions" handle 417 (make-vector 8 0))))
    (list (%display-u32 bytes 0) (%display-u32 bytes 4))))
(define (odd-row-offset handle)
  "Odd rows' horizontal shift as a fraction of cell width, initially zero."
  (%sprite-f64 (%display-text "odd-row-offset" handle 407 (make-vector 16 0)) 0))
(define (odd-column-offset handle)
  "Odd columns' vertical shift as a fraction of cell height, initially zero."
  (%sprite-f64 (%display-text "odd-column-offset" handle 407 (make-vector 16 0)) 8))
(define (set-odd-row-offset! handle value)
  "Set finite fractional-cell horizontal shift in [-1024,1024]."
  (%display-text "set-odd-row-offset!" handle 408 (%sprite-number "set-odd-row-offset!" value 1024 #f)))
(define (set-odd-column-offset! handle value)
  "Set finite fractional-cell vertical shift in [-1024,1024]."
  (%display-text "set-odd-column-offset!" handle 409 (%sprite-number "set-odd-column-offset!" value 1024 #f)))
(define (tile-overlap? handle)
  "When true draw at native tile size in row-major order, rather than stretch to cells."
  (= 1 (%display-u32 (%display-text "tile-overlap?" handle 410 (make-vector 4 0)) 0)))
(define (set-tile-overlap! handle value)
  "Select strict boolean native-size overlap, initially #f."
  (%display-text "set-tile-overlap!" handle 411 (%sprite-boolean "set-tile-overlap!" value)))
(define (%tile-index who value)
  (if (eq? value #f) -1
      (begin
        (%display-dimension who value)
        value)))
(define (tile handle x y)
  "Stored tile index or #f for empty, including off-page cells; signed exact cell coordinates."
  (let* ((bytes (%display-text "tile" handle 412
                  (vector-append (%pixel-coordinates "tile" (list x y)) (make-vector 4 0))))
         (n (%display-u32 bytes 8)))
    (if (= n 4294967295) #f n)))
(define (set-tile! handle x y index)
  "Set a visible grid cell to a nonnegative signed32 index or #f (unset)."
  (%display-text "set-tile!" handle 413
    (vector-append (%pixel-coordinates "set-tile!" (list x y))
                   (%display-i32 (%tile-index "set-tile!" index)))))
(define (%tile-sequence who value)
  (cond ((vector? value) (vector->list value))
        ((list? value) value)
        (else (error (string-append who ": expected a proper list or vector")))))
(define (set-tile-map! handle rows)
  "Replace the whole map from copied rectangular list/vector rows; #f cells are empty."
  (let* ((id (%display-handle "set-tile-map!" handle))
         (rows (%tile-sequence "set-tile-map!" rows))
         (height (length rows))
         (width (if (null? rows) 0 (length (%tile-sequence "set-tile-map!" (car rows))))))
    (if (or (> height 4096) (> width 4096) (> (* width height) 16384))
        (error "set-tile-map!: at most 4096/axis and 16384 cells"))
    ;; Copy/validate every row and index before beginning private staging.
    (let ((values (list->vector
                    (apply append
                      (map (lambda (row)
                             (let ((row (%tile-sequence "set-tile-map!" row)))
                               (if (not (= (length row) width)) (error "set-tile-map!: ragged rows"))
                               (map (lambda (n) (%tile-index "set-tile-map!" n)) row)))
                           rows))))
          (transaction #f))
      (dynamic-wind
        (lambda () #f)
        (lambda ()
          (let ((bytes (%graphics-text-call id 420
                         (vector-append (%display-i32 width) (%display-i32 height) (make-vector 4 0)))))
            (set! transaction (%display-u32 bytes 8)))
          (let loop ((at 0))
            (if (< at (vector-length values))
                (let* ((end (min (+ at 700) (vector-length values)))
                       (part (vector->list (vector-copy values at end))))
                  (%graphics-text-call id 421
                    (vector-append (%display-i32 transaction) (%display-i32 at)
                      (list->vector (apply append (map (lambda (n) (vector->list (%display-i32 n))) part)))))
                  (loop end))))
          (%graphics-text-call id 422 (%display-i32 transaction))
          (set! transaction #f))
        (lambda ()
          (if transaction
              (%graphics-text-call id 423 (%display-i32 transaction))))))))
(define (compose-image width height parts)
  "Fresh CPU-only bitmap made from <=64 full draw rectangles; no F7 display handle."
  (%image-size "compose-image" width height)
  (let* ((parts (%tile-sequence "compose-image" parts))
         (count (length parts)))
    (if (> count 64) (error "compose-image: at most 64 parts"))
    (let* ((encoded
             (map (lambda (part)
                    (let ((part (%tile-sequence "compose-image" part)))
                      (if (not (= (length part) 9)) (error "compose-image: each part is (image x y w h sx sy sw sh)"))
                      (%image-size "compose-image" (list-ref part 3) (list-ref part 4))
                      (%image-size "compose-image" (list-ref part 7) (list-ref part 8))
                      (%display-dimension "compose-image" (list-ref part 5))
                      (%display-dimension "compose-image" (list-ref part 6))
                      (vector-append (%display-i32 (%image-handle "compose-image" (car part)))
                                     (%pixel-coordinates "compose-image" (cdr part)))))
                  parts))
           (bytes (%graphics-text-call 1 429
                    (apply vector-append
                      (cons (vector-append (%display-i32 width) (%display-i32 height)
                              (%display-i32 count) (make-vector 4 0)) encoded)))))
      (%make-bitmap (%display-u32 bytes 12)))))
