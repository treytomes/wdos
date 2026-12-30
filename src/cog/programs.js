/**
 * The machine's own programs, in cog-lisp: what a first boot puts in `/bin`, and
 * the `/etc/init.lisp` that loads them (TODO.md, Track E3).
 *
 * They are files on the machine, not kernel code: the prompt loads them from
 * `/etc/init.lisp` before its first `>`, so a person can open one, change it and
 * load it again, and deleting a line of the boot script removes a program.
 *
 * Each program is a procedure called as any other, `(ls "/bin")`, and fails as
 * cog-lisp's file procedures fail: with a condition `file-error?` answers, which
 * the prompt reports as `error: directory-list: file not found: /nope` and a
 * program can `guard`. A program that only prints answers the unspecified value,
 * so the prompt echoes nothing after it.
 *
 * The text is kept here, not in `.lisp` files the page would fetch, so the tree
 * is seeded synchronously, before anything boots (`src/fs/seed.js`).
 */

/**
 * The files `/bin` holds, in the order the boot script loads them.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const PROGRAMS = Object.freeze({
  'echo.lisp': String.raw`;; (echo item ...) displays its items, a space between two, and ends the line.
(define (echo . items)
  "(echo item ...)
Displays each item, a space between two, then ends the line."
  (let loop ((rest items) (first #t))
    (unless (null? rest)
      (unless first (display " "))
      (display (car rest))
      (loop (cdr rest) #f)))
  (newline))
`,

  'ls.lisp': String.raw`;; (ls) and (ls "/bin") list a directory, one name to a line.
(define (ls . directory)
  "(ls [directory])
Lists the names in directory, or in the current directory, one to a line. A
directory's name ends in /."
  (let ((dir (if (null? directory) (current-directory) (car directory))))
    (display (%ls-text dir))
    (if #f #f)))
`,

  'cat.lisp': String.raw`;; (cat "/etc/init.lisp") writes files to the current output.
(define (cat . paths)
  "(cat path ...)
Writes each file to the current output, one after another."
  (for-each (lambda (path)
              (call-with-input-file path
                (lambda (in)
                  (let loop ((chunk (read-string 4096 in)))
                    (unless (eof-object? chunk)
                      (write-string chunk)
                      (loop (read-string 4096 in)))))))
            paths)
  (if #f #f))
`,

  'view.lisp': String.raw`;; Import the renderer only on explicit use, not at system boot.
(define %bin-view-output (current-output-port))
(define (view filename)
  "(view filename)
Displays text without evaluating it: Markdown for .md/.markdown, lexical
syntax colors for .lisp, plain text otherwise. .svg opens a graphical preview
on a headed console; redirected/headless output shows source. Use (more (view filename)) to
page console output. Markdown streams regardless of document size; oversized
lines/fences and oversized Lisp source use visible bounded fallbacks. SVG preview
owns unused layers0/1 and input until Quit; it refuses graphical nesting in more."
  (require 'console-view)
  (view-file! filename (eq? (current-output-port) %bin-view-output)))
`,

  'more.lisp': String.raw`;; A macro installs paging BEFORE its producer is evaluated.
(define %bin-more-output (current-output-port))
(define-syntax more
  "(more expression ...)
Establishes a cooperative console pager before evaluating expressions. Use with view or emit-view-row!: Enter/Down reveals one line, Space a page, Q/Escape quits. Leaves output visible and restores input/colors. Redirected/headless output never waits. Does not intercept arbitrary display/cat output or return values; nested/raw-owned pagers refuse."
  (syntax-rules ()
    ((_ expression ...)
      (begin
        (require 'console-view)
        (call-with-pager (lambda () expression ...)
          (eq? (current-output-port) %bin-more-output))))))
`,

  'cp.lisp': String.raw`;; (cp "/a" "/b") copies a file, making or replacing the target.
(define (cp from to)
  "(cp from to)
Copies the file from to the file to, which is made or replaced. The source is
read whole before the target is opened, so a missing source leaves the target
alone."
  (let ((text (call-with-input-file from
                (lambda (in)
                  (let ((out (open-output-string)))
                    (let loop ((chunk (read-string 4096 in)))
                      (unless (eof-object? chunk)
                        (write-string chunk out)
                        (loop (read-string 4096 in))))
                    (get-output-string out))))))
    (call-with-output-file to (lambda (out) (write-string text out)))
    (if #f #f)))
`,

  'rm.lisp': String.raw`;; (rm "/tmp/x") removes files, and empty directories.
(define (rm . paths)
  "(rm path ...)
Removes each file, or empty directory, from its directory."
  (for-each delete-file paths)
  (if #f #f))
`,

  'mkdir.lisp': String.raw`;; (mkdir "/tmp/new") makes directories.
(define (mkdir . paths)
  "(mkdir path ...)
Makes each directory, below a directory that is already there."
  (for-each make-directory paths)
  (if #f #f))
`,

  'cd.lisp': String.raw`;; (cd "/home") moves the current directory; (pwd) says where it is.
(define (cd . directory)
  "(cd [directory])
Makes directory the current one, or / with none, and answers it."
  (change-directory (if (null? directory) "/" (car directory))))

(define (pwd)
  "(pwd)
Displays the current directory, and ends the line."
  (display (current-directory))
  (newline))
`,
});

/** The names of the files `/bin` holds, in load order. */
export const PROGRAM_FILES = Object.freeze(Object.keys(PROGRAMS));

