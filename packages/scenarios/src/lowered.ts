import type { DomainModel, PreconditionDecl } from "@codegraph/domain";
import type { CommandRefusals, ModelRefusal, ModelRefusals } from "./model.js";

/**
 * THE LOWERED MODEL'S REFUSALS (M32b, PLAN.md §32.4): read off the typed
 * `DomainModel` in memory, nothing parsed. Only preconditions: nothing else
 * the lowering writes keeps a throw-site line. A precondition with the finding
 * `unanchored-precondition` is carried with no line, so it can never join.
 * An operation is named `Owner.name`, its element's name and its own.
 */
export function refusalsOfDomain(model: DomainModel): ModelRefusals {
  const commands: CommandRefusals[] = [];
  const placed: { operation: string; refusal: ModelRefusal }[] = [];
  for (const context of model.contexts) {
    for (const module of context.modules) {
      for (const element of module.elements) {
        for (const operation of element.operations) {
          const name = `${element.name}.${operation.name}`;
          const refusals = operation.preconditions.map(refusalOf);
          for (const refusal of refusals) if (refusal.at !== undefined) placed.push({ operation: name, refusal });
          if (operation.handles !== undefined) commands.push({ command: operation.handles.name, operation: name, entities: [...operation.entities], refusals });
        }
      }
    }
  }
  return { source: "lowered", commands, placed };
}

function refusalOf(precondition: PreconditionDecl): ModelRefusal {
  const anchor = precondition.evidence.anchor;
  const anchored = anchor !== undefined && !precondition.findings.some((finding) => finding.code === "unanchored-precondition");
  return {
    kind: "precondition",
    name: precondition.name,
    ...(precondition.reason.trim() === "" ? {} : { text: precondition.reason }),
    ...(anchored ? { at: { file: anchor.file, line: anchor.span[0] } } : {}),
  };
}
