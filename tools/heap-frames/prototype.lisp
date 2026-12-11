;;; prototype.lisp -- frames on the heap, spilled when deep, written by hand
;;; (TODO.md, E11, "Written down and probed first"; docs/runtime.md, "Frames
;;; on the heap").
;;;
;;; A module in the shape the compiler would emit, written as instruction lists
;;; for lib/compiler/wasm.lisp. `node tools/heap-frames.mjs' encodes it, checks
;;; it, and times it in a Node worker and in Edge's.
;;;
;;; Each resumable procedure has the compiled calling convention's shape,
;;; (mode a0 a1) -> eqref, cut to one argument:
;;;
;;;   mode >= 0   a call: a0 is the argument
;;;   mode -1     a resume with a value: a0 is the frame, a1 the value its
;;;               call site answers
;;;   mode -2     a resume with an exception: a1 holds the exnref, thrown at
;;;               the call site
;;;   mode -3     a resume that makes the site's call again: the call that
;;;               reached the mark
;;;
;;; Its locals: 3 n, 4 t (the call's argument, kept in a local so nothing is
;;; only on the operand stack across the call), 5 r (the site being rewound
;;; to, 0 when not rewinding), 6 the frame being resumed, 7 the depth when the
;;; procedure began, which a catch puts back. A frame saves n and t; r is its
;;; site; the depth is 0 after a resume, as the trampoline leaves it.
;;;
;;; A call site counts the depth, and at the mark the stack is unwound. Two
;;; ways of unwinding are written, to be measured against each other:
;;;
;;;   exception  the site throws %spill inside its own try_table, so its frame
;;;              is saved like every frame below it. Each frame's site catches
;;;              %spill, appends a heap frame to the chain (innermost first),
;;;              and throws it on.
;;;   flag       Asyncify's way: the site sets the global `unwinding', saves
;;;              its frame and returns; each site tests the flag after its
;;;              call returns, and saves its frame and returns too. No
;;;              try_table is needed at a site, and nothing is thrown.
;;;
;;; Either way the trampoline (`enter') takes the chain and runs it on an empty
;;; stack: the innermost frame makes its call again, and each value or
;;; exception goes to the next frame out.

;; Types: 0-3 are one recursive group.
;;   0 a frame's locals       (array (mut eqref))
;;   1 a procedure's code     (mode a0 a1) -> eqref
;;   2 a heap frame           code, site, locals, caller (the next frame out)
;;   3 an exception, boxed    exnref
;;   4 %error's tag type      (eqref) -> ()
;;   5 %spill's tag type      () -> ()
;;   6 an export              (i32) -> i32
;;   7 append                 ((ref 2)) -> ()
;;   8 enter                  ((ref 1) i32) -> i32
(define hf-types
  '((rec (array (mut eqref))
         (func (params i32 eqref eqref) (results eqref))
         (struct (ref 1) i32 (ref 0) (mut (ref null 2)))
         (struct exnref))
    (func (params eqref) (results))
    (func (params) (results))
    (func (params i32) (results i32))
    (func (params (ref 2)) (results))
    (func (params (ref 1) i32) (results i32))))

;; Tags.
(define hf-error 0)
(define hf-spill 1)

;; Globals.
(define hf-depth 0)   ; calls since the trampoline
(define hf-mark 1)    ; the depth that spills
(define hf-head 2)    ; the chain being built: its innermost frame
(define hf-tail 3)    ; and its outermost
(define hf-afters 4)  ; how many times protect's after ran
(define hf-limit 5)   ; where the recursions stop
(define hf-unwinding 6) ; the flag method: 1 while the stack unwinds

;; 'exception or 'flag, while a module is written.
(define hf-method 'exception)

;; Functions.
(define hf-down 0)       ; (if (= n limit) 0 (- n (down (+ n 1))))
(define hf-downx 1)      ; the same, but raising %error 42 at the limit
(define hf-catcher 2)    ; (+ 1000 (handler-case (downx n) (error (e) e)))
(define hf-protector 3)  ; (unwind-protect (downx n) (incf afters))
(define hf-plain 4)      ; down as the compiler emits it today
(define hf-append 5)
(define hf-enter 6)

(define (hf-int local)
  ;; A local's fixnum, as an i32.
  `((local.get ,local) (ref.cast i31) (i31.get_s)))

(define (hf-prologue)
  ;; A resume puts n, t and r back from its frame; a call takes its argument.
  ;; The depth when it began goes in local 7: after a resume that is 0.
  `((local.get 0) (i32.const 0) (i32.lt_s)
    (if)
    (local.get 1) (ref.cast 2) (local.set 6)
    (local.get 6) (struct.get 2 2) (i32.const 0) (array.get 0) (local.set 3)
    (local.get 6) (struct.get 2 2) (i32.const 1) (array.get 0) (local.set 4)
    (local.get 6) (struct.get 2 1) (local.set 5)
    (else)
    (local.get 1) (local.set 3)
    (end)
    (global.get ,hf-depth) (local.set 7)))

(define (hf-rewind-to k)
  ;; In a block that answers the site's eqref: rewinding to site k, answer
  ;; the resume's value or throw its exception, or (mode -3) go on to call.
  `((local.get 5) (i32.const ,k) (i32.eq)
    (if)
    (i32.const 0) (local.set 5)
    (local.get 2) (local.get 0) (i32.const -1) (i32.eq) (br_if 1)
    (drop)
    (local.get 0) (i32.const -2) (i32.eq)
    (if) (local.get 2) (ref.cast 3) (struct.get 3 0) (throw_ref) (end)
    (end)))

(define (hf-save k self)
  ;; This frame, saved at site k, onto the chain.
  `((ref.func ,self) (i32.const ,k)
    (local.get 3) (local.get 4) (array.new_fixed 0 2)
    (ref.null 2) (struct.new 2)
    (call ,hf-append)))

(define (hf-site k self callee)
  (if (eq? hf-method 'flag) (hf-flag-site k self callee) (hf-exception-site k self callee)))

(define (hf-flag-site k self callee)
  ;; Call site k of procedure self: callee on t, leaving its eqref. At the
  ;; mark, and when the callee returns unwinding, it saves this frame and
  ;; returns.
  `((block eqref)
    ,@(hf-rewind-to k)
    (global.get ,hf-depth) (i32.const 1) (i32.add) (global.set ,hf-depth)
    (global.get ,hf-depth) (global.get ,hf-mark) (i32.gt_u)
    (if) (i32.const 1) (global.set ,hf-unwinding) ,@(hf-save k self) (ref.null eq) (return) (end)
    (i32.const 1) (local.get 4) (ref.null eq) (ref.func ,callee) (call_ref 1)
    (global.get ,hf-unwinding)
    (if) ,@(hf-save k self) (ref.null eq) (return) (end)
    (global.get ,hf-depth) (i32.const 1) (i32.sub) (global.set ,hf-depth)
    (end)))

(define (hf-exception-site k self callee)
  ;; Call site k of procedure self: callee on t, leaving its eqref. Rewinding
  ;; to k, it answers the resume's value, throws its exception, or (mode -3)
  ;; calls again. A spill that reaches it saves this frame and goes on.
  `((block eqref)
    (block)
    (try_table eqref (catch ,hf-spill 0))
    (block eqref)
    ,@(hf-rewind-to k)
    (global.get ,hf-depth) (i32.const 1) (i32.add) (global.set ,hf-depth)
    (global.get ,hf-depth) (global.get ,hf-mark) (i32.gt_u)
    (if) (throw ,hf-spill) (end)
    (i32.const 1) (local.get 4) (ref.null eq) (ref.func ,callee) (call_ref 1)
    (global.get ,hf-depth) (i32.const 1) (i32.sub) (global.set ,hf-depth)
    (end)
    (end)
    (br 1)
    (end)
    ,@(hf-save k self)
    (throw ,hf-spill)
    (end)))

(define (hf-recursion self base)
  ;; (if (= n limit) base (- n (self (+ n 1)))), resumable at site 1. While
  ;; rewinding the test is skipped and the branch holding the site is taken,
  ;; and t, already in the frame, is not computed again. n is pushed before
  ;; the site: a local's read needs no temporary, since the rewind reads it
  ;; again.
  `(,@(hf-prologue)
    (local.get 5) (i32.eqz)
    (if i32) ,@(hf-int 3) (global.get ,hf-limit) (i32.eq) (else) (i32.const 0) (end)
    (if eqref)
    ,@base
    (else)
    (local.get 5) (i32.eqz)
    (if) ,@(hf-int 3) (i32.const 1) (i32.add) (ref.i31) (local.set 4) (end)
    ,@(hf-int 3)
    ,@(hf-site 1 self self)
    (ref.cast i31) (i31.get_s) (i32.sub) (ref.i31)
    (end)))

(define (hf-catcher-code)
  ;; A handler around a resumable site: the error's value plus 1000. The
  ;; catch puts the depth back to where this procedure began.
  `(,@(hf-prologue)
    (local.get 5) (i32.eqz) (if) (local.get 3) (local.set 4) (end)
    (block eqref)
    (try_table eqref (catch ,hf-error 0))
    ,@(hf-site 1 hf-catcher hf-downx)
    (end)
    (return)
    (end)
    (local.get 7) (global.set ,hf-depth)
    (ref.cast i31) (i31.get_s) (i32.const 1000) (i32.add) (ref.i31)))

(define (hf-protector-code)
  (if (eq? hf-method 'flag) (hf-flag-protector-code) (hf-exception-protector-code)))

(define (hf-flag-protector-code)
  ;; unwind-protect around a resumable site. An unwinding stack returns
  ;; through it, so its after does not run.
  `(,@(hf-prologue)
    (local.get 5) (i32.eqz) (if) (local.get 3) (local.set 4) (end)
    (block exnref)
    (try_table eqref (catch_all_ref 0))
    ,@(hf-site 1 hf-protector hf-downx)
    (end)
    (return)
    (end)
    (local.get 7) (global.set ,hf-depth)
    (global.get ,hf-afters) (i32.const 1) (i32.add) (global.set ,hf-afters)
    (throw_ref)))

(define (hf-exception-protector-code)
  ;; unwind-protect around a resumable site. Its catch_all_ref would take a
  ;; spill too, so a catch of %spill before it passes the spill on: the site
  ;; has saved the frame already, and the after must not run.
  `(,@(hf-prologue)
    (local.get 5) (i32.eqz) (if) (local.get 3) (local.set 4) (end)
    (block exnref)
    (block)
    (try_table eqref (catch ,hf-spill 0) (catch_all_ref 1))
    ,@(hf-site 1 hf-protector hf-downx)
    (end)
    (return)
    (end)
    (throw ,hf-spill)
    (end)
    (local.get 7) (global.set ,hf-depth)
    (global.get ,hf-afters) (i32.const 1) (i32.add) (global.set ,hf-afters)
    (throw_ref)))

(define (hf-plain-code)
  ;; down with no depth, no sites and no resume: the speed to compare with.
  `(,@(hf-int 1) (global.get ,hf-limit) (i32.eq)
    (if eqref) (i32.const 0) (ref.i31)
    (else)
    ,@(hf-int 1)
    (i32.const 1) ,@(hf-int 1) (i32.const 1) (i32.add) (ref.i31) (ref.null eq)
    (ref.func ,hf-plain) (call_ref 1)
    (ref.cast i31) (i31.get_s) (i32.sub) (ref.i31)
    (end)))

(define (hf-append-code)
  ;; A saved frame onto the chain's outer end.
  `((global.get ,hf-tail) (ref.is_null)
    (if) (local.get 0) (global.set ,hf-head)
    (else) (global.get ,hf-tail) (local.get 0) (struct.set 2 3) (end)
    (local.get 0) (global.set ,hf-tail)))

(define (hf-take-chain)
  ;; The chain into f (local 2), the globals emptied, and mode -3: the
  ;; innermost frame calls again.
  `((global.get ,hf-head) (local.set 2)
    (ref.null 2) (global.set ,hf-head) (ref.null 2) (global.set ,hf-tail)
    (i32.const -3) (local.set 3) (ref.null eq) (local.set 4)))

(define (hf-enter-code)
  (if (eq? hf-method 'flag) (hf-flag-enter-code) (hf-exception-enter-code)))

(define (hf-flag-enter-code)
  ;; The trampoline, for the flag method: code on n. A call that returns
  ;; unwinding has left the chain; each frame runs on an empty stack, and its
  ;; value, or its exception, goes to its caller's frame. A frame that
  ;; unwinds again puts its new chain in front of the rest. Locals: 2 f,
  ;; 3 mode, 4 v.
  `((i32.const 0) (global.set ,hf-depth)
    (i32.const 1) (local.get 1) (ref.i31) (ref.null eq) (local.get 0) (call_ref 1)
    (local.set 4) (global.get ,hf-unwinding) (i32.eqz)
    (if) (local.get 4) (ref.cast i31) (i31.get_s) (return) (end)
    (i32.const 0) (global.set ,hf-unwinding)
    ,@(hf-take-chain)
    (loop)
    (block exnref)
    (try_table eqref (catch_all_ref 0))
    (i32.const 0) (global.set ,hf-depth)
    (local.get 3) (local.get 2) (local.get 4) (local.get 2) (struct.get 2 0) (call_ref 1)
    (end)
    (local.set 4) (global.get ,hf-unwinding)
    (if)
    (i32.const 0) (global.set ,hf-unwinding)
    (global.get ,hf-tail) (local.get 2) (struct.get 2 3) (struct.set 2 3)
    ,@(hf-take-chain)
    (br 2)
    (end)
    (i32.const -1) (local.set 3)
    (local.get 2) (struct.get 2 3) (local.tee 2) (ref.is_null)
    (if) (local.get 4) (ref.cast i31) (i31.get_s) (return) (end)
    (br 1)
    (end)
    (struct.new 3) (local.set 4) (i32.const -2) (local.set 3)
    (local.get 2) (struct.get 2 3) (local.tee 2) (ref.is_null)
    (if) (local.get 4) (ref.cast 3) (struct.get 3 0) (throw_ref) (end)
    (br 0)
    (end)
    (unreachable)))

(define (hf-exception-enter-code)
  ;; The trampoline: code on n. A spill leaves the chain; each frame runs on
  ;; an empty stack, and its value, or its exception, goes to its caller's
  ;; frame. A frame that spills again puts its new chain in front of the
  ;; rest. Locals: 2 f, 3 mode, 4 v.
  `((i32.const 0) (global.set ,hf-depth)
    (block)
    (try_table eqref (catch ,hf-spill 0))
    (i32.const 1) (local.get 1) (ref.i31) (ref.null eq) (local.get 0) (call_ref 1)
    (end)
    (ref.cast i31) (i31.get_s) (return)
    (end)
    ,@(hf-take-chain)
    (loop)
    (block exnref)
    (block)
    (try_table eqref (catch ,hf-spill 0) (catch_all_ref 1))
    (i32.const 0) (global.set ,hf-depth)
    (local.get 3) (local.get 2) (local.get 4) (local.get 2) (struct.get 2 0) (call_ref 1)
    (end)
    (local.set 4) (i32.const -1) (local.set 3)
    (local.get 2) (struct.get 2 3) (local.tee 2) (ref.is_null)
    (if) (local.get 4) (ref.cast i31) (i31.get_s) (return) (end)
    (br 2)
    (end)
    (global.get ,hf-tail) (local.get 2) (struct.get 2 3) (struct.set 2 3)
    ,@(hf-take-chain)
    (br 1)
    (end)
    (struct.new 3) (local.set 4) (i32.const -2) (local.set 3)
    (local.get 2) (struct.get 2 3) (local.tee 2) (ref.is_null)
    (if) (local.get 4) (ref.cast 3) (struct.get 3 0) (throw_ref) (end)
    (br 0)
    (end)
    (unreachable)))

(define (hf-export f)
  ;; An export: f through the trampoline.
  `((ref.func ,f) (local.get 0) (call ,hf-enter)))

(define hf-resumable-locals '((2 eqref) (1 i32) (1 (ref null 2)) (1 i32)))

(define (heap-frames-module method)
  ;; The module, unwinding by method: 'exception or 'flag.
  (set! hf-method method)
  `((type ,@hf-types)
    (func 1 1 1 1 1 7 8 6 6 6 6)
    (tag 4 5)
    (global (i32 #t ((i32.const 0)))
            (i32 #t ((i32.const 1000000000)))
            ((ref null 2) #t ((ref.null 2)))
            ((ref null 2) #t ((ref.null 2)))
            (i32 #t ((i32.const 0)))
            (i32 #t ((i32.const 0)))
            (i32 #t ((i32.const 0))))
    (export ("down" func 7) ("catcher" func 8) ("protector" func 9) ("plain" func 10)
            ("depth" global 0) ("mark" global 1) ("afters" global 4) ("limit" global 5)
            ("error" tag 0))
    (elem (declare 0 1 2 3 4))
    (code (,hf-resumable-locals ,(hf-recursion hf-down '((i32.const 0) (ref.i31))))
          (,hf-resumable-locals ,(hf-recursion hf-downx `((i32.const 42) (ref.i31) (throw ,hf-error))))
          (,hf-resumable-locals ,(hf-catcher-code))
          (,hf-resumable-locals ,(hf-protector-code))
          (() ,(hf-plain-code))
          (() ,(hf-append-code))
          (((1 (ref null 2)) (1 i32) (1 eqref)) ,(hf-enter-code))
          (() ,(hf-export hf-down))
          (() ,(hf-export hf-catcher))
          (() ,(hf-export hf-protector))
          (() ,(hf-export hf-plain)))))
