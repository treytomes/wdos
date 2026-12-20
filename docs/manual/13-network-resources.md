# Network resources

The desktop app exposes HTTP through **`/dev/net`**. The `net` library turns
the device's files into requests with methods, headers and streamed response
bodies. This chapter covers text resources, JSON APIs and local model servers,
and distinguishes those features from capabilities wdos does not yet provide.

## What you need

Use the **Tauri desktop app and its default compiled Lisp evaluator**. The
browser/PWA does not mount `/dev/net`; installing the web app does not add it.
The JavaScript reference evaluator now supports the binary-port workflow and
`wget`; its ordinary streamed text network ports remain incomplete.

```lisp
(require 'net)
```

Requiring the library defines its procedures; it does not contact a server.
Requests begin when you call `net-request`. A program can reach any HTTP or
HTTPS host the native client can reach, including a server on your computer.
It is not restricted to the desktop app's origin or the `/mnt/host` folder.

Whole examples below are program fragments, without `>` prompt markers. Save
the helpers and an example in a file and use `(run-file "/home/network-demo.lisp")`,
or evaluate their forms at the prompt.

## Download a file with `wget`

`wget` is available after standard boot; it loads `net` on its first call.
It downloads **bytes**, so ZIP files, images and WebAssembly modules are not
decoded as UTF-8:

```lisp
(wget "https://example.com/data.zip")
(wget "https://example.com/model.wasm" "/home/model.wasm")
```

These URLs illustrate the call shape; supply an actual resource. The procedure
returns the saved path only after EOF and output closure. Without a destination,
it uses the literal final URL path component in the current directory, excluding
query and fragment; an absent or unsuitable name becomes `index.html`. Percent
escapes are not decoded and `Content-Disposition` is not used.

Existing destinations are refused. This check is not an exclusive-create lock
against another writer. A read/write failure may leave a **partial file**;
choose a fresh staging name and validate it before using it. Non-2xx HTTP
statuses fail without creating the destination. There is no archive extraction,
checksum verification, automatic retry or resumed download.

`wget` draws a single updating console status line. **Connecting...** is
flushed before waiting for the response head. With a valid `Content-Length`,
the line shows a percentage/bar, bytes received, average speed and estimated
seconds remaining; without it, it shows bytes/speed and **size unknown**.
Body-progress repaints are throttled to once per 100 ms; connection/head and
final states repaint immediately. The final **100% ... done** line appears
only after EOF and both ports close. Failure or abort
finishes the line as **Failed**, leaving the prompt on a fresh line.

The bar advances as bytes are saved; it is not a background animation while
the VM waits for a server. Rendering uses live console dimensions, clips to
narrow windows, and does not change your colors or cursor settings. Headless
hosts without console drawing controls stay quiet. To disable it explicitly:

```lisp
(require 'net)
(parameterize ((net-progress #f))
  (wget "https://example.com/data.zip" "/home/data.zip"))
```

### Configure the byte limit

The default cap is still **4194304 bytes (4 MiB)** for each request and response
body. After requiring `net`, increase or reduce it per call:

```lisp
(require 'net)
(parameterize ((net-limit (* 64 1024 1024)))
  (wget "https://example.com/data.zip" "/home/data.zip"))
```

`net-limit` accepts integers from 1 through 2147483647 bytes; it is not an
unlimited mode. It sends the device's `limit <bytes>` control command before
opening the body. The device still retains the response in memory, so choose
a realistic finite limit. Chunked Lisp reads avoid a second whole-file Lisp
buffer, not the device's retained buffer. The device constructor's `limit`
option remains the default for low-level and shorthand clients.

## Byte-oriented file and network ports

The shipped [binary-octets.lisp](../examples/binary-octets.lisp) is a finite
`run-file` example using a fresh `/tmp` path, scoped ports and cleanup. It makes
no network request and runs in either evaluator.

The byte API is loaded at boot in both evaluators. Ordinary text ports retain
their UTF-8 behavior; do not mix text and byte operations on one port.

| Procedure | Meaning |
| --- | --- |
| `(bytevector byte ...)` / `(make-bytevector length [fill])` | Mutable octets; fill defaults to zero |
| `(bytevector? value)` / `(bytevector-length bytes)` | Test and length |
| `(bytevector-u8-ref bytes index)` / `(bytevector-u8-set! bytes index byte)` | Zero-based access; bytes must be exact integers 0..255 |
| `(open-binary-input-file path)` / `(open-binary-output-file path)` | Live file ports; output creates or truncates immediately |
| `(call-with-binary-input-file path use)` / `(call-with-binary-output-file path use)` | Scoped opening and cleanup |
| `(binary-port? value)` / `(textual-port? value)` | Distinguish byte and text ports |
| `(read-u8 port)` / `(peek-u8 port)` | Next octet or EOF; peek does not consume |
| `(read-bytevector count port)` | Up to count bytes, or EOF; may return a short piece |
| `(read-bytevector! bytes port [start [end]])` | Read into a range; return count or EOF |
| `(write-u8 byte port)` / `(write-bytevector bytes port [start [end]])` | Write octets; ranges use an exclusive end |

