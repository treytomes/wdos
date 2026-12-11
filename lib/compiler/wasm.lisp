;;; wasm.lisp -- a WebAssembly binary writer, in the Lisp that cog-lisp and
;;; wdos's reference evaluator share (TODO.md, Track E5; docs/runtime.md).
;;;
;;; This is the compiler's back end and the only hand-written WebAssembly in
;;; wdos. It knows the binary format, and nothing about Lisp.
;;;
;;; Bytes are built as a tree: an integer is one byte, and a list is its
;;; elements in order. Consing a tree is cheap, and nothing is copied until
;;; `wasm-bytes' flattens the finished module into one vector of integers. That
;;; vector leaves for the host in one call, because cog-lisp has no
;;; bytevectors. A section or function body needs its size before its bytes,
;;; and `wasm-size' counts a tree's leaves.
;;;
;;; Only portable procedures are used: no bitwise operations (neither dialect
;;; has them), no records and no bytevectors. LEB128 is floor-quotient and
;;; modulo; a float's bits come from its exact value.
;;;
;;; The public procedures are named wasm-*; %wasm-* are internal.

;;; ------------------------------------------------------------- byte trees

;; A tree may also hold a vector of bytes already flattened: a sized block
;; (a function body, a section) is flattened once, when its size is needed,
;; and its parent then counts it with vector-length instead of walking it
;; again. That keeps the whole module to about one walk.

(define (wasm-size tree)
  (cond ((null? tree) 0)
        ((pair? tree) (+ (wasm-size (car tree)) (wasm-size (cdr tree))))
        ((vector? tree) (vector-length tree))
        (else 1)))

(define (%wasm-collect tree acc)
  ;; The tree's bytes, last first, onto acc.
  (cond ((null? tree) acc)
        ((pair? tree) (%wasm-collect (cdr tree) (%wasm-collect (car tree) acc)))
        ((vector? tree) (append (reverse (vector->list tree)) acc))
        ((and (exact-integer? tree) (<= 0 tree 255)) (cons tree acc))
        (else (error "wasm-bytes: not a byte:" tree))))

