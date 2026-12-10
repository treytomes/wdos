;;; The WebAssembly encoder, lib/compiler/wasm.lisp, checked byte by byte.
;;; Runs in wdos's reference evaluator (tools/paces-wasm.mjs) and in cog-lisp
;;; (`cog-lisp tests/compiler/wasm-encoder.lisp` from the repository root).
;;; Expected float bits are JavaScript's Float64Array's.
(load "../../lib/test.lisp")
(load "../../lib/compiler/wasm.lisp")

(define (bytes tree) (vector->list (wasm-bytes tree)))

(define-test leb128
  (check (wasm-uleb 0) '(0))
  (check (wasm-uleb 127) '(127))
  (check (wasm-uleb 128) '(128 1))
  (check (wasm-uleb 624485) '(229 142 38))
  (check (wasm-uleb 4294967295) '(255 255 255 255 15))
  (check (wasm-sleb 0) '(0))
  (check (wasm-sleb 63) '(63))
  (check (wasm-sleb 64) '(192 0))
  (check (wasm-sleb -1) '(127))
  (check (wasm-sleb -64) '(64))
  (check (wasm-sleb -65) '(191 127))
  (check (wasm-sleb -123456) '(192 187 120))
  (check (wasm-s32 #xFFFFFFFF) '(127))
  (check (wasm-s32 #x80000000) '(128 128 128 128 120))
  (check (wasm-s64 (- (expt 2 63) 1)) '(255 255 255 255 255 255 255 255 255 0))
  (check-error (wasm-uleb -1) "wasm-uleb: not a non-negative integer: -1"))

(define-test float-bits
  (check (wasm-f64-bits 1.0) 4607182418800017408)
  (check (wasm-f64-bits -2.5) 13836183955189006336)
  (check (wasm-f64-bits 0.1) 4591870180066957722)
  (check (wasm-f64-bits -0.0) 9223372036854775808)
  (check (wasm-f64-bits 0.0) 0)
  (check (wasm-f64-bits (/ 1.0 0)) 9218868437227405312)
  (check (wasm-f64-bits (/ -1.0 0)) 18442240474082181120)
  (check (wasm-f64-bits (/ 0.0 0)) 9221120237041090560)
  (check (wasm-f64-bits 5e-324) 1)
  (check (wasm-f64-bits 2.2250738585072014e-308) 4503599627370496)
  (check (wasm-f64-bits 1.7976931348623157e308) 9218868437227405311)
  (check (wasm-f64-bits 123456.789) 4683220299150161609)
  (check (wasm-f64-bits 3) 4613937818241073152)
  (check (wasm-f64 1.0) '(0 0 0 0 0 0 240 63)))

(define-test names
  (check (bytes (wasm-name "run")) '(3 114 117 110))
  (check (bytes (wasm-name "")) '(0))
  (check (wasm-utf8 "a\xE9;\x3BB;\x1F600;") '(97 195 169 206 187 240 159 152 128)))

(define-test types
  (check (bytes (wasm-val-type 'i32)) '(#x7F))
  (check (bytes (wasm-val-type 'eqref)) '(#x6D))
  (check (bytes (wasm-val-type '(ref 3))) '(#x64 3))
  (check (bytes (wasm-val-type '(ref null eq))) '(#x63 #x6D))
  (check (bytes (wasm-type '(func (params i32 eqref) (results (ref 0)))))
         '(#x60 2 #x7F #x6D 1 #x64 0))
  (check (bytes (wasm-type '(struct (mut i32) i8 (mut eqref))))
         '(#x5F 3 #x7F 1 #x78 0 #x6D 1))
  (check (bytes (wasm-type '(array (mut i8)))) '(#x5E #x78 1))
  (check (bytes (wasm-type '(rec (sub () (struct)) (sub final (0) (struct i32)))))
         '(#x4E 2 #x50 0 #x5F 0 #x4F 1 0 #x5F 1 #x7F 0))
  (check-error (wasm-val-type 'i33) "wasm: not a value type: i33"))

(define-test instructions
  (check (bytes (wasm-instr '(i32.const -1))) '(#x41 #x7F))
  (check (bytes (wasm-instr '(local.get 300))) '(#x20 172 2))
  (check (bytes (wasm-instr '(block))) '(#x02 #x40))
  (check (bytes (wasm-instr '(if i32))) '(#x04 #x7F))
  (check (bytes (wasm-instr '(block 5))) '(#x02 5))
  (check (bytes (wasm-instr '(struct.get 2 1))) '(#xFB 2 2 1))
  (check (bytes (wasm-instr '(ref.cast i31))) '(#xFB 22 #x6C))
  (check (bytes (wasm-instr '(ref.cast_null 4))) '(#xFB 23 4))
  (check (bytes (wasm-instr '(ref.null eq))) '(#xD0 #x6D))
  (check (bytes (wasm-instr '(br_table (0 1 2) 3))) '(#x0E 3 0 1 2 3))
  (check (bytes (wasm-instr '(br_on_cast 1 eqref (ref 2)))) '(#xFB 24 1 1 #x6D 2))
  (check (bytes (wasm-instr '(br_on_cast_fail 0 (ref eq) (ref null i31)))) '(#xFB 25 2 0 #x6D #x6C))
  (check (bytes (wasm-instr '(try_table () (catch 0 1) (catch_all_ref 0))))
         '(#x1F #x40 2 0 0 1 3 0))
  (check (bytes (wasm-instr '(i32.store8 0 16))) '(#x3A 0 16))
  (check (bytes (wasm-instr '(f64.const 1.0))) '(#x44 0 0 0 0 0 0 240 63))
  (check (bytes (wasm-instr '(table.grow 0))) '(#xFC 15 0))
  (check (bytes (wasm-instr '(memory.copy))) '(#xFC 10 0 0))
  (check-error (wasm-instr '(i32.frobnicate)) "wasm: unknown instruction: i32.frobnicate")
  (check-error (wasm-instr '(local.get)) "wasm: missing an immediate: (local.get)")
  (check-error (wasm-instr '(drop 1)) "wasm: too many immediates: (drop 1)"))

(define-test modules
  (check (vector->list (wasm-module-bytes '())) '(0 97 115 109 1 0 0 0))
  ;; A function answering 42, exported as run.
  (check (vector->list
          (wasm-module-bytes
           '((export ("run" func 0))
             (code (() ((i32.const 42))))
             (type (func (params) (results i32)))
             (func 0))))
         '(0 97 115 109 1 0 0 0
           1 5 1 #x60 0 1 #x7F
           3 2 1 0
           7 7 1 3 114 117 110 0 0
           10 6 1 4 0 #x41 42 #x0B))
  (check-error (wasm-module-bytes '((nonsense 1))) "wasm: not a section: nonsense")
  (check-error (wasm-bytes '(1 256)) "wasm-bytes: not a byte: 256"))

(run-tests)