Port arguments are explicit. Zero-length reads return an empty bytevector (or
zero for the mutating form), including at EOF. Close ports with `close-port`;
double close is harmless, later I/O is refused. Reachable live binary ports
cannot be saved in images; closed ports stay inert, while bytevectors survive
with their canonical record type.

Bytevectors are currently library records, not ordinary vectors. Construct
them with `bytevector` or `make-bytevector`; there is no `#u8(...)` reader syntax.

```lisp
(call-with-binary-output-file "/home/octets.bin"
  (lambda (out) (write-bytevector (bytevector 0 128 255) out)))
(call-with-binary-input-file "/home/octets.bin"
  (lambda (in) (list (peek-u8 in) (read-u8 in) (read-u8 in) (read-u8 in))))
```

The second call returns `(0 0 128 255)`. For HTTP byte processing, use
`net-request/binary` instead of `net-request`, then read and close its
`net-response-body` using these procedures. Both request procedures accept a
UTF-8 string, a bytevector, or `#f` as their upload body. Uploads are still
buffered before sending.

## A local server for the GET examples

Create a folder on your computer containing these two files:

**`message.txt`:**

```text
Hello from the network.
```

**`data.json`:**

```json
{"name":"wdos","version":1}
```

Run any static HTTP server in that folder. For example, if Python is installed,
run this in your computer's shell, **not at the wdos prompt**:

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

Python is only one way to provide the example server, not a dependency of wdos's
network library. Keep the server running while trying the examples.

## Opt in to refusing redirects

Ordinary `net` requests retain their existing redirect-following behavior.
For a request whose destination must not be changed by a server, explicitly use:

```lisp
(require 'net)
(parameterize ((net-redirect 'error))
  (let* ((response (net-request/binary "GET" "https://example.com/data.json"))
         (body (net-response-body response)))
    (dynamic-wind
      (lambda () #f)
      (lambda () (display (net-response-status response)) (newline))
      (lambda () (close-port body)))))
```

`net-redirect` defaults to `'follow`; only `'follow` and `'error` are accepted.
With `'error`, redirect statuses301/302/303/307/308 are refused without contacting
the redirected destination or returning the redirect body. Other HTTP statuses
retain the existing response/status contract, including304 and404.
The setting applies to both whole responses and streaming responses.

The device command is `redirect error` (or `redirect follow` to retain defaults).
A trusted transport must explicitly advertise and implement redirect refusal;
an older transport/device refuses the opt-in command before transmission.
The page uses separate native `http_request_no_redirect` and
`http_stream_no_redirect` commands and never falls back to ordinary commands.
An older native backend therefore also refuses before HTTP. **Rebuild/reload the
Tauri app and page together to use this capability.** Redirect refusal is a
transport failure, not a timeout. Merely checking a final URL after a request
would not provide the same protection.
The native commands also need generated app permissions and explicit main-window
grants. A page reload or Lisp `(reboot)` cannot reload the Rust command/permission
table: fully quit and relaunch the rebuilt Tauri application.

## Response lifetime and two small helpers

`net-request` returns a response once the server's **head** has arrived. The
body may still be arriving. Obtain it with `net-response-body` and always
close that port, including when parsing or status checks fail.

These helpers are defined here; **they are not built-in procedures**:

```lisp
;; network-example: helpers
(require 'net)

(define (with-network-response method url headers payload use)
  (let* ((response (net-request method url headers payload))
         (body (net-response-body response)))
    (dynamic-wind
      (lambda () #f)
      (lambda () (use response body))
      (lambda () (close-port body)))))

(define (network-read-text body)
  (let loop ((parts '()) (characters 0))
    (let ((part (read-string 4096 body)))
      (if (eof-object? part)
          (string-join (reverse parts) "")
          (begin
            (when (> (+ characters (string-length part)) 1048576)
              (error "example: text exceeds one million characters"))
            (loop (cons part parts) (+ characters (string-length part))))))))

(define (network-json-text value)
  (with-output-to-string (lambda () (json-write value))))
```

