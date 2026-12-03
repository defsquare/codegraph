import type { EntityId } from "@codegraph/core";
import type { Building, CityModel, District } from "./city.js";
import { round } from "./scale.js";

/**
 * THE LAYOUT PASS: the placement `buildCity` deliberately does not do.
 *
 * It consumes a `CityModel` — building footprints, the district grouping and
 * the district arrows — and adds the coordinates a renderer needs: `position`
 * on every building, `bounds` on every district and on the city. Nothing else
 * changes; a laid-out city is the same artefact with placement, and stripping
 * the added keys gives back the input byte for byte.
 *
 * TWO PACKERS, ONE PER MEANING:
 *
 *  - DISTRICTS FOLLOW THE DEPENDENCY ORDER (`dependency-rows`). At every
 *    level — the roots on the ground plane, and the child districts inside
 *    each parent — sibling districts are layered by their module dependencies
 *    (the model's own `districtArrows`, lifted to the sibling set): a district
 *    stands ABOVE (smaller layout y, the far side a camera reads as the top of
 *    the landscape) every district it depends on. Mutually dependent districts
 *    (a dependency cycle) share one row, side by side. Within a layer the row
 *    wraps at a near-square target width, order preserved, so a wide corpus
 *    still frames like a city and never a ribbon.
 *  - BUILDINGS FAVOUR THE READER (`shelf-rows`). Inside a district its own
 *    buildings keep the shelf packer: rows aligned at the top, big first
 *    (area desc, id asc on ties), near-square — landmarks at the corner, the
 *    tail of small buildings behind them, and a small metric change reorders
 *    one building instead of reshuffling the block. That block joins the
 *    dependency rows as one more foundation-level plot.
 *
 *  - DIRECTORY GROUND HUGS WHAT IT HOLDS (M27c). Ground that is a directory
 *    district, and a ground plane whose roots include one, holds districts of
 *    very different sizes; rows there leave a band beside every tall plate,
 *    and the loss compounds once per directory level (2.4x the flat city's
 *    ground on a synthetic corpus four levels deep). That ground is packed
 *    bottom-left on a skyline instead, at the strip width that gives the least
 *    area within a 1:2 aspect (`packTightest`), so it does NOT read in
 *    dependency order — a directory is where code is written, and no arrow
 *    starts or ends on it. Every other plane follows the dependency rows.
 *  - OPEN GROUND IS A PARAMETER, AND DECLARED. Streets between buildings,
 *    sidewalks inside a district border, avenues between districts. The
 *    artefact's `layout` block names both algorithms and every parameter, the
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
export const DISTRICT_LAYOUT_ALGORITHM = "dependency-rows";
export const DISTRICT_LAYOUT_ORDER = "layer-desc,scc,id-asc";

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
  /** How BUILDINGS pack within their district. */
  readonly algorithm: typeof LAYOUT_ALGORITHM;
  readonly order: typeof LAYOUT_ORDER;
  /** How sibling DISTRICTS place: dependency layers, cycles sharing a row. */
  readonly districtAlgorithm: typeof DISTRICT_LAYOUT_ALGORITHM;
  readonly districtOrder: typeof DISTRICT_LAYOUT_ORDER;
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
  districtAlgorithm: DISTRICT_LAYOUT_ALGORITHM,
  districtOrder: DISTRICT_LAYOUT_ORDER,
  // The default footprint range starts at side 2, so a street as wide as the
  // smallest building reads as open ground; avenues are wider than streets so
  // the module structure stays visible before any label is.
  buildingGap: 2,
  districtPadding: 3,
  districtGap: 6,
};

/** Internal id for a district's own-buildings block among its child plots.
 * `\u0000` cannot appear in a rendered id, so it can never shadow a district. */
const BUILDINGS_BLOCK = "\u0000buildings";

/**
 * How far a CYCLE's row may overflow the near-square target before the
 * near-square promise wins and the cycle wraps within its own layer.
 *
 * The two promises genuinely conflict: "mutually dependent districts stand
 * side by side" wants one row however wide; "the city frames like a city"
 * wants a square. A real cycle — the handful of modules that depend on each
 * other both ways — sits far below this and always keeps its row. A
 * corpus-wide tangle of hundreds of modules would otherwise stretch the whole
 * landscape into an unreadable ribbon, so it wraps instead, its members still
 * adjacent and still alone in their layer.
 */
