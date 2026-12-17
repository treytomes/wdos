(require "radio.lisp")
;; Share the bounded list viewport/gesture kernel; only selection semantics differ.
(define (ui-checkbox-group choices initial)
  "(ui-checkbox-group choices initial)
Requires console-ui. Construct a reusable multi-selection checkbox group from1..32 names or (value . label) pairs, using radio-group validation. Initial is a list of unique supplied values, or #f/() for none. Arrows navigate without toggling; Space/Enter and primary-click release toggle independently. No reader, modal or input ownership."
  (let* ((group (ui-radio-group choices #f))
         (initial (if initial initial '()))
         (values (map car (vector-ref group 0))))
    (unless (and (list? initial) (= (length initial) (length (delete-duplicates initial)))
                 (every (lambda (value) (member value values)) initial))
      (error "ui-checkbox-group: invalid initial selection"))
    (let ((selected (filter (lambda (i) (member (list-ref values i) initial)) (iota (length values)))))
      (vector-set! group 1 selected)
      (when (pair? selected) (vector-set! group 2 (car selected)) (vector-set! group 5 (car selected)))
      (vector-append group (vector 'checkbox)))))
(define (ui-checkbox-values group)
  "(ui-checkbox-values group)
Requires console-ui. Return a fresh list of selected values in original option order, regardless of toggle order. No selection returns (), not #f. Choice values use the same unique non-#f policy as radio groups."
  (map (lambda (i) (car (list-ref (vector-ref group 0) i)))
    (filter (lambda (i) (memv i (vector-ref group 1))) (iota (length (vector-ref group 0))))))
(define (ui-checkbox-state group)
  "(ui-checkbox-state group)
Requires console-ui. Copy checked indices, navigation position, hover, press and viewport state for incremental damage comparisons. No input or image authority."
  (ui-radio-state group))
(define (ui-checkbox-cancel! group)
  "(ui-checkbox-cancel! group)
Requires console-ui. Cancel checkbox hover/held press while retaining checked values and navigation. Use on ownership changes and teardown; no native queue flush."
  (ui-radio-cancel! group))
(define (ui-checkbox-damage before group rectangle)
  "(ui-checkbox-damage before group rectangle)
Requires console-ui. Plan changed check/focus/hover/press rows from ui-checkbox-state; scrolling invalidates the viewport, unchanged state produces no damage. Outer focus changes remain owner-owned."
  (ui-radio-damage before group rectangle))
(define (ui-checkbox-dispatch! group event rectangle focused?)
  "(ui-checkbox-dispatch! group event rectangle focused?)
Requires console-ui. Handle normalized multi-selection input in the owner's loop. Arrows/Home/End only navigate; Space/Enter or primary-click release toggles the original item once. Drag-out/cancel/modifier keys do not toggle; resize/recovery cancels presses. Return whether handled; no competing reader."
  (ui-radio-dispatch! group event rectangle focused?))
(define (ui-draw-checkbox-group! group rectangle focused? theme . damage)
  "(ui-draw-checkbox-group! group rectangle focused? theme [damage])
Requires console-ui. Paint reusable [x]/[ ] checkbox rows in a clipped scrolling viewport, with independent outer focus, hover and press styles. Pass #t or ui-checkbox-damage for incremental painting; no dialog or input ownership."
  (apply ui-draw-radio-group! (append (list group rectangle focused? theme) damage)))
