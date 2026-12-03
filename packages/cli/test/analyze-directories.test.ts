import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { encodeModelToString, readModelFileSync, type Entity, type Model } from "@codegraph/core";
import { isDirectoryModule } from "@codegraph/analyzer";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * M27a (PLAN §28.2): `deps`, `coupling` and `cycles` are byte-identical
 * whether or not the model carries directories, at both fold levels, in text
 * and JSON — and so is `dataop`. The TypeScript fixture is written twice, under
 * one file name in two directories, so the reports cannot differ by a path:
 * once as the extractor writes it, once with its directories stripped (no
 * directory entity, no `parent`/`TChildOf` on what one held).
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-analyze-directories-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function stripDirectories(model: Model): Model {
  const removed = new Set(model.entities.filter(isDirectoryModule).map((entity) => entity.id));
  const entities = model.entities
    .filter((entity) => !removed.has(entity.id))
    .map((entity) => {
      const parent = (entity as { parent?: string }).parent;
      if (parent === undefined || !removed.has(parent)) return entity;
      const { parent: _dropped, ...rest } = entity as Entity & { parent?: string };
      return { ...rest, traits: entity.traits.filter((trait) => trait !== "TChildOf") } as Entity;
    });
  return { ...model, entities };
}

const fixture = readModelFileSync(join(ROOT, "fixtures/typescript/expected/model.jsonl"));

function written(dir: string, model: Model): string {
  mkdirSync(join(scratch, dir));
  const path = join(scratch, dir, "model.jsonl");
  writeFileSync(path, encodeModelToString(model), "utf8");
  return path;
}

const WITH = written("with", fixture);
const WITHOUT = written("without", stripDirectories(fixture));

function run(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const io = captureIo();
  const code = runSync(args, io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

describe("analyze and dataop read a model with directories as one without", () => {
  it("the fixture carries directories (else every case below would hold vacuously)", () => {
    expect(fixture.entities.filter(isDirectoryModule).length).toBeGreaterThan(0);
  });

  for (const report of ["deps", "coupling", "cycles"]) {
    for (const level of ["module", "type"]) {
      for (const json of [false, true]) {
        const flags = ["--report", report, "--level", level, ...(json ? ["--json"] : [])];
        it(`analyze ${flags.join(" ")}`, () => {
          const a = run(["analyze", WITH, ...flags]);
          const b = run(["analyze", WITHOUT, ...flags]);
          expect(a.code, a.stderr).toBe(EXIT.OK);
          expect(b.code, b.stderr).toBe(EXIT.OK);
          expect(a.stdout.replaceAll(WITH, "MODEL")).toBe(b.stdout.replaceAll(WITHOUT, "MODEL"));
        });
      }
    }
  }

  it("dataop", () => {
    const a = run(["dataop", WITH]);
    const b = run(["dataop", WITHOUT]);
    expect(a.code, a.stderr).toBe(EXIT.OK);
    expect(b.code, b.stderr).toBe(EXIT.OK);
    expect(a.stdout).toBe(b.stdout);
    expect(a.stderr.replaceAll(WITH, "MODEL")).toBe(b.stderr.replaceAll(WITHOUT, "MODEL"));
  });
});
