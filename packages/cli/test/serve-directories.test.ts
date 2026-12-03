import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { encodeModelToString, readModelFileSync, type Entity, type Model } from "@codegraph/core";
import { isDirectoryModule } from "@codegraph/analyzer";
import { parseInvocation, type ServeOptions } from "../src/args.js";
import type { FrontendAssets } from "../src/assets.js";
import { CITY_ROUTE, NAVIGATOR_ROUTE, VOCABULARY_ROUTE, serveCommand } from "../src/commands/serve.js";
import { EXIT } from "../src/exit.js";
import { captureIo } from "../src/io.js";
import { runSync } from "../src/main.js";

/**
 * M27 (PLAN §28.9, "Owed from M27a" 3): what `serve` builds, and `validate`,
 * over a model with directories. Each builds from the TypeScript fixture with
 * no diagnostic, exactly as from the same model with its directories stripped.
 * How a directory LOOKS in the navigator, the city and the vocabulary is
 * M27c's; these tests pin only that nothing refuses or warns, and the facts of
 * today's artifacts that M27c starts from.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "codegraph-serve-directories-"));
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
const DIRECTORIES = fixture.entities.filter(isDirectoryModule).map((entity) => entity.id).sort();

/** Both under one file name, so no output can differ by a path. */
function written(dir: string, model: Model): string {
  mkdirSync(join(scratch, dir));
  const path = join(scratch, dir, "model.jsonl");
  writeFileSync(path, encodeModelToString(model), "utf8");
  return path;
}
const WITH = written("with", fixture);
const WITHOUT = written("without", stripDirectories(fixture));

function run(args: readonly string[]): { code: number; stdout: string; stderr: string; files: ReadonlyMap<string, string> } {
  const io = captureIo();
  const code = runSync(args, io);
  return { code, stdout: io.stdout(), stderr: io.stderr(), files: io.files() };
}

/**
 * stderr's warnings and errors, the model's directory named alike: the cache's
 * note and the "wrote" summary say where things are, not what is wrong.
 */
const diagnostics = (stderr: string): string[] =>
  stderr
    .split("\n")
    .filter((line) => /^(warning|error)\b/i.test(line))
    .map((line) => line.replaceAll(`${scratch}/with/`, "<model>/").replaceAll(`${scratch}/without/`, "<model>/"));

const FAKE_ASSETS: FrontendAssets = { label: "/fake/navigator-ui/dist", read: () => undefined };

/** `serve` through its seam: the routes it would serve, no socket, no built frontend. */
function serve(model: string): { code: number; stdout: string; stderr: string; routes: Readonly<Record<string, string>> } {
  const parsed = parseInvocation(["serve", model, "--no-cache"]);
  if (parsed.kind !== "run" || parsed.command !== "serve") throw new Error("not serve");
  const io = captureIo();
  let routes: Readonly<Record<string, string>> = {};
  const code = serveCommand(parsed.options as ServeOptions, io, {
    assetsDir: () => FAKE_ASSETS,
    startServer: (options) => {
      routes = options.routes;
      return undefined;
    },
    startDaemon: () => {
      throw new Error("not the daemon");
    },
    stdin: undefined,
  });
  return { code, stdout: io.stdout(), stderr: io.stderr(), routes };
}