(define (wasm-bytes tree)
  ;; The tree's leaves, in order, as a vector of integers 0..255.
  (list->vector (reverse (%wasm-collect tree '()))))

;;; ---------------------------------------------------------------- numbers

(define (wasm-uleb n)
  ;; An unsigned LEB128 integer.
  (if (or (not (exact-integer? n)) (< n 0))
      (error "wasm-uleb: not a non-negative integer:" n))
  (let loop ((n n) (out '()))
    (let ((byte (modulo n 128))
          (rest (floor-quotient n 128)))
      (if (= rest 0)
          (reverse (cons byte out))
          (loop rest (cons (+ byte 128) out))))))

(define (wasm-sleb n)
  ;; A signed LEB128 integer: i32.const, i64.const, and a type index as s33.
  (if (not (exact-integer? n)) (error "wasm-sleb: not an integer:" n))
  (let loop ((n n) (out '()))
    (let ((byte (modulo n 128))
          (rest (floor-quotient n 128)))
      (if (or (and (= rest 0) (< byte 64))
              (and (= rest -1) (>= byte 64)))
          (reverse (cons byte out))
          (loop rest (cons (+ byte 128) out))))))

(define (%wasm-wrap n bits)
  ;; n as a signed integer of that many bits, so #xFFFFFFFF is -1 as an i32.
  (let* ((range (expt 2 bits))
         (m (modulo n range)))
    (if (>= m (quotient range 2)) (- m range) m)))

(define (wasm-s32 n) (wasm-sleb (%wasm-wrap n 32)))
(define (wasm-s64 n) (wasm-sleb (%wasm-wrap n 64)))

(define (%wasm-le n count)
  ;; The low `count' bytes of a non-negative integer, least significant first.
  (if (= count 0)
      '()
      (cons (modulo n 256) (%wasm-le (floor-quotient n 256) (- count 1)))))

(define (%wasm-exponent r)
  ;; For an exact positive rational r: the e with 2^e <= r < 2^(e+1).
  (let loop ((e (- (%wasm-bit-length (numerator r))
                   (%wasm-bit-length (denominator r)))))
    (cond ((< r (expt 2 e)) (loop (- e 1)))
          ((>= r (expt 2 (+ e 1))) (loop (+ e 1)))
          (else e))))

(define (%wasm-bit-length n)
  (let loop ((n n) (bits 0))
    (if (= n 0) bits (loop (quotient n 2) (+ bits 1)))))

(define (wasm-f64-bits x)
  ;; The IEEE 754 binary64 bits of a number, as a non-negative integer.
  (let ((x (inexact x)))
    (cond ((nan? x) #x7FF8000000000000)
          ((infinite? x) (if (> x 0) #x7FF0000000000000 #xFFF0000000000000))
          ;; Negative zero made, not read: the compiled reader has no floats
          ;; yet, and this file is read by the compiler compiling itself (E6).
          ((= x 0) (if (eqv? x (- (inexact 0))) #x8000000000000000 0))
          (else
           (let* ((sign (if (< x 0) #x8000000000000000 0))
                  (r (exact (abs x)))
                  (e (%wasm-exponent r)))
             (if (< e -1022)
                 ;; Subnormal: no implicit one, and the exponent field is zero.
                 (+ sign (exact (* r (expt 2 1074))))
                 (+ sign
                    (* (+ e 1023) (expt 2 52))
                    (- (exact (* r (expt 2 (- 52 e)))) (expt 2 52)))))))))

(define (wasm-f64 x) (%wasm-le (wasm-f64-bits x) 8))

;;; ------------------------------------------------------- names and vectors

(define (%wasm-utf8 code)
  (cond ((< code #x80) (list code))
        ((< code #x800)
         (list (+ #xC0 (quotient code 64)) (+ #x80 (modulo code 64))))
        ((< code #x10000)
         (list (+ #xE0 (quotient code 4096))
               (+ #x80 (modulo (quotient code 64) 64))
               (+ #x80 (modulo code 64))))
        (else
         (list (+ #xF0 (quotient code 262144))
               (+ #x80 (modulo (quotient code 4096) 64))
               (+ #x80 (modulo (quotient code 64) 64))
               (+ #x80 (modulo code 64))))))

(define (wasm-utf8 string)
  ;; A string's UTF-8 bytes, as a list.
  (apply append (map (lambda (c) (%wasm-utf8 (char->integer c)))
                     (string->list string))))

(define (wasm-name string)
  (let ((bytes (wasm-utf8 string)))
    (list (wasm-uleb (length bytes)) bytes)))

(define (wasm-vec items)
  ;; A vector: the count, then each item's bytes.
  (list (wasm-uleb (length items)) items))

(define (%wasm-sized tree)
  ;; A tree preceded by its size, as sections and function bodies are. The
  ;; tree is flattened here, once.
  (let ((bytes (wasm-bytes tree)))
    (list (wasm-uleb (vector-length bytes)) bytes)))

;;; ------------------------------------------------------------------ types

;; A value type is a symbol (i32, i64, f32, f64, or a reference shorthand
;; such as eqref), or a list: (ref ht) or (ref null ht), where ht is an
;; abstract heap type's symbol or a type index.

(define %wasm-numeric-types
  '((i32 . #x7F) (i64 . #x7E) (f32 . #x7D) (f64 . #x7C) (v128 . #x7B)))

(define %wasm-heap-types
  '((func . #x70) (extern . #x6F) (any . #x6E) (eq . #x6D) (i31 . #x6C)
    (struct . #x6B) (array . #x6A) (exn . #x69) (none . #x71)
    (noextern . #x72) (nofunc . #x73) (noexn . #x74)))

(define %wasm-shorthands
  ;; Each is (ref null <heap type>), written in one byte.
  '((funcref . func) (externref . extern) (anyref . any) (eqref . eq)
    (i31ref . i31) (structref . struct) (arrayref . array) (exnref . exn)
    (nullref . none) (nullexternref . noextern) (nullfuncref . nofunc)
    (nullexnref . noexn)))

(define (wasm-heap-type ht)
  (cond ((exact-integer? ht) (wasm-sleb ht))
        ((assq ht %wasm-heap-types) => cdr)
        (else (error "wasm: not a heap type:" ht))))

(define (wasm-val-type t)
  (cond ((assq t %wasm-numeric-types) => cdr)
        ((assq t %wasm-shorthands) => (lambda (s) (wasm-heap-type (cdr s))))
        ((and (pair? t) (eq? (car t) 'ref))
         (if (and (pair? (cdr t)) (eq? (cadr t) 'null))
             (list #x63 (wasm-heap-type (caddr t)))
             (list #x64 (wasm-heap-type (cadr t)))))
        (else (error "wasm: not a value type:" t))))

(define (%wasm-nullable? t)
  ;; Whether a reference type admits null, for br_on_cast's flags.
  (cond ((assq t %wasm-shorthands) #t)
        ((and (pair? t) (eq? (car t) 'ref)) (and (pair? (cdr t)) (eq? (cadr t) 'null)))
        (else (error "wasm: not a reference type:" t))))

(define (%wasm-ref-heap t)
  (cond ((assq t %wasm-shorthands) => cdr)
        ((and (pair? (cdr t)) (eq? (cadr t) 'null)) (caddr t))
        (else (cadr t))))

(define (%wasm-storage-type t)
  (case t ((i8) #x78) ((i16) #x77) (else (wasm-val-type t))))

(define (%wasm-field f)
  ;; A field: a storage type, or (mut storage-type).
  (if (and (pair? f) (eq? (car f) 'mut))
      (list (%wasm-storage-type (cadr f)) 1)
      (list (%wasm-storage-type f) 0)))

;; Composite types, as the type section holds them:
;;   (func (params ...) (results ...))
;;   (struct field ...)
;;   (array field)
;;   (sub (super ...) composite)        an open subtype
;;   (sub final (super ...) composite)  a final one with supertypes
;;   (rec type ...)                     a recursive group
;; A composite type alone is final, with no supertypes.

(define (wasm-type t)
  (case (car t)
    ((func)
     (list #x60
           (wasm-vec (map wasm-val-type (cdr (cadr t))))
           (wasm-vec (map wasm-val-type (cdr (caddr t))))))
    ((struct) (list #x5F (wasm-vec (map %wasm-field (cdr t)))))
    ((array) (list #x5E (%wasm-field (cadr t))))
    ((sub)
     (if (eq? (cadr t) 'final)
         (list #x4F (wasm-vec (map wasm-uleb (caddr t))) (wasm-type (cadddr t)))
         (list #x50 (wasm-vec (map wasm-uleb (cadr t))) (wasm-type (caddr t)))))
    ((rec) (list #x4E (wasm-vec (map wasm-type (cdr t)))))
    (else (error "wasm: not a type:" t))))

;;; ----------------------------------------------------------- instructions

;; An instruction is a list: its name, then its immediates. Blocks are flat,
;; closed by (end), as in the binary format:
;;   (block i32) (local.get 0) (br_if 0) ... (end)
;; The table gives each name its opcode bytes and the kinds of its immediates.

(define %wasm-opcodes (make-hash-table))

(define (%wasm-op name bytes . immediates)
  (hash-table-set! %wasm-opcodes name (cons bytes immediates)))

(define (%wasm-ops prefix kinds names-and-codes)
  ;; Many instructions sharing a prefix and immediate kinds.
  ;; cog-lisp's apply takes the procedure and one list, nothing between.
  (for-each (lambda (entry)
              (apply %wasm-op
                     (cons (car entry)
                           (cons (if prefix
                                     (list prefix (wasm-uleb (cdr entry)))
                                     (cdr entry))
                                 kinds))))
            names-and-codes))

;; Control.
(%wasm-ops #f '() '((unreachable . #x00) (nop . #x01) (else . #x05)
                    (throw_ref . #x0A) (end . #x0B) (return . #x0F)
                    (drop . #x1A) (select . #x1B) (ref.is_null . #xD1)
                    (ref.eq . #xD3) (ref.as_non_null . #xD4)))
(%wasm-ops #f '(block) '((block . #x02) (loop . #x03) (if . #x04)))
(%wasm-op 'try_table #x1F 'block 'catches)
(%wasm-ops #f '(u32) '((throw . #x08) (br . #x0C) (br_if . #x0D) (call . #x10)
                       (return_call . #x12) (call_ref . #x14)
                       (return_call_ref . #x15) (local.get . #x20)
                       (local.set . #x21) (local.tee . #x22)
                       (global.get . #x23) (global.set . #x24)
                       (table.get . #x25) (table.set . #x26)
                       (ref.func . #xD2) (br_on_null . #xD5)
                       (br_on_non_null . #xD6)))
(%wasm-op 'br_table #x0E 'labels 'u32)
(%wasm-op 'call_indirect #x11 'u32 'u32)
(%wasm-op 'return_call_indirect #x13 'u32 'u32)
(%wasm-op 'ref.null #xD0 'heap)

;; Memory: (i32.load align offset), align as a power of two.
(%wasm-ops #f '(u32 u32)
           '((i32.load . #x28) (i64.load . #x29) (f32.load . #x2A)
             (f64.load . #x2B) (i32.load8_s . #x2C) (i32.load8_u . #x2D)
             (i32.load16_s . #x2E) (i32.load16_u . #x2F) (i32.store . #x36)
             (i64.store . #x37) (f32.store . #x38) (f64.store . #x39)
             (i32.store8 . #x3A) (i32.store16 . #x3B)))
(%wasm-op 'memory.size (list #x3F 0))
(%wasm-op 'memory.grow (list #x40 0))

;; Constants.
(%wasm-op 'i32.const #x41 's32)
(%wasm-op 'i64.const #x42 's64)
(%wasm-op 'f64.const #x44 'f64)

;; Numeric instructions with no immediates.
(%wasm-ops #f '()
           '((i32.eqz . #x45) (i32.eq . #x46) (i32.ne . #x47) (i32.lt_s . #x48)
             (i32.lt_u . #x49) (i32.gt_s . #x4A) (i32.gt_u . #x4B)
             (i32.le_s . #x4C) (i32.le_u . #x4D) (i32.ge_s . #x4E)
             (i32.ge_u . #x4F) (i64.eqz . #x50) (i64.eq . #x51) (i64.ne . #x52)
             (i64.lt_s . #x53) (i64.lt_u . #x54) (i64.gt_s . #x55)
             (i64.gt_u . #x56) (i64.le_s . #x57) (i64.le_u . #x58)
             (i64.ge_s . #x59) (i64.ge_u . #x5A) (f64.eq . #x61) (f64.ne . #x62)
             (f64.lt . #x63) (f64.gt . #x64) (f64.le . #x65) (f64.ge . #x66)
             (i32.clz . #x67) (i32.ctz . #x68) (i32.popcnt . #x69)
             (i32.add . #x6A) (i32.sub . #x6B) (i32.mul . #x6C)
             (i32.div_s . #x6D) (i32.div_u . #x6E) (i32.rem_s . #x6F)
             (i32.rem_u . #x70) (i32.and . #x71) (i32.or . #x72)
             (i32.xor . #x73) (i32.shl . #x74) (i32.shr_s . #x75)
             (i32.shr_u . #x76) (i32.rotl . #x77) (i32.rotr . #x78)
             (i64.clz . #x79) (i64.ctz . #x7A) (i64.popcnt . #x7B)
             (i64.add . #x7C) (i64.sub . #x7D) (i64.mul . #x7E)
             (i64.div_s . #x7F) (i64.div_u . #x80) (i64.rem_s . #x81)
             (i64.rem_u . #x82) (i64.and . #x83) (i64.or . #x84)
             (i64.xor . #x85) (i64.shl . #x86) (i64.shr_s . #x87)
             (i64.shr_u . #x88) (i64.rotl . #x89) (i64.rotr . #x8A)
             (f64.abs . #x99) (f64.neg . #x9A) (f64.ceil . #x9B)
             (f64.floor . #x9C) (f64.trunc . #x9D) (f64.nearest . #x9E)
             (f64.sqrt . #x9F) (f64.add . #xA0) (f64.sub . #xA1)
             (f64.mul . #xA2) (f64.div . #xA3) (f64.min . #xA4)
             (f64.max . #xA5) (f64.copysign . #xA6) (i32.wrap_i64 . #xA7)
             (i32.trunc_f64_s . #xAA) (i32.trunc_f64_u . #xAB)
             (i64.extend_i32_s . #xAC) (i64.extend_i32_u . #xAD)
             (i64.trunc_f64_s . #xB0) (i64.trunc_f64_u . #xB1)
             (f64.convert_i32_s . #xB7) (f64.convert_i32_u . #xB8)
             (f64.convert_i64_s . #xB9) (f64.convert_i64_u . #xBA)
             (i64.reinterpret_f64 . #xBD) (f64.reinterpret_i64 . #xBF)))

;; GC, after the 0xFB prefix.
(%wasm-ops #xFB '(u32)
           '((struct.new . 0) (struct.new_default . 1) (array.new . 6)
             (array.new_default . 7) (array.get . 11) (array.get_s . 12)
             (array.get_u . 13) (array.set . 14) (array.fill . 16)))
(%wasm-ops #xFB '(u32 u32)
           '((struct.get . 2) (struct.get_s . 3) (struct.get_u . 4)
             (struct.set . 5) (array.new_fixed . 8) (array.new_data . 9)
             (array.new_elem . 10) (array.copy . 17)))
(%wasm-ops #xFB '()
           '((array.len . 15) (any.convert_extern . 26)
             (extern.convert_any . 27) (ref.i31 . 28) (i31.get_s . 29)
             (i31.get_u . 30)))
(%wasm-ops #xFB '(heap)
           '((ref.test . 20) (ref.test_null . 21) (ref.cast . 22)
             (ref.cast_null . 23)))
;; (br_on_cast label from-type to-type), each a reference type.
(%wasm-ops #xFB '(cast) '((br_on_cast . 24) (br_on_cast_fail . 25)))

;; Bulk memory and tables, after the 0xFC prefix.
(%wasm-ops #xFC '() '((i32.trunc_sat_f64_s . 2) (i32.trunc_sat_f64_u . 3)
                      (i64.trunc_sat_f64_s . 6) (i64.trunc_sat_f64_u . 7)))
(%wasm-op 'memory.copy (list #xFC (wasm-uleb 10) 0 0))
(%wasm-op 'memory.fill (list #xFC (wasm-uleb 11) 0))
(%wasm-ops #xFC '(u32) '((table.grow . 15) (table.size . 16) (table.fill . 17)))

(define (%wasm-block-type bt)
  ;; No result, one value type, or a type index.
  (cond ((null? bt) #x40)
        ((exact-integer? bt) (wasm-sleb bt))
        (else (wasm-val-type bt))))

(define (%wasm-catch c)
  (case (car c)
    ((catch) (list 0 (wasm-uleb (cadr c)) (wasm-uleb (caddr c))))
    ((catch_ref) (list 1 (wasm-uleb (cadr c)) (wasm-uleb (caddr c))))
    ((catch_all) (list 2 (wasm-uleb (cadr c))))
    ((catch_all_ref) (list 3 (wasm-uleb (cadr c))))
    (else (error "wasm: not a catch clause:" c))))

(define (%wasm-immediates kinds args instr)
  ;; Encode an instruction's immediates by their kinds. A block's type and
  ;; try_table's catch clauses may be left out, meaning none.
  (cond ((null? kinds)
         (if (null? args) '() (error "wasm: too many immediates:" instr)))
        ((eq? (car kinds) 'block)
         (if (null? args)
             (list #x40 (%wasm-immediates (cdr kinds) '() instr))
             (cons (%wasm-block-type (car args))
                   (%wasm-immediates (cdr kinds) (cdr args) instr))))
        ((eq? (car kinds) 'catches) (wasm-vec (map %wasm-catch args)))
        ((eq? (car kinds) 'cast)
         ;; label, from, to: flags bit 0 for a nullable from, bit 1 for to.
         (if (not (= (length args) 3))
             (error "wasm: br_on_cast takes a label and two types:" instr))
         (let ((from (cadr args)) (to (caddr args)))
           (list (+ (if (%wasm-nullable? from) 1 0) (if (%wasm-nullable? to) 2 0))
                 (wasm-uleb (car args))
                 (wasm-heap-type (%wasm-ref-heap from))
                 (wasm-heap-type (%wasm-ref-heap to)))))
        ((null? args) (error "wasm: missing an immediate:" instr))
        (else
         (let ((arg (car args)) (rest (%wasm-immediates (cdr kinds) (cdr args) instr)))
           (case (car kinds)
             ((u32) (cons (wasm-uleb arg) rest))
             ((s32) (cons (wasm-s32 arg) rest))
             ((s64) (cons (wasm-s64 arg) rest))
             ((f64) (cons (wasm-f64 arg) rest))
             ((heap) (cons (wasm-heap-type arg) rest))
             ((labels) (cons (wasm-vec (map wasm-uleb arg)) rest))
             (else (error "wasm: unknown immediate kind:" (car kinds))))))))

;; A module repeats the same few hundred instructions thousands of times, so
;; each one's bytes are kept, by its contents (hash tables compare keys with
;; equal? in both dialects).
(define %wasm-encoded (make-hash-table))

(define (wasm-instr instr)
  (or (hash-table-ref/default %wasm-encoded instr #f)
      (let ((entry (hash-table-ref/default %wasm-opcodes (car instr) #f)))
        (if (not entry) (error "wasm: unknown instruction:" (car instr)))
        (let ((bytes (wasm-bytes (list (car entry) (%wasm-immediates (cdr entry) (cdr instr) instr)))))
          (hash-table-set! %wasm-encoded instr bytes)
          bytes))))

(define (wasm-code instrs) (map wasm-instr instrs))

;;; --------------------------------------------------------------- sections

;; A module is written from an association list of sections, each
;; (name entry ...), in any order; `wasm-module' puts them in the order the
;; format requires and leaves out the empty ones. The entries:
;;
;;   (type t ...)          each a type, as `wasm-type' takes it
;;   (import (module name desc) ...)
;;                         desc: (func typeidx) (table reftype min [max])
;;                         (memory min [max]) (global valtype [mut]) (tag typeidx)
;;   (func typeidx ...)    the type of each function defined here
;;   (table (reftype min [max]) ...)
;;   (memory (min [max]) ...)
;;   (tag typeidx ...)
;;   (global (valtype mut? (instr ...)) ...)   the initializer without its end
;;   (export (name kind index) ...)            kind: func table memory global tag
;;   (start funcidx)
;;   (elem (declare funcidx ...) ...)          declarative: for ref.func
;;   (code ((local-entries ...) (instr ...)) ...)
;;                         each local entry (count valtype); the body without its end
;;   (data ((offset-instr ...) "bytes as a list of integers") ...)

(define %wasm-section-order
  '((type . 1) (import . 2) (func . 3) (table . 4) (memory . 5) (tag . 13)
    (global . 6) (export . 7) (start . 8) (elem . 9) (datacount . 12)
    (code . 10) (data . 11)))

(define (%wasm-limits min max)
  (if max
      (list 1 (wasm-uleb min) (wasm-uleb max))
      (list 0 (wasm-uleb min))))

(define (%wasm-optional rest) (if (null? rest) #f (car rest)))

(define (%wasm-import-desc desc)
  (case (car desc)
    ((func) (list 0 (wasm-uleb (cadr desc))))
    ((table) (list 1 (wasm-val-type (cadr desc))
                   (%wasm-limits (caddr desc) (%wasm-optional (cdddr desc)))))
    ((memory) (list 2 (%wasm-limits (cadr desc) (%wasm-optional (cddr desc)))))
    ((global) (list 3 (wasm-val-type (cadr desc))
                    (if (%wasm-optional (cddr desc)) 1 0)))
    ((tag) (list 4 0 (wasm-uleb (cadr desc))))
    (else (error "wasm: not an import:" desc))))

(define %wasm-export-kinds '((func . 0) (table . 1) (memory . 2) (global . 3) (tag . 4)))

(define (%wasm-entry section e)
  (case section
    ((type) (wasm-type e))
    ((import) (list (wasm-name (car e)) (wasm-name (cadr e)) (%wasm-import-desc (caddr e))))
    ((func tag) (if (eq? section 'tag) (list 0 (wasm-uleb e)) (wasm-uleb e)))
    ((table) (list (wasm-val-type (car e)) (%wasm-limits (cadr e) (%wasm-optional (cddr e)))))
    ((memory) (%wasm-limits (car e) (%wasm-optional (cdr e))))
    ((global) (list (wasm-val-type (car e)) (if (cadr e) 1 0)
                    (wasm-code (caddr e)) #x0B))
    ((export)
     (let ((kind (assq (cadr e) %wasm-export-kinds)))
       (if (not kind) (error "wasm: not an export kind:" (cadr e)))
       (list (wasm-name (car e)) (cdr kind) (wasm-uleb (caddr e)))))
    ((elem)
     (if (eq? (car e) 'declare)
         (list 3 0 (wasm-vec (map wasm-uleb (cdr e))))
         (error "wasm: only declarative element segments:" e)))
    ((code)
     (%wasm-sized
      (list (wasm-vec (map (lambda (l) (list (wasm-uleb (car l)) (wasm-val-type (cadr l))))
                           (car e)))
            (wasm-code (cadr e))
            #x0B)))
    ((data)
     (list 0 (wasm-code (car e)) #x0B (wasm-vec (cadr e))))
    (else (error "wasm: not a section:" section))))

(define (wasm-section name entries)
  (let ((id (assq name %wasm-section-order)))
    (if (not id) (error "wasm: not a section:" name))
    (list (cdr id)
          (%wasm-sized
           (case name
             ((start) (wasm-uleb (car entries)))
             ((datacount) (wasm-uleb (car entries)))
             (else (wasm-vec (map (lambda (e) (%wasm-entry name e)) entries))))))))

(define (wasm-module sections)
  ;; A whole module, as a byte tree: the magic, version 1, then the sections.
  (for-each (lambda (s)
              (if (not (assq (car s) %wasm-section-order))
                  (error "wasm: not a section:" (car s))))
            sections)
  (list #x00 #x61 #x73 #x6D #x01 #x00 #x00 #x00
        (map (lambda (entry)
               (let ((s (assq (car entry) sections)))
                 (if (and s (pair? (cdr s))) (wasm-section (car s) (cdr s)) '())))
             %wasm-section-order)))

(define (wasm-module-bytes sections) (wasm-bytes (wasm-module sections)))
