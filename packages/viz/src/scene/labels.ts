import type { BuildingBox } from "./buildings.js";
import type { Plate } from "./districts.js";

/**
 * The hover tooltip's single line. Labels CONCATENATE the identity components
 * the artifact carries (`module/symbol#disambiguator`) — the renderer never
 * parses an id (CLAUDE.md invariant 7). Artifacts from before `identity`
 * existed fall back to the name; the id, shown opaquely, is the last resort.
 */
export function buildingLabel(box: BuildingBox): string {
  const identity = box.identity;
  if (identity !== undefined) {
    const disambiguator = identity.disambiguator === undefined ? "" : `#${identity.disambiguator}`;
    return `${identity.module}/${identity.symbol}${disambiguator}`;
  }
  return box.name ?? box.id;
}

/**
 * What a district is called on its panel: its `label` under a directory (M27c:
 * `order.ts`, `src`), else the model's name, else core's display components,
 * else the id, opaquely.
 */
export function districtLabel(plate: Plate): string {
  return plate.label ?? districtPath(plate);
}

/** The district's full name: the model's own, never rebuilt from an id. */
export function districtPath(plate: Plate): string {
  return plate.name ?? plate.identity?.module ?? plate.id;
}

/** True for a district that holds districts and no building: a directory (M27c). */
export function holdsDistrictsOnly(plate: Plate): boolean {
  return plate.buildings === 0 && plate.below.districts > 0;
}

/**
 * The hover line. A district with buildings shows its full path; one that only
 * holds districts says what it is (the model's kind) and what lies below it.
 */
export function districtTooltip(plate: Plate): string {
  if (!holdsDistrictsOnly(plate)) return districtPath(plate);
  const { districts, buildings } = plate.below;
  return (
    `${plate.kind} ${districtPath(plate)} — ` +
    `${districts} ${districts === 1 ? "district" : "districts"}, ` +
    `${buildings} ${buildings === 1 ? "building" : "buildings"} below`
  );
}
