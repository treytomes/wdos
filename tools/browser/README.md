# Native browser fixtures (developer tools)

These are not Lisp programs, shipped manual examples, or VM transport tests.
Serve the **repository root**, not `dist/`:

```sh
python3 -m http.server 3001 --directory .
```

Open <http://localhost:3001/tools/browser/g4-native-text.html>. Its relative
`../../src/` imports still use the production input owner and codecs. No build
or Lisp compilation is needed; the fixture is deliberately absent from the
offline shell and `/usr/examples`.

## G4 controlled Unicode buffer

Arm input, click the surface, type `hello`, enter scalar offsets 1 and 4,
apply selection, return to the surface and type Shift+X. Expect `hXo`.
The selection-field draft stays separate from installed selection while focus
recovery renders the model; this preserves the verified scalar-selection fix.
Ctrl+S reports a shortcut (does not save). Escape/Stop removes the native proxy
and pending read. Diagnostic state is available through `window.g4TextDemo`.

Native Chromium validation already covered typing, newline/deletion, the
selected replacement above, Ctrl+S and Escape cleanup. Moving the fixture does
not establish new evidence for OS IME, clipboard integration or WebKit/Tauri.
Synthetic checks in `text` and `cog-kernel --check G4` prove owner/codec and
VM behavior respectively, not native platform UX.
