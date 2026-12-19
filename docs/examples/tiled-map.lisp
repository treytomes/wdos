;;; Finite XML-backed F6 example. Loading is quiet; explicit execution owns layer0.
(require 'tiled)
(require 'svg)
(define (%tiled-demo-drop-display! plane)
  ;; Like the finite display tour: a deferred refusal can stop the first
  ;; cleanup barrier. Retry uninstall once, release, then report that refusal.
  (let ((failure #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (guard (e (else (set! failure e) (uninstall-display! plane)))
          (uninstall-display! plane)))
      (lambda () (release-display! plane)))
    (when failure (raise failure))))
(define (demo-tiled-map)
  (unless (display-slot-unused? 0) (error "demo-tiled-map: needs unused layer0"))
  (let* ((map (string->tiled
     "<map orientation='orthogonal' width='4' height='3' tilewidth='16' tileheight='16'>
       <tileset firstgid='7' name='Meadow' tilewidth='16' tileheight='16' tilecount='4' columns='4'>
         <image source='/usr/images/jrpg-tiles.svg' width='64' height='16'/>
       </tileset>
       <layer id='1' name='Ground' width='4' height='3'><data encoding='csv'>7,7,8,7,7,9,0,7,8,7,7,10</data></layer>
     </map>"))
         (set (tiled-ref map 'tileset))
         (image #f) (tiles #f) (layer #f))
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (set! image (svg->image (svg-load (tiled-ref set 'image)) 64 16))
        (unless (and (= (image-width image) (tiled-ref set 'image-width))
                     (= (image-height image) (tiled-ref set 'image-height)))
          (error "demo-tiled-map: actual atlas size differs"))
        (set! tiles (make-tile-set image 16 16))
        (set! layer (make-display 'tile))
        (set-display-tile-set! layer tiles)
        (set-cell-size! layer 32 32)
        (set-tile-map! layer (tiled-layer-matrix (car (tiled-ref map 'layers))))
        (install-display! layer 0)
        (wait-frame))
      (lambda ()
        ;; Attempt every owned dependency's cleanup even if an earlier one
        ;; refuses. Persistent host refusals are reported, not called atomic.
        (let ((failure #f))
          (let ((clean (lambda (f)
                         (guard (e (else (unless failure (set! failure e)))) (f)))))
            (when layer (clean (lambda () (%tiled-demo-drop-display! layer))))
            (when tiles (clean (lambda () (release-tile-set! tiles))))
            (when image (clean (lambda () (release-image! image)))))
          (when failure (raise failure)))))))
(when (main-module?) (demo-tiled-map))
