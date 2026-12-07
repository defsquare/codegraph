import type { EntityId, SourceAnchor } from "@codegraph/core";
import { entityName, type CodeGraph } from "../graph.js";
import { compileSelector, memberMatcher } from "../selectors.js";
import type { Boundaries } from "./parse.js";
import { reach } from "./reach.js";

/**
 * PAGE ENTRIES (BD-14): the entry points that answer a person with a page.
 * `inbound.pages` names the facts that tell one: a call of a member of an
 * external type on the entry's request path (`Context.html`), or an
 * annotation on the entry or above it (`@Controller`, unless
 * `@ResponseBody`). A page entry keeps its stimulus: this only says what its
 * answer is, which the registration that found it cannot.
 *
 * Pure: the graph and the rules in, a lookup out; nothing is stored.
 */

export interface PageMatch {
  /** The rule that recognised the entry: `inbound.pages.calls:Context>html`, `inbound.pages.annotations:Controller`. */
  readonly rule: string;
  /** What the code writes: `Context.html`, `@Controller`. */
  readonly evidence: string;
  /** The call that answers, or the annotation's use. */
  readonly anchor: SourceAnchor | undefined;
}

/** The entity and every container above it, nearest first; a parent cycle ends the walk. */
function chainOf(graph: CodeGraph, id: EntityId): readonly EntityId[] {
  const chain: EntityId[] = [];
  for (let cursor: EntityId | undefined = id; cursor !== undefined && !chain.includes(cursor); cursor = graph.parentOf(cursor)) chain.push(cursor);
  return chain;
}

/** Whether `a` is written before `b`: by file, then line; an edge with no anchor comes last. */
function writtenBefore(a: SourceAnchor | undefined, b: SourceAnchor | undefined): boolean {
  if (a === undefined) return false;
  if (b === undefined) return true;
  return a.file === b.file ? a.span[0] < b.span[0] : a.file < b.file;
}

const nameOf = (graph: CodeGraph, id: EntityId): string | undefined => {
  const entity = graph.entity(id);
  return entity === undefined ? undefined : entityName(entity);
};

/**
 * The lookup from an entry to what makes it a page, `undefined` for any other entry. A call counts where the
 * slice of facts reaches it (declared invocation and access edges, as the write that makes a request a command);
 * the nearest call wins, then the one written first.
 */
export function pageEntries(graph: CodeGraph, boundaries: Boundaries): (entry: EntityId) => PageMatch | undefined {
  const pages = boundaries.pages;
  if (pages === undefined || pages.calls.length + pages.annotations.length === 0) return () => undefined;

  const calls = pages.calls.map((rule) => ({
    rule,
    target: compileSelector({ type: "name", glob: rule.target.replace(/\*+/g, "**") }, graph),
    members: rule.members.map((glob) => ({ glob, test: memberMatcher(glob) })),
  }));
  /** The page call each corpus entity writes first, by file and line: no order of the model decides between two. */
  const callers = new Map<EntityId, PageMatch>();
  if (calls.length > 0) {
    for (const edge of graph.edges) {
      if ((edge.edge !== "invocation" && edge.edge !== "access") || edge.provenance !== "declared") continue;
      if (!graph.isStub(edge.to) || graph.isStub(edge.from)) continue;
      const held = callers.get(edge.from);
      if (held !== undefined && !writtenBefore(edge.anchor, held.anchor)) continue;
      const written = edge.member;
      const member = written ?? nameOf(graph, edge.to);
      if (member === undefined) continue;
      const chain = chainOf(graph, edge.to);
      const targets = written === undefined ? chain.slice(1) : chain;
      for (const candidate of calls) {
        const glob = candidate.members.find((item) => item.test(member));
        const target = glob === undefined ? undefined : targets.find((id) => candidate.target.matches(id));
        if (glob === undefined || target === undefined) continue;
        callers.set(edge.from, {
          rule: `inbound.pages.calls:${candidate.rule.target}>${glob.glob}`,
          evidence: `${nameOf(graph, target) ?? candidate.rule.target}.${member}`,
          anchor: edge.anchor,
        });
        break;
      }
    }
  }

  const annotated = (entry: EntityId): PageMatch | undefined => {
    if (pages.annotations.length === 0) return undefined;
    const carried = new Map<string, SourceAnchor | undefined>();
    for (const id of chainOf(graph, entry)) {
      for (const edge of graph.outgoingOfKind(id, "annotationUse")) {
        const name = nameOf(graph, edge.to);
        if (name !== undefined && !carried.has(name)) carried.set(name, edge.anchor);
      }
    }
    const rule = pages.annotations.find((item) => carried.has(item.name) && !item.unless.some((name) => carried.has(name)));
    return rule === undefined ? undefined : { rule: `inbound.pages.annotations:${rule.name}`, evidence: `@${rule.name}`, anchor: carried.get(rule.name) };
  };

  const memo = new Map<EntityId, PageMatch | undefined>();
  return (entry) => {
    if (memo.has(entry)) return memo.get(entry);
    let match: PageMatch | undefined;
    if (graph.has(entry) && !graph.isStub(entry)) {
      if (callers.size > 0) {
        // Rows come by depth, then id: the nearest call, and no order of the model decides between two.
        for (const row of reach(graph, [entry], { via: "facts" }).rows) {
          match = callers.get(row.id);
          if (match !== undefined) break;
        }
      }
      match ??= annotated(entry);
    }
    memo.set(entry, match);
    return match;
  };
}
