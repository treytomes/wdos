;;; sha256.lisp -- portable incremental SHA-256 for ASCII text and binary octets.
;;; FIPS PUB 180-4, section 6.2:
;;; https://csrc.nist.gov/pubs/fips/180-4/upd1/final
;;; No native bitwise API is assumed. Arithmetic and a lazy
;;; byte-XOR table implement unsigned 32-bit operations. Words use two 16-bit
;;; limbs, so compression arithmetic stays within wdos's fixnum range.
;;; Non-ASCII input is
;;; rejected, not silently re-encoded; internal padding still uses full bytes.

(library sha256
	(export sha256-ascii sha256-begin sha256-update! sha256-update-bytes! sha256-file sha256-finish!
			call-with-sha256))

; Only scoped states acquire host resources. Ordinary sha256-begin remains pure,
; including states retained in images. Absence selects portable hashing; failures
; after acquisition propagate, never silently substitute a partial digest.
(define (call-with-sha256 consume)
	"(call-with-sha256 procedure) -- scoped incremental state, accelerated when available."
	; Discover without opening clone: probing it with file-exists? would consume
	; a session and incorrectly treat resource exhaustion as device absence.
	(if (not (member "hash" (directory-list "/dev")))
		(consume (sha256-begin))
		(call-with-binary-input-file "/dev/hash/sha256/clone"
			(lambda (clone)
				(let* ((bytes (read-bytevector 32 clone))
					   (id (list->string (map (lambda (i) (integer->char (bytevector-u8-ref bytes i)))
											 (iota (bytevector-length bytes)))))
					   (path (string-append "/dev/hash/sha256/" id)))
					(call-with-binary-output-file (string-append path "/data")
						(lambda (out)
							(let ((state (vector 'host out path 0 #f)))
								(dynamic-wind (lambda () #f)
									(lambda () (consume state))
									(lambda () (vector-set! state 4 #t)))))))))))

(define %sha-xor-table #f)
(define %sha-powers (list->vector (map (lambda (n) (expt 2 n)) (iota 17))))
(define (%sha-word n) (vector (quotient n 65536) (modulo n 65536)))
(define %sha-k
	(list->vector (map %sha-word (vector->list
	'#(#x428a2f98 #x71374491 #xb5c0fbcf #xe9b5dba5 #x3956c25b #x59f111f1 #x923f82a4 #xab1c5ed5
	   #xd807aa98 #x12835b01 #x243185be #x550c7dc3 #x72be5d74 #x80deb1fe #x9bdc06a7 #xc19bf174
	   #xe49b69c1 #xefbe4786 #x0fc19dc6 #x240ca1cc #x2de92c6f #x4a7484aa #x5cb0a9dc #x76f988da
	   #x983e5152 #xa831c66d #xb00327c8 #xbf597fc7 #xc6e00bf3 #xd5a79147 #x06ca6351 #x14292967
	   #x27b70a85 #x2e1b2138 #x4d2c6dfc #x53380d13 #x650a7354 #x766a0abb #x81c2c92e #x92722c85
	   #xa2bfe8a1 #xa81a664b #xc24b8b70 #xc76c51a3 #xd192e819 #xd6990624 #xf40e3585 #x106aa070
	   #x19a4c116 #x1e376c08 #x2748774c #x34b0bcb5 #x391c0cb3 #x4ed8aa4a #x5b9cca4f #x682e6ff3
	   #x748f82ee #x78a5636f #x84c87814 #x8cc70208 #x90befffa #xa4506ceb #xbef9a3f7 #xc67178f2)))))

(define (%sha-small-xor a b)
	(let loop ((a a) (b b) (place 1) (out 0))
		(if (and (= a 0) (= b 0))
			out
			(loop (quotient a 2) (quotient b 2) (* place 2)
				(+ out (if (= (modulo a 2) (modulo b 2)) 0 place))))))

(define (%sha-table)
	(unless %sha-xor-table
		(let ((table (make-vector 65536 0)))
			(do ((a 0 (+ a 1))) ((= a 256))
				(do ((b 0 (+ b 1))) ((= b 256))
					(vector-set! table (+ (* a 256) b) (%sha-small-xor a b))))
			(set! %sha-xor-table table)))
	%sha-xor-table)

(define (%sha-x16 a b)
	(let ((table %sha-xor-table))
		(+ (* 256 (vector-ref table (+ (* 256 (quotient a 256)) (quotient b 256))))
		   (vector-ref table (+ (* 256 (modulo a 256)) (modulo b 256))))))
(define (%sha-xor a b)
	(vector (%sha-x16 (vector-ref a 0) (vector-ref b 0))
			(%sha-x16 (vector-ref a 1) (vector-ref b 1))))
(define (%sha-rotr word n)
	(let* ((high (vector-ref word (if (>= n 16) 1 0)))
		   (low (vector-ref word (if (>= n 16) 0 1)))
		   (n (if (>= n 16) (- n 16) n))
		   (p (vector-ref %sha-powers n)) (q (vector-ref %sha-powers (- 16 n))))
		(vector (+ (quotient high p) (* (modulo low p) q))
				(+ (quotient low p) (* (modulo high p) q)))))
(define (%sha-shift word n)
	(let ((p (vector-ref %sha-powers n)))
		(vector (quotient (vector-ref word 0) p)
			(+ (quotient (vector-ref word 1) p)
			   (* (modulo (vector-ref word 0) p) (vector-ref %sha-powers (- 16 n)))))))
(define (%sha-add . words)
	(let loop ((words words) (high 0) (low 0))
		(if (null? words)
			(vector (modulo (+ high (quotient low 65536)) 65536) (modulo low 65536))
			(loop (cdr words) (+ high (vector-ref (car words) 0)) (+ low (vector-ref (car words) 1))))))
(define (%sha-sigma word a b c shift?)
	(%sha-xor (%sha-xor (%sha-rotr word a) (%sha-rotr word b))
		(if shift? (%sha-shift word c) (%sha-rotr word c))))
(define (%sha-choice16 e f g)
	(let* ((x (%sha-x16 f g)) (both (quotient (- (+ e x) (%sha-x16 e x)) 2)))
		(%sha-x16 g both)))
(define (%sha-choice e f g)
	(vector (%sha-choice16 (vector-ref e 0) (vector-ref f 0) (vector-ref g 0))
			(%sha-choice16 (vector-ref e 1) (vector-ref f 1) (vector-ref g 1))))
(define (%sha-majority16 a b c)
	(let ((x (%sha-x16 a b)))
		(+ (quotient (- (+ a b) x) 2)
		   (quotient (- (+ c x) (%sha-x16 c x)) 2))))
(define (%sha-majority a b c)
	(vector (%sha-majority16 (vector-ref a 0) (vector-ref b 0) (vector-ref c 0))
			(%sha-majority16 (vector-ref a 1) (vector-ref b 1) (vector-ref c 1))))

(define (%sha-compress! state)
	(%sha-table)
	(let ((h (vector-ref state 0)) (bytes (vector-ref state 1)) (w (make-vector 64 0)))
		(do ((i 0 (+ i 1))) ((= i 16))
			(let ((j (* i 4)))
				(vector-set! w i
					(vector (+ (* (vector-ref bytes j) 256) (vector-ref bytes (+ j 1)))
							(+ (* (vector-ref bytes (+ j 2)) 256) (vector-ref bytes (+ j 3)))))))
		(do ((i 16 (+ i 1))) ((= i 64))
			(vector-set! w i (%sha-add (vector-ref w (- i 16))
				(%sha-sigma (vector-ref w (- i 15)) 7 18 3 #t)
				(vector-ref w (- i 7)) (%sha-sigma (vector-ref w (- i 2)) 17 19 10 #t))))
		(let round ((i 0) (a (vector-ref h 0)) (b (vector-ref h 1)) (c (vector-ref h 2))
					(d (vector-ref h 3)) (e (vector-ref h 4)) (f (vector-ref h 5))
					(g (vector-ref h 6)) (last (vector-ref h 7)))
			(if (= i 64)
				(let ((words (vector a b c d e f g last)))
					(do ((j 0 (+ j 1))) ((= j 8))
						(vector-set! h j (%sha-add (vector-ref h j) (vector-ref words j)))))
				(let* ((t1 (%sha-add last (%sha-sigma e 6 11 25 #f) (%sha-choice e f g)
									(vector-ref %sha-k i) (vector-ref w i)))
					   (t2 (%sha-add (%sha-sigma a 2 13 22 #f) (%sha-majority a b c))))
					(round (+ i 1) (%sha-add t1 t2) a b c (%sha-add d t1) e f g))))))

(define (sha256-begin)
	(vector (list->vector (map %sha-word
		(list #x6a09e667 #xbb67ae85 #x3c6ef372 #xa54ff53a
			  #x510e527f #x9b05688c #x1f83d9ab #x5be0cd19)))
		(make-vector 64 0) 0 0 #f))
(define (%sha-check state)
	(unless (and (vector? state) (= (vector-length state) 5) (not (vector-ref state 4)))
		(error "SHA-256: expected an unfinished state")))
(define (%sha-byte! state byte)
	(let ((fill (vector-ref state 2)))
		(vector-set! (vector-ref state 1) fill byte)
		(if (= fill 63)
			(begin (%sha-compress! state) (vector-set! state 2 0))
			(vector-set! state 2 (+ fill 1)))))
(define (sha256-update! state text)
	(%sha-check state)
	(unless (and (string? text) (every (lambda (c) (< (char->integer c) 128)) (string->list text)))
		(error "SHA-256: expected ASCII text"))
	(if (eq? (vector-ref state 0) 'host)
		; Bounded encoding buffers, even when structural verification has a large
		; text string already in memory. Validation above precedes all effects.
		(let loop ((at 0))
			(unless (= at (string-length text))
				(let* ((n (min 4096 (- (string-length text) at)))
					   (bytes (make-bytevector n)))
					(do ((i 0 (+ i 1))) ((= i n))
						(bytevector-u8-set! bytes i (char->integer (string-ref text (+ at i)))))
					(write-bytevector bytes (vector-ref state 1))
					(loop (+ at n)))))
		(do ((i 0 (+ i 1))) ((= i (string-length text)))
			(%sha-byte! state (char->integer (string-ref text i)))))
	(vector-set! state 3 (+ (vector-ref state 3) (string-length text))))
(define (sha256-update-bytes! state bytes)
	"(sha256-update-bytes! state bytes) -- exact octets, without UTF-8 decoding."
	(%sha-check state)
	(unless (bytevector? bytes) (error "SHA-256: expected a bytevector"))
	(if (eq? (vector-ref state 0) 'host)
		(write-bytevector bytes (vector-ref state 1))
		(do ((i 0 (+ i 1))) ((= i (bytevector-length bytes)))
			(%sha-byte! state (bytevector-u8-ref bytes i))))
	(vector-set! state 3 (+ (vector-ref state 3) (bytevector-length bytes))))
(define (sha256-file path . limits)
	"(sha256-file path [limit]) -- streaming binary file digest; default limit 64 MiB."
	(when (> (length limits) 1) (error "SHA-256: too many limits"))
	(let ((limit (if (null? limits) 67108864 (car limits))))
		(unless (and (exact-integer? limit) (<= 0 limit 2147483647))
			(error "SHA-256: invalid file limit"))
		(call-with-sha256
			(lambda (state)
				(call-with-binary-input-file path
					(lambda (port)
						(let loop ((count 0))
							(let ((bytes (read-bytevector 4096 port)))
								(unless (eof-object? bytes)
									(when (> (+ count (bytevector-length bytes)) limit)
										(error "SHA-256: file size limit"))
									(sha256-update-bytes! state bytes)
									(loop (+ count (bytevector-length bytes))))))))
				(sha256-finish! state)))))
(define (sha256-finish! state)
	(%sha-check state)
	(if (eq? (vector-ref state 0) 'host)
		(let ((digest (call-with-input-file (string-append (vector-ref state 2) "/digest")
						(lambda (in) (read-string 65 in)))))
			(unless (and (string? digest) (= (string-length digest) 64)
						 (every (lambda (c) (string-index "0123456789abcdef" c)) (string->list digest)))
				(error "SHA-256: invalid host digest"))
			(vector-set! state 4 #t)
			digest)
		(%sha-portable-finish! state)))
(define (%sha-portable-finish! state)
	(let ((bits (* 8 (vector-ref state 3))))
		(%sha-byte! state 128)
		(let pad () (unless (= (vector-ref state 2) 56) (%sha-byte! state 0) (pad)))
		(do ((i 7 (- i 1))) ((< i 0))
			(%sha-byte! state (modulo (quotient bits (expt 256 i)) 256))))
	(vector-set! state 4 #t)
	(string-join
		(map (lambda (word)
				(string-join
					(map (lambda (limb)
							(list->string
								(map (lambda (n) (string-ref "0123456789abcdef"
													(modulo (quotient limb (expt 16 n)) 16)))
									 '(3 2 1 0))))
						 (vector->list word))
					""))
			 (vector->list (vector-ref state 0)))
		""))
(define (sha256-ascii text)
	(call-with-sha256 (lambda (state) (sha256-update! state text) (sha256-finish! state))))
