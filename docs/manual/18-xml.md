# XML

XML is the text format underneath SVG drawings, Tiled maps and much else.
The `xml` library reads it into **ordinary lists**: no objects to learn, just
`car`, `cdr`, `assq` and the few helpers here. This chapter reads a small
document, then covers the shape of what you get back, writing it back out,
namespaces, options, what is refused and the bounds.

## What you need

Nothing but the library. It is plain Lisp and works the same in both
evaluators and every shell: it reads a string you already have, and never
opens a file or fetches anything a document names.

```lisp
(require 'xml)
```

To read a file, read its text from a port first, then hand the text to
`xml-read`; one `read-string` of the bound below takes all of a local file:

```lisp
(define doc
  (xml-read (call-with-input-file "/home/map.tmx"
              (lambda (port) (read-string 1048577 port)))))
```

Asking for one character past the bound means a file that is too long is
refused by `xml-read`, rather than quietly cut short.

## Reading a document

`xml-read` takes the text and answers the document:

```lisp
> (require 'xml)
> (xml-read "<note to='Ada'><body>Buy milk</body></note>")
(*TOP* (note (@ (to "Ada")) (body "Buy milk")))
```

That list is **SXML**, the usual way Scheme writes XML. A document is
`(*TOP* ...)` holding its root element. An element is a list whose head is
its name: next comes `(@ ...)` holding the attributes, if it has any, then
its children in order.

| In the XML | In the list |
| --- | --- |
| the document | `(*TOP* node ...)`: processing instructions and comments, if kept, around exactly one root element |
| an element | `(name (@ (attribute "value") ...) child ...)`; no `(@ ...)` when it has no attributes |
| an attribute's value | a string, with entities and character references replaced |
| text and CDATA | strings; text next to CDATA becomes one string |
| `<?target data?>` | `(*PI* target "data")`; the XML declaration is `(*PI* xml "version=...")` |
| `<!-- comment -->` | left out, or `(*COMMENT* " comment ")` with the `'comments` option |

**Names are symbols, and case counts.** `viewBox` reads as the symbol
`viewBox`, which is not `viewbox`, as XML says.

## Taking a document apart

The helpers save writing `cadr`s. Each takes the lists `xml-read` gave you:

| Call | Answers |
| --- | --- |
| `(xml-root document)` | the root element |
| `(xml-name element)` | the element's name, a symbol |
| `(xml-attributes element)` | its attributes in order, a list of `(name "value")`, or `()` |
| `(xml-attribute element name [default])` | one attribute's string, or `default`, `#f` if not given |
| `(xml-children node [name])` | a document's or element's children, without the attributes; with `name`, only the child elements of that name |

```lisp
> (define doc (xml-read "<map w='4'><layer id='1'/><layer id='2'/><objects/></map>"))
> (xml-name (xml-root doc))
map
> (xml-attribute (xml-root doc) 'w)
"4"
> (xml-attribute (xml-root doc) 'h "0")
"0"
> (map (lambda (layer) (xml-attribute layer 'id)) (xml-children (xml-root doc) 'layer))
("1" "2")
```

The attribute values stay strings: `(string->number (xml-attribute ...))`
when you want a number.

## Writing XML

`xml-write` turns the lists back into text, to a port or the current output.
Give it the same namespace list you read with:

```lisp
> (define ns '((svg . "http://www.w3.org/2000/svg")))
> (xml-write '(svg:svg (@ (viewBox "0 0 16 16")) (svg:rect (@ (width "16")))) ns)
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16"/></svg>
> (xml-write '(note (@ (to "Ada & Bo")) "1 < 2"))
<note to="Ada &amp; Bo">1 &lt; 2</note>
```

- **The same lists always write the same text.** Attributes keep their order,
  values go in double quotes, and `& < >` are escaped, with `"` in values.
  Nothing is indented or reflowed: the strings are the text.
- **Namespaces.** The root element's namespace becomes the default, so an SVG
  writes as `<svg xmlns="...">` with plain element names. Every other
  namespace in use is declared on the root, with your prefix, or `ns1`,
  `ns2` and so on for a name in its `URI:local` form. `xml:lang` needs no
  declaration.