/** Where a machine's boot script lives. */
export const INIT_PATH = '/etc/init.lisp';

/**
 * The boot script a seeded `/etc` holds: what the prompt runs before it asks for
 * a line. It names what loads, so the manifest is a file, not a rule in the
 * kernel.
 */
export const INIT_SOURCE = `;; /etc/init.lisp: what this machine runs before it asks for a line.
;; The page seeds the VM environment from the persistent user settings.
(if (file-exists? "/etc/environment.lisp") (load "/etc/environment.lisp"))
(define (bfxr) (run-file "/usr/util/bfxr"))
(define (breakout) (run-file "/usr/games/breakout"))
(define (jezzball) (run-file "/usr/games/jezzball"))
(define (tetris) (run-file "/usr/games/tetris"))
(define (pong . options)
  (cond ((null? options) (run-file "/usr/games/pong"))
        ((null? (cdr options))
         (require "/usr/games/pong/init.lisp")
         (apply pong-run! options))
        (else (error "pong: expected at most one option"))))
(define (nibbles . options)
  (cond ((null? options) (run-file "/usr/games/nibbles"))
        ((null? (cdr options))
         (require "/usr/games/nibbles/init.lisp")
         (apply nibbles-run! options))
        (else (error "nibbles: expected at most one option"))))
(define (edit . args)
  (cond ((null? args) (run-file "/usr/util/edit"))
        ((not (null? (cdr args))) (error "edit: expected zero or one argument"))
        ((not (and (string? (car args)) (> (string-length (car args)) 0)))
         (error "edit: expected a nonempty path string"))
        (else
          ;; Load the packaged entry on every invocation, even after a quiet
          ;; import. Never pass arguments via persistent session globals.
          (load "/usr/util/edit")
          (%edit-run-path! (car args))
          "/usr/util/edit")))
;; Every line here is a file: delete one and that program is gone.
${PROGRAM_FILES.map((file) => `(load "/bin/${file}")`).join('\n')}

;; The page supplies storage capacity and persistence when available.
;; The store line has no trailing newline; finish it before the prompt.
(if (file-exists? "/etc/store.txt") (begin (cat "/etc/store.txt") (newline)))
;; Start in the mounted home, even when it has no initialization script.
;; User initialization may deliberately choose another working directory.
(if (directory? "/home") (change-directory "/home"))
;; The user's optional session setup runs last, in the live session.
(if (file-exists? "/home/init.lisp") (load "/home/init.lisp"))
`;

/**
 * What a first boot writes: the boot script, then the programs.
 *
 * @type {ReadonlyArray<readonly [string, string]>}
 */
export const SEED_FILES = Object.freeze([
  [INIT_PATH, INIT_SOURCE],
  ...PROGRAM_FILES.map((file) => /** @type {const} */ ([`/bin/${file}`, PROGRAMS[file] ?? ''])),
]);
