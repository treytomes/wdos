# XML: reading and writing

**Status: accepted 2026-12-17** (TODO.md, Track I, I1). Track I in
[TODO.md](../TODO.md) builds it. The first consumer is [svg.md](svg.md); the library is
general on purpose, so Tiled maps (`.tmx`, `.tsx`) and other XML formats can
use it later.

`(require 'xml)` loads a pure Lisp library, a sibling of `json.lisp`: text in,
ordinary list data out, and back. It opens no device and never fetches,
evaluates or loads anything named inside a document. It runs the same in both
evaluators.

## The data: SXML

A document reads as [SXML](https://okmij.org/ftp/Scheme/SXML.html), the
established Scheme spelling of the XML information set, so the shape is not
wdos's invention:

```lisp
(xml-read "<?xml version=\"1.0\"?><svg viewBox=\"0 0 16 16\"><g id=\"slime\">hi</g></svg>")
;; => (*TOP* (*PI* xml "version=\"1.0\"")
;;      (svg (@ (viewBox "0 0 16 16")) (g (@ (id "slime")) "hi")))
```

| XML | SXML |
| --- | --- |
| document | `(*TOP* node ...)`: processing instructions, comments if kept, then exactly one root element |
| element | `(name (@ (attr "value") ...) child ...)`; the `(@ ...)` list is left out when there are no attributes |
| attribute value | a string, with entities and character references replaced and attribute-value normalization applied |
| text, CDATA | strings; adjacent text and CDATA merge into one string |
| processing instruction | `(*PI* target "data")` |
| comment | dropped, or `(*COMMENT* "text")` when asked for |

Names are **symbols, case preserved**: wdos's reader keeps case, so
`(symbol->string 'viewBox)` is `"viewBox"` and `'linearGradient` is a different
symbol from `'lineargradient`. Attributes stay in document order; a duplicate
attribute is a well-formedness error, as XML says.

`xml-root` answers a document's root element. `xml-attribute`, `xml-children`
and `xml-name` read a node without the caller taking it apart by hand; they
are conveniences over the same lists, not a separate object model.

### Namespaces

The reader resolves prefixes to URIs, because `<path>` under a default
namespace and `<svg:path>` are the same element. The caller names the
namespaces it cares about, as SSAX does:

```lisp
(xml-read text '((svg . "http://www.w3.org/2000/svg")))
;; <svg xmlns="http://www.w3.org/2000/svg"><path/></svg>  reads as
;; (*TOP* (svg:svg (svg:path)))
```

- An element or attribute in a mapped namespace is named `prefix:local`, with
  the caller's prefix, whatever prefix the file used.
- One in an unmapped namespace is named by its full URI, `URI:local`, as a
  symbol. It is still there, and still distinct; nothing is dropped.
- An unprefixed attribute is in no namespace, as XML says, and keeps its plain
  name. `xml:` is always bound to its fixed URI and keeps the `xml` prefix.
- The `xmlns` and `xmlns:*` declarations themselves are not attributes in the
  result.

With no mapping, names in a namespace come out in their URI form. Most
programs pass one.

## What is accepted, and what is refused

The reader is a well-formed XML 1.0 parser without validation.

- **Encoding:** UTF-8 only. A leading byte-order mark is skipped. An XML
  declaration naming any other encoding is refused.
- **Entities:** `&lt; &gt; &amp; &apos; &quot;` and numeric character
  references. A reference to any other entity is refused.
- **DOCTYPE:** a declaration with no internal subset (`<!DOCTYPE svg PUBLIC
  "..." "...">`, as Illustrator writes) is skipped; its identifiers are never
  fetched. A DOCTYPE with an internal subset (`[ ... ]`) is refused, because
  that is where entity definitions and expansion bombs live.
- **Whitespace:** text is kept as written. `(xml-read text ns 'trim)` drops
  text nodes that are whitespace only, which is what a data format usually
  wants.
- Everything XML 1.0 calls a well-formedness error is an error here.

A failure is a condition worded as `json-read`'s are, with a place a person can
find in an editor: `xml-read: unclosed element g at line 12, column 5`.

## Bounds

All checked while reading, before the next allocation:

| Bound | Proposed |
| --- | --- |
| Text | 1 MiB |
| Nesting depth | 64 elements |
| Nodes | 65536 elements, text nodes and PIs together |
| Attributes per element | 256 |
| Name length | 256 characters |
| One attribute value or text node | 256 KiB (long path data is legitimate) |

The text bound is what a file-reading wrapper such as `svg-load` enforces
before reading further, as `sfx-load` stops at 4096 characters.

## Writing

`(xml-write sxml [port] [namespaces])` writes a node or document as text, as
`json-write` writes JSON:

- Same input, same text: attributes in their list order, `"` around values,
  `& < >` (and `"` in attributes) escaped, nothing reformatted.
- The root element's namespace is the default namespace, so its elements
  are written without a prefix (an element in no namespace beneath it gets
  `xmlns=""`). Every other namespace in use is declared on the root, with the
  caller's prefix, or a generated `ns1`, `ns2` ... for URI-form names; a
  prefix not in the list is an error. Tab, line feed and carriage return are
  written as character references where reading would normalize them.
- `*PI*` and `*COMMENT*` nodes are written; a malformed node is an error before
  any text is written to the port.

Reading what was written gives back the same SXML.

## Out of scope

DTD validation, external entities and any fetch, XML Schema, XPath and XSLT,
XML 1.1, encodings other than UTF-8, and streaming (SAX-style) reading. An
`xml-select` taking a small path (`'(svg:svg svg:g)`) may be worth adding once
a consumer wants it.

## Acceptance

- Paces run the suite in both evaluators: well-formed and malformed documents,
  each refusal above, every bound at its limit and one past it, namespaces
  remapped and unmapped, and read/write round trips.
- Real files: an Inkscape SVG, an Illustrator SVG with a DOCTYPE, and a Tiled
  `.tmx` read without error and write back to equal SXML.
