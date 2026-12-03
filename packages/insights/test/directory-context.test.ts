import { describe, expect, it } from "vitest";
import { directoriesAbove } from "@codegraph/analyzer";
import { DIRECTORY_NAMES_SHOWN, packInputs } from "../src/context.js";
import { DIRECTORIES_HEADING, REACHING_HEADING, estimateTokens, renderPrompts, shownBy, directoriesSection } from "../src/prompt.js";
import { NO_DIRECTORY_LANGS, SYN, fileEntity, filledBy, loadFixture, loadSynthetic, planned } from "./directory-fixture.js";

/**
 * M27d, `context.directories` (PLAN.md §28.4): a prompt shows each directory
 * above its unit, with the names written directly in it. Absent, not empty: a
 * unit under no directory gains no section and no fingerprint input, so a
 * model without directories gives every prompt and every hash it gave.
 */

const TS = loadFixture("typescript");
const TABLE = "ts:packages%2Forder%2Fsrc%2Fui%2Forder-table.tsx";

/** Every prompt of a plan's units, rendered as the plan rendered them. */
function prompts(p: ReturnType<typeof planned>): string[] {
  return p.walk.units.flatMap((unit) => renderPrompts(p.pack(unit.id), 4).map((prompt) => `${prompt.system}\u0000${prompt.user}`));
}

describe("on a model without directories the option changes nothing", () => {
  for (const lang of NO_DIRECTORY_LANGS) {
    it(`on ${lang}: every pack without the key, every prompt and every fingerprint the same`, () => {
      const loaded = loadFixture(lang);
      const off = planned(loaded);
      const on = planned(loaded, { directories: true });
      expect(on.plan.steps.map((s) => [s.unit.id, s.status, s.fingerprint, s.calls, s.promptTokens])).toEqual(off.plan.steps.map((s) => [s.unit.id, s.status, s.fingerprint, s.calls, s.promptTokens]));
      for (const unit of on.walk.units) expect("directories" in on.pack(unit.id), unit.id).toBe(false);
      expect(prompts(on)).toEqual(prompts(off));
    });
  }
});

