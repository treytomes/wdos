(require 'clipboard)
(write (clipboard-available?)) (newline)
(write (guard (e (#t (error-object-irritants e))) (clipboard-read-text))) (newline)
