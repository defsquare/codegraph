import type { EntityId } from "@codegraph/core";
import type { Building, CityModel, District } from "./city.js";
import { round } from "./scale.js";

/**
 * THE LAYOUT PASS: the placement `buildCity` deliberately does not do.
 *
 * It consumes a `CityModel` — building footprints and the district grouping —
 * and adds the coordinates a renderer needs: `position` on every building,
 * `bounds` on every district and on the city. Nothing else changes; a laid-out
 * city is the same artefact with placement, and stripping the added keys gives
 * back the input byte for byte.
 *
 * THE PACKER FAVOURS THE READER, NOT THE SQUARE METRE. The same shelf packer
 * runs recursively at both levels — buildings into their district, then the
 * packed districts onto the ground plane — and its choices are all legibility:
 *
 *  - SHELVES, NOT MOSAICS. Rows aligned at the top, filled left to right, give
 *    the straight streets of a city block. An optimal packer (MaxRects,
 *    skyline) would nest rectangles into a denser but visually chaotic mosaic.
 *  - BIG FIRST. Items sort by footprint area descending (id ascending on
 *    ties), so landmarks stand at a district's corner and the tail of small
 *    buildings fills in behind them. The order is also what keeps the layout
 *    STABLE: a small metric change reorders one building among its peers
 *    instead of reshuffling the whole city.
 *  - NEAR-SQUARE. Each shelf strip targets a width of sqrt(total padded
 *    area), so districts and the city settle close to 1:1 aspect — the shape a
 *    camera frames — rather than one long ribbon.
 *  - DIRECTORY GROUND HUGS WHAT IT HOLDS (M27c). Ground that holds a
 *    directory district, or is one, holds districts of very different sizes
 *    and nothing else; shelves there leave a band beside every tall plate,
 *    and the loss compounds once per directory level (2.4x the flat city's
 *    ground on a synthetic corpus four levels deep). That ground is packed
 *    bottom-left on a skyline instead, at the strip width that gives the
 *    least area within a 1:2 aspect (`packTightest`). Buildings stand on
 *    shelves everywhere, and a city with no directory never meets this
 *    packer: it lays out byte-identically to before.
 *  - OPEN GROUND IS A PARAMETER, AND DECLARED. Streets between buildings,
 *    sidewalks inside a district border, avenues between districts. The
 *    artefact's `layout` block names the algorithm and every parameter, the
 *    same honesty `bindings` gives dimensions: a position whose packer is not
 *    stated cannot be reproduced or compared.
 *
 * COORDINATES. `position`/`bounds` are 2D, in city units, on the ground plane:
 * `x` spans the plane's first axis, `y` its second — under the model's
 * conventions (`groundPlane: "xz"`, `heightAxis: "y"`) a renderer maps layout
 * `y` onto world `z`. A building's `position` is the minimum corner of its
 * footprint, absolute in city coordinates; everything is >= 0.
 */

export const LAYOUT_ALGORITHM = "shelf-rows";
export const LAYOUT_ORDER = "area-desc,id-asc";
/** The packer of ground that holds or is a directory district (M27c). */
export const DIRECTORY_LAYOUT_ALGORITHM = "skyline-bottom-left,least-area-width";

export interface Position {
  readonly x: number;
  readonly y: number;
}

/** An axis-aligned rectangle on the ground plane; `(x, y)` is its minimum corner. */
export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly depth: number;
}

export interface LayoutOptions {
  /** Street kept open between two buildings of one district. */
  readonly buildingGap?: number;
  /** Sidewalk between a district's border and its outermost buildings. */
  readonly districtPadding?: number;
  /** Avenue kept open between two districts. */
  readonly districtGap?: number;
}

/** The layout as it was actually applied — this is what ships in the artefact. */
export interface ResolvedLayout {
  readonly algorithm: typeof LAYOUT_ALGORITHM;
  readonly order: typeof LAYOUT_ORDER;
  readonly buildingGap: number;
  readonly districtPadding: number;
  readonly districtGap: number;
  /**
   * Present only when the city holds a district with no building of its own
   * (a directory): the packer of the ground that holds or is one. Absent, every
   * plane is packed by `algorithm`.
   */
  readonly directoryAlgorithm?: typeof DIRECTORY_LAYOUT_ALGORITHM;
}

