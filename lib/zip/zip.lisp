;;; zip.lisp -- public contract and read-only ZIP inventory validation.
;;; (require 'zip) -- authoritative implementation in wdos/lib/zip/.
;;; Safe fresh-tree extraction. Only ordinary files/directories are created;
;;; incomplete output is retained and never recursively deleted.
;;; Requiring this file performs no filesystem/network I/O beyond loading it.

(library zip
  (export unzip unzip-archive-limit unzip-entry-limit unzip-inventory-limit
          unzip-name-limit unzip-path-limit unzip-depth-limit unzip-node-limit
          unzip-plan-limit unzip-file-limit unzip-total-limit unzip-progress))
(require "inventory.lisp")
(require "payload.lisp")
(require "safe.lisp")
(require "progress.lisp")
(define unzip-archive-limit %zip-archive-limit)
(define unzip-entry-limit %zip-entry-limit)
(define unzip-inventory-limit %zip-inventory-limit)
(define unzip-name-limit %zip-name-limit)
(define unzip-path-limit %zip-path-limit)
(define unzip-depth-limit %zip-depth-limit)
(define unzip-node-limit %zip-node-limit)
(define unzip-plan-limit %zip-plan-limit)
(define unzip-file-limit %zip-output-limit)
(define unzip-total-limit %zip-total-output-limit)
(define unzip-progress %zip-progress)
;; Private, dynamically scoped and used only after an importer's archive pin.
;; Ordinary public unzip always defaults to the full-archive contract.
(define %zip-selected-members (make-parameter #f))

(define (%zip-selected-plans tree selected)
  (let ((plans (vector-ref tree 0)))
    (if (not selected) plans
        (begin
          (unless (and (list? selected) (not (null? selected))
                       (every string? selected)
                       (= (length selected) (length (delete-duplicates selected string=?))))
            (error "unzip: invalid selected members"))
          (for-each
            (lambda (name)
              (unless (any (lambda (plan) (and (string=? name (%zip-entry-name (vector-ref plan 0)))
                                               (not (vector-ref plan 2)))) plans)
                (error "unzip: required selected member missing or directory" name)))
            selected)
          (filter (lambda (plan) (member (%zip-entry-name (vector-ref plan 0)) selected)) plans)))))

(define (%zip-utf8-size text)
  (fold + 0
    (map (lambda (c)
           (let ((n (char->integer c)))
             (cond ((< n 128) 1) ((< n 2048) 2) ((< n 65536) 3) (else 4))))
         (string->list text))))

(define (%zip-path who text cwd)
  ;; Validate before normalization: a bad component cannot be hidden by "..".
  ;; These intentionally portable local paths exclude URI/drive syntax.
  (unless (and (string? text) (> (string-length text) 0))
    (error (string-append "unzip: " who " must be a non-empty local path string") text))
  (for-each
    (lambda (c)
      (let ((n (char->integer c)))
        (when (or (< n 32) (<= 127 n 159) (<= 55296 n 57343)
                  (char=? c #\\) (char=? c #\:))
          (error (string-append "unzip: invalid character in " who) text))))
    (string->list text))
  (for-each
    (lambda (part)
      (when (> (%zip-utf8-size part) 255)
        (error "unzip: path component exceeds 255 UTF-8 bytes" text)))
    (string-split text #\/))
  (let* ((home? (or (string=? text "~")
                   (and (>= (string-length text) 2) (string=? (substring text 0 2) "~/"))))
         (expanded (if home? (string-append "/home" (substring text 1 (string-length text))) text))
         (absolute (if (char=? (string-ref expanded 0) #\/) expanded
                       (string-append cwd "/" expanded))))
    (let loop ((parts (string-split absolute #\/)) (out '()))
      (cond ((null? parts) (string-append "/" (string-join (reverse out) "/")))
            ((or (string=? (car parts) "") (string=? (car parts) "."))
             (loop (cdr parts) out))
            ((string=? (car parts) "..")
             (loop (cdr parts) (if (null? out) out (cdr out))))
            (else (loop (cdr parts) (cons (car parts) out)))))))

(define (%zip-under? path parent)
  (or (string=? path parent) (string-prefix? (string-append parent "/") path)))

(define (%zip-parent path)
  (let ((parts (reverse (cdr (string-split path #\/)))))
    (string-append "/" (string-join (reverse (cdr parts)) "/"))))

(define (%zip-default-name source)
  (let* ((name (car (reverse (string-split source #\/))))
         (length (string-length name))
         (zip? (and (>= length 4) (string-ci=? (substring name (- length 4) length) ".zip")))
         (stem (if zip? (substring name 0 (- length 4)) name)))
    (cond ((string=? stem "") "archive-extracted")
          ((not zip?) (string-append stem "-extracted"))
          (else stem))))

(define (%zip-prepare source options)
  ;; Private immutable-by-convention vector #(absolute-source absolute-target).
  ;; No destination reservation or archive parsing takes place here.
  (when (> (length options) 1) (error "unzip: expected source-path and at most one destination-folder"))
  (let* ((cwd (current-directory))
         (source (%zip-path "source-path" source cwd))
         (target (%zip-path "destination-folder"
                   ;; A derived basename is literal data, not user home syntax.
                   (if (null? options) (string-append cwd "/" (%zip-default-name source))
                       (car options)) cwd)))
    (when (%zip-under? source "/dev") (error "unzip: source must be an ordinary local file" source))
    (when (directory? source) (error "unzip: source is a directory" source))
    (unless (file-exists? source) (error "unzip: source is missing or unreadable" source))
    (when (%zip-under? source target)
      (error "unzip: destination would contain or replace the source" target source))
    (when (or (file-exists? target) (directory? target))
      (error "unzip: destination already exists" target))
    (unless (or (string-prefix? "/home/" target) (string-prefix? "/tmp/" target)
                (string-prefix? "/mnt/host/" target))
      (error "unzip: destination is outside writable storage" target))
    (unless (directory? (%zip-parent target))
      (error "unzip: destination parent is not an existing directory" target))
    ;; Probe binary readability and close immediately, without reading bytes.
    ;; Absolute names avoid the active source file's relative-load context.
    (call-with-binary-input-file source (lambda (port) (if #f #f)))
    (vector source target)))

(define (unzip source-path . destination-folder)
  "(unzip source-path [destination-folder])
Extract a local ZIP into a fresh folder; existing destinations are refused.
Omitting the folder uses the archive's .zip stem in the current directory;
extensionless names gain -extracted, and .zip alone uses archive-extracted.
The whole tree is preflighted before reservation. CRC/size/stream errors retain
partial output with an incomplete marker. Return the absolute destination only
after all ports close and the marker is removed; no overwrite/merge or automatic
cleanup. Requires host-attested storage and no competing tree writers."
  (let* ((plan (%zip-prepare source-path destination-folder))
         (source (vector-ref plan 0)) (target (vector-ref plan 1))
         (view (%zip-progress-view)) (complete #f) (attempted #f) (reserved #f)
         (written 0) (checked 0) (total 0) (entries 0) (current ""))
    (view 0 0 0 0 "" 'inspect #t)
    (dynamic-wind
      (lambda () #f)
      (lambda ()
        (guard (e ((error-object? e)
                   (if attempted
                       (error (string-append "unzip: "
                                (if reserved "extraction failed; incomplete destination retained: "
                                    "reservation failed; destination may remain: ")
                                target ": " (error-object-message e)) target source e)
                       (raise e))))
          (let* ((inventory (%zip-inventory source))
                 (tree (%zip-preflight-tree inventory target))
                  (selected (%zip-selected-members))
                  (pending (%zip-selected-plans tree selected)) (owned (make-hash-table))
                 (marker (string-append target "/" %zip-incomplete-name)))
            (set! total (fold + 0 (map (lambda (plan) (%zip-entry-size (vector-ref plan 0))) pending)))
            (set! entries (length pending))
            (when (or (file-exists? target) (directory? target)) (error "unzip: destination appeared during preflight" target))
            (set! attempted #t)
            (make-directory target)
            (set! reserved #t)
            (hash-table-set! owned target #t)
            (call-with-output-file marker
              (lambda (port) (display "Incomplete unzip output; directory existence is not proof of success.\n" port)))
            (%zip-read-payloads inventory
              (lambda (entry decode)
                (let* ((item (car pending)) (path (vector-ref item 1)) (dir-entry? (vector-ref item 2)))
                  (unless (eq? entry (vector-ref item 0)) (error "unzip: inventory order changed"))
                  (set! pending (cdr pending))
                  (set! current (%zip-entry-name entry))
                  (view written total checked entries current 'extract #t)
                  (%zip-create-parents (if dir-entry? path (%zip-parent path)) target owned)
                  (if dir-entry?
                      (decode (lambda (bytes) (error "unzip: directory produced data")))
                      (begin
                        (when (or (file-exists? path) (directory? path))
                          (error "unzip: unexpected existing/aliased output file" path))
                        (call-with-binary-output-file path
                          (lambda (port)
                            (decode (lambda (bytes)
                                      (write-bytevector bytes port)
                                      (set! written (+ written (bytevector-length bytes)))
                                      (view written total checked entries current 'extract #f)))))))))
              (lambda (entry)
                (set! checked (+ checked 1))
                (view written total checked entries current 'extract #t))
              selected)
            (unless (and (null? pending) (= checked entries) (= written total))
              (error "unzip: incomplete extraction accounting"))
            (unless (file-exists? marker) (error "unzip: incomplete marker disappeared"))
            (delete-file marker)
            (set! complete #t)
            target)))
      (lambda () (view written total checked entries current (if complete 'done 'failed) #t)))))
