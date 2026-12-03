import type { CityLayout, ReplayCityLayout } from "@codegraph/city";
import { MODULE_ARROWS_REST_LIMIT } from "../theme.js";
import { legendModel, type LegendEntry } from "./legend.js";

/**
 * The help dialog's content, as a MODEL: fixed concept text plus the
 * artifact-derived legend, so what the popup claims about the encodings is
 * exactly what the legend (and therefore the artifact) declares — unit-tested,
 * never free-hand DOM prose that could drift from the render.
 */
export interface HelpSection {
  readonly heading: string;
  readonly paragraphs: readonly string[];
}

export interface HelpModel {
  readonly sections: readonly HelpSection[];
  /** Empty until a city is loaded — the legend belongs to an artifact. */
  readonly legend: readonly LegendEntry[];
}

/** Where the shell remembers that the help was shown once. */
export const HELP_SEEN_KEY = "codegraph.help.seen";

/** What the landscape's order means, as far as this artifact's layout applied it. */
function dependencyOrderParagraph(city: CityLayout | null): string {
  const order =
    city?.layout.directoryAlgorithm === undefined
      ? "The landscape itself is ordered by dependency: a district stands " +
        "above every district it depends on, and mutually dependent " +
        "districts (a cycle) share a row side by side."
      : "This city has directories, and directory ground is packed for " +
        "compactness: where a district stands says nothing there. Only " +
        "districts nested together inside a module follow the dependency order.";
  return (
    `${order} The flat arrows painted on the land carry the dependencies — one ` +
    "arrow per district pair, aggregating every underlying dependency, " +
    "pointing at what the source depends on. 'Module arrows' shows or " +
    `hides them at rest; a city with more than ${MODULE_ARROWS_REST_LIMIT} ` +
    "starts with them hidden, and a selected district always shows its own."
  );
}

export function helpModel(city: CityLayout | null): HelpModel {
  const sections: HelpSection[] = [
    {
      heading: "The city",
      paragraphs: [
        "This is your code as a city: every district is a module (a package), " +
          "every building is a type declared there. Building dimensions follow " +
          "the metrics named in the legend below — a taller tower holds more " +
          "of its height metric; nothing is decorative.",
        "A washed-out building is a stub: an external type the model only " +
          "glimpsed through its uses. Nested plates are nested modules, " +
          "exactly as the model declares them; a plate with no building of " +
          "its own is a directory, ground holding the files written in it.",
      ],
    },
    {
      heading: "Dependencies",
      paragraphs: [
        dependencyOrderParagraph(city),
        "Type-level arrows rest hidden until you ask for them: click a " +
          "building or a district to see exactly its fan-in (who depends on " +
          "it) and fan-out (what it depends on), direction by hue.",
        "Saturation carries provenance: a declared fact keeps its full hue, " +
          "an inferred dependency (any non-declared base edge) is desaturated " +
          "— the picture never presents an inference as a fact. 'Show " +
          "externals' includes stubs and the dependencies touching them; " +
          "uncheck it for the corpus-only city.",
      ],
    },
    {
      heading: "Reading the city",
      paragraphs: [
        "Hover names an element; click it for details — a district's contents " +
          "and coupling, a building's metrics, attributes and operations. " +
          "Click again (or click the ground) to deselect.",
        "Drop another city.json anywhere to load it. 'Reset view' returns " +
          "the camera to the initial framing. '?landscape=1' starts with " +
          "buildings hidden — the pure module landscape.",
      ],
    },
  ];
  if (city !== null && (city as Partial<ReplayCityLayout>).replay !== undefined) {
    sections.push({
      heading: "Replay",
      paragraphs: [
        "The timeline scrubs the mined history: every building rises at its " +
          "birth and sinks at its death; a vacant plot is an element whose " +
          "time has not come — or has passed. The layout is frozen over the " +
          "whole run, so nothing ever moves, only grows.",
        "'Colors' picks what the buildings say. Time: a building that " +
          "changed at the scrubbed tick glows ember and cools over the " +
          "following ticks, while untouched buildings fade toward gray as " +
          "they age. Owner: each building wears its file's dominant author's " +
          "hue (mined from history; offered only when a history was joined). " +
          "Plain: the palette alone.",
        "Dashed arcs on a selected building are its CO-CHANGE partners — " +
          "elements that change together in the mined history (logical " +
          "coupling). They are inferences, never dependencies, and they are " +
          "drawn as a different kind of line so the picture cannot confuse " +
          "the two.",
      ],
    });
  }
  return { sections, legend: city === null ? [] : legendModel(city) };
}