- **Round trips.** Reading what was written, with the same namespaces, gives
  back lists `equal?` to the ones written. Tabs, line breaks and carriage
  returns are written as character references wherever reading would change
  them.
- **Checked first.** A malformed node, such as an attribute value that is
  not a string, a prefix not in your list, two root elements or a comment
  holding `--`, is an error before anything reaches the port.

An element without children is written `<name/>`. A document,
`(*TOP* ...)`, writes its XML declaration, comments and processing
instructions around the root element. To get the text as a string, write it
inside `with-output-to-string`.

## Whitespace

Text is kept as written, so the line breaks and indentation between elements
come back as strings. Most data formats don't want them, and the `'trim`
option drops every text node that is only whitespace:

```lisp
> (xml-read "<a>\n  <b/>\n</a>")
(*TOP* (a "\n  " (b) "\n"))
> (xml-read "<a>\n  <b/>\n</a>" '() 'trim)
(*TOP* (a (b)))
```

The `'()` before `'trim` is the namespace list, below; with no namespaces to
map, it may be left out: `(xml-read text 'trim)`. `'comments` keeps comments
as `*COMMENT*` nodes, and both options may be given.

## Namespaces

A document can say which vocabulary its names come from: `xmlns` declares a
**namespace**, a URI. `<path>` under `xmlns="http://www.w3.org/2000/svg"` and
`<svg:path>` under `xmlns:svg="..."` are the same element. You name the
namespaces you care about, and their elements read with **your** prefix,
whatever prefix the file used:

```lisp
> (define ns '((svg . "http://www.w3.org/2000/svg")))
> (xml-read "<svg xmlns='http://www.w3.org/2000/svg'><path/></svg>" ns)
(*TOP* (svg:svg (svg:path)))
> (xml-read "<s:svg xmlns:s='http://www.w3.org/2000/svg'><s:path/></s:svg>" ns)
(*TOP* (svg:svg (svg:path)))
```

- A name in a namespace you did not map is named by its URI:
  `http://www.inkscape.org/namespaces/inkscape:label`. Nothing is dropped.
- An attribute without a prefix is in no namespace, as XML says, so
  `<svg:rect width="16">` has a plain `width`.
- `xml:lang` and `xml:space` keep the `xml` prefix.
- The `xmlns` declarations themselves are not in the attribute list.

## What is refused

`xml-read` reads well-formed XML 1.0, without validation, and signals an
error for anything else. The message names the line and column where it
stopped, counting from 1:

```lisp
> (guard (e (#t (error-object-message e))) (xml-read "<a>\n <g>\n</a>"))
"xml-read: end tag a does not match g at line 3, column 1"
```

- **UTF-8 only.** A leading byte-order mark is skipped; an XML declaration
  naming another encoding is refused.
- **Entities:** `&lt; &gt; &amp; &apos; &quot;` and character references
  such as `&#65;` and `&#x1F600;`. Any other entity is refused.
- **DOCTYPE:** `<!DOCTYPE svg PUBLIC "..." "...">`, as Illustrator writes, is
  skipped, and what it names is never fetched. One with an internal subset,
  `<!DOCTYPE a [ ... ]>`, is refused: that is where entity definitions live.
- Everything else XML calls an error, such as an unclosed element, a
  duplicate attribute, an unbound prefix, two root elements or text outside
  the root.

## Bounds

The reader checks these as it goes, and signals an error at the first one a
document passes:

| What | At most |
| --- | --- |
| the text | 1048576 characters |
| nesting | 64 elements deep |
| nodes | 65536 elements, text nodes, processing instructions and kept comments |
| attributes | 256 on one element |
| a name | 256 characters |
| one attribute value, text node or comment | 262144 characters |

## What is not here

Not here: validation against a DTD or schema, external entities, XPath, XSLT, XML 1.1, other encodings,
or reading a document a piece at a time.

[docs/xml.md](../xml.md) is the design.
[`xml-read.lisp`](../examples/xml-read.lisp) reads a small SVG tile, and
[`xml-roundtrip.lisp`](../examples/xml-roundtrip.lisp) changes a color in one
and writes it back:

```lisp
(load "/usr/examples/xml-read.lisp")
(load "/usr/examples/xml-roundtrip.lisp")
```
