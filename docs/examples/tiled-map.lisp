;;; Finite XML-backed F6 example. Loading is quiet; explicit execution owns layer0.
(require 'tiled)
(require 'svg)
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
        (set-display-mode! 0 'tile)
        (set! layer (display-layer 0))
        (set-display-tile-set! layer tiles)
        (set-cell-size! layer 32 32)
        (set-tile-map! layer (tiled-layer-matrix (car (tiled-ref map 'layers))))
        (wait-frame))
      (lambda ()
        (when layer (clear! layer) (set-display-tile-set! layer #f))
        (when tiles (release-tile-set! tiles))
        (when image (release-image! image))
        (when layer (set-display-mode! 0 'off))))))
(when (main-module?) (demo-tiled-map))
