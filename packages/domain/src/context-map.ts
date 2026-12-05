import { entityName, namePatternMatcher, type CodeGraph } from "@codegraph/analyzer";
import type { EntityId, SourceAnchor } from "@codegraph/core";
import { ContextsError, type ContextsFile, type ContextsIssue } from "./contexts.js";
import { compareText, firstAnchor } from "./keys.js";
import { positionOfPattern, type Basis, type ContextsReport, type Finding, type RelationDecl } from "./model.js";

/**
 * A contexts file applied to the modules the lowering reads (PLAN.md §31.8,
 * docs/domain.md DM-24 and DM-25): each module into ONE context, then the map
 * — the pattern the file states, the position the folded import graph tells.
 */

/** A domain module as the lowering folds it: a code module, or a directory and the code modules in it. */
export interface ContextUnit {
  readonly id: EntityId;
  readonly name: string;
  /** The code modules folded into it (itself, at level module). */
  readonly members: readonly EntityId[];
  /** Whether the text prints it: a module with no element is read for faults but listed nowhere. */
  readonly printed: boolean;
}

export interface ContextAssignment {
  /** Each unit a context names, by unit id. */
  readonly contextOf: ReadonlyMap<EntityId, string>;
  readonly emptyContexts: readonly string[];
  readonly emptyPatterns: readonly { readonly context: string; readonly pattern: string }[];
}

interface Hit {
  readonly context: string;
  readonly pattern: string;
  readonly index: number;
  /** The entities of the unit the pattern matched: the unit itself, or members. */
  readonly matched: readonly EntityId[];
}

const contextPath = (name: string): string => `contexts[${JSON.stringify(name)}]`;

/**
 * Every unit to the one context whose patterns name it, the unit itself (a directory's name) or a code module folded
 * into it. Two contexts naming one unit is a fault of the file, the fold to directories included (§31.13): ALL such
 * faults are thrown together as a {@link ContextsError}. A pattern or a context that names no unit is listed.
 */
export function assignContexts(graph: CodeGraph, file: ContextsFile, units: readonly ContextUnit[]): ContextAssignment {
  const hits = new Map<EntityId, Hit[]>();
  const emptyPatterns: { context: string; pattern: string }[] = [];
  const emptyContexts: string[] = [];
  for (const context of file.contexts) {
    let any = false;
    context.modules.forEach((pattern, index) => {
      const matcher = namePatternMatcher(graph, pattern);
      let found = false;
      for (const unit of units) {
        const matched = [unit.id, ...unit.members.filter((member) => member !== unit.id)].filter((id) => matcher.matches(id));
        if (matched.length === 0) continue;
        found = true;
        hits.set(unit.id, [...(hits.get(unit.id) ?? []), { context: context.name, pattern, index, matched }]);
      }
      if (!found) emptyPatterns.push({ context: context.name, pattern });
      any ||= found;
    });
    if (!any) emptyContexts.push(context.name);
  }

  const issues: ContextsIssue[] = [];
  const contextOf = new Map<EntityId, string>();
  const nameOf = (id: EntityId): string => {
    const entity = graph.entity(id);
    return units.find((unit) => unit.id === id)?.name ?? (entity === undefined ? undefined : entityName(entity)) ?? id;
  };
  for (const unit of units) {
    const found = hits.get(unit.id) ?? [];
    const first = found[0];
    if (first === undefined) continue;
    contextOf.set(unit.id, first.context);
    const seen = new Set([first.context]);
    for (const other of found) {
      if (seen.has(other.context)) continue;
      seen.add(other.context);
      // Through the fold: no one entity of the unit is named by both, its files are (PLAN.md §31.13).
      const together = !first.matched.some((id) => other.matched.includes(id));
      const fold = together
        ? `; the fold to directories brings together ${nameOf(first.matched[0] as EntityId)}, which ${first.context} names, and ${nameOf(other.matched[0] as EntityId)}, which ${other.context} names`
        : "";
      issues.push({
        path: `${contextPath(other.context)}.modules[${other.index}]`,
        message: `the module ${unit.name} is named by two contexts: ${first.context} ("${first.pattern}") and ${other.context} ("${other.pattern}")${fold}; a module belongs to one context`,
        valid: [],
        conflict: { module: unit.name, patterns: [first, other].map(({ context, pattern }) => ({ context, pattern })) },
      });
    }
  }
  if (issues.length > 0) throw new ContextsError(issues);
  return { contextOf, emptyContexts, emptyPatterns };
}

/** What the folded import graph holds from one printed module to another: every import's anchor, all declared or not. */
export interface ImportEvidence {
  readonly anchors: readonly (SourceAnchor | undefined)[];
  readonly declared: boolean;
}

interface Between {
  anchors: (SourceAnchor | undefined)[];
  declared: boolean;
  entities: EntityId[];
}

export interface ContextMap {
  readonly relations: ReadonlyMap<string, readonly RelationDecl[]>;
  /** Findings about a context and no entry: `unqualified-dependency`, and `mutual-dependency` where no entry is. */
  readonly findings: ReadonlyMap<string, readonly Finding[]>;
  readonly map: ContextsReport["map"];
  readonly unqualified: number;
}

