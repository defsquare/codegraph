import type { CodeGraph } from "@codegraph/analyzer";
import type { DataOpModel, QName } from "@codegraph/dataop";
import { BASES, type DomainModel, type Grounded } from "./model.js";
import { balanced, lex, parse } from "./grammar.js";

/**
 * The properties of PLAN.md §31.11 that stand in for a parser of the
 * `observed` level, as functions returning their violations (empty = holds),
 * so a test can show each one bite. Shipped as `@codegraph/domain/properties`
 * (not from the package's main entry) so that the CLI's pipeline test holds a
 * real explain run's output to the same checks as this package's suite.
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
  // The contexts a map names, the subdomains a context models (PLAN.md §31.8).
  const contexts = new Set(parsed.contexts);
  const subdomains = new Set(parsed.subdomains);
  for (const name of parsed.contextRefs) if (!contexts.has(name)) out.push(`context ${name} is declared nowhere in the text`);
  for (const name of parsed.subdomainRefs) if (!subdomains.has(name)) out.push(`subdomain ${name} is declared nowhere in the text`);
  if (contexts.size !== parsed.contexts.length) out.push("a context name is declared twice");
  if (subdomains.size !== parsed.subdomains.length) out.push("a subdomain name is declared twice");
  return out;
}

/** Every grounded node of the typed model, with a path naming it. */
export function groundedNodes(model: DomainModel): { path: string; node: Grounded }[] {
  const out: { path: string; node: Grounded }[] = [];
  if (model.organization !== undefined) {
    out.push({ path: `organization ${model.organization.name}`, node: model.organization });
    for (const subdomain of model.organization.subdomains) out.push({ path: `subdomain ${subdomain.name}`, node: subdomain });
  }
  for (const context of model.contexts) {
    out.push({ path: `context ${context.name}`, node: context });
    for (const relation of context.map) out.push({ path: `context ${context.name} map ${relation.position} ${relation.other}`, node: relation });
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
        for (const op of element.operations) {
          const at = `${here} operation ${op.name}`;
          out.push({ path: at, node: op }, { path: `${at} safety`, node: op.safety });
          for (const item of op.preconditions) out.push({ path: `${at} precondition ${item.name}`, node: item });
          for (const item of op.emits) out.push({ path: `${at} emits ${item.target.name}`, node: item });
        }
        for (const item of element.invariants) out.push({ path: `${here} invariant ${item.name}`, node: item });
        for (const machine of element.stateMachines) {
          out.push({ path: `${here} machine ${machine.name}`, node: machine });
          for (const state of machine.states) out.push({ path: `${here} state ${state.name}`, node: state });
          for (const transition of machine.transitions) out.push({ path: `${here} ${transition.from} --> ${transition.to}`, node: transition });
        }
      }
    }
  }
  return out;
}

/**
 * 4, agreement with the Data & Operation model: every field printed is a field of the struct, every `raising`
 * error is among the operation's `errors`, every owner by rule 2 is a write through a parameter that model
 * declares on one of the owner's fields.
 */
export function agreementViolations(model: DomainModel, dataop: DataOpModel, _graph: CodeGraph): string[] {
  const out: string[] = [];
  const structs = new Map(dataop.modules.flatMap((module) => module.structs.map((struct) => [struct.entity, { module, struct }] as const)));
  const operations = new Map(
    dataop.modules.flatMap((module) => [...module.operations, ...module.structs.flatMap((struct) => struct.operations)].map((op) => [op.entity, op] as const)),
  );
  const fieldsOf = (id: string): Set<string> => new Set(structs.get(id)?.struct.fields.map((item) => item.entity) ?? []);
  const sameName = (a: QName, module: readonly string[], path: string): boolean =>
    a.module !== null && a.module.join("\u0000") === module.join("\u0000") && a.path.join(".") === path;
  for (const context of model.contexts) {
    for (const module of context.modules) {
      for (const element of module.elements) {
        const struct = element.entities[0];
        if (struct !== undefined && structs.has(struct)) {
          const own = fieldsOf(struct);
          const printed = [...(element.fields ?? []), ...(element.references ?? []), ...(element.identity === undefined ? [] : [element.identity])];
          for (const item of printed) if (!own.has(item.entities[0] ?? "")) out.push(`${element.name}: ${item.name} is no field of its struct`);
        }
        for (const op of element.operations) {
          const errors = op.entities.flatMap((id) => operations.get(id)?.errors ?? []);
          for (const precondition of op.preconditions) {
            const raising = precondition.raising;
            if (raising === undefined) continue;
            const target = structs.get(raising.entity);
            if (target === undefined || !errors.some((error) => sameName(error.payload.name, target.module.segments, target.struct.name))) {
              out.push(`${element.name}.${op.name}: raising ${raising.name} is not among its errors`);
            }
          }
          if (op.ownerRule === 2) {
            const own = fieldsOf(struct ?? "");
            const writes = op.entities.flatMap((id) => operations.get(id)?.writes ?? []);
            if (!writes.some((write) => write.k === "param" && own.has(write.target))) out.push(`${element.name}.${op.name}: owner by rule 2 with no write through a parameter`);
          }
        }
      }
    }
  }
  return out;
}

/**
 * 3, realization, and the basis: every element and clause carries one basis word, and a code entity unless its
 * basis is `said`: a person's file (the organization, a subdomain, a context or map entry no module evidences).
 */
export function realizationViolations(model: DomainModel): string[] {
  const out: string[] = [];
  for (const { path, node } of groundedNodes(model)) {
    if (node.entities.length === 0 && node.evidence.basis !== "said") out.push(`${path}: no code entity`);
    if (!(BASES as readonly string[]).includes(node.evidence.basis)) out.push(`${path}: no basis`);
  }
  return out;
}
