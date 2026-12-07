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

import { OPEN } from '../fs/status.js';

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
;; (rm "/tmp/x") empties a file. ABI v5 has no unlink, so the name stays and the
;; bytes go: a call that removes the entry is not in the ABI yet.
(define (rm path)
  (let ((fd (open path (+ open-write open-truncate))))
    (if (errno? fd)
        fd
        (let ((status (close fd)))
          (if (errno? status) status #t)))))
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

/** The whole library as one string, for a machine that has no `/bin`. */
export const STANDARD_LIBRARY = PROGRAM_FILES.map((file) => PROGRAMS[file] ?? '').join('\n');

/**
 * Write the library into `/bin`, skipping a file that is already there: an edit a
 * person made is never overwritten.
 *
 * @param {import('../fs/vfs.js').Vfs} vfs the filesystem to seed
 * @returns {string[]} the paths it created, empty when `/bin` already had them
 */
export function installPrograms(vfs) {
  /** @type {string[]} */
  const created = [];
  const existing = vfs.open('/bin', OPEN.read);
  if (existing >= 0) {
    vfs.close(existing);
  } else if (vfs.mkdir('/bin') < 0) {
    return created;
  }

  for (const file of PROGRAM_FILES) {
    const path = `/bin/${file}`;
    const existing = vfs.open(path, OPEN.read);
    if (existing >= 0) {
      vfs.close(existing);
      continue;
    }

    const handle = vfs.open(path, OPEN.write | OPEN.create | OPEN.truncate);
    if (handle < 0) continue;
    vfs.write(handle, new TextEncoder().encode(PROGRAMS[file] ?? ''));
    vfs.close(handle);
    created.push(path);
  }
  return created;
}