`dynamic-wind` closes the body on normal return and when an error or abort
unwinds the call. Closing before the response ends cancels the remaining
download. Closing after EOF releases the connection.

`network-read-text` deliberately buffers a complete body for JSON parsing. Its
extra limit counts **characters**, not UTF-8 bytes. For larger plain-text
resources, process pieces instead of constructing one large string.

## GET a text resource

Run this after the helpers:

```lisp
;; network-example: get-text
(with-network-response "GET" "http://127.0.0.1:8080/message.txt" '() #f
  (lambda (response body)
    (format #t "HTTP ~D; type ~A~%"
      (net-response-status response) (net-header response "content-type"))
    (let loop ((part (read-string 4096 body)))
      (unless (eof-object? part)
        (display part)
        (loop (read-string 4096 body))))
    (newline)))
```

`#f` means no request body. The server's text is displayed as text, not rendered
as HTML or executed as a program. The console's CP437 tileset cannot display
every Unicode character even though ports read UTF-8 text.

`read-string` counts characters and may return less than requested when a
stream has no more text ready. Repeated reads continue until EOF. A piece of
text is not necessarily a complete JSON value or one server-generated token.

## Read JSON and check HTTP status

An HTTP error such as `404` is still a **response**, not a transport exception.
Decide which status codes your application accepts before interpreting the body.
This example accepts 2xx responses:

```lisp
;; network-example: get-json
(define (network-get-json url)
  (with-network-response "GET" url '() #f
    (lambda (response body)
      (let ((status (net-response-status response)))
        (unless (<= 200 status 299)
          (error (format #f "HTTP ~D: ~A" status (network-read-text body)))))
      (json-read (network-read-text body)))))

(let ((data (network-get-json "http://127.0.0.1:8080/data.json")))
  (display (hash-table-ref data "name"))
  (newline))
```

For the example file this prints `wdos`. `json-read` turns an object into a hash
table with string keys and an array into a vector. A malformed JSON body raises
an error, and the helper still closes its port.

## Send JSON to a local model server

For this example, start **Ollama** separately and install the model named
`llama3`, or replace the model name with one you have. The static GET server
above does not implement this endpoint.

`net-request` accepts any valid HTTP method, including `POST`, `PUT`, `PATCH`,
`DELETE` and `HEAD`. Headers are `(name . value)` string pairs. The payload is
a string encoded as UTF-8; `json-write` produces the JSON rather than requiring
you to escape it by hand.

```lisp
;; network-example: model-stream
(define model-payload
  (alist->hash-table
    '(("model" . "llama3")
      ("prompt" . "Why is the sky blue? One sentence.")
      ("stream" . #t))))

(with-network-response "POST" "http://localhost:11434/api/generate"
  '(("content-type" . "application/json")) (network-json-text model-payload)
  (lambda (response body)
    (unless (= (net-response-status response) 200)
      (error (format #f "Model server HTTP ~D: ~A"
        (net-response-status response) (network-read-text body))))
    (let loop ()
      (let ((line (read-line body)))
        (unless (eof-object? line)
          (if (string=? (string-trim line) "")
              (loop)
              (let ((item (json-read line)))
                (when (hash-table-ref/default item "error" #f)
                  (error (hash-table-ref item "error")))
                (display (hash-table-ref/default item "response" ""))
                (unless (hash-table-ref/default item "done" #f) (loop)))))))
    (newline)))
```

Ollama uses newline-delimited JSON: each complete line is one object. Its
`done` field ends this loop; closing the body stops any remaining transfer.

For an ordinary single JSON document, read the complete text before calling
`json-read`. For newline-delimited JSON, use `read-line`. Server-sent events
use a different framing convention, often `data:` lines; they need a parser
you write yourself. There is no built-in SSE client.

## Headers and the library interface

| Procedure | Meaning |
| --- | --- |
| `(net-request method url [headers [body]])` | Return a response when its head arrives |
| `(net-request/binary method url [headers [body]])` | Same interface with a byte-preserving response port |
| `(net-download url [destination])` | Library implementation used by standard `wget` |
| `(net-progress)` | Enable console download progress; defaults to `#t` |
| `(net-response? value)` | Test for the library's response record |
| `(net-response-status response)` | Numeric HTTP status |
| `(net-response-headers response)` | List of `(name . value)` response-header pairs |
| `(net-header response name)` | First matching header value, or `#f` |
| `(net-response-body response)` | Input port for the response text |
| `(net-timeout)` | Current head-wait timeout in milliseconds |
| `(net-limit)` | Current finite per-request body cap in bytes |
| `(net-redirect)` | `'follow` by default; parameterize to `'error` to refuse redirects |

