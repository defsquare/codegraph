import type { Building, CityModel, District } from "../src/city.js";

/**
 * A directory-shaped city with a real corpus's proportions (M27c): four top
 * directories holding 150, 80, 50 and 10 file districts spread over 2 to 4
 * levels, and 15 small flat districts beside them. Each file district holds 1
 * to 4 buildings, most of them small (side 2 + 18r², r uniform). Seeded, so
 * every run builds the same city. Districts and buildings as `buildCity`
 * emits them: a directory holds no building and has a district below it.
 */
export function syntheticDirectoryCity(): CityModel {
  let seed = 12345;
  const random = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const districts = new Map<string, { id: string; name: string; kind: string; isStub: boolean; parent?: string; buildings: string[] }>();
  const sides = new Map<string, number>();
  const directory = (path: string, parent?: string): void => {
    if (districts.has(path)) return;
    districts.set(path, {
      id: `d:${path}`,
      name: path,
      kind: "directory",
      isStub: false,
      ...(parent === undefined ? {} : { parent: `d:${parent}` }),
      buildings: [],
    });
  };
  const tops: readonly (readonly [string, number, number])[] = [
    ["a", 150, 4],
    ["b", 80, 4],
    ["c", 50, 3],
    ["d", 10, 2],
  ];
  for (const [top, files, maxDepth] of tops) {
    directory(top);
    const spread = Math.max(2, Math.round(files / 25));
    for (let index = 0; index < files; index += 1) {
      const depth = Math.min(maxDepth, 2 + (index % 3));
      const segments = [`m${index % spread}`, `k${(index >> 2) % 3}`, `q${(index >> 4) % 2}`];
      let path = top;
      for (let level = 1; level < depth; level += 1) {
        const next = `${path}/${segments[level - 1] as string}`;
        directory(next, path);
        path = next;
      }
      const id = `f:${path}/f${index}.ts`;
      const count = 1 + Math.floor(random() * 4);
      const buildings: string[] = [];
      for (let b = 0; b < count; b += 1) {
        const r = random();
        const building = `${id}/T${b}`;
        sides.set(building, Math.round((2 + 18 * r * r) * 1000) / 1000);
        buildings.push(building);
      }
      districts.set(id, { id, name: `${path}/f${index}.ts`, kind: "module", isStub: false, parent: `d:${path}`, buildings });
    }
  }
  for (let index = 0; index < 15; index += 1) {
    const id = `s:flat${String(index).padStart(2, "0")}`;
    sides.set(`${id}/S`, 2 + (index % 3));
    districts.set(id, { id, name: id, kind: "module", isStub: true, buildings: [`${id}/S`] });
  }

  const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const buildingList: Building[] = [...districts.values()]
    .flatMap((district) =>
      district.buildings.map((id) => {
        const side = sides.get(id) ?? 2;
        return {
          id,
          name: id,
          kind: "class",
          isStub: false,
          district: district.id,
          height: 5,
          footprint: { width: side, depth: side },
          metrics: {},
          attributes: [],
          operations: [],
        };
      }),
    )
    .sort(byId);
  const districtList: District[] = [...districts.values()]
    .map((district) => ({
      ...district,
      buildings: [...district.buildings].sort(),
      footprintDemand: district.buildings.reduce((total, id) => total + (sides.get(id) ?? 0) ** 2, 0),
    }))
    .sort(byId);
  return {
    kind: "codegraph.city/1",
    generatedBy: "@codegraph/city",
    view: { name: "all", filters: [] },
    corpus: { name: "synthetic", roots: [] },
    conventions: { arrowAttachment: "roof", heightAxis: "y", groundPlane: "xz", units: "city" },
    bindings: [],
    districts: districtList,
    buildings: buildingList,
    arrows: [],
    districtArrows: [],
    diagnostics: {
      unplacedBuildings: [],
      droppedArrows: 0,
      selfArrows: 0,
      droppedDistrictArrows: 0,
      selfDistrictArrows: 0,
      unmeasured: {},
      fold: { unfoldableEntities: 0, droppedEdges: 0, foldedEdges: 0 },
    },
  } as unknown as CityModel;
}

/** The same city with no directory: every district that holds a building, flat. */
export function flattened(city: CityModel): CityModel {
  return {
    ...city,
    districts: city.districts
      .filter((district) => district.buildings.length > 0)
      .map(({ parent: _parent, label: _label, ...rest }) => rest),
  };
}