const CYCLE_ROW_OVERFLOW = 3;

/**
 * Lay the city out. Pure: the input model is read, never mutated, and the same
 * city with the same options lays out byte-identically.
 *
 * NESTING. A district whose `parent` names another district is packed INSIDE
 * it, among the parent's own buildings (streets between siblings, the child's
 * own sidewalk marking its border). Sizing runs bottom-up over the district
 * tree, placement top-down. A `parent` that is missing from the city or cyclic
 * demotes the district to a root rather than failing — a malformed artifact
 * still gets an honest, drawable answer.
 *
 * DEPENDENCY ROWS. Sibling districts follow the dependency order: an arrow
 * endpoint inside a sibling's subtree counts as that sibling's (lifted along
 * the `parent` chain, never read off a name), cycles collapse into one row,
 * and each layer stands above everything it depends on.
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
  const effectiveParent = new Map<EntityId, EntityId>();
  for (const district of city.districts) {
    const parent = district.parent;
    if (parent === undefined || !districtById.has(parent) || inParentCycle(district, districtById)) {
      roots.push(district);
    } else {
      effectiveParent.set(district.id, parent);
      const bucket = children.get(parent);
      if (bucket === undefined) children.set(parent, [district]);
      else bucket.push(district);
    }
  }

  // Lift an arrow endpoint to the member of `siblings` whose subtree holds it
  // — the district itself or its nearest ancestor in the set; undefined when
  // the endpoint lives outside every sibling (e.g. the container itself).
  const liftTo = (id: EntityId, siblings: ReadonlySet<string>): string | undefined => {
    for (let cursor: EntityId | undefined = id; cursor !== undefined; ) {
      if (siblings.has(cursor)) return cursor;
      cursor = effectiveParent.get(cursor);
    }
    return undefined;
  };
  const districtArrows = city.districtArrows ?? [];
  const edgesAmong = (siblings: ReadonlySet<string>): ReadonlyMap<string, ReadonlySet<string>> => {
    const edges = new Map<string, Set<string>>();
    for (const arrow of districtArrows) {
      const from = liftTo(arrow.from, siblings);
      const to = liftTo(arrow.to, siblings);
      if (from === undefined || to === undefined || from === to) continue;
      const bucket = edges.get(from);
      if (bucket === undefined) edges.set(from, new Set([to]));
      else bucket.add(to);
    }
    return edges;
  };

  // Bottom-up: each district's inner packing (child districts in dependency
  // rows, its own buildings shelf-packed as one foundation plot, sidewalks
  // included) and the outer size that gives it.
  const inner = new Map<EntityId, PackedPlane>();
  const blocks = new Map<EntityId, PackedPlane>();
  const outer = new Map<EntityId, { width: number; depth: number }>();
  const measure = (district: District): { width: number; depth: number } => {
    const childDistricts = children.get(district.id) ?? [];
    const childRects = childDistricts.map((child) => ({ id: child.id, ...measure(child) }));
    const buildingRects = district.buildings.flatMap((id) => {
      const building = byId.get(id);
      return building === undefined
        ? []
        : [{ id, width: building.footprint.width, depth: building.footprint.depth }];
    });
    // A directory has only child districts and packs them tight; any other
    // district stacks its child districts and its own block in dependency rows.
    let packed: PackedPlane;
    if (holdsDistrictsOnly(district)) {
      packed = packTightest(childRects, layout.buildingGap);
    } else {
      const block = packShelves(buildingRects, layout.buildingGap);
      blocks.set(district.id, block);
      packed = packDependencyRows(
        [...childRects, { id: BUILDINGS_BLOCK, width: block.width, depth: block.depth }],
        edgesAmong(new Set(childDistricts.map((child) => child.id))),
        layout.buildingGap,
      );
    }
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
    : packDependencyRows(
        rootRects,
        edgesAmong(new Set(roots.map((district) => district.id))),
        layout.districtGap,
      );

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
    const blockCorner = packed?.placements.get(BUILDINGS_BLOCK) ?? { x: 0, y: 0 };
    const block = blocks.get(district.id);
    for (const id of district.buildings) {
      const relative = block?.placements.get(id);
      if (relative === undefined) continue;
      positionById.set(id, {
        x: round(x + layout.districtPadding + blockCorner.x + relative.x),
        y: round(y + layout.districtPadding + blockCorner.y + relative.y),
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
    districtAlgorithm: DISTRICT_LAYOUT_ALGORITHM,
    districtOrder: DISTRICT_LAYOUT_ORDER,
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
  const sorted = bigFirst(items);
  return fillShelves([sorted.map((item) => [item])], gap, targetWidthOf(sorted, gap), {
    center: false,
  });
}

/**
 * Dependency rows: the sibling districts layered by who depends on whom.
 *
 *  - Cycles collapse first (Tarjan): mutually dependent districts are ONE
 *    unit and end up side by side in one layer — the honest picture of a
 *    dependency the order cannot break. (A tangle too wide for any row wraps
 *    within its layer rather than stretching the city into a ribbon.)
 *  - layer = 1 + max(layer of dependencies); a district that depends on
 *    nothing is layer 0. Layers place top (highest layer, y = 0) to bottom,
 *    so every district stands ABOVE what it depends on and the foundations
 *    hold the near edge of the landscape.
 *  - Within a layer: cycle members adjacent, groups and members by id — the
 *    stable order; the layer band wraps at the near-square target width, and
 *    every row centers, so arrows between layers read straight down.
 */
