# Host SHA-256 device

`/dev/hash/sha256` accelerates ordinary file-based digest clients in browser,
Node and desktop hosts. It uses fixed-buffer JavaScript integer SHA-256, not
WebCrypto's whole-input buffering or a Node-only API. No syscall or Wasm ABI
changes, native bridge, network access, persisted input or boot Lisp are needed.

## Protocol

1. Open `clone` for binary input and keep it open. Reading gives the decimal
   session ID as ASCII, without a newline. Binary input matters: reference text
   files are read eagerly and closed before the callback.
2. Open `<id>/data` for binary output. Writes append exact bytes to the digest;
   text clients must first validate/encode their own input.
3. Open `<id>/digest` for input to **seal** the session. It contains exactly 64
   lowercase ASCII hexadecimal characters. Further writes are refused.
   Digest reads can be short; EOF follows the last character. Digest seek is
   supported within 0–64 bytes; input data cannot be sought or reset.
4. Close every handle on return **and unwind**. Closing the last session handle
   destroys its state; IDs are not reused in the same provider. Closing a data
   handle alone does not seal it. Reopening data with truncate after its first
   open is refused rather than silently resetting the hash.

Sessions belong to a single restricted Host filesystem view. Another Host sharing
the root cannot use its sessions. Halt/teardown closes the Host's descriptors.
Live device ports are not portable image state; do not retain them in saved
graphs. Clients should keep acquisition, updates and finish within a scope and
never store paths as persistent digest authority.

The default limits are 16 sessions, 256 total provider handles and 2147483647
input bytes per session. A write exceeding the byte cap is refused in full,
without hashing a prefix. Each session keeps only chaining words, a 64-byte block
and a 64-word schedule, plus optional final digest bytes. The caller owns its
input buffers; this is a device-state bound, not a whole-VM heap bound.

`createRoot({hash:false})` omits the device for portable-fallback tests. A client
may select portable SHA-256 when the device is absent, but must propagate errors
once it has acquired a host session; retrying an incomplete digest as if it were
successful would weaken integrity.

## Checks

`npm run paces -- --module hash` compares padding/chunk boundaries, every octet
and a million-byte input against Node's independent SHA-256 oracle. It also
checks sealing, caps, atomic overflow, Host isolation and scoped ports in both
evaluators. Importer digest, conversion and activation-failure checks live in the
sibling `lisp-wdos` project; full ZIP archive-oracle gates now live in wdos's
authoritative `tools/zip/`.
