# Compile a custom host module with a source map

For trusted build inputs, use the synchronous named export `compileHostWithMap`
from `tools/host-compile.mjs` in a WDOS checkout (Node 24+, `npm ci`). No
registered target, running WDOS session or separate compiler package is required.
For example, from a build script at the checkout root:

```js
import { compileHostWithMap } from './tools/host-compile.mjs';
const {code, map} = compileHostWithMap('(define (keep x) x)', {
  exports: {keep:'keep'}, sourceName:'../lisp/keep.lisp', fileName:'keep.js'
});
```

`code` is byte-for-byte what `compileHost` returns for the same source and
compiler options. The required `exports` object maps Lisp names to JavaScript
export names. As with `compileHost`, `foreign` maps explicit Lisp bindings to
exports of the relative `runtime` module (default `./runtime.js`). The same
`hostArity`, `hostLength`, `optimize` (default `false`), `fuseDataMethods`
(default `true`) and `hoistDataMethods` (default `false`) options apply.
Registered-target folding is private and cannot be enabled by this API.
The supported host dialect and size limits are unchanged. This is a build
interface, not a sandbox for untrusted Lisp or a general-purpose Lisp VM.

`map` is a separate, fresh Source Map v3 object. `fileName` sets `map.file`
(default `host-module.js`); `sourceName` sets `map.sources[0]` (default
`host-module.lisp`). Omitted and `undefined` labels use the defaults. Other
values must be strings, including when empty. Labels are not filesystem paths
the compiler reads or writes. The three header lines are unmapped. Body
mappings point from generated column zero to the originating top-level Lisp
form, with zero-based lines and UTF-16 columns, not subexpressions or logical
call stacks. Macro expansions use the originating source datum.

**The full input is embedded in `map.sourcesContent[0]`.** Check source and
labels for sensitive data before distributing a map. This call writes no files
and adds no `sourceMappingURL` comment. The caller chooses output locations,
serializes the map with `JSON.stringify(map)`, and may append a map URL to the
JavaScript. Ship the matching host runtime and its transitive dependencies, or
bundle them; the generated module is not self-contained. For code only, keep
using `compileHost`. For already registered targets use `compileHostModule`.
