# Reusable console Markdown

Load `(require 'console-ui/markdown)` independently, or `(require 'console-ui)`.
Import is quiet: no screen, application, input reader or event loop is created.

| API | Result/effect |
| --- | --- |
| `(ui-markdown-rows text width)` | Fresh `(body/heading/code text [spans])` rows |
| `(ui-write-markdown-row! rectangle row [foreground [background]])` | Paint a prepared row through `ui-write!`, preserving clipping/staging |
| `(ui-draw-markdown! rectangle text [offset])` | Parse once, paint/repair a row window, return total visual rows |

The caller owns screen, input, damage and scroll state. Rectangles are cells;
draw width1..512 and at most65536 rectangle cells. Colors default light-gray/
transparent; all spans/colors validate before effects. Prepared `pretty-text-rows`
can be painted by adding a `body`/`code` role. `ui-draw-to-display!` can stage these
painters to a text display without acquiring another input owner.

Supported: #/##/### headings, paragraph/newline breaks, flat bullets/numbered
lists, backtick code, strong/emphasis, punctuation escapes and triple-backtick
blocks. No CommonMark/nested markup/tables/HTML/active-link claim. Malformed
markup stays literal. Source at most8192 scalars; unsupported CP437 shows`?`,
tabs expand to four spaces and other controls become spaces.

Lisp/untagged fences share `pretty-syntax`/`pretty-text-rows`; colors persist
across wraps/multi-line strings. Other tags stay plain code. Larger tab-expanded
blocks retain text without lexical coloring. Symbols/emphasis are cyan, numbers
magenta, strings/code green, literals yellow, comments dark gray, headings/strong
white and punctuation gray. The mono font has no separate bold/italic variant.

```lisp
(require 'console-ui/markdown)
(ui-markdown-rows "# Note\n\n- **Compare** `(+ 2 3)`" 40)
```

For drawing, call from an existing owned/clipped application painter. This is not
an implicit modal or a loop. ELIZA now consumes this module via a role adapter;
ELIZA's explicit `=` evaluator is **not** part of the UI/Markdown libraries.

Checks: `npm run paces -- --module console-ui --check Markdown` and
`npm run paces -- --module pretty`. Pure/staged/headless tests are not physical
renderer/hardware certification.

## File viewing

`(view "notes.md")` and `(more (view "notes.md"))` use `console-view`'s incremental
file adapter. The 8192-scalar parser bound is **not a document-size cutoff**:
ordinary physical lines render individually, and bounded complete fences render
together to preserve multi-line Lisp token colors. CRLF is handled across reads.
An oversized physical line falls back visibly for that line only; a fence that
exceeds the lookahead bound streams plain code color, then subsequent Markdown
resumes normally. Bounded unclosed fences retain the parser's literal behavior.
