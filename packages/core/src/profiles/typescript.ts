import type { TraitName } from "../names.js";
import type { Space } from "../primitives.js";
import type { Profile } from "../profile.js";
import { ECMASCRIPT_LEXICON } from "./ecmascript.js";

/**
 * TypeScript profile (v2, PLAN.md §14.2 — the compiler-API extractor's
 * contract). The JavaScript kinds plus the type-space ones, and the only
 * profile that uses `Entity.space` (METAMODEL.md §1.4): some entities exist
 * solely at type-check time, so a dependency on them is erased at runtime.
 *
 * The module is the file, always: `TModule.definedIn` holds exactly one path,
 * a script file's globals are children of the file (invariant 5), and a
 * merged declaration is one entity per declaring file. The directories that
 * hold the files are `directory` modules, parents of what is written in them
 * (MM-10, PLAN.md §28). Every invocable that
 * holds parameters or locals declares TWithChildren (the M6 executable-
 * containment decision), and every type and invocable may carry TMetrics.
 */
export const typescriptProfile: Profile = {
  lang: "ts",

  kinds: {
    // A module body is executable code: top-level statements invoke, access
    // and declare locals FROM the module, so the markers are licensed here.
    // TChildOf: a corpus file's parent is its directory (MM-10); a file at
    // the model root, a stub and an ambient `declare module` have none.
    module: {
      required: ["TNamed", "TModule", "TWithChildren"],
      optional: [
        "TChildOf",
        "TSourceAnchor",
        "TComment",
        "TMetrics",
        "TWithInvocations",
        "TWithAccesses",
        "TWithLocalVariables",
      ],
    },

    // Where a file is written (MM-10): a module holding files and directories,
    // keyed by its path with the disambiguator `dir`. No line, so no anchor and
    // no measure; its one `definedIn` is a file-table row ending in `/`.
    directory: {
      required: ["TNamed", "TModule", "TWithChildren"],
      optional: ["TChildOf"],
    },

    // `namespace X { }` — an internal module: N per file, a child of the file
    // or of the enclosing namespace, never a module of its own (§14.3). Its
    // body is executable like a module's.
    namespace: {
      required: ["TNamed", "TWithChildren", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TMetrics", "TWithInvocations", "TWithAccesses", "TWithLocalVariables"],
    },

    // A `static { }` block runs code the class itself owns, hence the markers.
    class: {
      required: [
        "TNamed",
        "TType",
        "TWithInheritances",
        "TWithImplements",
        "TWithChildren",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TComment", "TMetrics", "TWithInvocations", "TWithAccesses"],
    },

    abstractClass: {
      required: [
        "TNamed",
        "TType",
        "TWithInheritances",
        "TWithImplements",
        "TWithChildren",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TComment", "TMetrics", "TWithInvocations", "TWithAccesses"],
    },

    // `interface A extends B, C` is inheritance, and it is multiple; an
    // interface never implements.
    interface: {
      required: ["TNamed", "TType", "TWithInheritances", "TWithChildren", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TMetrics"],
    },

    // Type aliases never extend; their constituents are `reference` edges.
    // TTypedEntity: the aliased type, when it is one named type.
    typeAlias: {
      required: ["TNamed", "TType", "TChildOf", "TSourceAnchor"],
      optional: ["TTypedEntity", "TComment", "TMetrics"],
    },

    // Members are `property` children carrying their constant as TWithValue.
    enum: {
      required: ["TNamed", "TType", "TWithChildren", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TMetrics"],
    },

    // TNamed optional: a function EXPRESSION is invocable unnamed, and is
    // then identified by `line:column` like an arrow. TTypedEntity: the
    // return type, when it names a declaration.
    function: {
      required: [
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TNamed", "TTypedEntity", "TComment", "TMetrics"],
    },

    method: {
      required: [
        "TNamed",
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TTypedEntity", "TComment", "TMetrics"],
    },

    // No TNamed (a constructor has no own name) and no TTypedEntity (no
    // return type); its parameter properties declare `property` entities too.
    // `constructor` is the one kind name TypeScript will not contextually type
    // from an index signature (Object.prototype shadows it), hence `satisfies`.
    constructor: {
      required: [
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ] satisfies readonly TraitName[],
      optional: ["TComment", "TMetrics"] satisfies readonly TraitName[],
    },

    // Never TNamed; the id's disambiguator is `line:column` of its first
    // token, so two arrows on one line are two entities.
    arrowFunction: {
      required: [
        "TInvocable",
        "TWithChildren",
        "TWithParameters",
        "TWithLocalVariables",
        "TWithInvocations",
        "TWithAccesses",
        "TChildOf",
        "TSourceAnchor",
      ],
      optional: ["TTypedEntity", "TComment", "TMetrics"],
    },

    // `var`/`let`/`const` at any level. A function-valued initializer is a
    // separate child entity (hence TWithChildren), never a collapse into one
    // invocable node; a literal initializer of a `const` is its TWithValue;
    // an initializer that is code owns its calls and accesses (the C# rule
    // for properties: the narrowest declared owner).
    variable: {
      required: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TWithChildren", "TWithValue", "TWithInvocations", "TWithAccesses"],
    },

    // TWithValue: a written default (`retries = 3`).
    parameter: {
      required: ["TNamed", "TStructural", "TTypedEntity", "TChildOf"],
      optional: ["TSourceAnchor", "TWithValue"],
    },

    // Class fields, object-literal members and enum members share this kind;
    // an object literal used as a namespace is a `variable` with `property`
    // children, and a property may itself hold methods (TWithChildren). A
    // field initializer or a computed enum member is code: it owns its edges.
    property: {
      required: ["TNamed", "TStructural", "TTypedEntity", "TChildOf", "TSourceAnchor"],
      optional: ["TComment", "TWithChildren", "TWithValue", "TWithInvocations", "TWithAccesses"],
    },
  },

  // edges.ts `push`: no merge, one edge per occurrence.
  edgeMultiplicity: "repeat",
  edges: [
    "import",
    "inheritance",
    "interfaceImplementation",
    "invocation",
    "access",
    "reference",
    "annotationUse",
    "throws",
  ],

  // The declaration spaces each kind MAY occupy (METAMODEL.md §1.4). This is
  // the licensed superset; the entity records which it actually occupies —
  // a `namespace` exporting only types is `["type"]` even though both are licit,
  // and a `const enum` is `["type"]` where a plain `enum` is both.
  // No other profile declares `space`: absence is the statement that the
  // language has no type/value split, and makes `Entity.space` an error there.
  space: {
    module: ["value"],
    namespace: ["type", "value"],
    class: ["type", "value"],
    abstractClass: ["type", "value"],
    interface: ["type"],
    typeAlias: ["type"],
    enum: ["type", "value"],
    function: ["value"],
    // A method or property written in an `interface` body exists only for
    // the checker: type space. Written in a class or a literal: value space.
    method: ["type", "value"],
    // The same Object.prototype shadowing as the kind table above.
    constructor: ["value"] satisfies readonly Space[],
    arrowFunction: ["value"],
    variable: ["value"],
    parameter: ["value"],
    property: ["type", "value"],
  },

  notes: [
    "This is the only profile that populates `Entity.space` (METAMODEL.md §1.4). Type-space only (`space: [\"type\"]`): `interface`, `typeAlias`, a `const enum` (its members are inlined at emit, leaving no runtime entity), and a `namespace` that declares only types. Both spaces (`[\"type\", \"value\"]`): `class`, `abstractClass`, a plain `enum`, and a `namespace` that declares at least one value. Value-space only (`[\"value\"]`): `module`, `function`, `arrowFunction`, `constructor`, `variable`, `parameter`. A `method` or `property` is `[\"type\"]` when written in an `interface` body — it exists only for the checker, and an access to it is a dependency on the interface's SHAPE — and `[\"value\"]` when written in a class or an object literal.",
    "A dependency whose target is type-space only is ERASED at runtime: it exists for the type checker and leaves nothing in the emitted JavaScript. Runtime, bundling and deployment analyses should therefore filter edges whose `to` resolves to a `space: [\"type\"]` entity; architectural coupling and design analyses should keep them, since the design dependency is real. Because the distinction is per-analysis, the model always stores both and never pre-filters.",
    "`import type { X }` and inline `type` specifiers produce ordinary `import` edges; they are erased at runtime and are recognized by the space of their target, not by a separate edge kind.",
    "The module is the file: `TModule.definedIn` always has exactly one entry, and every entity's module is the file it is written in — a script file's global declarations included (containment is where a thing is written, CLAUDE.md invariant 5; there is no `<global>` module). A `namespace` block is a child entity of its file or enclosing namespace, never a module. An ambient `declare module \"pkg\"` block in a corpus `.d.ts` IS a module entity, keyed by the quoted name, with `isStub: false` — the corpus declares it, and an import of `pkg` resolves to it. The file is written in a directory (MM-10, contract 1.4.0): every directory between the model root and a non-stub corpus file, whether or not it holds a file directly, is a `directory` module keyed by its path with the disambiguator `dir` (`ts:src%2Fdomain#dir`), named by its path from the root (`src/domain`), `definedIn` its one file-table row, the path ending with `/` (`src/domain/`), and the `parent` of the file modules and directories written directly in it. The root itself is none, so a file or directory directly under it has no `parent`, and the directory set depends on the root (`--src src` and `--src .` differ). Read off the file system, never off a name. A directory holds no keyed entity: what is written in a file keeps the file as its module. Stub modules and ambient `declare module` blocks stay flat: no directory, no `parent`.",
    "Key components are percent-encoded: the file path that names a module is made of `/`, which `renderId` reserves, so every path segment and every non-identifier name entering a key encodes exactly `/` as `%2F`, `#` as `%23`, `%` as `%25` and — in names only, where `.` separates nesting — `.` as `%2E`. Identifiers contain none of the four and are written as-is, so the encoding is injective and reversible; the module entity's `name` is the unescaped path. A `#private` member is therefore `Foo.%23secret`, and a string-literal member `\"a.b\"` is `Foo.a%2Eb`.",
    "Declaration merging yields one entity PER DECLARING FILE (the module is the file): `interface Order` in two files is two entities, and two declarations in one file are one entity anchored at the first. An edge to a merged symbol targets the declaration that owns the referenced member; an edge to the merged container itself targets its first declaration in canonical file order — a deterministic choice, not a claim that the others do not exist. A module augmentation of an external type (`declare module \"express\" { interface Request { user: User } }`) makes its members declared entities parented by the stub type.",
    "Structural (non-nominal) typing: a class conforms to an interface without any `implements` clause. `interfaceImplementation` therefore carries provenance `declared` only for an explicit `implements`; conformance computed by shape comparison is `derived`, is never computed by the extractor, and must never be merged with the declared edges. Any analysis wanting facts filters on `declared`.",
    "Corpus membership is a whitelist of the symbols DECLARED in the analyzed sources, never a path-prefix test. What the checker resolves outside the roots is still external: a type declared under `node_modules/<pkg>` is a stub in the module named by the package (the nearest `package.json` name, never the resolved `.d.ts` path, so keys do not depend on what is installed); a type from the compiler's own `lib.*.d.ts` is a stub in the reserved module `<lib>` (`Array`, `Promise`); a name that binds to nothing is a stub in the reserved module `<unresolved>`, named as written — never a guess from the file's imports. A module specifier that resolves to nothing becomes a stub module keyed by the specifier as written, so the import edge survives and import fan-out stays honest. Node built-ins are normalised to the `node:` form.",
    "A bare specifier that names a package declared UNDER the roots (a monorepo's own `@acme/pricing`) resolves by `package.json` name to that package's source entry when standard resolution fails — with nothing installed and nothing built — because a workspace's packages are corpus, not dependencies. Every such resolution is counted separately on stderr; a subpath below such a package resolves the same way below its source root, else stubs.",
    "`any` erases resolution completely: a call or member access through an `any`-typed (or `unknown`, or error-typed, or index-signature) receiver has no target. Such edges are dropped and COUNTED in the stderr summary — never emitted with a guessed `candidates` list, since candidate generation is the analyzer's, which alone has whole-corpus implementor knowledge. The proportion of `any`-typed receivers is the honest ceiling on this profile's resolution rate.",
    "A nameless invocable (arrow function, function expression) is identified by `#line:column` of its first token below the nearest NAMED ancestor's symbol, and below that ancestor's own disambiguator when it has one — a column is a source fact, and two can start on one line. At module top level the symbol is empty and the disambiguator alone identifies it (`ts:src%2Fa.ts#3:15`). `const f = () => {}` yields two entities: the `variable` f and its child `arrowFunction`; call sites resolve through the variable to the arrow, and `invocation` edges target the `arrowFunction`. A class expression with no binding is not an entity (dropped and counted).",
    "Overloads are ONE entity: TypeScript has no overloading by parameter type at the declaration level, so a function's overload signatures and its implementation share one key with no parameter-list component; the entity is anchored at the implementation (or the sole ambient signature). Members TypeScript lets coexist under one name carry a disambiguator: `#static` for a static member beside an instance one, `#get`/`#set` for an accessor pair; a member without a twin renders with no suffix.",
    "Ambient declarations (`.d.ts`, `declare module`, `declare global`) under the roots describe entities with no implementation in the corpus. They are emitted as real entities anchored in the `.d.ts`; the implementation they describe, when outside the corpus, is a stub.",
    "`declaredType` is populated from the checker's type where it names ONE declaration — annotated or inferred alike; a union, intersection, literal, primitive, type-parameter or anonymous type leaves it absent rather than guessed, which is why `TTypedEntity.declaredType` is optional even where the trait is required.",
    "Generic type parameters are not reified as entities; a use of `Array<Order>` yields a `reference` edge to `Order` and one to `<lib>/Array`, and none to `Array`'s parameter slot. A type parameter's constraint and default are `reference` edges from the declaring entity.",
    "Decorators are `annotationUse` edges carrying their arguments as written values, under both the legacy (`experimentalDecorators`) and the TC39 syntax; the decorator itself is an ordinary `function` or `variable` entity. `emitDecoratorMetadata` synthesizes nothing the model shows.",
    "A JSX element whose tag names a component (`<OrderTable/>`) is an `invocation` of that component — an element is a call by the language definition, so the edge is `declared`; an intrinsic tag (`<div>`) yields nothing.",
    "A `throws` edge is emitted per written `throw` statement whose static type names a declaration, anchored at the throw site; a rethrow targets the caught binding's static type; a thrown string or `any` is dropped and counted.",
    "Measures (TMetrics, METAMODEL.md §3.8): `sloc` on every type and invocable — lines of its own span that are neither blank nor comment-only, counted with the compiler's own scanner, so template literals, regular expressions and JSX text cannot swallow a comment marker. `cyclomatic` on invocables only: 1 + if / for / for-in / for-of / while / do / non-default case / catch / ternary / `&&` / `||` / `??`. A nested arrow or function does NOT contribute to its enclosing invocable: it is its own invocable and carries its own count.",
    "Path resolution depends on `tsconfig` `paths`, `baseUrl`, `rootDirs` and `package.json` fields; the extractor reads a `tsconfig.json` for those RESOLUTION options only — never for `files`/`include` (the roots define the corpus) and never for project `references` — and creates one program over every source file under the roots. Nothing is built and `node_modules` is never required.",
    "Dynamic `import(expr)` and `require(expr)` with a computed, template-literal or variable path are unresolvable: no `import` edge is emitted, and the site is counted. Only statically literal specifiers produce edges. CommonJS `module.exports` reassignment shapes beyond a literal `require`, monkey patching (`Obj.prototype.m = fn`, `Object.assign`), `this` rebinding through `call`/`apply`/`bind`, and computed member access `o[k]` with a non-literal key follow the JavaScript profile's rules: no entity is invented and the site yields at most `access`/`reference` edges at the patch site, or nothing.",
    "Resolution rate and the any-receiver ceiling, measured (M13c audit, every corpus extracted WITHOUT node_modules): 97.4 % on microsoft/TypeScript 4.9.5 `src/compiler` (69 files, 52 341 entities, 2 684 any-typed receivers, 3 unresolved names — node types with no `@types/node`); 88.6 % on nestjs/nest `packages` (902 files, 29 992 entities, 20 745 any-typed receivers, 78 unresolved names, all from uninstalled fastify/express/class-transformer); 94.4 % on excalidraw (628 files, 43 706 entities, 24 954 any-typed receivers, 41 unresolved names from uninstalled react/mermaid/vitest, 303 stub modules mostly font and asset imports); 96.5 % on codegraph itself (24 887 entities, zero unresolved, 168 imports resolved to workspace packages by name). The rate is a property of the corpus's DEPENDENCY SURFACE and of whether its dependencies are installed: with no install, every call into a package is a call through `any` and is dropped and counted — the honest lower bound. Install the dependencies (or point `--src` at them) to fold those calls to their packages' stubs.",
    "Members of an object literal are entities only when the literal is BOUND to a name (`const Ops = { … }`, `static x = { … }`): array elements, call arguments and return values are unbound, so their parts are not entities and a method written in one is keyed positionally like an arrow. A class expression bound to a variable or a property IS that binding (one entity, the class's); a class expression bound to nothing is no entity (dropped and counted), nor is anything written inside it. Two declarations of one name in sibling blocks of one scope (`if (a) { class X {} } else { class X {} }`) are re-keyed by position and named on stderr.",
    "An edge whose endpoint no entity declares is dropped and counted as `unclosable` on stderr, never written dangling (schemas/README.md §5): zero on every audited corpus, and a non-zero count names an id-scheme gap.",
    "Getters and setters are `method` entities; a property access that runs an accessor is an `access` edge, not an invocation, so a read that runs code is visible as access — a write lands on the setter, a read on the getter. Class fields and object-literal members share the `property` kind; a parameter property (`constructor(readonly x: T)`) is both a `parameter` and a `property`, and an access to it lands on the property.",
    "Locals are entities keyed `#local:name:line:column` below their invocable (two `let x` in sibling blocks are two entities) and listed in its `localVariables`; a function declared inside an invocable is `#fn:name`, a type declared there `#type:name`. Locals and parameters are never edge targets: an access to a local is not a dependency, and a call through a parameter of function type names no declaration (dropped and counted as an indirect call). A member of an anonymous type literal (`{ order: Order }`) is not an entity — the literal is none.",
    "A written value (TWithValue) is emitted for a `const` variable, a `readonly` property, an enum member and a parameter default whose initializer is CONSTANT-SHAPED — a literal, `-N`, an enum member, a type used as a value, arrays and operator expressions over those. TypeScript folds nothing at the declaration, so `4 * 25` rides `unevaluated` with its source text where Java would fold it; an enum member's value is the checker's computed constant. An initializer that is code — a call, a `new`, a function, an object literal — carries no value at all: absence is a claim. Such an initializer's calls and accesses are edges FROM the variable or property (the narrowest declared owner), which then carries TWithInvocations/TWithAccesses.",
    "The metrics pass (`codegraph-metrics`, PLAN.md §18): namespaces, enums, type aliases, interface members without a body and ambient declarations have no big-code-analysis space and carry none of the pass's keys. An exported class's decorators precede tree-sitter's class node; the pass joins across the decorator lines. In a `.tsx` file big-code-analysis's `ploc` can count a line or two fewer than this extractor's `sloc` (a JSX text token counts every line it spans here), so the join's witness differs there by that much.",
    "MM-9 (what a call or throw site writes, contract 1.3.0): a call through a callable PROPERTY of an external type (`app.get(…)` with `get: HandlerInterface`) is an `invocation` to the type declaring the property, naming it (`hono/Hono`, `get`), not to the property's callable type. An `invocation` carries `arguments` — positional, named `\"0\"`, `\"1\"`…, each a literal, a corpus invocable written or named as a value (`invocable`; a `const` bound to an arrow names the arrow), an object literal entry by entry (`object`), else its whitespace-collapsed text of at most 200 code units — when it reaches a STUB and one argument says more than its text, or reaches a corpus entity and one holds an invocable, or is a `new` with one such value; a tagged template and a JSX element carry none. A `throws` edge carries the arguments of `throw new E(…)` (`[]` for `new E()`), none for `throw err` or `throw make(…)`. Both kinds carry `under` — the `if`/conditional arm, short-circuit right operand, `switch` clause, loop body or `try`/`catch`/`finally` block the site is written in, outermost first, up to its own invocable; an early exit above a site puts nothing under anything, and optional chaining is not a construct. Measured on a 695-file Hono back office (2026-12-02): +17% bytes, edge count unchanged.",
    "MM-6 (an edge's `member`, contract 1.1.0): an `invocation`, `access` or `reference` that folds into a stub names the member it reached, spelled as the DECLARATION writes it — the property name. A method call or a property read or write on an external type: `push`, `size` (`isRead`/`isWrite` as at any access; a getter or setter is its property's name). A free function, variable or namespace member of a module: the name the module EXPORTS it under, so an aliased import `import { readFileSync as r }` names `readFileSync`, a default export `default`, a namespace import `fs.readFileSync(…)` `readFileSync`; a member of a namespace is its dotted path below the stub (`util.format`, `constants.R_OK`), and `declare global` is a scope, not a segment. A function used as a value (`reference`), a tagged template's tag and a JSX component name the function. No member where the site reaches the stub itself: `new T()` and a constructor, a call or construct signature (`String(x)`, `super(…)`, `expect(x)`), calling an `export =` module, a type reference (the stub IS the type), a variable folded to its declared type (`declare var Math: Math`), and a property of a signature's anonymous type (`readConfigFile(…).config`). Decorators are `annotationUse` and name none. An edge to a corpus entity never names one, even when an external declaration merges into it. Measured on codegraph itself (2026-11-28): 29 641 of 47 493 edges to stubs named, entity and edge counts unchanged (this extractor never merged edges).",
    "MM-7 (contract 1.2.0) and MM-11 (1.5.0, emitted since M28): a property, variable or parameter whose declaration writes a type, an invocable whose return is written and a type alias carry `typeExpr`, the type node as WRITTEN — never the checker's inferred type, so an unannotated parameter, a `const x = 1` and an arrow's unwritten return carry none, and their absence says only \"not written\". A keyword is a `primitive` in its own word (`string`, `number`, `boolean`, `bigint`, `unknown`, `any`, `never`, `undefined`, `null`; `void` on a declaration's written return, where absence could not say it — in a function TYPE `=> void` is core's `returns` absent); a literal type is `literal` (`'acquis'`, `-1`, `0x10` as `16`, `true`; a bigint literal is `unevaluated`); `T[]` and `readonly T[]` an `array`; a type parameter a `variable`; a type reference `named`, its target the key the declaration's `reference` edge reaches, a stub for an external type (`<lib>`'s `Array`, `Promise`), with its written arguments — one that does not resolve is `unevaluated`, never a fabricated key. `nullable` is where the language writes it: `?:` on a property or parameter, `T | undefined`, `T | null`, applied once. Any other union is a `union` in written order; an object type literal, an intersection, a tuple, `keyof`, `typeof`, an indexed access, a mapped, conditional or template literal type is `unevaluated` with its text, whitespace folded. A JSDoc type (`--allow-js`) is not written in the syntax and carries none. An invocable typed only by its expression (a return of a primitive or a union) carries `TTypedEntity`. Measured on the fixture: 93 of 225 entities carry a `typeExpr`, entities and edges unchanged. MM-8 is not emitted: the profile licenses `TWithReceiver` on no kind and no `access` carries a `receiver`; that absence says nothing (PLAN.md §26.10).",
  ],

  // The module is the file: its name is a path whose extension is not a word.
  // A directory's name is a path too, with no extension to drop.
  lexicon: { ...ECMASCRIPT_LEXICON, fileKinds: ["module"], qualified: { module: "/", directory: "/" } },
};