export interface PlacedBuilding extends Building {
  /** Minimum corner of the footprint, absolute in city coordinates. */
  readonly position: Position;
}

export interface PlacedDistrict extends District {
  readonly bounds: Bounds;
}

/** The input city, unchanged, plus placement. */
export interface CityLayout extends CityModel {
  readonly buildings: readonly PlacedBuilding[];
  readonly districts: readonly PlacedDistrict[];
  readonly layout: ResolvedLayout;
  /** The whole ground plane; every district lies within. */
  readonly bounds: Bounds;
}

const DEFAULTS: ResolvedLayout = {
  algorithm: LAYOUT_ALGORITHM,
  order: LAYOUT_ORDER,
  // The default footprint range starts at side 2, so a street as wide as the
  // smallest building reads as open ground; avenues are wider than streets so
  // the module structure stays visible before any label is.
  buildingGap: 2,
  districtPadding: 3,
  districtGap: 6,
};

/**
 * Lay the city out. Pure: the input model is read, never mutated, and the same
 * city with the same options lays out byte-identically.
 *
 * NESTING. A district whose `parent` names another district is packed INSIDE
 * it, as one more rectangle among the parent's own buildings (streets between
 * siblings, the child's own sidewalk marking its border). Sizing runs
 * bottom-up over the district tree, placement top-down; a flat city (no
 * `parent` anywhere) lays out exactly as it always has. A `parent` that is
 * missing from the city or cyclic demotes the district to a root rather than
 * failing — a malformed artifact still gets an honest, drawable answer.
 */
export function layoutCity(city: CityModel, options: LayoutOptions = {}): CityLayout {
  const resolved = resolveLayout(options);
  // A district with no building of its own holds districts alone: a directory.
  const holdsDistrictsOnly = (district: District): boolean => district.buildings.length === 0;
  const layout: ResolvedLayout = city.districts.some(holdsDistrictsOnly)
    ? { ...resolved, directoryAlgorithm: DIRECTORY_LAYOUT_ALGORITHM }
    : resolved;
  const byId = new Map(city.buildings.map((building) => [building.id, building] as const));
  const districtById = new Map(city.districts.map((district) => [district.id, district] as const));

  const roots: District[] = [];
  const children = new Map<EntityId, District[]>();
  for (const district of city.districts) {
    const parent = district.parent;
    if (parent === undefined || !districtById.has(parent) || inParentCycle(district, districtById)) {
      roots.push(district);
    } else {
      const bucket = children.get(parent);
      if (bucket === undefined) children.set(parent, [district]);
      else bucket.push(district);
    }
  }

  // Bottom-up: each district's inner packing (its buildings + its packed
  // children, sidewalks included) and the outer size that gives it.
  const inner = new Map<EntityId, PackedPlane>();
  const outer = new Map<EntityId, { width: number; depth: number }>();
  const measure = (district: District): { width: number; depth: number } => {
    const childRects = (children.get(district.id) ?? []).map((child) => ({
      id: child.id,
      ...measure(child),
    }));
    const buildingRects = district.buildings.flatMap((id) => {
      const building = byId.get(id);
      return building === undefined
        ? []
        : [{ id, width: building.footprint.width, depth: building.footprint.depth }];
    });
    const items = [...buildingRects, ...childRects];
    const packed = holdsDistrictsOnly(district)
      ? packTightest(items, layout.buildingGap)
      : packShelves(items, layout.buildingGap);
    inner.set(district.id, packed);
    const size = {
      width: packed.width + 2 * layout.districtPadding,
      depth: packed.depth + 2 * layout.districtPadding,
    };
    outer.set(district.id, size);
    return size;
  };
  const rootRects = roots.map((district) => ({ id: district.id, ...measure(district) }));
  const cityPacked = roots.some(holdsDistrictsOnly)
    ? packTightest(rootRects, layout.districtGap)
    : packShelves(rootRects, layout.districtGap);

  // Top-down: absolute corners for every district and building.
  const boundsById = new Map<EntityId, Bounds>();
  const positionById = new Map<EntityId, Position>();
  const place = (district: District, x: number, y: number): void => {
    const size = outer.get(district.id) ?? { width: 0, depth: 0 };
    boundsById.set(district.id, {
      x: round(x),
      y: round(y),
      width: round(size.width),
      depth: round(size.depth),
    });
    const packed = inner.get(district.id);
    for (const child of children.get(district.id) ?? []) {
      const relative = packed?.placements.get(child.id) ?? { x: 0, y: 0 };
      place(child, x + layout.districtPadding + relative.x, y + layout.districtPadding + relative.y);
    }
    for (const id of district.buildings) {
      const relative = packed?.placements.get(id);
      if (relative === undefined) continue;
      positionById.set(id, {
        x: round(x + layout.districtPadding + relative.x),
        y: round(y + layout.districtPadding + relative.y),
      });
    }
  };
  for (const root of roots) {
    const corner = cityPacked.placements.get(root.id) ?? { x: 0, y: 0 };
    place(root, corner.x, corner.y);
  }

  const districts: PlacedDistrict[] = city.districts.map((district) => ({
    ...district,
    bounds: boundsById.get(district.id) ?? { x: 0, y: 0, width: 0, depth: 0 },
  }));
  const buildings: PlacedBuilding[] = city.buildings.map((building) => ({
    ...building,
    position: positionById.get(building.id) ?? { x: 0, y: 0 },
  }));

  return {
    ...city,
    districts,
    buildings,
    layout,
    bounds: { x: 0, y: 0, width: round(cityPacked.width), depth: round(cityPacked.depth) },
  };
}

