# Generic wdos/Lisp workbench scope

The extension's core owns Lisp editing/compiler tools, real runtime/debugger
integration, bounded value inspection, canvas/console preview and generic
Lisp notebooks, configured testing, benchmarks, packaging and publication.

Applications are examples and clients of those facilities, not feature contracts.
There should be no built-in ELIZA profile editor, VADER scorer, Expert KB parser/
proof viewer, app-specific command set or automatic `.kb` language association.
Existing application acceptance fixtures may stay; a normal Lisp project must
not depend on those applications, their data or a sibling checkout.

Phase5 will focus on:

- A generic [`.lispnb` notebook](lisp-notebooks.md) for Markdown and ordinary Lisp
  cells, with explicit execution and independent notebook VM sessions.
- Compiler-owned source/binding/provenance/dependency authoring support.
- Read-only structured inspection of standard Lisp values, using protected
  snapshots and bounded cycle/truncation handling—not user printers or evaluation.
- Later, a project-configured validator/inspector result protocol with source
  diagnostics and data-only reports, only when concrete consumers need it.
- Explicit bounded execution, trustworthy source/runtime context and retained
  failure evidence. Opening/refreshing a document or report never runs a program.

App-specific behavior can be supplied later by explicitly configured project
actions or separate optional extensions. The core can render a diagnostic,
table/tree or trace without understanding scoring, inference or domain policy.
Specialized grammars and algorithms do not move into the core simply because
one acceptance application uses them.

Phase6 will likewise use generic project artifact/release metadata and explicit
verification actions, not hard-coded dataset names or automatic activation.
The notebook-first slice is implemented; the broader protocol/inspector/SDK
items remain roadmap work, not new public APIs.

## Project extensions and notebooks

Larger projects can own separate VS Code extensions. Expert's Phase13/14 plan
already separates `.kbnb` file/engine protocol parity from its editor adapter and
from the existing wdos Lisp extension. Keep that separation:

| Owner | Responsibility |
| --- | --- |
| wdos runtime/shared host layer | VM execution, lifecycle/cancellation, input boundaries, capabilities and runtime identity |
| Generic wdos/Lisp extension | Lisp authoring/debugging, `.lispnb` notebooks, generic inspection and configured workflows |
| Project/knowledge extension | `.kb`/`.kbnb`/`.grfon` formats, notebook serialization, cell controller, ask protocol and domain-specific output/renderers |

A knowledge notebook's inference, session/settings policy, numbered asks and
SVG/Mermaid semantics are not core Lisp features. The project extension should
own their authoring UX and tests; the generic extension should not register a
knowledge notebook serializer/kernel or steal existing language associations.

Share small execution/transport/diagnostic utilities where useful. Stabilize a
minimal versioned integration surface from real consumers rather than exposing
private extension internals or designing a large universal notebook framework.
Separate extensions need not require the generic extension as a UI dependency
if they can use a supported wdos host/SDK directly. No shared integration API or
domain notebook implementation is introduced by this scope note.

The generic `.lispnb` format is distinct: it belongs in the wdos extension because
it runs ordinary Lisp. This is not a universal notebook engine or an implementation
of `.kbnb` knowledge semantics. Both can reuse supported lower-level host APIs.