describe("on fixtures/typescript", () => {
  const off = planned(TS);
  const on = planned(TS, { directories: true });
  const under = (members: readonly string[]): boolean => members.some((id) => directoriesAbove(TS.graph, id).length > 0);

  it("exactly the units written under a directory show the section", () => {
    for (const unit of on.walk.units) expect("directories" in on.pack(unit.id), unit.id).toBe(under(unit.members));
    // Both kinds are there: the ambient module and its function stand outside every directory.
    expect(on.walk.units.filter((u) => !under(u.members)).length).toBeGreaterThan(0);
    expect(on.walk.units.filter((u) => under(u.members)).length).toBeGreaterThan(0);
  });

  it("a fingerprint moves for a unit that shows the section and for what depends on one, and for nothing else", () => {
    const moved = new Set<string>();
    for (const unit of on.walk.units) if (under(unit.members) || unit.deps.some((dep) => moved.has(dep))) moved.add(unit.id);
    const before = new Map(off.plan.steps.map((s) => [s.unit.id, s.fingerprint]));
    for (const step of on.plan.steps) expect(step.fingerprint !== before.get(step.unit.id), step.unit.id).toBe(moved.has(step.unit.id));
  });

  it("the section of a file in packages/order/src/ui, by hand from the fixture's tree, and what its fingerprint hashes of it", () => {
    const pack = on.pack(TABLE);
    const SRC_FILES = [
      "abstract-order.ts", "ambient.d.ts", "augment.ts", "basket.ts", "channel.ts", "decorators.ts", "discountable.ts", "handler.ts", "index.ts", "lazy.ts",
      "ledger-adapter.ts", "money.ts", "notifications.ts", "order.ts", "priceable.ts", "promo#2024.ts", "reporting.ts", "routes.ts", "résumé.ts",
    ];
    expect(pack.directories).toEqual([
      { id: "ts:packages#dir", name: "packages", holds: ["order/", "pricing/"], more: 0 },
      { id: "ts:packages%2Forder#dir", name: "packages/order", holds: ["src/"], more: 0 },
      { id: "ts:packages%2Forder%2Fsrc#dir", name: "packages/order/src", holds: ["legacy/", "ui/", ...SRC_FILES], more: 0 },
      { id: "ts:packages%2Forder%2Fsrc%2Fui#dir", name: "packages/order/src/ui", holds: ["order-table.tsx"], more: 0 },
    ]);
    expect(packInputs(pack).directories).toEqual(pack.directories!.map((d) => [d.id, d.holds, d.more]));
    const user = renderPrompts(pack, 4)[0]!.user;
    const section = [
      DIRECTORIES_HEADING,
      "Each directory above this unit, outermost first, with the names written directly in it (a trailing / is a directory):",
      "- `packages` (ts:packages#dir): order/, pricing/",
      "- `packages/order` (ts:packages%2Forder#dir): src/",
      `- \`packages/order/src\` (ts:packages%2Forder%2Fsrc#dir): legacy/, ui/, ${SRC_FILES.join(", ")}`,
      "- `packages/order/src/ui` (ts:packages%2Forder%2Fsrc%2Fui#dir): order-table.tsx",
    ].join("\n");
    expect(DIRECTORIES_HEADING).toBe("## Where this is written");
    expect(user).toContain(`\n\n${section}\n\n## What the dependencies do\n`);
    expect(directoriesSection(pack.directories!).join("\n")).toBe(section);
  });

  it("an operation shows its file's directories, and the ids it writes are ids the prompt shows", () => {
    const op = on.walk.units.find((u) => u.level === "operation" && u.members.every((m) => TS.graph.parentOf(m) === TABLE))!;
    const pack = on.pack(op.id);
    expect(pack.directories?.map((d) => d.id)).toEqual(on.pack(TABLE).directories!.map((d) => d.id));
    const shown = shownBy(pack, renderPrompts(pack, 4)[0]!);
    for (const d of pack.directories!) expect(shown.ids.has(d.id)).toBe(true);
    expect(shownBy(off.pack(op.id), renderPrompts(off.pack(op.id), 4)[0]!).ids.has("ts:packages#dir")).toBe(false);
  });

  it("a directory unit shows the directories strictly above it", () => {
    const both = planned(TS, { collect: { directories: true }, directories: true });
    expect(both.pack("ts:packages%2Forder%2Fsrc#dir").directories?.map((d) => d.id)).toEqual(["ts:packages#dir", "ts:packages%2Forder#dir"]);
    expect("directories" in both.pack("ts:packages#dir")).toBe(false);
  });

  it("the estimate counts the prompts that show the section, their tokens, and the units asked again for it", () => {
    expect(off.plan.estimates.directories).toBeUndefined();
    const sectionTokens = (unitId: string): number => {
      const pack = on.pack(unitId);
      return pack.directories === undefined ? 0 : estimateTokens(directoriesSection(pack.directories).join("\n"));
    };
    const cold = on.plan.steps.filter((s) => s.status === "llm" && sectionTokens(s.unit.id) > 0);
    expect(cold.length).toBeGreaterThan(0);
    expect(on.plan.estimates.directories).toEqual({
      prompts: cold.reduce((n, s) => n + s.calls, 0),
      promptTokens: cold.reduce((n, s) => n + s.calls * sectionTokens(s.unit.id), 0),
      reasked: 0,
    });
    // A store filled without the option: every unit that shows the section, or depends on one that does, is asked again.
    const warm = planned(TS, { directories: true, existing: filledBy(off.plan) });
    const again = warm.plan.steps.filter((s) => s.status === "llm");
    const showing = again.filter((s) => sectionTokens(s.unit.id) > 0);
    expect(warm.plan.estimates.directories).toEqual({
      prompts: showing.reduce((n, s) => n + s.calls, 0),
      promptTokens: showing.reduce((n, s) => n + s.calls * sectionTokens(s.unit.id), 0),
      reasked: showing.length,
    });
    expect(again.length).toBeGreaterThanOrEqual(showing.length);
  });

  it("the estimate has no key where no prompt to send shows the section: a model without directories, a store already filled", () => {
    // The option is on by default: a plan it adds nothing to must print what it printed.
    expect("directories" in planned(loadFixture("java"), { directories: true }).plan.estimates).toBe(false);
    const filled = planned(TS, { directories: true, existing: filledBy(on.plan) }).plan;
    expect(filled.steps.some((s) => s.status === "llm")).toBe(false);
    expect("directories" in filled.estimates).toBe(false);
  });
});

/**
 * Elixir and Python write directories since M27e (PLAN.md §28.1): the same properties as on TypeScript, and one file's
 * section read by hand off the fixture's tree under `fixtures/<lang>/src`. The units outside every directory are those
 * of the one file each writes at the root.
 */