/** True when following `parent` from this district never terminates. */
function inParentCycle(district: District, byId: ReadonlyMap<EntityId, District>): boolean {
  const seen = new Set<EntityId>();
  for (
    let cursor: District | undefined = district;
    cursor !== undefined;
    cursor = cursor.parent === undefined ? undefined : byId.get(cursor.parent)
  ) {
    if (seen.has(cursor.id)) return true;
    seen.add(cursor.id);
  }
  return false;
}

function resolveLayout(options: LayoutOptions): ResolvedLayout {
  const layout: ResolvedLayout = {
    algorithm: LAYOUT_ALGORITHM,
    order: LAYOUT_ORDER,
    buildingGap: options.buildingGap ?? DEFAULTS.buildingGap,
    districtPadding: options.districtPadding ?? DEFAULTS.districtPadding,
    districtGap: options.districtGap ?? DEFAULTS.districtGap,
  };
  for (const key of ["buildingGap", "districtPadding", "districtGap"] as const) {
    const value = layout[key];
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`${key} must be a finite number >= 0, got ${value}`);
    }
  }
  return layout;
}

interface PackItem {
  readonly id: string;
  readonly width: number;
  readonly depth: number;
}

interface PackedPlane {
  /** Minimum corner per item, relative to the plane's own (0, 0). */
  readonly placements: ReadonlyMap<string, Position>;
  readonly width: number;
  readonly depth: number;
}

/**
 * Shelf packing: rows aligned at the top, filled left to right, a new row when
 * the strip width would overflow. The strip targets sqrt of the total padded
 * area so the result settles near a square; a single item wider than that
 * target gets a row of its own rather than being clipped.
 */
function packShelves(items: readonly PackItem[], gap: number): PackedPlane {
  const sorted = [...items].sort(
    (a, b) => b.width * b.depth - a.width * a.depth || (a.id < b.id ? -1 : 1),
  );
  const targetWidth = Math.max(
    sorted.reduce((widest, item) => Math.max(widest, item.width), 0),
    Math.sqrt(sorted.reduce((area, item) => area + (item.width + gap) * (item.depth + gap), 0)),
  );

  const placements = new Map<string, Position>();
  let x = 0;
  let y = 0;
  let rowDepth = 0;
  let width = 0;
  for (const item of sorted) {
    if (x > 0 && x + item.width > targetWidth + 1e-9) {
      // The row is full: open a street and start the next one at the left curb.
      y += rowDepth + gap;
      x = 0;
      rowDepth = 0;
    }
    placements.set(item.id, { x, y });
    x += item.width + gap;
    width = Math.max(width, x - gap);
    rowDepth = Math.max(rowDepth, item.depth);
  }
  return { placements, width, depth: sorted.length === 0 ? 0 : y + rowDepth };
}

