;;; (run-file "/usr/examples/unicode-buffer.lisp") starts a small controlled buffer.
;;; Initial "hello", scalar selection [1,4): typing X yields "hXo".
;;; Escape, 40 events or 1000ms inactivity stops. Returned text stays Unicode,
;;; although the CP437 console cannot render all of it. Not a full editor:
;;; no word/grapheme navigation, undo/redo, document layout or OS-IME guarantee.
;;; 600 scalar document bound <=2400 UTF8 bytes, below the 3000-byte context cap.
;;; After load, (demo-text-commits 40 1000) demonstrates CONTEXTLESS commits
;;; instead: append-only, maximum6000 scalars, no replacement or deletion model.
(define (demo-text-commits budget timeout)
  (with-input-events '(key text composition edit)
    (lambda ()
      (set-input-text-caret! 16 24 16)
      (let loop ((left budget) (buffer "") (partial "")
                 (stamp #f) (part 0))
        (if (= left 0) buffer
            (let ((event (input-read-event timeout)))
              (cond
                ((not event) buffer)
                ((input-event-matches? event 'escape '() 'down) buffer)
                ((eq? (input-event-kind event) 'recovery)
                 (loop (- left 1) buffer "" #f 0))
                ((eq? (input-event-kind event) 'text)
                 (let* ((next-stamp (list (input-event-text-commit event)
                                          (input-event-epoch event)
                                          (input-event-text-source event)))
                        (index (input-event-text-part event))
                        (valid (and (= index part)
                                    (or (= part 0) (equal? stamp next-stamp))))
                        (next (if valid (string-append partial (input-event-text event)) "")))
                   (cond
                     ((or (not valid) (> (string-length next) 16384))
                      (loop (- left 1) buffer "" #f 0))
                     ((input-event-text-final? event)
                      (loop (- left 1)
                            (if (<= (+ (string-length buffer) (string-length next)) 6000)
                                (string-append buffer next) buffer)
                            "" #f 0))
                     (else (loop (- left 1) buffer next next-stamp (+ part 1))))))
                ((eq? (input-event-kind event) 'composition)
                 (write (list 'preedit (input-event-composition-action event)
                              (input-event-composition-text event))) (newline)
                 (loop (- left 1) buffer partial stamp part))
                (else
                 ; Native edit intentions are NOT key-derived insertion/deletion.
                 (when (eq? (input-event-kind event) 'edit)
                   (write (list 'unimplemented-edit (input-event-edit-action event))) (newline))
                 (loop (- left 1) buffer partial stamp part)))))))))

(define (demo-unicode-buffer budget timeout)
  (with-input-events '(key text composition edit replacement resize)
    (lambda ()
      (let ((buffer "hello") (revision 0) (start 1) (end 4)
            (partial #f) (draft ""))
        (define (refresh)
          (set-input-text-context! revision buffer start end)
          ; Fixed sample geometry, in CSS pixels, NOT console cells or DPR.
          (set-input-text-caret! 16 24 16))
        (define (invalidate)
          (set! partial #f) (set! draft "")
          (set! revision (+ revision 1)) (refresh))
        (refresh)
        (let loop ((left budget))
          (when (> left 0)
            (let ((event (input-read-event timeout)))
              (cond
                ((not event) #f)
                ((input-event-matches? event 'escape '() 'down) #f)
                (else
                  (case (input-event-kind event)
                    ((recovery) (invalidate))
                    ((composition)
                     ; Preview only. Never insert a draft into the document.
                     (set! draft
                       (if (memq (input-event-composition-action event) '(start update))
                           (input-event-composition-text event) "")))
                    ((edit)
                     ; Context-selected deletion is a replacement. History is owned
                     ; by a real editor; do not ALSO delete on Backspace key edges.
                     (write (list 'unimplemented-history-or-edit
                                  (input-event-edit-action event))) (newline))
                    ((replacement)
                     (let* ((id (input-event-replacement-id event))
                            (rev (input-event-replacement-revision event))
                            (a (input-event-replacement-start event))
                            (b (input-event-replacement-end event))
                            (source (input-event-replacement-source event))
                            (epoch (input-event-epoch event))
                            (part (input-event-replacement-part event))
                            (stamp (list id rev a b source epoch)))
                       (when (= part 0) (set! partial (vector stamp 0 "")))
                       (if (not (and partial (= rev revision)
                                     (equal? stamp (vector-ref partial 0))
                                     (= part (vector-ref partial 1))
                                     (<= 0 a b (string-length buffer))))
                           (set! partial #f)
                           (let ((text (string-append (vector-ref partial 2)
                                                     (input-event-replacement-text event))))
                             ; Conservative 16384-scalar partial bound <=64KiB UTF8.
                             (if (> (string-length text) 16384) (set! partial #f)
                                 (begin
                                   (vector-set! partial 1 (+ part 1))
                                   (vector-set! partial 2 text)
                                   (when (input-event-replacement-final? event)
                                     (let ((next (string-append (substring buffer 0 a) text
                                                               (substring buffer b (string-length buffer)))))
                                       (when (<= (string-length next) 600)
                                         (set! buffer next)
                                         (set! start (+ a (string-length text)))
                                         (set! end start))
                                       (invalidate)))))))))
                    ((key)
                     (when (input-event-matches? event 'enter '(ctrl) 'down)
                       (display "Ctrl+Enter command matched") (newline)))
                    ((resize) (refresh))
                    ; Installed context emits replacements, not duplicate text.
                    ((text) (invalidate)))
                  (loop (- left 1)))))))
        buffer))))
(when (main-module?)
  (write (demo-unicode-buffer 40 1000))
  (newline))
;;; Loading is quiet. Revisions/selection/partials are local, never image state.