const where = (anchor: SourceAnchor | undefined): string => (anchor === undefined ? "no anchor" : `${anchor.file}:${anchor.span[0]}`);

/**
 * The map (DM-25). Each entry's pattern is the file's; its POSITION is the import graph's: the context whose modules
 * import the other's is downstream, the basis `declared` when every such import is, else `derived`. An entry the
 * graph cannot place (no import, or imports both ways) is printed as the file states it, read from its `from`, and
 * is `said`. A dependency the file gives no entry gets `unqualified-dependency`; one both ways, `mutual-dependency`.
 */
export function contextMap(
  file: ContextsFile,
  contextOf: (unit: EntityId) => string,
  imports: ReadonlyMap<EntityId, ReadonlyMap<EntityId, ImportEvidence>>,
): ContextMap {
  const between = new Map<string, Between>();
  const key = (from: string, to: string): string => `${from}\u0000${to}`;
  for (const [from, targets] of imports) {
    for (const [to, evidence] of targets) {
      const a = contextOf(from);
      const b = contextOf(to);
      if (a === b) continue;
      const found = between.get(key(a, b)) ?? { anchors: [], declared: true, entities: [] };
      found.anchors.push(...evidence.anchors);
      found.declared &&= evidence.declared;
      for (const id of [from, to]) if (!found.entities.includes(id)) found.entities.push(id);
      between.set(key(a, b), found);
    }
  }

  const relations = new Map<string, RelationDecl[]>();
  const findings = new Map<string, Finding[]>();
  const add = <T>(into: Map<string, T[]>, name: string, item: T): void => {
    into.set(name, [...(into.get(name) ?? []), item]);
  };
  const tally = { entries: file.map.length, declared: 0, derived: 0, said: 0, noDependency: 0, mutual: 0 };
  const mutualText = (a: string, b: string, ab: Between, ba: Between): string =>
    `${a} and ${b} import each other (${a} first at ${where(firstAnchor(ab.anchors))}, ${b} first at ${where(firstAnchor(ba.anchors))})`;
  const stated = new Set<string>();

  for (const item of file.map) {
    stated.add(key(item.from, item.to)).add(key(item.to, item.from));
    const ab = between.get(key(item.from, item.to));
    const ba = between.get(key(item.to, item.from));
    const position = positionOfPattern(item.pattern);
    if ((ab === undefined) !== (ba === undefined)) {
      const [downstream, upstream, evidence] = ab !== undefined ? [item.from, item.to, ab] : [item.to, item.from, ba as Between];
      const basis: Basis = evidence.declared ? "declared" : "derived";
      tally[basis] += 1;
      const declaring = position === "upstream" ? upstream : downstream;
      add(relations, declaring, {
        position,
        other: declaring === downstream ? upstream : downstream,
        pattern: item.pattern,
        dependency: "one way",
        entities: evidence.entities,
        evidence: { anchor: firstAnchor(evidence.anchors), basis },
        findings: [],
      });
      continue;
    }
    // The graph tells no position: the entry as the file states it, its `from` declaring it.
    tally.said += 1;
    const mutual = ab !== undefined && ba !== undefined;
    if (mutual) tally.mutual += 1;
    else tally.noDependency += 1;
    add(relations, item.from, {
      position,
      other: item.to,
      pattern: item.pattern,
      dependency: mutual ? "mutual" : "none",
      entities: mutual ? [...ab.entities, ...ba.entities.filter((id) => !ab.entities.includes(id))] : [],
      evidence: { anchor: mutual ? firstAnchor([...ab.anchors, ...ba.anchors]) : undefined, basis: "said" },
      findings: mutual
        ? [{ code: "mutual-dependency", text: `${mutualText(item.from, item.to, ab, ba)}: the import graph tells no position, so the entry is read from its "from", as the file states it` }]
        : [],
    });
  }

  // Dependencies the file states no pattern for, each pair once, in name order.
  let unqualified = 0;
  const pairs = [...between.keys()].map((pair) => pair.split("\u0000") as [string, string]).sort((x, y) => compareText(x[0], y[0]) || compareText(x[1], y[1]));
  for (const [a, b] of pairs) {
    if (stated.has(key(a, b))) continue;
    const ab = between.get(key(a, b)) as Between;
    const ba = between.get(key(b, a));
    if (ba !== undefined && compareText(a, b) > 0) continue;
    unqualified += 1;
    const first = firstAnchor(ab.anchors);
    if (ba !== undefined) {
      add(findings, a, { code: "mutual-dependency", text: mutualText(a, b, ab, ba) });
      add(findings, a, { code: "unqualified-dependency", text: `${a} and ${b} depend on each other, and the contexts file states no pattern for the two` });
    } else {
      add(findings, a, { code: "unqualified-dependency", text: `${a} depends on ${b} (first import at ${where(first)}), and the contexts file states no pattern for the two` });
    }
  }
  for (const list of relations.values()) list.sort((x, y) => compareText(x.other, y.other));
  return { relations, findings, map: tally, unqualified };
}
