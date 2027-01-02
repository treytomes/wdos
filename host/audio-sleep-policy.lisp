;;; Native audio-sleep admission data only. Listener/timeout/cancel/ACK lifecycle
;;; remains in src/os/audio-sleep.js; validation never creates platform authority.
(define (valid-sleep-snapshot value)
  (if (or (if (host-equal? (host-typeof value) (host-text "object")) #f #t)
          (host-null? value) (host-array? value))
      #f
      (and
        (host-equal?
          ((host-bind-data-method
             ((host-bind-data-method (host-object-keys value) (host-text "sort")))
             (host-text "join")) (host-text ","))
          (host-text "generation,sleeping,status"))
        (host-safe-integer? (host-get value (host-text "generation")))
        (host-greater-equal? (host-get value (host-text "generation")) (host-integer 0))
        (host-equal? (host-typeof (host-get value (host-text "sleeping"))) (host-text "boolean"))
        (let ((included
                ((host-bind-data-method
                   (host-array (host-text "initializing") (host-text "ready") (host-text "ack-timeout")
                               (host-text "unavailable") (host-text "unsupported"))
                   (host-text "includes")) (host-get value (host-text "status")))))
          (if (host-truth included)
              (if (host-truth (host-get value (host-text "sleeping")))
                  (host-greater? (host-get value (host-text "generation")) (host-integer 0))
                  #t)
              included)))))
(define (valid-ack-generation generation)
  (and (host-safe-integer? generation)
       (if (host-less-equal? generation (host-integer 0)) #f #t)))
