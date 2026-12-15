;;; Validated payload streaming into caller-selected sinks, not archive paths.
(require "inventory.lisp")
(require "inflate.lisp")
(define (%zip-read-payloads inventory on-entry . after-entry)
  ;; on-entry(entry, decode) must invoke decode(sink) exactly once. It owns
  ;; output ports/paths; only this function's final return certifies the whole
  ;; archive, including descriptors and source closure. Full chunks can reach
  ;; sinks before a late CRC/error; do not activate partial data.
  (unless (procedure? on-entry) (error "unzip: entry consumer must be a procedure"))
  (for-each (lambda (limit)
              (unless (and (exact-integer? limit) (<= 1 limit 2147483647))
                (error "unzip: invalid payload limit")))
            (list (%zip-output-limit) (%zip-total-output-limit)))
  ;; A second private trailing argument is the pinned importer's member list.
  ;; All headers/descriptors/extents still pass through %zip-locals. Skipped
  ;; payload bytes are not inflated or CRC-audited; the caller must first verify
  ;; its immutable whole-archive pin, and preflight the entire output tree.
  (let ((total 0) (produced 0)
        (selected (if (and (pair? after-entry) (pair? (cdr after-entry))) (cadr after-entry) #f)))
    (%zip-locals (%zip-inventory-source inventory) (%zip-inventory-size inventory)
                 (%zip-inventory-central-offset inventory) (%zip-inventory-entries inventory)
      (lambda (reader entry)
        (let ((calls 0) (completed #f)
              (limit (min (%zip-output-limit) (- (%zip-total-output-limit) total))))
          (when (> (%zip-entry-size entry) limit) (error "unzip: expanded size exceeds output limit"))
          (if (and selected (not (member (%zip-entry-name entry) selected)))
              (begin
                (%zip-skip reader (%zip-entry-compressed entry))
                (set! total (+ total (%zip-entry-size entry))))
              (begin
          (on-entry entry
            (lambda (sink)
              (set! calls (+ calls 1))
              (when (> calls 1) (error "unzip: payload decoder called twice"))
              (let ((count (%zip-decode-entry reader entry sink limit)))
                 (set! completed #t)
                 (set! total (+ total count))
                 (set! produced (+ produced count))
                count)))
          (unless (= calls 1) (error "unzip: payload decoder must be invoked exactly once"))
          (unless completed (error "unzip: payload decoder did not complete"))))))
      (lambda (entry)
        (when (and (pair? after-entry) (or (not selected) (member (%zip-entry-name entry) selected)))
          ((car after-entry) entry))))
    produced))
