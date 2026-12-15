;;; Desktop example: explicit run-file starts a real download; require/load does
;;; not. Choose fresh paths. CRC detects corruption, not publisher authenticity.
(require 'zip)

(define (download-and-unzip url archive-path destination-folder)
  "(download-and-unzip url archive-path destination-folder)
Download binary HTTP data to a new archive, then unzip into a new directory.
Requires desktop /dev/net; a failed extraction retains its incomplete output."
  (when (or (file-exists? destination-folder) (directory? destination-folder))
    (error "download-and-unzip: destination already exists" destination-folder))
  (require 'net)
  (parameterize ((net-limit (unzip-archive-limit)))
    (wget url archive-path))
  (unzip archive-path destination-folder))

(when (main-module?)
  (let ((target (download-and-unzip
    "https://raw.githubusercontent.com/nltk/nltk_data/96f9b3252457a2b97e52aec64c3dfceeb5c312d5/packages/corpora/wordnet.zip"
    "/home/wordnet-download.zip" "/home/wordnet-download")))
    (display "Download/unzip demo: ")
    (display target)
    (newline)))