Response-header names are lowercase; `net-header` matches without case
sensitivity. Repeated headers remain separate pairs, but `net-header` returns
only the **first** matching value. Inspect the whole list when all values
matter, for example several `set-cookie` headers.

Request-header names and values must be strings without CR or LF. HTTP syntax
is validated by the device/native client. Do not set `host`, `content-length`,
`transfer-encoding` or `connection`: those are reserved and refused by the
device. The host derives them from the URL and payload.

Use HTTPS for credentials. Authorization can be supplied as an explicit header,
but wdos does not supply OAuth flows, a credential vault or automatic login.
Avoid putting secrets in URLs, source files, prompt history or diagnostic output.
Server authentication and access restrictions still apply.

## Timeouts, errors and interruption

The library's default `net-timeout` is **300000 ms** (five minutes), allowing
a local model to load before returning a head. Use `parameterize` to change it
for a call without changing unrelated requests:

```lisp
;; network-example: timeout
(parameterize ((net-timeout 30000))
  (let ((data (network-get-json "http://127.0.0.1:8080/data.json")))
    (display (hash-table-ref data "name"))
    (newline)))
```

This timeout controls waiting for the head, not a total wall-clock budget for
the entire response. The device's separate default idle timeout is five
minutes between arriving body pieces. `net` exposes the head timeout; the
low-level device also has an `idle` command.
When the device's own per-read idle timer expires, a later read can still wait
for more bytes. When the native transport itself times out and terminates the
stream, subsequent reads report `busy` (`-8`) rather than invalid (`-7`) or EOF;
the response must be closed and a new request made. Already received bytes may
be read first, but an incomplete response is never a successful complete JSON reply.

Connection refusal, DNS failure, timeout and a broken body are transport/file
errors. The library reports a head timeout as `net-request: no answer in time:
<url>`, and other head failures as `net-request: the request failed: <url>`.
Body-read failures occur while reading the port, after a response exists.

This catches an HTTP failure raised by our JSON helper, or a transport/parsing
error, after the helper has unwound and closed its body:

```lisp
;; network-example: errors
(guard (e ((error-object? e)
           (display "Request failed: ")
           (display (error-object-message e))
           (newline)))
  (network-get-json "http://127.0.0.1:8080/missing.json"))
```

**Host+C** interrupts a pending read and enters the break loop
([Chapter 6](06-errors-and-the-break-loop.md)). Choose `abort` to leave the
program and unwind its cleanup. `continue` keeps the suspended program's scope;
it is not the same operation as closing the port.

There are no automatic retries. A server may have acted on a POST before the
connection failed; blindly retrying can duplicate work. Follow the API's
idempotency rules and use bounded retry logic only where appropriate.

## Save a text download without replacing an existing file

Choose a **new staging filename** and treat it as incomplete until the call
returns successfully:

```lisp
;; network-example: download
(define (network-download-text url target)
  (when (file-exists? target) (error "Download target already exists" target))
  (with-network-response "GET" url '() #f
    (lambda (response body)
      (unless (<= 200 (net-response-status response) 299)
        (error "Download HTTP status" (net-response-status response)))
      (call-with-output-file target
        (lambda (out)
          (let loop ((part (read-string 4096 body)))
            (unless (eof-object? part)
              (write-string part out)
              (loop (read-string 4096 body)))))))))

(network-download-text "http://127.0.0.1:8080/message.txt" "/home/message.download")
(display "Text download completed.")
(newline)
```

Ordinary output-file opens replace existing contents. The explicit check above
protects an existing target in a single-program workflow, not against competing
writers. A failure may leave a partial staging file; do not call it a good
download merely because it exists.

Writable ordinary files belong under `/home`, `/tmp`, or an available
`/mnt/host` ([Chapter 3](03-files-and-directories.md)). For a multi-file dataset,
validate every file, preserve provenance/licenses and activate a complete new
version without overwriting the previous one. Such manifest, checksum and
activation policies are application code, not built into `net`.

## How the device's connection folders work

The library performs ordinary file operations:

1. Open `/dev/net/clone` for reading and writing. It is the new request's `ctl`.
2. Read its number, for example `"7"`; files are under `/dev/net/7/`.
3. Write configuration lines to `ctl`.
4. Optionally write and close `postbody`.
5. Open `body`; this sends the request and waits for its head.
6. Read `status`, `headers` and `body`, then close the remaining handles.

| File | Use |
| --- | --- |
| `ctl` | Read the number; write configuration commands |
| `postbody` | Buffered request-body bytes, written before opening `body` |
| `body` | Open once to send; read the response |
| `status` | Read the status after the head arrives |
| `headers` | Read response headers after the head arrives |