const BY_HAND = {
  elixir: {
    outside: [
      "ex:mix.exs/AcmeOrder%2EMixProject.application#0",
      "ex:mix.exs/AcmeOrder%2EMixProject.deps#0",
      "ex:mix.exs/AcmeOrder%2EMixProject.project#0",
      "ex:mix.exs/AcmeOrder%2EMixProject",
      "ex:mix.exs",
    ],
    file: "ex:lib%2Facme_order%2Fpricing%2Fpremium.ex",
    section: [
      { id: "ex:lib#dir", name: "lib", holds: ["acme_order/"], more: 0 },
      {
        id: "ex:lib%2Facme_order#dir",
        name: "lib/acme_order",
        holds: [
          "legacy/", "pricing/", "schema/", "application.ex", "dynamic.ex", "errors.ex", "macros.ex", "money.ex", "notifier.ex", "order.ex", "priceable.ex",
          "pricing.ex", "promo#2024.ex", "repo.ex", "reporting.ex", "stock.ex", "two_modules.ex",
        ],
        more: 0,
      },
      { id: "ex:lib%2Facme_order%2Fpricing#dir", name: "lib/acme_order/pricing", holds: ["premium.ex", "standard.ex"], more: 0 },
    ],
  },
  python: {
    outside: ["python:conftest.py/pytest_configure", "python:conftest.py"],
    file: "python:src%2Facme_order%2Forders%2Forder.py",
    section: [
      { id: "python:src#dir", name: "src", holds: ["acme/", "acme_order/", "acme_plugins/", "acme.py"], more: 0 },
      {
        id: "python:src%2Facme_order#dir",
        name: "src/acme_order",
        holds: [
          "_vendor/", "legacy/", "orders/", "pricing/", "__init__.py", "_speedups.pyi", "aliases.py", "compat.py", "cycle_a.py", "cycle_b.py", "errors.py",
          "factory.py", "flows.py", "money.py", "packing.py", "payments.py", "promo#2024.py", "records.py", "refunds.py", "repository.py", "retry.py",
          "services.py", "settings.py", "shapes.py", "shipping.py", "two_stars.py", "unicode_names.py",
        ],
        more: 0,
      },
      { id: "python:src%2Facme_order%2Forders#dir", name: "src/acme_order/orders", holds: ["__init__.py", "base.py", "order.py"], more: 0 },
    ],
  },
} as const;

for (const [lang, hand] of Object.entries(BY_HAND) as [keyof typeof BY_HAND, (typeof BY_HAND)[keyof typeof BY_HAND]][]) {
  describe(`on fixtures/${lang}`, () => {
    const loaded = loadFixture(lang);
    const off = planned(loaded);
    const on = planned(loaded, { directories: true });
    const under = (members: readonly string[]): boolean => members.some((id) => directoriesAbove(loaded.graph, id).length > 0);

    it("exactly the units written under a directory show the section; those outside every one are the root file's", () => {
      for (const unit of on.walk.units) expect("directories" in on.pack(unit.id), unit.id).toBe(under(unit.members));
      expect(on.walk.units.filter((u) => !under(u.members)).map((u) => u.id)).toEqual(hand.outside);
    });

    it("a fingerprint moves for a unit that shows the section and for what depends on one, and for nothing else", () => {
      const moved = new Set<string>();
      for (const unit of on.walk.units) if (under(unit.members) || unit.deps.some((dep) => moved.has(dep))) moved.add(unit.id);
      const before = new Map(off.plan.steps.map((s) => [s.unit.id, s.fingerprint]));
      for (const step of on.plan.steps) expect(step.fingerprint !== before.get(step.unit.id), step.unit.id).toBe(moved.has(step.unit.id));
    });

    it("the section of one file, by hand from the fixture's tree", () => {
      const pack = on.pack(hand.file);
      expect(pack.directories).toEqual(hand.section);
      const user = renderPrompts(pack, 4)[0]!.user;
      const lines = hand.section.map((d) => `- \`${d.name}\` (${d.id}): ${d.holds.join(", ")}`);
      expect(user).toContain(`\n\n${[DIRECTORIES_HEADING, directoriesSection(hand.section)[1], ...lines].join("\n")}\n\n## What the dependencies do\n`);
    });
  });
}

describe("the section, on a synthetic tree", () => {
  it("is cut at DIRECTORY_NAMES_SHOWN names, directories first, and says how many more", () => {
    const extra = Array.from({ length: 45 }, (_, i) => fileEntity(`ts:src%2Ff${String(i).padStart(2, "0")}.ts`, `src/f${String(i).padStart(2, "0")}.ts`, SYN.src));
    const p = planned(loadSynthetic(extra), { directories: true });
    const [src] = p.pack(SYN.order).directories!;
    expect(DIRECTORY_NAMES_SHOWN).toBe(40);
    expect(src).toEqual({ id: SYN.src, name: "src", holds: ["domain/", "infra/", ...extra.slice(0, 38).map((e) => (e as unknown as { name: string }).name.slice(4))], more: 7 });
    expect(directoriesSection([src!])[2]).toMatch(/, f37\.ts \(\+7 more\)$/u);
  });

  it("a file at the root shows none", () => {
    const p = planned(loadSynthetic(), { directories: true });
    expect("directories" in p.pack(`${SYN.main}/main`)).toBe(false);
    expect(p.pack(`${SYN.repo}/Repo.save`).directories?.map((d) => d.id)).toEqual([SYN.src, SYN.infra]);
  });

  it("sits after the members and before what reaches the unit on a down walk", () => {
    const pack = planned(loadSynthetic(), { directories: true }).pack(`${SYN.repo}/Repo.save`);
    const user = renderPrompts({ ...pack, reaching: { dependents: [], chain: [], also: [], hub: undefined, root: true } }, 4)[0]!.user;
    const at = (heading: string): number => user.indexOf(`\n${heading}\n`);
    expect(at("## The unit")).toBeLessThan(at(DIRECTORIES_HEADING));
    expect(at(DIRECTORIES_HEADING)).toBeLessThan(at(REACHING_HEADING));
    expect(at(REACHING_HEADING)).toBeLessThan(at("## What the dependencies do"));
  });
});
