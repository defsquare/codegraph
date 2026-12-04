import { describe, expect, it } from "vitest";
import { COMPLETION_TOKENS_PER_BLOCK, estimateCompletionTokens, type Level } from "../src/index.js";

/**
 * THE REFIT OF M31i (docs/insights.md IN-9 "Cost"): the completion constants, set against the two live runs of prompt 3
 * (gpt-5.6-luna through OpenRouter, rules on). Each run is held as `scripts/estimate-fit.mjs` summed it — the terms the
 * plan asked per level, and what the records' usage says the provider charged — and the constants must reproduce the
 * charge: the larger run (the one they were fitted on) to 1%, PetClinic to 5%. Aggregates only; the second corpus is
 * private and named by nothing here.
 */

interface Terms {
  readonly blocks: number;
  readonly words: number;
  readonly glossary: number;
  readonly rules: number;
}
interface Run {
  readonly levels: Partial<Record<Level, Terms>>;
  readonly completionTokens: number;
}

const PETCLINIC: Run = {
  levels: {
    operation: { blocks: 76, words: 220, glossary: 0, rules: 60 },
    type: { blocks: 25, words: 83, glossary: 0, rules: 0 },
    module: { blocks: 5, words: 5, glossary: 46, rules: 0 },
  },
  completionTokens: 89_551,
};

const TYPESCRIPT_CORPUS: Run = {
  levels: {
    operation: { blocks: 2_751, words: 5_455, glossary: 0, rules: 2_967 },
    type: { blocks: 724, words: 4_546, glossary: 0, rules: 0 },
    module: { blocks: 702, words: 1_724, glossary: 2_872, rules: 0 },
  },
  completionTokens: 3_853_015,
};

/** The estimate of a run's units, level by level: one prompt per level holding its terms (the formula is linear). */
const estimated = (run: Run): number =>
  Object.entries(run.levels).reduce((sum, [level, t]) => sum + estimateCompletionTokens(level as Level, t.blocks, { words: t.words, glossary: t.glossary, rules: t.rules }), 0);

describe("the completion constants, against the two live runs of prompt 3", () => {
  it("reproduce the larger run's charge to 1%", () => {
    expect(Math.abs(estimated(TYPESCRIPT_CORPUS) / TYPESCRIPT_CORPUS.completionTokens - 1)).toBeLessThan(0.01);
  });

  it("reproduce PetClinic's to 5%", () => {
    expect(Math.abs(estimated(PETCLINIC) / PETCLINIC.completionTokens - 1)).toBeLessThan(0.05);
  });

  it("keep a directory's block at the module's figure of before: unmeasured under prompt 3", () => {
    expect(COMPLETION_TOKENS_PER_BLOCK.directory).toBe(530);
  });
});
