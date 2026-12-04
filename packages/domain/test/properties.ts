import { BASES, type DomainModel, type Grounded } from "../src/index.js";
import { balanced, lex, parse } from "./grammar.js";

/**
 * The properties of PLAN.md §31.11 that stand in for a parser of the
 * `observed` level, as functions returning their violations (empty = holds),
 * so a test can show each one bite.
 */

/** 1, lexical: every token lexes, braces balance, the text parses with no keyword or non-bare name printed bare. */
export function lexicalViolations(text: string): string[] {
  try {
    const tokens = lex(text);
    if (!balanced(tokens)) return ["braces do not balance"];
    parse(text);
    return [];
  } catch (error) {
    return [(error as Error).message];
  }
}

const PRIMITIVES = new Set(["string", "int", "integer", "long", "decimal", "boolean", "date", "datetime", "time", "duration", "uuid"]);

/** 2, closure: every name the text references is declared in the text, or is a primitive of the type language. */
export function closureViolations(text: string): string[] {
  const parsed = parse(text);
  const elements = new Set(parsed.elements);
  const modules = new Set(parsed.modules);
  const out: string[] = [];
  for (const name of parsed.typeRefs) if (!elements.has(name) && !PRIMITIVES.has(name)) out.push(`type ${name} is declared nowhere in the text`);
  for (const name of parsed.moduleRefs) if (!modules.has(name)) out.push(`module ${name} is declared nowhere in the text`);
  const seen = new Set<string>();
  for (const name of parsed.elements) {
    if (seen.has(name)) out.push(`element name ${name} is declared twice`);
    seen.add(name);
  }
  return out;
}

/** Every grounded node of the typed model, with a path naming it. */
export function groundedNodes(model: DomainModel): { path: string; node: Grounded }[] {
  const out: { path: string; node: Grounded }[] = [];
  for (const context of model.contexts) {
    out.push({ path: `context ${context.name}`, node: context });
    for (const module of context.modules) {
      const at = `module ${module.name}`;
      out.push({ path: at, node: module });
      for (const dependency of module.dependsOn) out.push({ path: `${at} depends on ${dependency.target.name}`, node: dependency });
      for (const element of module.elements) {
        const here = `${at} ${element.kind} ${element.name}`;
        out.push({ path: here, node: element });
        if (element.identity !== undefined) out.push({ path: `${here} identity`, node: element.identity });
        for (const field of element.fields ?? []) out.push({ path: `${here} field ${field.name}`, node: field });
        for (const reference of element.references ?? []) out.push({ path: `${here} reference ${reference.name}`, node: reference });
        for (const item of element.contains) out.push({ path: `${here} entities ${item.target.name}`, node: item });
        if (element.repositoryFor !== undefined) out.push({ path: `${here} for`, node: element.repositoryFor });
        if (element.about !== undefined) out.push({ path: `${here} about`, node: element.about });
        if (element.sourcedFrom !== undefined) out.push({ path: `${here} sourced-from`, node: element.sourcedFrom });
        for (const value of element.values) out.push({ path: `${here} value ${value.name}`, node: value });
      }
    }
  }
  return out;
}

/** 3, realization, and the basis: every element and clause carries a code entity and one basis word. */
export function realizationViolations(model: DomainModel): string[] {
  const out: string[] = [];
  for (const { path, node } of groundedNodes(model)) {
    if (node.entities.length === 0) out.push(`${path}: no code entity`);
    if (!(BASES as readonly string[]).includes(node.evidence.basis)) out.push(`${path}: no basis`);
  }
  return out;
}
