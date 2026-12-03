import type { CityLayout } from "@codegraph/city";
import {
  GROUND_ARROW_HEAD_ANGLE,
  GROUND_ARROW_HEAD_LENGTH,
  GROUND_ARROW_LIFT,
  GROUND_ARROW_PAIR_OFFSET,
  GROUND_ARROW_SEGMENTS,
} from "../theme.js";
import { plateTop, type Plate } from "./districts.js";

export type GroundPoint = readonly [number, number, number];
export type GroundSegment = readonly [GroundPoint, GroundPoint];

/**
 * One module-level dependency as a STATIC arrow painted on the land — always
 * visible, one per directed district pair (the artifact's `districtArrows`
 * already aggregate every underlying type dependency into that one arrow;
 * the renderer never re-sums). It points at what the source depends on, the
 * same order the layout stacks the districts by, so at rest the arrows read
 * straight down the landscape. `inferred` is copied verbatim.
 */
export interface DistrictArc {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly inferred: boolean;
  /** In the minimum feedback set — the analyzer's cycle cut. Copied verbatim;
   * an artifact from before the field reads as false. */
  readonly feedback: boolean;
  /** True when either endpoint module is a stub; the externals toggle gates these. */
  readonly external: boolean;
  /** Aggregated edge count mapped to [0, 1] on a log scale over this city. */
  readonly weight: number;
  /** GROUND_ARROW_SEGMENTS flat world-space segments: the shaft from the
   * source plate's edge to the target plate's edge, then the two arrowhead
   * strokes at the target end. */
  readonly segments: readonly GroundSegment[];
}

interface Rect {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Ground-arrow every district arrow whose endpoints are plates of this city.
 * Two arrows are NOT drawn: a pair where one district contains the other (the
 * child stands ON its ancestor — there is no land between them to draw on;
 * the details panel still counts these from the artifact), and an arrow whose
 * endpoint is missing. A mutual pair (a dependency cycle) slides each arrow
 * to its right so both directions stay visible side by side.
 */
export function districtGroundArrows(
  city: CityLayout,
  plates: readonly Plate[],
): readonly DistrictArc[] {
  const arrows = city.districtArrows ?? [];
  const byId = new Map(plates.map((plate) => [plate.id, plate] as const));
  const maxCount = arrows.reduce((max, arrow) => Math.max(max, arrow.count), 0);
  const directed = new Set(arrows.map((arrow) => `${arrow.from}\u0000${arrow.to}`));

  const isAncestor = (ancestor: Plate, plate: Plate): boolean => {
    for (let parent = plate.parent; parent !== undefined; parent = byId.get(parent)?.parent) {
      if (parent === ancestor.id) return true;
    }
    return false;
  };

  return arrows.flatMap((arrow) => {
    const from = byId.get(arrow.from);
    const to = byId.get(arrow.to);
    if (from === undefined || to === undefined) return [];
    if (isAncestor(from, to) || isAncestor(to, from)) return [];

    // Flat: one y for the whole arrow, just above the higher of the two plates.
    const y = Math.max(plateTop(from.level), plateTop(to.level)) + GROUND_ARROW_LIFT;
    let ax = from.center[0];
    let az = from.center[2];
    let bx = to.center[0];
    let bz = to.center[2];
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 1e-6) return [];
    const ux = (bx - ax) / length;
    const uz = (bz - az) / length;
    if (directed.has(`${arrow.to}\u0000${arrow.from}`)) {
      // Both directions exist: each arrow slides to ITS right, so the pair
      // separates by the full offset instead of overprinting.
      const shift = GROUND_ARROW_PAIR_OFFSET / 2;
      ax += uz * shift;
      az -= ux * shift;
      bx += uz * shift;
      bz -= ux * shift;
    }

    // Trim center-to-center down to edge-to-edge: the arrow occupies the open
    // ground between the plates, and the head lands on the target's curb.
    const dx = bx - ax;
    const dz = bz - az;
    const spanFrom = slabInterval(rectOf(from), ax, az, dx, dz);
    const spanTo = slabInterval(rectOf(to), ax, az, dx, dz);
    let t0 = spanFrom === null ? 0 : Math.min(1, Math.max(0, spanFrom[1]));
    let t1 = spanTo === null ? 1 : Math.min(1, Math.max(0, spanTo[0]));
    if (!(t1 - t0 > 1e-6)) {
      t0 = 0;
      t1 = 1;
    }
    const sx = ax + dx * t0;
    const sz = az + dz * t0;
    const tx = ax + dx * t1;
    const tz = az + dz * t1;

    const shaft = Math.hypot(tx - sx, tz - sz);
    const head = Math.min(GROUND_ARROW_HEAD_LENGTH, shaft * 0.45);
    const backX = (sx - tx) / shaft;
    const backZ = (sz - tz) / shaft;
    const cos = Math.cos(GROUND_ARROW_HEAD_ANGLE);
    const sin = Math.sin(GROUND_ARROW_HEAD_ANGLE);
    const tip: GroundPoint = [tx, y, tz];
    const segments: readonly GroundSegment[] = [
      [[sx, y, sz], tip],
      [tip, [tx + (backX * cos - backZ * sin) * head, y, tz + (backX * sin + backZ * cos) * head]],
      [tip, [tx + (backX * cos + backZ * sin) * head, y, tz + (backZ * cos - backX * sin) * head]],
    ];

    return [
      {
        from: arrow.from,
        to: arrow.to,
        count: arrow.count,
        inferred: arrow.inferred,
        feedback: arrow.feedback === true,
        external: from.isStub || to.isStub,
        weight: maxCount <= 1 ? 1 : Math.log1p(arrow.count) / Math.log1p(maxCount),
        segments,
      },
    ];
  });
}

function rectOf(plate: Plate): Rect {
  return {
    minX: plate.center[0] - plate.size[0] / 2,
    maxX: plate.center[0] + plate.size[0] / 2,
    minZ: plate.center[2] - plate.size[2] / 2,
    maxZ: plate.center[2] + plate.size[2] / 2,
  };
}

/** The parameter interval where the line `origin + t * direction` lies inside
 * the rectangle, or null when it never does (standard slab intersection). */
function slabInterval(
  rect: Rect,
  ox: number,
  oz: number,
  dx: number,
  dz: number,
): readonly [number, number] | null {
  let enter = -Infinity;
  let exit = Infinity;
  for (const [origin, direction, min, max] of [
    [ox, dx, rect.minX, rect.maxX],
    [oz, dz, rect.minZ, rect.maxZ],
  ] as const) {
    if (Math.abs(direction) < 1e-9) {
      if (origin < min || origin > max) return null;
      continue;
    }
    const a = (min - origin) / direction;
    const b = (max - origin) / direction;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  return enter <= exit ? [enter, exit] : null;
}

export { GROUND_ARROW_SEGMENTS };
