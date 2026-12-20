;;; Quiet load. Explicit execution configures gain, never plays or unlocks sound.
(define (demo-audio-master-volume gain)
  (set-audio-master-volume! gain)
  (audio-master-volume))
(when (main-module?) (demo-audio-master-volume 4))
