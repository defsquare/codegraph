import { z } from "zod";
import { NamedArgument } from "./literal.js";
import { EntityId, Provenance, SourceAnchor } from "./primitives.js";
import { Under } from "./site.js";

/**
 * Attributes carried by every edge kind (METAMODEL.md §4).
 * `provenance` and `anchor` are required and never defaulted: an edge without
 * evidence, or whose fact/inference status is unknown, is not representable.
 * `candidates` is populated only when resolution was ambiguous; `sourceFile`
 * disambiguates which declaration site produced the edge (C# partial classes,
 * TS declaration merging).
 */
const edgeBase = {
  from: EntityId,
  to: EntityId,
  provenance: Provenance,
  anchor: SourceAnchor,
  candidates: z.array(EntityId).optional(),
  sourceFile: z.string().min(1).optional(),
  // Refused rather than stripped on every kind but the three below (MM-6).
  member: z.never().optional(),
  // Refused rather than stripped on every kind but `access` (MM-8).
  receiver: z.never().optional(),
  // MM-9: refused rather than stripped on every kind but those of
  // UNDER_EDGE_KINDS (src/site.ts).
  under: z.never().optional(),
  // MM-9: `arguments` is NOT declared here, neither as `never` nor optional:
  // any `arguments` key on every kind made a consumer's `{ …, arguments: [] }
  // as Edge` cast incomparable (packages/dataop/test/toy.ts). The parser
  // strips it on the kinds outside ARGUMENT_EDGE_KINDS; `siteViolations`
  // reports one read off the wire there.
};

/**
 * MM-6: the member an edge to a STUB reaches, as written at the site, in the
 * spelling the profile states (Elixir `insert/2`, Java `save`). A string, never
 * an id — a stub has no members (METAMODEL.md §6) and none is fabricated. Legal
 * on these three kinds only; that the target is a stub is `memberViolations`'s
 * to say, since it needs the entity.
 */
export const MEMBER_EDGE_KINDS = ["invocation", "access", "reference"] as const;
const member = { member: z.string().min(1).optional() };

/**
 * MM-8: how an access reached its target. `self` — through the accessor's own
 * receiver, written (`this.lines`) or implied (`lines`); `other` — through any
 * other expression (`other.lines`). Absent when the target has no receiver, or
 * when the extractor does not say. Legal on `access` only; that the target is
 * not a stub is `receiverViolations`'s to say, since it needs the entity.
 */
export const RECEIVER_EDGE_KINDS = ["access"] as const;
export const RECEIVERS = ["self", "other"] as const;
export const Receiver = z.enum(RECEIVERS);
export type Receiver = z.infer<typeof Receiver>;

/** Module → Module. The first-class cross-language comparison layer. */
export const ImportEdge = z.object({ edge: z.literal("import"), ...edgeBase });

/** Type → Type. Multiple inheritance is N edges (Python). */
export const InheritanceEdge = z.object({ edge: z.literal("inheritance"), ...edgeBase });

/** Type → interface/trait/protocol; `declared` (Java) or `derived` (Go, TS structural). */
export const InterfaceImplementationEdge = z.object({
  edge: z.literal("interfaceImplementation"),
  ...edgeBase,
});

/**
 * MM-9: what a call or throw site writes (src/site.ts) — its arguments in
 * order, and the control constructs it is written under, outermost first.
 * Both absent when the producer does not say; `under` is never empty.
 */
const siteFacts = { arguments: z.array(NamedArgument).optional(), under: Under.optional() };

/** Invocable → Invocable. Uncertain dispatch: `dynamic-candidate` + `candidates`. */
export const InvocationEdge = z.object({ edge: z.literal("invocation"), ...edgeBase, ...member, ...siteFacts });

/** Invocable → Structural. Both flags are required: a read-modify-write sets both. */
export const AccessEdge = z.object({
  edge: z.literal("access"),
  ...edgeBase,
  ...member,
  isRead: z.boolean(),
  isWrite: z.boolean(),
  receiver: Receiver.optional(),
});

/** Entity → Type: type usage that is none of the other kinds (generics, casts, annotations). */
export const ReferenceEdge = z.object({ edge: z.literal("reference"), ...edgeBase, ...member });

/** Type → Type. Go `struct { Base }` — method promotion, neither inheritance nor attribute. */
export const EmbeddingEdge = z.object({ edge: z.literal("embedding"), ...edgeBase });

/** Type → PHP trait or Ruby mixin (`include`/`extend`/`prepend`). Never flattened into the using class. */
export const TraitUsageEdge = z.object({ edge: z.literal("traitUsage"), ...edgeBase });

/** CodeFile → CodeFile. PHP `include`/`require`, the only file-to-file dependency. */
export const FileIncludeEdge = z.object({ edge: z.literal("fileInclude"), ...edgeBase });

/**
 * Entity → annotation Type: a written annotation, with its arguments
 * (METAMODEL.md §4, §1.6). A dedicated kind rather than a plain `reference`
 * for two reasons: it carries the VALUES, and it lets a consumer select
 * annotation usages without guessing from the target's kind — which a stub
 * target, the usual case for a framework annotation, cannot answer.
 *
 * `arguments` is required and may be empty: `@Override` writes no argument,
 * which is a fact about the source, not a gap in the extraction.
 */
export const AnnotationUseEdge = z.object({
  edge: z.literal("annotationUse"),
  ...edgeBase,
  arguments: z.array(NamedArgument),
});

/**
 * Invocable → Type (exception): a written `throw` statement whose static type
 * resolved. The anchor is the throw SITE, which is what makes a precondition
 * ("if X, reject with E") auditable; the exception type's own written use also
 * emits its `reference`/`invocation` edges — a throws edge never replaces a
 * dependency. Kept distinct from `reference` so a consumer can select failure
 * exits without guessing from the target's kind — which a stub target (the
 * usual case for framework exceptions) cannot answer.
 */
export const ThrowsEdge = z.object({ edge: z.literal("throws"), ...edgeBase, ...siteFacts });

/**
 * The single relationship concept, discriminated on `edge` (METAMODEL.md §4).
 * `access`, `annotationUse`, `invocation` and `throws` contribute extra keys. Graph-level rules — closure and
 * `from !== to` — are properties checked by the analyzer, not by this parser.
 */
export const Edge = z.discriminatedUnion("edge", [
  ImportEdge,
  InheritanceEdge,
  InterfaceImplementationEdge,
  InvocationEdge,
  AccessEdge,
  ReferenceEdge,
  EmbeddingEdge,
  TraitUsageEdge,
  FileIncludeEdge,
  AnnotationUseEdge,
  ThrowsEdge,
]);
export type Edge = z.infer<typeof Edge>;

/** Self-references are forbidden by the metamodel; the property suite uses this. */
export function isSelfReference(e: Edge): boolean {
  return e.from === e.to;
}
