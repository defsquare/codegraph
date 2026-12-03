import { describe, expect, it } from "vitest";
import { HELP_SEEN_KEY, helpModel } from "../src/scene/help.js";
import { MODULE_ARROWS_REST_LIMIT } from "../src/theme.js";
import { makeCity } from "./fixture.js";

/**
 * The help dialog's content is a MODEL, so what the popup claims about the
 * encodings is asserted here against the artifact's own declarations — the
 * text cannot drift from what is actually drawn.
 */
describe("helpModel", () => {
  it("explains the concept and the capabilities", () => {
    const help = helpModel(makeCity());
    const headings = help.sections.map((section) => section.heading);
    expect(headings).toContain("The city");
    expect(headings).toContain("Dependencies");
    expect(headings).toContain("Reading the city");
    const text = help.sections.flatMap((section) => section.paragraphs).join(" ");
    expect(text).toContain("district");
    expect(text).toContain("building");
    expect(text).toContain("click");
  });

  it("states that edges rest hidden and appear on selection", () => {
    const text = helpModel(makeCity())
      .sections.flatMap((section) => section.paragraphs)
      .join(" ");
    expect(text.toLowerCase()).toContain("hidden until");
    // The overview toggle is gone; the text must not promise it.
    expect(text).not.toContain("Show all dependencies");
    expect(text).toContain("Show externals");
    expect(text).toContain("Reset view");
  });

  it("names the module-arrows toggle and when a city starts with it off", () => {
    const text = helpModel(makeCity()).sections.flatMap((section) => section.paragraphs).join(" ");
    expect(text).toContain("'Module arrows'");
    expect(text).toContain(`more than ${MODULE_ARROWS_REST_LIMIT}`);
    expect(text).not.toContain("always visible");
  });

  // Directory ground packs for compactness, not by dependency: the text must
  // not claim an order the layout did not apply.
  it("claims the dependency order only as far as the artifact's layout applies it", () => {
    const flat = makeCity();
    const said = (city: typeof flat): string =>
      helpModel(city).sections.flatMap((section) => section.paragraphs).join(" ");
    expect(said(flat)).toContain("ordered by dependency");
    expect(said(flat)).not.toContain("directory ground");
    const withDirectories = {
      ...flat,
      layout: { ...flat.layout, directoryAlgorithm: "skyline-bottom-left,least-area-width" },
    } as typeof flat;
    expect(said(withDirectories)).toContain("directory ground is packed for compactness");
    expect(said(withDirectories)).not.toContain("The landscape itself is ordered");
  });

  // Height is whatever metric was bound (loc, fanIn, vocabulary:order…): the
  // prose defers to the legend instead of naming one.
  it("claims no metric of its own for a building's size", () => {
    const text = helpModel(makeCity())
      .sections.flatMap((section) => section.paragraphs)
      .join(" ");
    expect(text).toContain("named in the legend");
    expect(text).not.toMatch(/more code|lines of code/);
  });

  it("embeds the artifact-derived legend when a city is loaded", () => {
    const help = helpModel(makeCity());
    expect(help.legend.some((entry) => entry.label === "height = loc (linear)")).toBe(true);
    expect(help.legend.some((entry) => entry.swatch === "fanIn")).toBe(true);
  });

  it("has no legend before a city is loaded", () => {
    expect(helpModel(null).legend).toEqual([]);
    expect(helpModel(null).sections.length).toBeGreaterThan(0);
  });

  it("pins the localStorage key the shell persists 'seen' under", () => {
    expect(HELP_SEEN_KEY).toBe("codegraph.help.seen");
  });

  it("documents the replay and its time colors ONLY for a replay artifact", () => {
    const staticHeadings = helpModel(makeCity()).sections.map((section) => section.heading);
    expect(staticHeadings).not.toContain("Replay");

    const replayCity = {
      ...makeCity(),
      replay: { clock: "revisions", ticks: [], series: {} },
    } as unknown as Parameters<typeof helpModel>[0];
    const help = helpModel(replayCity);
    expect(help.sections.map((section) => section.heading)).toContain("Replay");
    const text = help.sections.flatMap((section) => section.paragraphs).join(" ");
    expect(text).toContain("'Colors'");
    expect(text).toContain("age");
    expect(text.toLowerCase()).toContain("co-change");
    expect(text.toLowerCase()).toContain("inference");
  });
});
