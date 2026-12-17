;;; Finite nine-kind inspector, NOT an editor or a native-certification test.
;;; Load/require is quiet. Run-file observes one selected replacement; call
;;; (demo-native-input #f 120 250) for contextless typing/paste instead.
;;; Escape or 120 polls (including timeouts) ends in about30s without input.
;;; Output uses Unicode scalar numbers because the console font is CP437.
;;; No clipboard API, persistence, audio, graphics handle or system Save binding.
(define (demo-native-input context? budget timeout)
  (with-input-events '(key pointer wheel resize text composition edit replacement)
    (lambda ()
      (let ((partial #f) (completed 0) (revision 1) (context-live? context?)
            (first? #t))
        (define (scalars text) (map char->integer (string->list text)))
        (when context? (set-input-text-context! revision "hello" 1 4))
        (set-input-text-caret! 16 24 16)
        (let loop ((left budget))
          (when (> left 0)
            (let ((event (input-read-event timeout)))
              (when (and event
                         (not (input-event-matches? event 'escape '() 'down)))
                (let ((kind (input-event-kind event)))
                  (write (list 'event (input-event-sequence event)
                               (input-event-epoch event) kind))
                  (newline)
                  (case kind
                    ((key)
                     (write (list 'key (input-event-key-action event)
                                  (input-event-key event)
                                  (input-event-key-char event)
                                  (input-event-modifiers event)))
                     (newline)
                     (when (input-event-matches? event 'enter '(ctrl) 'down)
                       (display "Ctrl+Enter command matched") (newline)))
                    ((pointer wheel)
                     (let* ((p (input-event-position event))
                            (cell (input-position->console-cell (car p) (cadr p))))
                       (write (if (eq? kind 'pointer)
                                  (list 'pointer p cell
                                        (input-event-pointer-action event)
                                        (input-event-pointer-button event)
                                        (input-event-pointer-buttons event))
                                  (list 'wheel p cell (input-event-wheel-delta event)
                                        (input-event-wheel-unit event))))
                       (newline)))
                    ((resize)
                     (write (list 'resize (input-event-page-size event)
                                  (input-event-console-size event))) (newline))
                    ((composition)
                     ; Drafts are diagnostics only, never insertion.
                     (write (list 'preview (input-event-composition-action event)
                                  (scalars (input-event-composition-text event))))
                     (newline))
                    ((edit)
                     (write (list 'edit (input-event-edit-action event))) (newline))
                    ((recovery)
                     ; A loss invalidates partials and surrounding-context authority.
                     ; Do not reinstall guessed document state after native loss.
                     (set! partial #f)
                     ; The initial scope-return notice predates our installed
                     ; context. All subsequent loss removes its authority.
                     (unless (and first?
                                  (eq? (input-event-recovery-reason event) 'scope-return))
                       (set! context-live? #f))
                     (write (list 'recovery (input-event-recovery-reason event)
                                  (input-event-recovery-dropped event)
                                  (input-event-recovery-keys event)
                                  (input-event-recovery-buttons event))) (newline))
                    ((text replacement)
                     (let* ((replace? (eq? kind 'replacement))
                            (part (if replace? (input-event-replacement-part event)
                                      (input-event-text-part event)))
                            (stamp
                              (if replace?
                                  (list kind (input-event-replacement-id event)
                                        (input-event-epoch event)
                                        (input-event-replacement-revision event)
                                        (input-event-replacement-start event)
                                        (input-event-replacement-end event)
                                        (input-event-replacement-source event))
                                  (list kind (input-event-text-commit event)
                                        (input-event-epoch event)
                                        (input-event-text-source event))))
                            (text (if replace? (input-event-replacement-text event)
                                      (input-event-text event)))
                            (final? (if replace? (input-event-replacement-final? event)
                                        (input-event-text-final? event))))
                       (when (= part 0) (set! partial (vector stamp 0 "")))
                       (if (not (and partial
                                     (equal? stamp (vector-ref partial 0))
                                     (= part (vector-ref partial 1))
                                     (or (not replace?)
                                         (and context-live?
                                              (= revision (input-event-replacement-revision event))
                                              (= 1 (input-event-replacement-start event))
                                              (= 4 (input-event-replacement-end event))))))
                           (set! partial #f)
                           (let ((joined (string-append (vector-ref partial 2) text)))
                             ; <=16384 scalars guarantees <=64KiB UTF8.
                             (if (> (string-length joined) 16384) (set! partial #f)
                                 (begin
                                   (vector-set! partial 1 (+ part 1))
                                   (vector-set! partial 2 joined)
                                   (when final?
                                     (set! completed (+ completed 1))
                                     (write (list 'complete stamp (scalars joined)))
                                     (newline)
                                     (set! partial #f)
                                     ; One-operation inspector, not an editor.
                                     (when replace?
                                       (set! context-live? #f)
                                       (set! left 1))))))))))
                  (set! first? #f)
                  (loop (- left 1))))
              ; Timeouts also consume budget: never wait indefinitely unattended.
              (when (not event) (loop (- left 1))))))
        (list 'completed completed)))))
(when (main-module?)
  (write (demo-native-input #t 120 250))
  (newline))
