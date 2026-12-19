;;; Run in a FRESH demo session: layers 0, 1 and 2 must be unused, including reserves.
;;; (load ...) / (require ...) only define the demo; (run-file ...) runs it.
;;; A small JRPG scene, every picture drawn from /usr/images at load time:
;;; the ground is jrpg-tiles.svg rendered into a tile set and laid out as a
;;; 20x10 map of 64x64 tiles on layer 2, with slime sprites on layer 1 and a
;;; transparent console-ui on text layer 0. Arrows steer the slime, with
;;; smooth 160ms steps, water/tree collision and a following pixel camera.
;;; Water alternates cached reflected tiles every 400ms. The sign's
;;; post has a swept ground collider; its board can overlap the slime behind.
;;; Space while standing nearby touches the sign. View toggles pause/grid; the bottom bar shows position
;;; and controls. File > Exit or Escape ends the compiled demo. For a finite
;;; reference-evaluator smoke test, load quietly, then (demo-jrpg-scene 10):
;;; finite tests render 32px artwork at 64px geometry to fit its replay journal.
;;; No files written; touches only layers 0/1/2 and restores input.
;;; Quiet /usr/sounds SFX accompany step/bump, sign touch and UI toggles.
;;; View > Sound effects / M mutes; browser sound needs genuine Enable sound.
;;; Clips are rendered once per run; one owned voice is stopped on cleanup.
;;; Direct startup shows a bounded loading log before library/assets work.
;;; The same owned text plane is handed to the UI and released on abort/exit.
;;; Escape cancels loading at stage boundaries. F1/Help lists controls.
;;; F2/File restarts in place, keeping cached assets and grid/sound preferences.
(require 'console-ui)
;; Quiet explicit loads prepare the finite/reference helpers. Direct run-file
;; defers the heavier libraries until the loading panel is visible.
(unless (main-module?)
  (require 'svg)
  (require 'sfx))

(define (%jrpg-make-sounds)
  ;; clips,one owned voice,enabled,last-cue-time,state. Never activate sound.
  (let ((bank (vector '() #f #t -1000 'unavailable)))
    (guard (e (else (vector-set! bank 2 #f) (vector-set! bank 4 'assets-refused)))
      (require 'sfx)
      (vector-set! bank 0
        (map (lambda (name)
               (cons name (sfx->clip (sfx-load
                 (string-append "/usr/sounds/" (symbol->string name) ".sfx")))))
             '(wall pickup rotate))))
    (when (vector-ref bank 2)
      (guard (e (else (vector-set! bank 2 #f) (vector-set! bank 4 'refused)))
        (vector-set! bank 4 (audio-state))))
    bank))

(define (%jrpg-stop-sounds! bank)
  (let ((voice (vector-ref bank 1)))
    (if (not voice) #t
        (guard (e (else (vector-set! bank 2 #f) (vector-set! bank 4 'refused) #f))
          (when (eq? (audio-voice-state voice) 'playing) (audio-stop! voice))
          (vector-set! bank 1 #f)
          #t))))

(define (%jrpg-loading-log overlay cancel)
  ;; Preparation and gameplay share one general input owner. Read only at
  ;; stage boundaries, never concurrently with the later ui-drive! reader.
  (let ((history '()) (previous-size #f) (stage 0)
        (theme (ui-theme color:light-gray (color 20 28 40) (color 30 50 70)
                         color:blue color:white color:light-cyan color:dark-gray)))
    (define (poll!)
      (let loop ((remaining 64))
        (when (> remaining 0)
          (let ((event (input-read-event 0)))
            (when event
              (if (input-event-matches? event 'escape '() 'down) (cancel)
                  (loop (- remaining 1))))))))
    (lambda (message)
      (poll!)
      (set! stage (+ stage 1))
      (set! history (cons message history))
      (when (> (length history) 12)
        (set! history (reverse (cdr (reverse history)))))
      (let* ((size (display-dimensions overlay))
             (width (min 74 (max 0 (- (car size) 4))))
             (height (min 18 (max 0 (- (cadr size) 4))))
             (r (ui-rectangle (max 0 (quotient (- (car size) width) 2))
                              (max 0 (quotient (- (cadr size) height) 2)) width height))
             (lines (let keep ((rest history) (count (max 0 (- height 5))) (out '()))
                      (if (or (null? rest) (= count 0)) out
                          (keep (cdr rest) (- count 1) (cons (car rest) out))))))
        (unless (equal? size previous-size)
          (display-clear! overlay)
          (set! previous-size size))
        (ui-draw-to-display! overlay r
          (lambda ()
            (ui-draw-window! r "Loading JRPG scene" theme)
            (ui-write! r (+ (vector-ref r 0) 2) (+ (vector-ref r 1) 3)
              (string-append "Stage " (number->string stage) " - Esc: cancel loading")
              color:light-cyan (vector-ref theme 1))
            (let show ((rest lines) (row (+ (vector-ref r 1) 4)))
              (unless (null? rest)
                (let ((current? (null? (cdr rest))))
                  (ui-write! r (+ (vector-ref r 0) 2) row
                    (string-append (if current? "> " "  ") (car rest))
                    (if current? color:light-cyan color:light-gray) (vector-ref theme 1)))
                (show (cdr rest) (+ row 1))))))
        ;; Deliver the log and grant the page a frame before the next CPU stage.
        (console-flush)
        (wait-frame)
        (poll!)))))

(define (%jrpg-play-sound! bank cue now)
  (and (vector-ref bank 2) (pair? (vector-ref bank 0))
    (or (memq cue '(touch ui)) (>= (- now (vector-ref bank 3)) 100))
    (guard (e (else
               (vector-set! bank 2 #f) (vector-set! bank 4 'refused)
               (%jrpg-stop-sounds! bank) #f))
      (let ((state (audio-state)))
        (vector-set! bank 4 state)
        ;; No pending queue or retry: only this explicit event can play.
        (and (eq? state 'ready) (%jrpg-stop-sounds! bank)
          (let* ((name (case cue ((step blocked) 'wall) ((touch) 'pickup) (else 'rotate)))
                 (gain (case cue ((step) 0.004) ((blocked) 0.012) ((touch) 0.02) (else 0.006)))
                 (clip (cdr (assq name (vector-ref bank 0)))))
            (vector-set! bank 3 now)
            (vector-set! bank 1 (audio-play-voice! clip gain))
            #t))))))

;; 0 grass, 1 water, 2 path, 3 tree.
(define jrpg-scene-map
  '#(#(3 0 0 0 3 0 0 0 0 3 0 0 3 0 0 0 3 0 0 3)
     #(0 0 1 1 0 0 3 0 0 0 0 3 0 0 1 1 1 0 0 0)
     #(2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2)
     #(0 0 0 0 0 0 0 1 1 0 0 0 0 0 0 0 1 1 0 0)
     #(3 0 3 0 0 0 0 1 1 3 0 3 0 0 3 0 1 1 0 3)
     #(0 0 0 3 0 0 0 0 0 0 0 0 3 0 0 0 0 0 3 0)
     #(0 1 1 0 0 3 0 0 1 1 0 0 0 0 0 3 0 0 0 0)
     #(2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2 2)
     #(0 0 0 0 0 0 0 0 1 1 0 0 0 1 1 0 0 0 0 0)
     #(3 0 0 3 0 0 3 0 0 0 0 3 0 1 1 0 3 0 0 3)))

(define jrpg-scene-cell 64)
(define jrpg-scene-sign '(1 3))
;; Entity #(id column row local ground-collider #(x y width height)).
;; The sign's board is overhead: only its padded post/base is solid.
(define jrpg-scene-entities
  (list (vector 'sign (car jrpg-scene-sign) (cadr jrpg-scene-sign) (vector 26 48 12 10))))

(define (%jrpg-entity-bounds entity)
  (let* ((r (vector-ref entity 3))
         (x (+ (* (vector-ref entity 1) jrpg-scene-cell) (vector-ref r 0)))
         (y (+ (* (vector-ref entity 2) jrpg-scene-cell) (vector-ref r 1))))
    (list x y (+ x (vector-ref r 2)) (+ y (vector-ref r 3)))))

(define (%jrpg-blocking-entity from-column from-row to-column to-row)
  ;; Sweep a 20x12 ground footprint centered on the slime's feet/shadow.
  ;; Steps are axis-aligned; testing the whole swept rectangle prevents
  ;; tunnelling through a small post between otherwise clear tile endpoints.
  (let* ((x0 (+ (* from-column jrpg-scene-cell) 32))
         (y0 (+ (* from-row jrpg-scene-cell) 26))
         (x1 (+ (* to-column jrpg-scene-cell) 32))
         (y1 (+ (* to-row jrpg-scene-cell) 26))
         (left (- (min x0 x1) 10)) (top (- (min y0 y1) 6))
         (right (+ (max x0 x1) 10)) (bottom (+ (max y0 y1) 6)))
    (find (lambda (entity)
            (let ((r (%jrpg-entity-bounds entity)))
              (and (< left (caddr r)) (> right (car r))
                   (< top (cadddr r)) (> bottom (cadr r)))))
          jrpg-scene-entities)))

(define (%jrpg-passable? column row)
  (and (<= 0 row) (< row (vector-length jrpg-scene-map))
       (<= 0 column) (< column (vector-length (vector-ref jrpg-scene-map row)))
       (memv (vector-ref (vector-ref jrpg-scene-map row) column) '(0 2))
       #t))

(define (%jrpg-near-sign? column row)
  (<= (+ (abs (- column (car jrpg-scene-sign)))
          (abs (- row (cadr jrpg-scene-sign)))) 1))

(define (%jrpg-hint column row)
  (if (%jrpg-near-sign? column row) "Space: touch sign" "Arrows: move"))

(define (%jrpg-camera column row width height)
  ;; Follow the interpolated feet position in CSS pixels, clamped to exact
  ;; map edges. A viewport larger than the world pins that axis to zero.
  (let ((world-width (* (vector-length (vector-ref jrpg-scene-map 0)) jrpg-scene-cell))
        (world-height (* (vector-length jrpg-scene-map) jrpg-scene-cell)))
    (list (max 0 (min (- (* (+ column 1/2) jrpg-scene-cell) (/ width 2))
                     (max 0 (- world-width width))))
          (max 0 (min (- (+ (* row jrpg-scene-cell) 26) (/ height 2))
                     (max 0 (- world-height height)))))))

(define (%jrpg-window-map camera-x camera-y . phase)
  (list->vector
    (map (lambda (row)
           (list->vector (map (lambda (tile)
             (if (and (= tile 1) (pair? phase) (= (car phase) 1)) 5 tile))
             (vector->list (vector-copy row camera-x)))))
         (vector->list (vector-copy jrpg-scene-map camera-y)))))

(define (%jrpg-water-atlas raster cell)
  ;; Two immutable atlas rows. Only water in the second row is reflected.
  ;; Construct once; animation selects indices 1/5, never uploads image bytes.
  (let* ((source (raster-rgba raster)) (width (* 4 cell))
         (row-bytes (* width cell 4)) (bytes (make-bytevector (* row-bytes 2) 0)))
    (do ((at 0 (+ at 1))) ((= at row-bytes))
      (let ((value (bytevector-u8-ref source at)))
        (bytevector-u8-set! bytes at value)
        (bytevector-u8-set! bytes (+ at row-bytes) value)))
    (do ((y 0 (+ y 1))) ((= y cell))
      (do ((x 0 (+ x 1))) ((= x cell))
        (let ((from (* (+ cell (- cell 1 x) (* y width)) 4))
              (to (* (+ cell x (* (+ y cell) width)) 4)))
          (do ((channel 0 (+ channel 1))) ((= channel 4))
            (bytevector-u8-set! bytes (+ to channel)
                               (bytevector-u8-ref source (+ from channel)))))))
    bytes))

(define (%jrpg-grid-bytes! bytes cell)
  (let ((width (* 4 cell)) (height (* 2 cell)))
    (do ((y 0 (+ y 1))) ((= y height))
      (do ((x 0 (+ x 1))) ((= x width))
        (when (or (= (modulo x cell) 0) (= (modulo x cell) (- cell 1))
                  (= (modulo y cell) 0) (= (modulo y cell) (- cell 1)))
          (let ((at (* (+ x (* y width)) 4)))
            (bytevector-u8-set! bytes at 40) (bytevector-u8-set! bytes (+ at 1) 40)
            (bytevector-u8-set! bytes (+ at 2) 40) (bytevector-u8-set! bytes (+ at 3) 255))))))
  bytes)

(define %jrpg-sign-svg
  "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><rect x=\"29\" y=\"27\" width=\"6\" height=\"29\" fill=\"#805020\"/><rect x=\"15\" y=\"10\" width=\"34\" height=\"22\" rx=\"2\" fill=\"#603810\"/><rect x=\"18\" y=\"13\" width=\"28\" height=\"16\" fill=\"#e8c880\"/><path d=\"M23 21H39M34 17L39 21L34 25\" stroke=\"#603810\" stroke-width=\"2\" fill=\"none\"/></svg>")

(define (%jrpg-position! body under frames elapsed tick previous-frame)
  (let ((margin (quotient jrpg-scene-cell 2))
        (span (* (- (vector-length (vector-ref jrpg-scene-map 0)) 1)
                 jrpg-scene-cell)))
    (let* ((x (+ margin (if tick (quotient (* span tick) 9)
                           (modulo (quotient elapsed 6) span))))
           (frame (modulo (if tick (quotient tick 2) (quotient elapsed 120)) 4))
           (y (* 2 jrpg-scene-cell)))
      (set-sprite-position! under x y)
      (set-sprite-position! body x y)
      (unless (= frame previous-frame)
        (set-sprite-image! body (list-ref frames frame)))
      frame)))

(define (%jrpg-walk body under frames limit)
  ;; Finite, low-resolution smoke test: no native UI/input scope.
  (let loop ((tick 0) (previous-frame -1))
    (unless (= tick limit)
      (let ((frame (%jrpg-position! body under frames 0 tick previous-frame)))
        (wait-frame)
        (loop (+ tick 1) frame)))))

(define (%jrpg-ui overlay ground body under sign frames tiles grid-tiles sounds)
  (let* ((theme (ui-theme color:black color:transparent color:light-gray
                         color:blue color:white color:red color:dark-gray))
         ;; column,row,animation-time,frame,paused,grid,camera-x,camera-y,
         ;; viewport-width,viewport-height,status,motion,queued-key,water-phase,
         ;; cached world-water maps. Camera coordinates are CSS pixels.
          ;; Motion is #(from-x from-y to-x to-y ms key); tail is facing,
          ;; blocked-flash milliseconds, applied tint and post-restart held keys.
          (model (vector 1 2 0 -1 #f #f -1 -1 0 0 (%jrpg-hint 1 2)
                         #f #f 0 (vector (%jrpg-window-map 0 0 0) (%jrpg-window-map 0 0 1))
                         'down 0 #f '()))
         (bar (ui-menu-bar
                (list (ui-menu-heading 'file "File" 'f
                        (list (ui-menu-item 'exit "Exit" 'button #f #t)
                              (ui-menu-item 'restart "Restart (F2)" 'button #f #t)))
                      (ui-menu-heading 'view "View" 'v
                        (list (ui-menu-item 'pause "Pause animation (P)" 'checkbox #f #t)
                              (ui-menu-item 'grid "Tile grid (G)" 'checkbox #f #t)
                              (ui-menu-item 'sound "Sound effects (M)" 'checkbox
                                 (vector-ref sounds 2) (pair? (vector-ref sounds 0)))))
                      (ui-menu-heading 'help "Help" 'h
                        (list (ui-menu-item 'controls "Controls (F1)" 'button #f #t))))
                theme "JRPG | F1 help | F2 restart | Esc exit")))
    (define (status! app)
      (ui-invalidate! app (ui-rectangle 0 (max 0 (- (cadr (ui-size app)) 1))
                                      (car (ui-size app)) 1)))
    (define (chrome! app)
      (ui-invalidate! app (ui-rectangle 0 0 (car (ui-size app)) (min 6 (cadr (ui-size app))))))
    (define (refresh-menu! app)
      (ui-menu-bar-update! app bar
        (list (ui-menu-heading 'file "File" 'f
                (list (ui-menu-item 'exit "Exit" 'button #f #t)
                      (ui-menu-item 'restart "Restart (F2)" 'button #f #t)))
              (ui-menu-heading 'view "View" 'v
                (list (ui-menu-item 'pause "Pause animation (P)" 'checkbox (vector-ref model 4) #t)
                      (ui-menu-item 'grid "Tile grid (G)" 'checkbox (vector-ref model 5) #t)
                      (ui-menu-item 'sound "Sound effects (M)" 'checkbox
                        (vector-ref sounds 2) (pair? (vector-ref sounds 0)))))
              (ui-menu-heading 'help "Help" 'h
                (list (ui-menu-item 'controls "Controls (F1)" 'button #f #t))))))
    (define (cue! app name)
      (let ((enabled (vector-ref sounds 2)) (state (vector-ref sounds 4)))
        (%jrpg-play-sound! sounds name (get-internal-real-time))
        (unless (eq? enabled (vector-ref sounds 2)) (refresh-menu! app) (chrome! app))
        (unless (eq? state (vector-ref sounds 4)) (status! app))))
    (define (stop! app)
      (let ((enabled (vector-ref sounds 2)) (state (vector-ref sounds 4)))
        (%jrpg-stop-sounds! sounds)
        (unless (eq? enabled (vector-ref sounds 2)) (refresh-menu! app) (chrome! app))
        (unless (eq? state (vector-ref sounds 4)) (status! app))))
    (define (command! app id)
      (case id
        ((exit) (ui-quit! app))
        ((controls) (help! app))
        ((restart)
         (ui-menu-bar-close! app bar 'restart)
         (stop! app)
         (for-each (lambda (entry) (vector-set! model (car entry) (cadr entry)))
           '((0 1) (1 2) (2 0) (3 -1) (4 #f) (6 -1) (7 -1)
             (11 #f) (12 #f) (13 0) (15 down) (16 0)))
         (vector-set! model 10 (%jrpg-hint 1 2))
         (vector-set! model 18 (filter input-key-down? '(left right up down)))
         (set-tile-map! ground (vector-ref (vector-ref model 14) 0))
         (refresh-menu! app) (chrome! app) (status! app)
         (ui-input-boundary! app) (cue! app 'ui))
        ((pause)
         (vector-set! model 4 (not (vector-ref model 4)))
         (stop! app)
         (vector-set! model 10 (if (vector-ref model 4) "Paused: P to resume"
                                 (%jrpg-hint (vector-ref model 0) (vector-ref model 1))))
         (refresh-menu! app) (chrome! app) (status! app) (cue! app 'ui))
        ((grid)
         (vector-set! model 5 (not (vector-ref model 5)))
         (set-display-tile-set! ground (if (vector-ref model 5) grid-tiles tiles))
         (refresh-menu! app) (chrome! app) (status! app) (cue! app 'ui))
        ((sound)
         (if (pair? (vector-ref sounds 0))
             (begin
               (vector-set! sounds 2 (not (vector-ref sounds 2)))
               (unless (vector-ref sounds 2) (stop! app))
               (refresh-menu! app) (chrome! app) (status! app)
               (when (vector-ref sounds 2) (cue! app 'ui)))
             (begin (vector-set! model 10 "Sound assets unavailable") (status! app))))))
    (define (move! app key)
      (unless (or (vector-ref model 4) (memq key (vector-ref model 18)))
        (if (vector-ref model 11)
            (vector-set! model 12 key)
             (let* ((dx (case key ((left) -1) ((right) 1) (else 0)))
               (dy (case key ((up) -1) ((down) 1) (else 0)))
               (x (+ (vector-ref model 0) dx)) (y (+ (vector-ref model 1) dy)))
           (unless (eq? key (vector-ref model 15))
             (vector-set! model 15 key) (status! app))
           (if (%jrpg-passable? x y)
               (let ((entity (%jrpg-blocking-entity (vector-ref model 0) (vector-ref model 1) x y)))
                 (if entity
                     (begin
                       (vector-set! model 10
                          (string-append "Blocked by " (symbol->string (vector-ref entity 0))
                                         " at " (number->string x) "," (number->string y)))
                        (vector-set! model 16 120)
                        (status! app) (cue! app 'blocked))
                       (begin
                         (vector-set! model 11 (vector (vector-ref model 0) (vector-ref model 1) x y 0 key))
                         (vector-set! model 10 "Moving - finish the step before interacting")
                         (status! app)
                         (cue! app 'step))))
              (begin (vector-set! model 10
                        (string-append "Blocked at " (number->string x) "," (number->string y)
                                       ": water/tree or map edge"))
                      (vector-set! model 16 120)
                      (status! app) (cue! app 'blocked)))))))
    (define (advance! app elapsed)
      ;; At most two complete 160ms steps under ui-step!'s 250ms clamp.
      ;; Held keys continue immediately, without waiting for OS autorepeat.
      (let loop ((remaining elapsed) (budget 3))
        (let ((motion (vector-ref model 11)))
          (when (and motion (> remaining 0) (> budget 0))
            (let ((used (min remaining (- 160 (vector-ref motion 4)))))
              (vector-set! motion 4 (+ (vector-ref motion 4) used))
              (when (= (vector-ref motion 4) 160)
                (vector-set! model 0 (vector-ref motion 2))
                (vector-set! model 1 (vector-ref motion 3))
                (vector-set! model 11 #f)
                (vector-set! model 10
                  (%jrpg-hint (vector-ref model 0) (vector-ref model 1)))
                (status! app)
                (let ((next (or (vector-ref model 12)
                                (and (vector-ref motion 5) (input-key-down? (vector-ref motion 5))
                                     (vector-ref motion 5)))))
                  (vector-set! model 12 #f)
                  (when next (move! app next)))
                (loop (- remaining used) (- budget 1))))))))
    (define (repair-modal! owner)
      (for-each (lambda (r) (ui-invalidate! owner r)) (vector-ref owner 14))
      (vector-set! owner 14 '())
      (status! owner))
    (define (help! app)
      (ui-menu-bar-close! app bar 'help)
      (stop! app) (cue! app 'ui)
      (ui-open-dialog! app
        (ui-alert-dialog "Controls"
          "Arrows: smooth tile movement (hold to continue).\nWater, trees and the signpost block movement.\nSpace: touch a nearby sign while standing.\nP / View: pause. G: tile grid. M: sound.\nF2 / File: restart; keeps grid and sound settings.\nF10 / Alt+F/V/H: menus. F1: this help.\nEscape: close menu/dialog, or exit.\nLoading: Escape cancels after the current stage.\nBrowser audio: click Enable sound first."
          (lambda (owner result)
            (vector-set! model 10 (%jrpg-hint (vector-ref model 0) (vector-ref model 1)))
            (repair-modal! owner))))
      (status! app))
    (define (touch-sign! app)
      (cond
        ((vector-ref model 11)
         (vector-set! model 10 "Stop next to the sign to touch it")
         (status! app))
        ((%jrpg-near-sign? (vector-ref model 0) (vector-ref model 1))
          (begin
            (ui-menu-bar-close! app bar 'dialog)
            (cue! app 'touch)
            (ui-open-dialog! app
              (ui-alert-dialog "Trail sign"
                "You touch the wooden sign.\nWelcome to the little valley!\nWater, trees and the signpost block the way.\nFollow the paths and explore; there is nothing to fight."
                (lambda (owner result)
                  ;; This owner repairs the transparent display; suppress the
                  ;; standard modal's console-targeted uncover sink.
                  (vector-set! model 10 "Sign touched | Arrows: move")
                  (repair-modal! owner))))
            (status! app)))
        (else
          (vector-set! model 10 "No sign nearby: try the sign below the start")
          (status! app))))
    (ui-application model
      (lambda (app size)
        ;; Layout-only clear also removes hidden old footer backing on resize.
        (display-clear! overlay)
        (let ((page (display-size)))
          (vector-set! model 8 (car page)) (vector-set! model 9 (cadr page)))
        '())
      (lambda (app event target)
        (case (vector-ref event 0)
          ((command) (command! app target))
          ((menu-open menu-close)
           (when (eq? (vector-ref event 0) 'menu-open) (stop! app))
           (vector-set! model 12 #f)
           (when (vector-ref model 11) (vector-set! (vector-ref model 11) 5 #f))
           (chrome! app))
          ((resize recovery)
           (stop! app)
           (ui-menu-bar-close! app bar (vector-ref event 0))
           (vector-set! model 12 #f)
            (when (vector-ref model 11) (vector-set! (vector-ref model 11) 5 #f))
            (when (eq? (vector-ref event 0) 'recovery) (vector-set! model 18 '()))
           (ui-invalidate! app #t))
          (else
            ;; Use the shared bar dispatcher/painter in this application's
            ;; target-aware render callback, not ui-render!'s console sink.
            (cond
              ((and (eq? (vector-ref event 0) 'key) (eq? (vector-ref event 1) 'down)
                    (null? (vector-ref event 4)) (memq (vector-ref event 2) '(f1 f2)))
               (command! app (if (eq? (vector-ref event 2) 'f1) 'controls 'restart)))
              ((%ui-menu-bar-dispatch! app bar event)
                (when (or (eq? (vector-ref bar 6) #t) (pair? (vector-ref bar 6)))
                  (chrome! app)))
              (else
                (when (and (eq? (vector-ref event 0) 'key)
                           (null? (vector-ref event 4)))
                  (let ((key (vector-ref event 2)) (edge (vector-ref event 1)))
                    (cond ((eq? edge 'up)
                           (vector-set! model 18 (filter (lambda (held) (not (eq? held key))) (vector-ref model 18)))
                           (when (eq? key (vector-ref model 12)) (vector-set! model 12 #f)))
                           ((and (memq edge '(down repeat)) (memq key '(left right up down)))
                            (when (eq? edge 'down)
                              (vector-set! model 18
                                (filter (lambda (held) (not (eq? held key))) (vector-ref model 18))))
                            (move! app key))
                          ((eq? edge 'down)
                           (case key ((escape) (ui-quit! app))
                              ((p) (command! app 'pause)) ((g) (command! app 'grid))
                              ((m) (command! app 'sound))
                               ((space) (touch-sign! app))))))))))))
      (lambda (app now elapsed)
        (unless (or (ui-menu-bar-active? bar) (ui-modal app) (vector-ref model 4))
          (vector-set! model 2 (+ (vector-ref model 2) elapsed))
          (vector-set! model 16 (max 0 (- (vector-ref model 16) elapsed)))
          (advance! app (min elapsed 40)))
        (let* ((motion (vector-ref model 11))
               (fraction (if motion (/ (vector-ref motion 4) 160.0) 0))
               (wx (if motion (+ (vector-ref motion 0)
                     (* (- (vector-ref motion 2) (vector-ref motion 0)) fraction)) (vector-ref model 0)))
               (wy (if motion (+ (vector-ref motion 1)
                     (* (- (vector-ref motion 3) (vector-ref motion 1)) fraction)) (vector-ref model 1)))
               (camera (%jrpg-camera wx wy
                                     (vector-ref model 8) (vector-ref model 9)))
               (cx (car camera)) (cy (cadr camera))
               (water (modulo (quotient (vector-ref model 2) 400) 2)))
          (unless (and (= cx (vector-ref model 6)) (= cy (vector-ref model 7)))
            (set-tile-origin! ground (- cx) (- cy))
            (vector-set! model 6 cx) (vector-set! model 7 cy)
            (set-sprite-position! sign (- (* (+ (car jrpg-scene-sign) 1/2) jrpg-scene-cell) cx)
                                      (- (* (+ (cadr jrpg-scene-sign) 1/2) jrpg-scene-cell) cy))
            (status! app))
          (unless (= water (vector-ref model 13))
            ;; Camera translation preserves the full world; only water changes
            ;; select a cached full-map transaction.
            (set-tile-map! ground (vector-ref (vector-ref model 14) water))
            (vector-set! model 13 water))
          (let* ((frame (modulo (quotient (vector-ref model 2) 120) 4))
                 (x (- (* (+ wx 1/2) jrpg-scene-cell) cx))
                 (y (- (* wy jrpg-scene-cell) cy)))
            (set-sprite-position! under x y) (set-sprite-position! body x y)
             (unless (= frame (vector-ref model 3))
               (set-sprite-image! body (list-ref frames frame))
               (vector-set! model 3 frame))
             (let ((flash (> (vector-ref model 16) 0)))
               (unless (eq? flash (vector-ref model 17))
                 (set-sprite-tint! body (if flash (color 255 90 90) #f))
                 (vector-set! model 17 flash))))))
      (lambda (app damage)
        ;; Ordinary movement paints one footer row, not the whole text plane.
        ;; Menu and modal changes paint only their owned/uncovered rectangles.
        (let* ((surface (ui-surface app))
               (regions (if (eq? damage #t)
                  (append (list (ui-rectangle 0 0 (car (ui-size app)) (min 6 (cadr (ui-size app))))
                               (ui-rectangle 0 (max 0 (- (cadr (ui-size app)) 1)) (car (ui-size app)) 1))
                         (if (ui-modal app) (list (ui-dialog-rectangle (ui-size app) (ui-modal app))) '()))
                 damage)))
          (for-each (lambda (region)
            (let ((r (ui-intersection surface region)))
              (when r
          (ui-draw-to-display! overlay r
            (lambda ()
              (do ((row (vector-ref r 1) (+ row 1)))
                  ((= row (+ (vector-ref r 1) (vector-ref r 3))))
                (ui-write! r (vector-ref r 0) row (make-string (vector-ref r 2) #\space)
                           color:white color:transparent))
              (%ui-draw-menu-bar! app bar #t)
              (when (> (cadr (ui-size app)) 1)
                (let* ((row (- (cadr (ui-size app)) 1))
                       (status (ui-rectangle 0 row (car (ui-size app)) 1)))
                  (ui-write! status 0 row (make-string (car (ui-size app)) #\space)
                             color:white color:blue)
                  (ui-write! status 0 row
                    (string-append "Pos: " (number->string (vector-ref model 0)) ","
                      (number->string (vector-ref model 1)) " | Camera: "
                      (number->string (exact (floor (+ (vector-ref model 6) 0.5)))) ","
                      (number->string (exact (floor (+ (vector-ref model 7) 0.5))))
                      " | Face:" (case (vector-ref model 15) ((left) "L") ((right) "R") ((up) "U") (else "D"))
                      (if (vector-ref model 4) " | Paused" "")
                      " | Sound "
                      (cond ((eq? (vector-ref sounds 4) 'refused) "error")
                            ((eq? (vector-ref sounds 4) 'assets-refused) "assets")
                            ((not (vector-ref sounds 2)) "off")
                            (else (case (vector-ref sounds 4)
                                    ((ready) "on") ((blocked) "locked")
                                    ((suspended) "sleep") (else "n/a"))))
                      " | " (vector-ref model 10)) color:white color:blue)))
              (when (ui-modal app)
                (ui-draw-dialog! (ui-modal app) (ui-size app)
                                 (ui-dialog-theme color:transparent) #t)))))))
            regions)
          (vector-set! bar 7 '())))
      (lambda (app) (%jrpg-stop-sounds! sounds)))))

(define (demo-jrpg-scene . limits)
  "Explore with smooth 160ms arrow steps, collision, animated water and console-ui.
Direct startup shows a bounded loading log before sound/graphics preparation.
Escape cancels loading at stage boundaries; F1 opens Help and F2 restarts without asset reload.
Facing/hints and a brief blocked tint provide feedback; restart keeps grid/sound preferences.
Held arrows continue without an OS-repeat delay; release finishes the current tile.
Space touches a nearby sign while standing; its post blocks walking through, not standing behind.
View/P/G toggle pause and tile grid; View/M toggles optional quiet sound.
Browser sound requires genuine Enable sound; no automatic activation or replay.
File > Exit quits and stops only the demo's owned voice.
Optional 1..10 frame limit provides a lower-resolution finite smoke test in either evaluator.
Requires unused layers 0/1/2; Escape closes an open menu, or exits the scene.
Restores input and releases graphics on exit."
  (when (or (> (length limits) 1)
            (and (pair? limits)
                 (not (and (integer? (car limits)) (exact? (car limits))
                           (<= 1 (car limits) 10)))))
    (error "demo-jrpg-scene: optional frame limit must be an exact integer 1..10"))
  (for-each (lambda (slot)
              (unless (display-slot-unused? slot)
                (error "demo-jrpg-scene: layers 0/1/2 and their reserves must be unused")))
            '(0 1 2))
  (when (and (null? limits) (ui-current-application))
    (error "demo-jrpg-scene: nested UI refused"))
  (let ((raster-cell (if (null? limits) jrpg-scene-cell (quotient jrpg-scene-cell 2)))
        (sheet #f) (tiles #f) (grid-sheet #f) (grid-tiles #f)
        (sign-image #f) (sign #f) (frames '()) (shadow #f) (body #f) (under #f)
         (ground #f) (actors #f) (overlay #f) (sounds #f)
          (loading (lambda (message) #f))
          (cancel-token (vector 'jrpg-loading-cancelled)))
    (define (prepare-and-run!)
        (when (null? limits)
          (set! overlay (make-display 'text))
          (install-display! overlay 0)
          (set-display-colors! overlay color:white color:transparent)
          (display-clear! overlay)
          (set! loading (%jrpg-loading-log overlay (lambda () (raise cancel-token))))
          (loading "Preparing demo")
          (loading "Loading sound recipes")
          (set! sounds (%jrpg-make-sounds)))
        ;; Load time: every image is rendered once, before the first frame.
        (loading "Loading graphics library")
        (require 'svg)
        (loading "Rendering terrain SVG")
        (let ((raster (svg-render (svg-load "/usr/images/jrpg-tiles.svg") (* 4 raster-cell) raster-cell)))
          (if (null? limits)
              (begin
                (loading "Preparing water animation and tile grid")
                (let ((bytes (%jrpg-water-atlas raster raster-cell)))
                (set! sheet (rgba->image (* 4 raster-cell) (* 2 raster-cell) bytes))
                (%jrpg-grid-bytes! bytes raster-cell)
                (set! grid-sheet (rgba->image (* 4 raster-cell) (* 2 raster-cell) bytes))
                (set! grid-tiles (make-tile-set grid-sheet raster-cell raster-cell))))
              (set! sheet (raster->image raster))))
        (set! tiles (make-tile-set sheet raster-cell raster-cell))
        (loading "Loading slime SVG")
        (let ((slime (svg-load "/usr/images/slime-walk.svg")))
          (for-each (lambda (id)
                       (loading (string-append "Rendering slime " id))
                        (set! frames (append frames (list (svg->image slime raster-cell raster-cell 'id id)))))
                     '("walk-1" "walk-2" "walk-3" "walk-4"))
          (loading "Rendering shadow")
          (set! shadow (svg->image slime raster-cell raster-cell 'id "shadow")))
        (set! under (make-sprite shadow))
        (set! body (make-sprite (car frames)))
        (when (null? limits)
          (loading "Rendering sign")
          (set! sign-image (svg->image (string->svg %jrpg-sign-svg) 64 64))
          (set! sign (make-sprite sign-image))
          (set-sprite-position! under 96 128)
          (set-sprite-position! body 96 128)
          (set-sprite-position! sign 96 224))
        (unless (= raster-cell jrpg-scene-cell)
          (set-sprite-scale! under (/ jrpg-scene-cell raster-cell))
          (set-sprite-scale! body (/ jrpg-scene-cell raster-cell)))
        ;; The ground behind, the slime in front.
        (loading "Installing the scene")
        (set! ground (make-display 'tile)) ; keep transient authority out of globals/_
        (install-display! ground 2)
        (set-display-tile-set! ground tiles)
        (set-cell-size! ground jrpg-scene-cell jrpg-scene-cell)
        (set-tile-map! ground jrpg-scene-map)
        (set! actors (make-display 'sprite))
        (install-display! actors 1)
        (set-display-sort-by-y! actors #t)
        (display-add-sprite! actors under)
        (display-add-sprite! actors body)
        (when sign (display-add-sprite! actors sign))
        ;; No console screen lease: general input leaves program graphics visible.
        (if (null? limits)
            (begin
              (loading "Ready - arrows move, Space touches the sign")
              (ui-drive! (%jrpg-ui overlay ground body under sign frames tiles grid-tiles sounds)
                  (ui-driver (lambda () (display-dimensions overlay))
                             get-internal-real-time ui-read-events wait-frame console-flush)))
             (%jrpg-walk body under frames (car limits))))
    (guard (e ((eq? e cancel-token) (if #f #f)) (else (raise e)))
      (dynamic-wind
      (lambda () #f)
      (lambda ()
        (if (null? limits)
            (with-input-events '(key pointer wheel resize) prepare-and-run!)
            (prepare-and-run!)))
      (lambda ()
        (when overlay
          (dynamic-wind (lambda () #f)
            (lambda () (uninstall-display! overlay))
            (lambda () (release-display! overlay))))
        (when actors (display-clear-sprites! actors))
        (when body (release-sprite! body))
        (when under (release-sprite! under))
        (when sign (release-sprite! sign))
        (for-each release-image! frames)
        (when shadow (release-image! shadow))
        (when sign-image (release-image! sign-image))
        (when ground
          (clear! ground)
          (set-display-tile-set! ground #f))
        (when tiles (release-tile-set! tiles))
        (when grid-tiles (release-tile-set! grid-tiles))
        (when sheet (release-image! sheet))
        (when grid-sheet (release-image! grid-sheet))
        (for-each
          (lambda (target)
            (when target
              (dynamic-wind (lambda () #f)
                (lambda () (uninstall-display! target))
                (lambda () (release-display! target)))))
          (list actors ground))
        (when (and sounds (not (%jrpg-stop-sounds! sounds)))
          (error "demo-jrpg-scene: owned sound cleanup refused")))))))
(when (main-module?) (demo-jrpg-scene))
