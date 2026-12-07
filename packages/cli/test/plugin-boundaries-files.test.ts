import { describe, expect, it } from "vitest";
import { parseBoundaries } from "@codegraph/analyzer";
import { pluginFiles, readPlugin } from "./plugin-support.js";

/**
 * THE BOUNDARIES FILES THAT SHIP (BD-13), beside the stack tables: a framework
 * whose handlers are wired BY VALUE cannot be written as a table of names, so
 * its file is a `codegraph.boundaries/1` file with `registrations`. Held here:
 * each parses, is named after its file, and is listed with what it was checked
 * on in `references/stacks.md`. What the rules find is the analyzer's suite.
 */

const FILES = pluginFiles("references/boundaries");
const NOTES = readPlugin("references/stacks.md");

describe("the boundaries files of the plugin", () => {
  it("are the ones the notes list", () => {
    expect(FILES).toEqual(["references/boundaries/hono.json"]);
    for (const path of FILES) expect(NOTES).toContain(`\`${path.slice("references/".length)}\``);
  });

  it.each(FILES)("%s parses, is named after its file, and holds inbound rules only: the systems are the codebase's", (path) => {
    const json = JSON.parse(readPlugin(path)) as { name: string; outbound?: unknown };
    const boundaries = parseBoundaries(json);
    expect(boundaries.name).toBe(path.slice("references/boundaries/".length, -".json".length));
    expect(boundaries.stackTable).toBe(false);
    expect(json.outbound).toBeUndefined();
    expect(boundaries.rules.length).toBeGreaterThan(0);
    expect(boundaries.rules.every((rule) => rule.half === "inbound")).toBe(true);
  });

  it("hono: middleware and the two fallbacks are callbacks, every other member a route, in that order", () => {
    const rules = parseBoundaries(JSON.parse(readPlugin("references/boundaries/hono.json"))).rules;
    expect(rules.map((rule) => [rule.name, rule.kind])).toEqual([
      ["inbound.registrations:Hono>use", "framework callback"],
      ["inbound.registrations:Hono>onError", "framework callback"],
      ["inbound.registrations:Hono>notFound", "framework callback"],
      ["inbound.registrations:Hono>*", "inbound request"],
    ]);
  });

  it("hono: the helpers of Context that answer a person with a page (BD-14), and no rule added for them", () => {
    const boundaries = parseBoundaries(JSON.parse(readPlugin("references/boundaries/hono.json")));
    expect(boundaries.pages).toEqual({ calls: [{ target: "Context", members: ["html", "render", "redirect"] }], annotations: [] });
    expect(boundaries.rules).toHaveLength(4);
  });
});