describe("a model with directories is served and validated without a diagnostic", () => {
  it("the fixture carries the 8 directories (else every case would hold vacuously)", () => {
    expect(DIRECTORIES).toHaveLength(8);
  });

  it("validate: conforms, in text and JSON, as without directories", () => {
    const a = run(["validate", WITH]);
    const b = run(["validate", WITHOUT]);
    expect(a.code, a.stdout + a.stderr).toBe(EXIT.OK);
    expect(a.stderr).toBe("");
    expect(b.code).toBe(EXIT.OK);
    const json = JSON.parse(run(["validate", WITH, "--json"]).stdout) as { counts: { errors: number; warnings: number } };
    expect(json.counts).toMatchObject({ errors: 0, warnings: 0 });
  });

  it("serve: the three artifacts are built, with no warning a model without directories does not give", () => {
    const a = serve(WITH);
    expect(a.code).toBe(EXIT.OK);
    expect(a.stdout).toBe("");
    // The fixture's one warning predates M27: 14 buildings with no `loc` (interfaces, type aliases, enums…).
    expect(diagnostics(a.stderr)).toEqual(diagnostics(serve(WITHOUT).stderr));
    expect(diagnostics(a.stderr).join("\n")).not.toMatch(/director/i);
    for (const route of [NAVIGATOR_ROUTE, CITY_ROUTE, VOCABULARY_ROUTE]) expect(() => JSON.parse(a.routes[route]!), route).not.toThrow();
  });

  it("city: the same buildings and arrows with and without directories; only directory districts are added (M27c)", () => {
    type Placed = { id: string; buildings?: string[]; position?: unknown; bounds?: unknown; parent?: string; label?: string };
    type City = { buildings: Placed[]; districts: Placed[]; arrows: unknown[]; districtArrows: unknown[] };
    const withDirs = JSON.parse(serve(WITH).routes[CITY_ROUTE]!) as City;
    const without = JSON.parse(serve(WITHOUT).routes[CITY_ROUTE]!) as City;
    // Positions move with the nesting; nothing else of a building does.
    const unplaced = ({ position: _p, ...rest }: Placed) => rest;
    expect(withDirs.buildings.map(unplaced)).toEqual(without.buildings.map(unplaced));
    expect(withDirs.arrows).toEqual(without.arrows);
    expect(withDirs.districtArrows).toEqual(without.districtArrows);
    const added = withDirs.districts.map((d) => d.id).filter((id) => !without.districts.some((d) => d.id === id));
    // Every directory but `packages/order/src/ui`, whose one file holds no building.
    expect(added).toEqual(DIRECTORIES.filter((id) => id !== "ts:packages%2Forder%2Fsrc%2Fui#dir"));
    for (const district of withDirs.districts.filter((d) => added.includes(d.id))) expect(district.buildings).toEqual([]);
    // A file district keeps every field but where it stands: `parent`, `label`, and `bounds` (laid out).
    const own = ({ parent: _p, label: _l, bounds: _b, ...rest }: Placed) => rest;
    expect(withDirs.districts.filter((d) => !added.includes(d.id)).map(own)).toEqual(without.districts.map(own));
    expect(without.districts.every((d) => d.parent === undefined && d.label === undefined)).toBe(true);
  });

  it("navigator: every directory is a node, and the tree nests (28 roots become 6)", () => {
    const text = serve(WITH).routes[NAVIGATOR_ROUTE]!;
    for (const id of DIRECTORIES) expect(text, id).toContain(JSON.stringify(id));
    const roots = (raw: string): number => (JSON.parse(raw) as { roots: unknown[] }).roots.length;
    expect([roots(text), roots(serve(WITHOUT).routes[NAVIGATOR_ROUTE]!)]).toEqual([6, 28]);
  });

  it("the standalone artifact commands build with no diagnostic but the ones without directories give", () => {
    const commands = (model: string, out: string): string[][] => [
      ["navigator", model, "--out", join(scratch, `${out}.navigator.json`)],
      ["city", model, "--layout", "--out", join(scratch, `${out}.city.json`)],
      ["vocabulary", model],
    ];
    const without = commands(WITHOUT, "without").map(run);
    const written = new Map<string, string>();
    commands(WITH, "with").forEach((args, index) => {
      const result = run(args);
      expect(result.code, args.join(" ")).toBe(EXIT.OK);
      expect(diagnostics(result.stderr), args.join(" ")).toEqual(diagnostics(without[index]!.stderr));
      for (const [path, text] of result.files) written.set(path, text);
    });
    expect(written.get(join(scratch, "with.city.json"))).toBe(serve(WITH).routes[CITY_ROUTE]);
  });
});
