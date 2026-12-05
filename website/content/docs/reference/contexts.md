---
title: Contexts files
linkTitle: Contexts
weight: 9
---

A contexts file is a JSON file of kind `codegraph.contexts/1`: which modules form each bounded context, the pattern each pair of contexts follows, and the subdomains the contexts are models of. These are statements a person makes and a codebase only suggests, so they are data, read as a [boundaries file](/docs/reference/boundaries/) is read. [`codegraph domain --contexts FILE`](/docs/reference/cli/domain/) applies it to the lowered domain model; [`codegraph domain contexts`](/docs/reference/cli/domain/#domain-contexts) has a model propose one.

This page is derived from `packages/domain/src/contexts.ts` (the file) and `packages/domain/src/context-map.ts` (the fold and the map). Every `codegraph.contexts/1` example on it is parsed by `packages/cli/test/docs-contexts.test.ts`, and its two vocabulary tables are held equal to the package's constants by the same test.

## A complete example

The TypeScript fixture's file, `fixtures/typescript/contexts.json`: an order package and a pricing package, the first protecting itself from the second.

```json
{
  "kind": "codegraph.contexts/1",
  "organization": "Acme",
  "contexts": {
    "Ordering": { "shortname": "ORD", "modules": ["packages/order/*"] },
    "Pricing": { "shortname": "PRC", "modules": ["packages/pricing/*"] }
  },
  "map": [{ "from": "Ordering", "to": "Pricing", "pattern": "ACL" }],
  "subdomains": {
    "OrderTaking": { "classification": "core", "contexts": ["Ordering"] },
    "PriceSetting": { "classification": "supporting", "contexts": ["Pricing"] }
  }
}
```

```bash
codegraph domain model.jsonl --contexts contexts.json --out model.domain
codegraph domain model.jsonl --contexts contexts.json --level directory --out model.domain
```

## Every key

`kind` and `contexts` are required; every object is strict: an unknown key is refused with its path and the valid keys.

| Key | Value |
|---|---|
| `kind` | `"codegraph.contexts/1"`, the only kind this build reads |
| `organization` | the organization's name; the text is then one `organization Name { … }` holding the subdomains and the contexts |
| `contexts` | `{ Name: { "shortname"?: …, "modules": [patterns] } }`, one context at least. `shortname` is an identifier (letters and digits, a letter first, no keyword of `domain.ebnf`); `modules` one pattern at least |
| `map` | `[{ "from", "to", "pattern" }]`: one entry per pair of contexts, in either order |
| `subdomains` | `{ Name: { "classification", "contexts": [names] } }`; needs `organization`, which declares them |
| `proposal` | `{ "digest": … }`, written by `domain contexts`: the sha256 of the file without this key, so an edit is noticed and the file never overwritten |

### Patterns

A module pattern is a [boundaries pattern](/docs/reference/boundaries/#patterns): `*` matches any run of characters, separators included (`packages/order/*`, `com.acme.order*`); `?`, `[` and `]` are refused. It is matched against each module the lowering reads: at `--level module` the code modules, at `--level directory` each directory and every code module in it.

### Map patterns

The patterns of `domain.ebnf`'s context map, by the position each is stated from:

| Pattern |
|---|
| `OHS` |
| `CS` |
| `Conformist` |
| `ACL` |
| `SharedKernel` |
| `PublishedLanguage` |
| `Partnership` |
| `SeparateWays` |

`OHS` is an upstream pattern; `CS`, `Conformist` and `ACL` downstream ones; the last four are symmetric.

### Classifications

| Classification |
|---|
| `core` |
| `supporting` |
| `generic` |

## Each module in one context

Every module belongs to exactly one context.

- **A module two contexts name** refuses the file: the fault names the module and both patterns. At `--level directory`, a directory two of whose files two contexts name is refused the same way: the fold brought them together. Every such module is reported at once.
- **A module no context names** goes into one more context, named after the model (`OrderService`), and the summary lists it. A file that names a context after the model while some module is named by none is refused: the two would be one name.
- **A context whose patterns match no module** is printed empty and listed; so is a pattern that matches nothing. Not a fault: under `--scope`, or at another level, a pattern may rightly match nothing.

## The map: the pattern is the file's, the position the code's

The file states a pattern; which context is downstream is read from the import graph, folded to the printed modules: **the context whose modules import the other's is downstream**. `from` and `to` only name the pair. Each entry is printed in the context that holds the position its pattern names: `downstream Pricing : ACL` in Ordering, whichever of the two the file writes first.

```
  context Ordering (ORD) observed {
    // basis: said
    models OrderTaking
    map {
      downstream Pricing : ACL
        // source: packages/order/src/order.ts:1-1 declared
        // pattern: said
    }
```

| Case | Printed |
|---|---|
| one context imports the other | from the position its pattern names; the basis is `declared` when every import evidencing it is, else `derived`; then `// pattern: said` |
| no import between the two | as the file states it, `from` declaring it; the basis `said`, and a line saying no import tells the position |
| imports both ways | the same, `said`, with the finding `mutual-dependency` |
| a dependency with no entry | the finding `unqualified-dependency` on the context that depends |

An import between two contexts leaves the modules' `depends on`: the map holds it.

## Faults

Every fault of a file is reported at once, one line each with its path, and the command exits `2` before reading a model or a store:

```console
$ codegraph domain model.jsonl --contexts contexts.json
codegraph: --contexts contexts.json: 2 faults
  contexts["Billing"].modules: expected an array of module patterns with one at least, got nothing
  map[0].to: unknown context "Shipping"; valid: Ordering, Billing
A codegraph.contexts/1 file: docs /docs/reference/contexts/; 'codegraph domain contexts <model.jsonl>' proposes one.
```

A module two contexts name is reported the same way, once the model is read.

## Proposed by a model

`codegraph domain contexts model.jsonl` writes this file in one model call, from the modules `domain` prints, their descriptions and their bounded-context hints (explain's store, read-only), the imports between them, and the words two modules use in two senses. Its answer is checked on receipt: a pattern that names a module the model does not hold, or matches nothing, is dropped; of two patterns that name one module, the broader is dropped; a context left with no pattern goes, with its map and subdomain entries; the file that remains parses and lowers with no fault. `--estimate` prices the call and makes none. A file a person edited is never replaced: the proposal goes beside it, `contexts.json.proposed`, and the diff is printed. See [`domain`](/docs/reference/cli/domain/#domain-contexts).

```bash
codegraph domain contexts model.jsonl --estimate
codegraph domain contexts model.jsonl --out contexts.json
```

## See also

[`domain`](/docs/reference/cli/domain/) · [Boundaries](/docs/reference/boundaries/) · [Step 6 · Domain](/docs/discover/domain/)