/** Big first, the shelves' order: area descending, id ascending on ties. */
function bigFirst(items: readonly PackItem[]): PackItem[] {
  return [...items].sort((a, b) => b.width * b.depth - a.width * a.depth || (a.id < b.id ? -1 : 1));
}

/** The strip widths `packTightest` tries, as multiples of sqrt(total padded area). */
const STRIP_FACTORS = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2] as const;
const MAX_ASPECT = 2;

/**
 * The ground of a directory (M27c): `packSkyline` at each strip width of
 * STRIP_FACTORS (never narrower than the widest item), keeping the least area
 * among the packings within a 1:MAX_ASPECT aspect (the least area overall when
 * none is), the narrowest strip on ties. Deterministic: the widths, the order
 * and the placement rule are fixed.
 */
function packTightest(items: readonly PackItem[], gap: number): PackedPlane {
  const sorted = bigFirst(items);
  const widest = sorted.reduce((max, item) => Math.max(max, item.width), 0);
  const base = Math.sqrt(sorted.reduce((area, item) => area + (item.width + gap) * (item.depth + gap), 0));
  let best: { plane: PackedPlane; area: number; square: boolean } | undefined;
  for (const factor of STRIP_FACTORS) {
    const plane = packSkyline(sorted, gap, Math.max(widest, base * factor));
    const area = plane.width * plane.depth;
    const aspect = plane.depth === 0 ? 1 : plane.width / plane.depth;
    const square = aspect >= 1 / MAX_ASPECT - 1e-9 && aspect <= MAX_ASPECT + 1e-9;
    if (best === undefined || (square && !best.square) || (square === best.square && area < best.area - 1e-9)) {
      best = { plane, area, square };
    }
  }
  return best?.plane ?? { placements: new Map(), width: 0, depth: 0 };
}

/**
 * Skyline bottom-left in a strip `width` wide, items in the order given. Each
 * item, grown by `gap` on its far sides, goes where its near edge sits lowest
 * on the skyline (leftmost on ties), so a small plate fills the band beside a
 * tall one instead of opening a row of its own. Grown rectangles never
 * overlap, so any two items keep at least `gap` of open ground between them.
 */
function packSkyline(sorted: readonly PackItem[], gap: number, width: number): PackedPlane {
  const strip = width + gap;
  // The skyline: contiguous segments, left to right, each at the height it has filled.
  let skyline: { x: number; y: number; w: number }[] = [{ x: 0, y: 0, w: strip }];
  const placements = new Map<string, Position>();
  let right = 0;
  let bottom = 0;
  for (const item of sorted) {
    const w = item.width + gap;
    const d = item.depth + gap;
    let best: Position | undefined;
    for (let start = 0; start < skyline.length; start += 1) {
      const x = (skyline[start] as { x: number }).x;
      if (x > 0 && x + w > strip + 1e-9) break;
      let y = 0;
      let reach = x;
      for (let index = start; index < skyline.length && reach < x + w - 1e-9; index += 1) {
        const segment = skyline[index] as { x: number; y: number; w: number };
        y = Math.max(y, segment.y);
        reach = segment.x + segment.w;
      }
      if (best === undefined || y < best.y - 1e-9) best = { x, y };
    }
    const at = best ?? { x: 0, y: 0 };
    placements.set(item.id, at);
    const end = at.x + w;
    const next: { x: number; y: number; w: number }[] = [];
    for (const segment of skyline) {
      const segmentEnd = segment.x + segment.w;
      if (segmentEnd <= at.x + 1e-9 || segment.x >= end - 1e-9) {
        next.push(segment);
        continue;
      }
      if (segment.x < at.x) next.push({ x: segment.x, y: segment.y, w: at.x - segment.x });
      if (segmentEnd > end) next.push({ x: end, y: segment.y, w: segmentEnd - end });
    }
    next.push({ x: at.x, y: at.y + d, w });
    next.sort((a, b) => a.x - b.x);
    skyline = [];
    for (const segment of next) {
      const last = skyline[skyline.length - 1];
      if (last !== undefined && Math.abs(last.y - segment.y) < 1e-9) last.w = segment.x + segment.w - last.x;
      else skyline.push({ ...segment });
    }
    right = Math.max(right, end - gap);
    bottom = Math.max(bottom, at.y + d - gap);
  }
  return { placements, width: right, depth: sorted.length === 0 ? 0 : bottom };
}