Control commands are `url <http-or-https-url>`, `request <method>`,
`header <name>: <value>`, `timeout <milliseconds>`, `idle <milliseconds>`,
`redirect follow|error` and
`limit <bytes>`.
One write can contain several newline-separated commands. Unknown or invalid
commands are errors; commands cannot change a request once `body` is open.

This complete lower-level GET uses the same example server:

```lisp
;; network-example: connection
(let* ((ctl (open-input-output-file "/dev/net/clone"))
       (folder (string-append "/dev/net/" (read-line ctl) "/")))
  (dynamic-wind
    (lambda () #f)
    (lambda ()
      (write-string
        "url http://127.0.0.1:8080/message.txt\nrequest GET\ntimeout 30000\n" ctl)
      (let ((body (open-input-file (string-append folder "body"))))
        (dynamic-wind
          (lambda () #f)
          (lambda ()
            (call-with-input-file (string-append folder "status")
              (lambda (status)
                (display (read-line status))
                (newline)))
            (display (network-read-text body)))
          (lambda () (close-port body)))))
    (lambda () (close-port ctl))))
```

Keep `ctl` open until `body` opens. Closing the last handle destroys the
connection folder; closing `body` early cancels the response. The library
closes its control handle after opening the body, leaving the response port
to keep the connection alive.

`(ls "/dev/net")` lists `clone` and current connections, **not all network hosts**.
Request numbers are session-local handles, not persistent remote sessions.
Connections are not restored from saved images; close bodies before saving
or rebooting rather than expecting a response to resume later.

## URL shorthand: the device contract versus Lisp ports

At the VFS/device layer, `/dev/net/<host>/<path>` denotes a GET:

| Device path | URL |
| --- | --- |
| `/dev/net/example.com/docs/index.html` | `https://example.com/docs/index.html` |
| `/dev/net/localhost:8080/message.txt` | `http://localhost:8080/message.txt` |

The shorthand chooses HTTP for `localhost`, names under `.localhost`,
`127.0.0.1` and `[::1]`; other hosts use HTTPS. Its default head timeout is ten
seconds. It maps 404/410 to “file not found” and other non-2xx replies to errors.
Explicit connection requests instead preserve the URL's stated scheme and
return all HTTP statuses for the caller to inspect.

**Current Lisp-port gap:** ordinary input-port checks can reject shorthand
URL paths as “invalid path or name”. This also affects `cat`, which uses those
ports. Use `net-request` for Lisp programs rather than relying on the shorthand.
The device contract remains available to host/ABI clients.

## Current limits and unsupported features

- **Desktop only.** There is no `/dev/net` in the browser/PWA. Binary network
  ports and `wget` work in both evaluators; ordinary streamed text
  reference-evaluator ports remain incomplete.
- **HTTP/HTTPS requests, not raw sockets.** There is no TCP/UDP socket API,
  WebSocket client, listening server, DNS-query API, FTP or arbitrary URI scheme.
- **Text and binary are separate.** `net-request` decodes UTF-8;
  `net-request/binary` and `wget` preserve bytes. There is still no general
  charset-conversion API; `read-string` characters are not original bytes.
- **No ZIP extraction or built-in digest/download manager.** Archive decoding,
  cryptographic integrity checks, manifests and transactional dataset installs
  require additional application/library work. Response headers alone are not
  independent verification of the downloaded content.
- **Finite limits.** Bodies default to 4 MiB, configurable with `net-limit`
  or the device's `limit` command. Reading chunks does not permit an unlimited stream.
  At most sixteen logical connections are open at once.
- **Buffered uploads.** `postbody` is accumulated before sending. `net-request`
  takes one string or bytevector payload; it is not a streaming upload or multipart builder.
- **Application-level framing.** JSON, newline-delimited JSON and SSE are
  different. JSON parsing is available, but SSE framing and service-specific
  stream protocols are not automatic.
- **No automatic client policy.** Retry/backoff, HTTP-status handling, range
  resumption, persistent caching, authentication flows and cookie management
  belong to the application. Redirect behavior and HTTP protocol negotiation
  follow the native client's defaults; the library exposes no controls for them,
  proxies or custom TLS certificates.
- **Streaming is incremental availability, not unlimited storage.** The
  device retains a bounded response buffer, and a whole-body helper makes
  additional Lisp copies. Slow or unbounded services need suitable framing
  and must stay within the device's limits.

Use a trusted host, inspect status and content type, close every response body,
and keep downloaded data separate from executable source. Nothing in a successful
HTTP request makes a resource safe to `load` or `run-file`.