function packDependencyRows(
  items: readonly PackItem[],
  edges: ReadonlyMap<string, ReadonlySet<string>>,
  gap: number,
): PackedPlane {
  if (items.length === 0) return { placements: new Map(), width: 0, depth: 0 };
  const ids = items.map((item) => item.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const component = stronglyConnected(ids, edges);

  // Condensation out-edges and layers. Tarjan numbers components in reverse
  // topological order — every successor of a component carries a SMALLER
  // number — so one ascending pass settles every layer.
  // Folded, not spread: a corpus with tens of thousands of modules would blow
  // the argument limit of Math.max(...).
  let componentCount = 0;
  for (const index of component.values()) componentCount = Math.max(componentCount, index + 1);
  const successors: Set<number>[] = Array.from({ length: componentCount }, () => new Set());
  for (const [from, targets] of edges) {
    const fromComponent = component.get(from);
    if (fromComponent === undefined) continue;
    for (const to of targets) {
      const toComponent = component.get(to);
      if (toComponent !== undefined && toComponent !== fromComponent) {
        (successors[fromComponent] as Set<number>).add(toComponent);
      }
    }
  }
  const layerOf: number[] = Array.from({ length: componentCount }, () => 0);
  for (let c = 0; c < componentCount; c += 1) {
    for (const successor of successors[c] as Set<number>) {
      layerOf[c] = Math.max(layerOf[c] as number, (layerOf[successor] as number) + 1);
    }
  }

  // Bands, top (highest layer) to bottom: cycle members adjacent, id order.
  const members = new Map<number, string[]>();
  for (const id of ids) {
    const c = component.get(id) as number;
    const bucket = members.get(c);
    if (bucket === undefined) members.set(c, [id]);
    else bucket.push(id);
  }
  const groups = [...members.entries()].map(([c, groupIds]) => ({
    layer: layerOf[c] as number,
    ids: groupIds, // already in id order: ids was sorted
  }));
  const layers = [...new Set(groups.map((group) => group.layer))].sort((a, b) => b - a);
  const itemById = new Map(items.map((item) => [item.id, item] as const));
  // A cycle is one group, and a group claims one row: its members stay side by
  // side even past the near-square target, up to CYCLE_ROW_OVERFLOW.
  const bands = layers.map((layer) =>
    groups
      .filter((group) => group.layer === layer)
      .sort((a, b) => ((a.ids[0] as string) < (b.ids[0] as string) ? -1 : 1))
      .map((group) => group.ids.map((id) => itemById.get(id) as PackItem)),
  );

  return fillShelves(bands, gap, targetWidthOf(items, gap), { center: true });
}

function targetWidthOf(items: readonly PackItem[], gap: number): number {
  return Math.max(
    items.reduce((widest, item) => Math.max(widest, item.width), 0),
    Math.sqrt(items.reduce((area, item) => area + (item.width + gap) * (item.depth + gap), 0)),
  );
}

/**
 * The one shelf filler behind both packers: place each band's GROUPS in order,
 * left to right, wrapping at `targetWidth` — between groups, and inside a
 * group only when that group alone exceeds CYCLE_ROW_OVERFLOW × the target
 * (so a cycle keeps its row, a corpus-wide tangle does not keep the whole
 * city hostage). A band boundary always breaks the row, so no item ever shares
 * a row with a deeper layer. `center` centers each row in the final width
 * (dependency rows read as a layered diagram); shelf rows stay left-aligned
 * (streets aligned at the curb).
 */
function fillShelves(
  bands: readonly (readonly (readonly PackItem[])[])[],
  gap: number,
  targetWidth: number,
  options: { readonly center: boolean },
): PackedPlane {
  interface Row {
    readonly items: { readonly id: string; readonly x: number }[];
    readonly y: number;
    width: number;
    depth: number;
  }
  const rows: Row[] = [];
  let y = 0;
  let placedAny = false;
  for (const band of bands) {
    let row: Row | null = null;
    for (const group of band) {
      if (group.length === 0) continue;
      const groupWidth =
        group.reduce((total, item) => total + item.width, 0) + gap * (group.length - 1);
      // A cycle keeps its row even past the near-square target — being side
      // by side IS the fact being drawn. Only a tangle far beyond it (see
      // CYCLE_ROW_OVERFLOW) wraps, like loose items.
      const breakable = groupWidth > targetWidth * CYCLE_ROW_OVERFLOW + 1e-9;
      if (!breakable && row !== null && row.width + gap + groupWidth > targetWidth + 1e-9) {
        // The row is full: open a street and start the next one at the curb.
        y += row.depth + gap;
        row = null;
      }
      for (const item of group) {
        if (breakable && row !== null && row.width + gap + item.width > targetWidth + 1e-9) {
          y += row.depth + gap;
          row = null;
        }
        if (row === null) {
          row = { items: [], y, width: 0, depth: 0 };
          rows.push(row);
        }
        const x = row.items.length === 0 ? 0 : row.width + gap;
        row.items.push({ id: item.id, x });
        row.width = x + item.width;
        row.depth = Math.max(row.depth, item.depth);
        placedAny = true;
      }
    }
    if (row !== null) y += row.depth + gap; // a band boundary closes the row
  }

  const width = rows.reduce((widest, row) => Math.max(widest, row.width), 0);
  const placements = new Map<string, Position>();
  for (const row of rows) {
    // Quantized to the artefact's coordinate grid: a raw half-unit shift would
    // make the final per-corner rounding eat into declared gaps.
    const shift = options.center ? round((width - row.width) / 2) : 0;
    for (const item of row.items) placements.set(item.id, { x: item.x + shift, y: row.y });
  }
  return { placements, width, depth: placedAny ? y - gap : 0 };
}

/**
 * Tarjan's strongly connected components, iteratively (a deep module chain
 * must not overflow the call stack). Returns id -> component number, numbered
 * in REVERSE topological order of the condensation: every edge between two
 * components points from a higher number to a lower one.
 */
function stronglyConnected(
  ids: readonly string[],
  edges: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlyMap<string, number> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const component = new Map<string, number>();
  const idSet = new Set(ids);
  let nextIndex = 0;
  let nextComponent = 0;

  interface Frame {
    readonly node: string;
    readonly neighbors: readonly string[];
    next: number;
  }
  for (const start of ids) {
    if (index.has(start)) continue;
    const frames: Frame[] = [];
    const enter = (node: string): void => {
      index.set(node, nextIndex);
      low.set(node, nextIndex);
      nextIndex += 1;
      stack.push(node);
      onStack.add(node);
      frames.push({
        node,
        neighbors: [...(edges.get(node) ?? [])].filter((id) => idSet.has(id)).sort(),
        next: 0,
      });
    };
    enter(start);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1] as Frame;
      if (frame.next < frame.neighbors.length) {
        const neighbor = frame.neighbors[frame.next] as string;
        frame.next += 1;
        if (!index.has(neighbor)) enter(neighbor);
        else if (onStack.has(neighbor)) {
          low.set(frame.node, Math.min(low.get(frame.node) as number, index.get(neighbor) as number));
        }
      } else {
        frames.pop();
        if (low.get(frame.node) === index.get(frame.node)) {
          for (;;) {
            const member = stack.pop() as string;
            onStack.delete(member);
            component.set(member, nextComponent);
            if (member === frame.node) break;
          }
          nextComponent += 1;
        }
        const parent = frames[frames.length - 1];
        if (parent !== undefined) {
          low.set(parent.node, Math.min(low.get(parent.node) as number, low.get(frame.node) as number));
        }
      }
    }
  }
  return component;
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
