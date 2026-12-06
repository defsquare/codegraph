import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A COMMITTED SNAPSHOT NAMES NO PATH OF THE MACHINE THAT WROTE IT. The
 * TypeScript checker prints a type whose name is not in scope as
 * `import("<absolute path>").Name`, and the extractor writes it into a
 * `signature`: a fixture regenerated elsewhere would then differ, and leak the
 * writer's home. Checked on every file under every `fixtures/<x>/expected/`.
 */

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
/** `import("/…`, `import(\"/…` as JSON escapes it, and a drive letter (`C:\`, `C:/`). */
const ABSOLUTE_IMPORT = /import\(\\?["'](?:\/|[A-Za-z]:(?:\\\\|\\|\/))/u;

function filesUnder(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = `${dir}/${name}`;
      return statSync(path).isDirectory() ? filesUnder(path) : [path];
    });
}

const expected = readdirSync(FIXTURES)
  .sort()
  .map((name) => `${FIXTURES}${name}/expected`)
  .filter((dir) => {
    try {
      return statSync(dir).isDirectory();
    } catch {
      return false;
    }
  })
  .flatMap(filesUnder);

describe("fixtures: no absolute import path in a committed snapshot", () => {
  it("has snapshots to check", () => {
    expect(expected.length).toBeGreaterThan(0);
  });

  it("the guard recognises each form it is for", () => {
    for (const text of ['import("/home/a/src/order").Order', 'import(\\"/home/a/src/order\\").Order', 'import(\\"C:\\\\work\\\\order\\").Order', 'import("C:/work/order").Order']) {
      expect(ABSOLUTE_IMPORT.test(text), text).toBe(true);
    }
    for (const text of ['import("./order").Order', 'import(\\"../domain/order\\").Order', "Promise<Order>"]) expect(ABSOLUTE_IMPORT.test(text), text).toBe(false);
  });

  it.each(expected.map((path) => [path.slice(FIXTURES.length), path]))("%s", (_name, path) => {
    const text = readFileSync(path, "utf8");
    const hit = ABSOLUTE_IMPORT.exec(text);
    expect(hit === null ? null : text.slice(Math.max(0, hit.index - 40), hit.index + 80)).toBeNull();
  });
});
