import type { CityLayout } from "@codegraph/city";

/**
 * The on-screen legend, derived from the artifact's own declarations — its
 * `bindings` (the machine-form legend CM-3 ships) plus the fixed semantic
 * colors. Nothing here is invented by the renderer, so the legend cannot
 * drift from what was actually measured and drawn.
 */
export interface LegendEntry {
  /** Which swatch to draw beside the label; null = text-only line. */
  readonly swatch: "building" | "stub" | "fanIn" | "fanOut" | null;
  readonly label: string;
  readonly detail: string | undefined;
}

export function legendModel(city: CityLayout): readonly LegendEntry[] {
  const entries: LegendEntry[] = [];

  entries.push({
    swatch: null,
    label: `view ${city.view.name}`,
    detail:
      `${city.districts.length} districts, ${city.buildings.length} buildings, ` +
      `${city.arrows.length} arrows`,
  });

  for (const binding of city.bindings) {
    const unmeasured =
      binding.unmeasured > 0
        ? ` — ${binding.unmeasured} unmeasured, drawn at the minimum`
        : "";
    entries.push({
      swatch: null,
      label: `${binding.channel} = ${binding.metric} (${binding.scale})`,
      detail: `${binding.describe}${unmeasured}`,
    });
  }

  entries.push(
    { swatch: "building", label: "building", detail: "a type declared in the corpus" },
    { swatch: "stub", label: "stub", detail: "an external type the model only glimpsed" },
    {
      swatch: "fanIn",
      label: "fan-in",
      detail:
        "arrows into the selected element — who depends on it; those neighbors tint this hue",
    },
    {
      swatch: "fanOut",
      label: "fan-out",
      detail:
        "arrows out of the selected element — what it depends on; those neighbors tint " +
        "this hue (inferred = desaturated)",
    },
    {
      swatch: null,
      label: "selection",
      detail: "the clicked building or district turns violet; each arc's far end tints by direction",
    },
  );

  // `districtAlgorithm` arrived with dependency-ordered districts; an older
  // artifact simply declares its one packer.
  const districtAlgorithm = (city.layout as { districtAlgorithm?: string }).districtAlgorithm;
  entries.push({
    swatch: null,
    label: `layout ${city.layout.algorithm}${
      districtAlgorithm === undefined ? "" : ` + ${districtAlgorithm}`
    }`,
    detail:
      `gaps ${city.layout.buildingGap}/${city.layout.districtPadding}/` +
      `${city.layout.districtGap} (street/sidewalk/avenue)`,
  });
  if (districtAlgorithm !== undefined) {
    entries.push({
      swatch: null,
      label: "district arrows",
      detail:
        "module dependencies painted flat on the land, always visible — a " +
        "district stands above what it depends on; cycles share a row",
    });
  }

  return entries;
}
