import { STORAGE_KINDS, type BehaviourStep } from "./model.js";

/**
 * BH-5's walk, the one definition of "request path": the builder reads an
 * entry's `where` from it, and `@codegraph/scenarios` its targets' paths. It
 * works on any table of own steps (the builder's drafts, a document's
 * operations), so the two cannot read the same steps two ways.
 */

export type CallStep = Extract<BehaviourStep, { readonly t: "call" }>;

/** A call step the walk took: the operation that holds it, and the step. */
export interface Taken {
  readonly from: string;
  readonly step: CallStep;
}

export interface Reach {
  /** Every operation within reach, with whether EVERY path to it passes below a storage crossing. */
  readonly operations: Map<string, boolean>;
  /** Every rule within reach, by the number its raise steps carry, with the same reading. */
  readonly rules: Map<number, boolean>;
}

/**
 * Called on each step of an operation each time the walk expands it: an
 * operation is expanded at most twice, below storage first and then from the
 * request. `path` is the call steps taken from the entry to `operation`, a
 * live stack: copy it to keep it.
 */
export type ReachVisitor = (step: BehaviourStep, operation: string, stored: boolean, path: readonly Taken[]) => void;

/** Whether an operation itself crosses to a storage system (`STORAGE_KINDS`). */
export const crossesStorage = (steps: readonly BehaviourStep[] | undefined): boolean =>
  steps !== undefined && steps.some((step) => step.t === "exit" && STORAGE_KINDS.includes(step.system));

/**
 * What an entry reaches, depth first, own steps in source order. An operation
 * that itself crosses to a storage system puts everything it calls below
 * storage; its own raises are not below it. An operation reached both ways is
 * reached from the request, and expanded again when that is learnt.
 */
export function reachOf(entry: string, stepsOf: (operation: string) => readonly BehaviourStep[] | undefined, onStep?: ReachVisitor): Reach {
  const operations = new Map<string, boolean>();
  const rules = new Map<number, boolean>();
  const path: Taken[] = [];
  const visit = (id: string, stored: boolean): void => {
    const known = operations.get(id);
    if (known !== undefined && (known === stored || !known)) return;
    operations.set(id, stored);
    const steps = stepsOf(id);
    if (steps === undefined) return;
    const below = stored || crossesStorage(steps);
    for (const step of steps) {
      onStep?.(step, id, stored, path);
      if (step.t === "raise") rules.set(step.rule, (rules.get(step.rule) ?? true) && stored);
      else if (step.t === "call") {
        path.push({ from: id, step });
        visit(step.operation, below);
        path.pop();
      }
    }
  };
  visit(entry, false);
  return { operations, rules };
}
