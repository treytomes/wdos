/**
 * The standard library: Lisp programs, not kernel code.
 *
 * On the page `installPrograms` writes these into `/bin` and the REPL reads them
 * back from there before its first prompt, so what runs is a file a person can
 * open and edit. A machine with no `/bin` (a pace, a bare REPL) evaluates the
 * same text from `STANDARD_LIBRARY`, so there is one implementation either way.
 *
 * `write` here is the file call — `(write fd text)` — and `current-output` is the
 * fd it defaults to. A script redirects by opening a file and calling
 * `(set-output! fd)`, or by wrapping the work in `with-output`, because text is
 * bytes to a descriptor and the console is just the descriptor it starts on.
 */

/** The names the library defines, in the order it defines them. */
export const LIBRARY_NAMES = Object.freeze(['echo', 'ls', 'cat', 'cp', 'rm', 'with-output']);

/**
 * The files `/bin` holds, in the order they must be evaluated: the flags first,
 * because every program below writes them by name.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const PROGRAMS = Object.freeze({
  'flags.lisp': `
;; The flags, by name: the ABI's bits are not a program's vocabulary.
(define open-read 1)
(define open-write 2)
(define open-create 4)
(define open-truncate 8)
(define seek-start 0)
(define seek-current 1)
(define seek-end 2)
`,

  'echo.lisp': `
;; (echo "text") writes one line to the current output.
(define (echo line)
  (let ((wrote (write (current-output) (string-append line (string #\\newline)))))
    (if (errno? wrote) wrote #t)))
`,

  'ls.lisp': `
;; (ls "/bin") lists a directory's names, one per line, from scan index 2 —
;; past the . and .. every directory starts with.
(define (ls directory)
  (let ((fd (open directory open-read)))
    (if (errno? fd)
        fd
        (let loop ((index 2))
          (let ((name (scan fd index)))
            (cond ((errno? name) (close fd) name)
                  ((= (string-length name) 0) (close fd) #t)
                  (else (write (current-output) (string-append name (string #\\newline)))
                        (loop (+ index 1)))))))))
`,

  'cat.lisp': `
;; (cat "/etc/motd") copies a file to the current output, a chunk at a time.
(define (cat path)
  (let ((fd (open path open-read)))
    (if (errno? fd)
        fd
        (let loop ()
          (let ((chunk (read fd 512)))
            (cond ((errno? chunk) (close fd) chunk)
                  ((= (string-length chunk) 0) (close fd) #t)
                  (else (write (current-output) chunk)
                        (loop))))))))
`,

  'cp.lisp': `
;; (cp "/a" "/b") copies a file, creating or replacing the target.
(define (cp from to)
  (let ((source (open from open-read)))
    (if (errno? source)
        source
        (let ((target (open to (+ open-write open-create open-truncate))))
          (if (errno? target)
              (begin (close source) target)
              (let loop ()
                (let ((chunk (read source 512)))
                  (cond ((errno? chunk)
                         (close source)
                         (close target)
                         chunk)
                        ((= (string-length chunk) 0)
                         (close source)
                         (close target)
                         #t)
                        (else
                         (let ((wrote (write target chunk)))
                           (if (errno? wrote)
                               (begin (close source) (close target) wrote)
                               (loop))))))))))))
`,

  'rm.lisp': `
;; (rm "/tmp/x") removes the name from its directory, so the path no longer
;; lists or opens. An empty directory goes the same way; a full one does not.
(define (rm path)
  (unlink path))
`,

  'with-output.lisp': `
;; (with-output fd thunk) points the output at fd for the thunk, then puts it
;; back. A redirect is this and nothing else: no parser sits between the two.
(define (with-output fd thunk)
  (let ((saved (set-output! fd)))
    (let ((value (thunk)))
      (set-output! saved)
      value)))
`,
});

/** The names of the files `/bin` holds, in evaluation order. */
export const PROGRAM_FILES = Object.freeze(Object.keys(PROGRAMS));

/** Where a machine's boot script lives. */
export const INIT_PATH = '/etc/init.lisp';

/**
 * The boot script a seeded `/etc` holds: what a machine runs before it asks for a
 * line. It names what loads, so deleting a line removes a program and adding one
 * installs it — the manifest is a file, not a rule in the kernel.
 */
export const INIT_SOURCE = `;; /etc/init.lisp — what this machine runs before it asks for a line.
;; Every line here is a file: delete one and that program is gone.
${PROGRAM_FILES.map((file) => `(load "/bin/${file}")`).join('\n')}

;; The page leaves what it knows about the browser's store here, one line: how
;; much room the origin has and whether it promised to keep the files. A machine
;; with no store keeps no such file, and then this prints nothing.
(let ((note (open "/etc/store.txt" open-read)))
  (if (errno? note)
      #f
      (let ((line (read note 256)))
        (close note)
        (if (errno? line) #f (display line)))))
`;

/** The whole library as one string, for a machine that has no `/bin`. */
export const STANDARD_LIBRARY = PROGRAM_FILES.map((file) => PROGRAMS[file] ?? '').join('\n');

/**
 * What a first boot wrote while this dialect was the machine's: the boot script,
 * then the programs. The seed is cog-lisp's now (`src/cog/programs.js`); the
 * paces of this dialect and the compiled prompt seed a tree with this list
 * until Track E9 retires them.
 *
 * @type {ReadonlyArray<readonly [string, string]>}
 */
export const LEGACY_SEED = Object.freeze([
  [INIT_PATH, INIT_SOURCE],
  ...PROGRAM_FILES.map((file) => /** @type {const} */ ([`/bin/${file}`, PROGRAMS[file] ?? ''])),
]);
