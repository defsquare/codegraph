import type { EntityId } from "@codegraph/core";
import { entityName, hasTrait, type CodeGraph } from "../graph.js";
import type { Flow, FlowStep } from "./flow.js";
import { flowLabel, flowParticipant } from "./label.js";

/**
 * One flow as a Mermaid `sequenceDiagram`. Participants are the owners `flowParticipant` names (a stub an exit
 * reaches is one too, with its system kind), declared in order of first appearance. A fact is a solid arrow
 * (`->>`); a step an inference admitted is dotted (`--)`) and says how (`[dispatch]`, `[candidate]`, or the
 * edge's provenance), and the alternatives of one call sit in an `alt` block naming the member they went
 * through. A raise is a note over the raising participant; a `ref` says `(above)`, a `cut` `(cut)`.
 * Deterministic: the same flow gives the same bytes.
 */
export function flowToMermaid(graph: CodeGraph, flow: Flow): string {
  const aliases = new Map<string, { readonly alias: string; readonly label: string }>();
  const participant = (key: string, label: string): string => {
    let hit = aliases.get(key);
    if (hit === undefined) aliases.set(key, (hit = { alias: `P${aliases.size + 1}`, label }));
    return hit.alias;
  };
  const owner = (id: EntityId): string => {
    const at = flowParticipant(graph, id);
    const entity = graph.entity(at);
    return participant(at, entity !== undefined && hasTrait(entity, "TModule") ? (entityName(entity) ?? at) : flowLabel(graph, at));
  };
  const nameOf = (id: EntityId): string => {
    const entity = graph.entity(id);
    return (entity === undefined ? undefined : entityName(entity)) ?? flowLabel(graph, id);
  };

  const body: string[] = [];
  const emit = (indent: number, line: string): void => {
    body.push(`${"  ".repeat(indent)}${line}`);
  };
  const hopOf = (step: FlowStep): string => {
    if (step.via === null) return "";
    if (step.via.inference === "dispatch") return " [dispatch]";
    return step.via.through === null ? ` [${step.provenance}]` : " [candidate]";
  };

  const draw = (steps: readonly FlowStep[], from: string, indent: number): void => {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i] as FlowStep;
      const through = step.via?.through ?? null;
      if (through === null) {
        one(step, from, indent);
        continue;
      }
      // The run of alternatives of one call: same site, anchor and hop.
      let end = i + 1;
      while (end < steps.length && sameHop(steps[end] as FlowStep, step)) end++;
      emit(indent, `alt ${step.via?.inference === "dispatch" ? "dispatch" : "candidates"} via ${escape(flowLabel(graph, through))}`);
      for (let j = i; j < end; j++) {
        if (j > i) emit(indent, "else");
        one(steps[j] as FlowStep, from, indent + 1);
      }
      emit(indent, "end");
      i = end - 1;
    }
  };

  const one = (step: FlowStep, from: string, indent: number): void => {
    const arrow = step.via === null ? "->>" : "--)";
    switch (step.kind) {
      case "raise":
        emit(indent, `Note over ${from}: raise ${escape(flowLabel(graph, step.to))} at ${escape(`${step.anchor.file}:${step.anchor.span[0]}`)}${hopOf(step)}`);
        return;
      case "exit": {
        const to = participant(`exit\u0000${step.stub}`, `${flowLabel(graph, step.stub)} (${step.system})`);
        emit(indent, `${from}${arrow}${to}: ${escape(step.member ?? flowLabel(graph, step.stub))}${step.effect === null ? "" : ` (${step.effect})`}${hopOf(step)}`);
        return;
      }
      case "call":
      case "ref":
      case "cut": {
        const to = owner(step.to);
        const mark = step.kind === "ref" ? " (above)" : step.kind === "cut" ? " (cut)" : "";
        emit(indent, `${from}${arrow}${to}: ${escape(nameOf(step.to))}${mark}${hopOf(step)}`);
        if (step.kind === "call") draw(step.steps, to, indent);
        return;
      }
    }
  };

  const start = owner(flow.entry);
  draw(flow.steps, start, 1);
  const lines = ["sequenceDiagram", ...[...aliases.values()].map(({ alias, label }) => `  participant ${alias} as ${escape(label)}`), ...body];
  return `${lines.join("\n")}\n`;
}

const sameHop = (a: FlowStep, b: FlowStep): boolean =>
  a.via !== null &&
  b.via !== null &&
  a.via.inference === b.via.inference &&
  a.via.through === b.via.through &&
  a.site === b.site &&
  a.anchor.file === b.anchor.file &&
  a.anchor.span[0] === b.anchor.span[0] &&
  a.anchor.span[1] === b.anchor.span[1];

/** Mermaid reads `#` as the start of an entity code, `;` as a statement end and `<`/`>` as markup: each is written as its code. */
const CODES: Readonly<Record<string, string>> = { "#": "#35;", ";": "#59;", "<": "#60;", ">": "#62;" };
function escape(text: string): string {
  return text.replace(/[#;<>]/gu, (char) => CODES[char] ?? char);
}
