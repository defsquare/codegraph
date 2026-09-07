import * as THREE from "three";
import type { CityLayout } from "@codegraph/city";
import { arrowArcs, type ArrowArc } from "../scene/arrows.js";
import { buildingBoxes, type BuildingBox } from "../scene/buildings.js";
import { landscapeCenter } from "../scene/center.js";
import {
  districtGroundArrows,
  GROUND_ARROW_SEGMENTS,
  type DistrictArc,
  type GroundSegment,
} from "../scene/districtArrows.js";
import { districtPlates, groundPlate, type Plate } from "../scene/districts.js";
import { arcState, groundArcState, highlightMap, type ArrowToggles } from "../scene/focus.js";
import type { CityPalette } from "../scene/palette.js";
import {
  ARC_SEGMENTS,
  COLORS,
  GROUND_ARROW_COLOR,
  HIGHLIGHT_TINT,
  INFERRED_DESATURATION,
  INFERRED_GRAY,
  PLATE_LEVEL_TARGET,
  PLATE_TINT_PER_LEVEL,
  SELECT_COLOR,
} from "../theme.js";

/**
 * The Three.js upload of the scene model. All geometry is built ONCE here;
 * the render loop touches nothing but the camera. Draw calls stay constant in
 * city size: one instanced mesh for buildings, one for district plates, one
 * ground mesh, one LineSegments for type arrows and one for district arrows.
 * Every interactive state change is an in-place attribute rewrite.
 */
export interface CityScene {
  readonly root: THREE.Group;
  readonly buildingsMesh: THREE.InstancedMesh;
  readonly platesMesh: THREE.InstancedMesh;
  /** Instance index -> building / plate, same order as the artifact. */
  readonly boxes: readonly BuildingBox[];
  readonly plates: readonly Plate[];
  readonly arcs: readonly ArrowArc[];
  readonly districtArcs: readonly DistrictArc[];
  /**
   * Select a building by instance index (null = none): exactly its fan-in/out
   * type arrows show, per the toggles' decision table (scene/focus.ts).
   */
  setFocus(index: number | null, toggles: ArrowToggles): void;
  /** Select a district: its plate darkens and its own ground arrows turn to
   * the direction hues while the rest of the (always-visible) land dims. */
  setDistrictFocus(districtId: string | null, toggles: ArrowToggles): void;
  setBuildingsVisible(visible: boolean): void;
  /** Show or hide stubs — buildings and plates the corpus does not declare. */
  setExternalsVisible(visible: boolean): void;
  /** Repaint buildings, stubs and plates from a new palette, in place. */
  setPalette(palette: CityPalette): void;
  /**
   * Replay scrub: per-instance heights (city units, artifact keyframes), or
   * null to restore the artifact's own heights. Height 0 collapses the
   * instance — an unborn or deleted building is vacant land, and unpickable.
   * In-place matrix rewrite; the scrub path allocates nothing.
   */
  setHeights(heights: ArrayLike<number> | null): void;
  dispose(): void;
}

export function createCityScene(city: CityLayout, initialPalette: CityPalette): CityScene {
  let palette = initialPalette;
  const root = new THREE.Group();
  // The layout's origin is a corner; the world's is the landscape's visual
  // center — the built mass's centroid, not the bounds rectangle's middle — so
  // the camera orbits (and "Reset view" targets) the middle of the actual city.
  const center = landscapeCenter(city);
  root.position.set(-center.x, 0, -center.z);
  const disposables: { dispose(): void }[] = [];
  const boxes = buildingBoxes(city);
  const arcs = arrowArcs(city, boxes);
  const plates = districtPlates(city);
  const dArcs = districtGroundArrows(city, plates);

  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();

  // Ground.
  const ground = groundPlate(city);
  const slabGeometry = new THREE.BoxGeometry(1, 1, 1);
  const groundMaterial = new THREE.MeshLambertMaterial({ color: COLORS.ground });
  const groundMesh = new THREE.Mesh(slabGeometry, groundMaterial);
  groundMesh.position.set(...ground.center);
  groundMesh.scale.set(...ground.size);
  root.add(groundMesh);
  disposables.push(slabGeometry, groundMaterial);

  // District plates: per-instance color encodes nesting depth (further toward
  // the tint target = deeper).
  const plateMaterial = new THREE.MeshLambertMaterial();
  const platesMesh = new THREE.InstancedMesh(slabGeometry, plateMaterial, plates.length);
  const plateTintTarget = new THREE.Color(PLATE_LEVEL_TARGET);
  const plateBaseColor = (plate: Plate): THREE.Color =>
    color
      .setHex(palette.districtPlate)
      .lerp(plateTintTarget, Math.min(plate.level * PLATE_TINT_PER_LEVEL, 0.4));
  plates.forEach((plate, i) => {
    matrix.makeScale(...plate.size).setPosition(...plate.center);
    platesMesh.setMatrixAt(i, matrix);
    platesMesh.setColorAt(i, plateBaseColor(plate));
  });
  root.add(platesMesh);
  disposables.push(plateMaterial, platesMesh);

  // Buildings: one instanced box, per-instance color = declared vs stub.
  const buildingGeometry = new THREE.BoxGeometry(1, 1, 1);
  const buildingMaterial = new THREE.MeshLambertMaterial();
  const buildingsMesh = new THREE.InstancedMesh(buildingGeometry, buildingMaterial, boxes.length);
  boxes.forEach((box, i) => {
    matrix.makeScale(...box.size).setPosition(...box.center);
    buildingsMesh.setMatrixAt(i, matrix);
    buildingsMesh.setColorAt(i, color.setHex(box.isStub ? palette.buildingStub : palette.building));
  });
  root.add(buildingsMesh);
  disposables.push(buildingGeometry, buildingMaterial, buildingsMesh);

  // Type arrows: one LineSegments, RGBA vertex colors. RGB is rewritten per
  // selection (direction hue, provenance as saturation), alpha by the table.
  const typeArrows = buildLineLayer(
    arcs.map((arc) => polylineSegments(arc.points)),
    ARC_SEGMENTS,
  );
  typeArrows.lines.raycast = () => undefined;
  root.add(typeArrows.lines);
  disposables.push(typeArrows.geometry, typeArrows.material);
  // Arcs rest at alpha 0 — the decision table (applyToggles -> setFocus)
  // decides everything that shows; nothing is drawn unasked.
  typeArrows.commit();

  // District arrows: flat on the land and ALWAYS visible — the dependency
  // order the layout stacks, drawn. Selection re-tints a district's own
  // arrows by direction and dims the others (groundArcState).
  const districtArrows = buildLineLayer(
    dArcs.map((arc) => arc.segments),
    GROUND_ARROW_SEGMENTS,
  );
  districtArrows.lines.raycast = () => undefined;
  root.add(districtArrows.lines);
  disposables.push(districtArrows.geometry, districtArrows.material);

  const fanInColor = new THREE.Color(COLORS.arrowFanIn);
  const fanOutColor = new THREE.Color(COLORS.arrowFanOut);
  const selectColor = new THREE.Color(SELECT_COLOR);
  const inferredGray = new THREE.Color(INFERRED_GRAY);
  const groundRestColor = new THREE.Color(GROUND_ARROW_COLOR);
  // The type-arrow painter: role from the decision table, hue by direction
  // under a selection (provenance moves to the saturation channel).
  function paintArcs(
    layer: ReturnType<typeof buildLineLayer>,
    arcList: readonly {
      from: string;
      to: string;
      weight: number;
      inferred: boolean;
      external: boolean;
    }[],
    selected: string | null,
    toggles: ArrowToggles,
  ): void {
    arcList.forEach((arc, i) => {
      const state = arcState(arc, selected, toggles);
      if (state.role !== "hidden") {
        color.copy(state.role === "fanOut" ? fanOutColor : fanInColor);
        if (arc.inferred) color.lerp(inferredGray, INFERRED_DESATURATION);
        layer.setTint(i, color);
      }
      layer.setAlpha(i, state.alpha);
    });
    layer.commit();
  }

  // The district-arrow painter: the resting state is VISIBLE (neutral slate,
  // weight as alpha, inferred desaturated); a selection turns its own arrows
  // to the direction hues and dims the rest.
  function paintDistrictArcs(selected: string | null, toggles: ArrowToggles): void {
    dArcs.forEach((arc, i) => {
      const state = groundArcState(arc, selected, toggles);
      if (state.role !== "hidden") {
        color.copy(
          state.role === "fanOut"
            ? fanOutColor
            : state.role === "fanIn"
              ? fanInColor
              : groundRestColor,
        );
        if (arc.inferred) color.lerp(inferredGray, INFERRED_DESATURATION);
        districtArrows.setTint(i, color);
      }
      districtArrows.setAlpha(i, state.alpha);
    });
    districtArrows.commit();
  }
  // The land shows the dependency order from the first frame; applyToggles
  // repaints with the header's live toggles right after.
  paintDistrictArcs(null, { fanIn: true, fanOut: true, externals: true });

  // SELECTION LIGHTS UP THE NEIGHBORHOOD: the origin darkens (selected =
  // darker, the plate rule), and the far end of every VISIBLE arc tints toward
  // that arc's direction hue — highlightMap shares the arcs' decision table,
  // so a tinted element and an on-screen arc can never disagree. In-place
  // instance recolors; the previous highlight set is restored first.
  const boxIndexById = new Map(boxes.map((box, i) => [box.id, i] as const));
  const plateIndexById = new Map(plates.map((plate, i) => [plate.id, i] as const));
  let highlightedBoxes: number[] = [];
  let highlightedPlates: number[] = [];
  // What setPalette re-applies after repainting every base color.
  let lastFocus: { index: number | null; toggles: ArrowToggles } | null = null;
  let lastDistrict: { id: string | null; toggles: ArrowToggles } | null = null;

  function setFocus(index: number | null, toggles: ArrowToggles): void {
    lastFocus = { index, toggles };
    const focusId = index === null ? null : boxes[index]?.id ?? null;
    paintArcs(typeArrows, arcs, focusId, toggles);
    for (const i of highlightedBoxes) {
      const box = boxes[i];
      if (box !== undefined) {
        buildingsMesh.setColorAt(
          i,
          color.setHex(box.isStub ? palette.buildingStub : palette.building),
        );
      }
    }
    highlightedBoxes = [];
    for (const [id, role] of highlightMap(arcs, focusId, toggles)) {
      const i = boxIndexById.get(id);
      const box = i === undefined ? undefined : boxes[i];
      if (i === undefined || box === undefined) continue;
      // The highlight hue outright — the base color is user-configurable, so
      // any relative tint could be invisible on the palette the user picked.
      color.copy(role === "origin" ? selectColor : role === "fanIn" ? fanInColor : fanOutColor);
      buildingsMesh.setColorAt(i, color);
      highlightedBoxes.push(i);
    }
    if (buildingsMesh.instanceColor) buildingsMesh.instanceColor.needsUpdate = true;
  }

  function setDistrictFocus(districtId: string | null, toggles: ArrowToggles): void {
    lastDistrict = { id: districtId, toggles };
    for (const i of highlightedPlates) {
      const plate = plates[i];
      if (plate !== undefined) platesMesh.setColorAt(i, plateBaseColor(plate));
    }
    highlightedPlates = [];
    for (const [id, role] of highlightMap(dArcs, districtId, toggles)) {
      const i = plateIndexById.get(id);
      const plate = i === undefined ? undefined : plates[i];
      if (i === undefined || plate === undefined) continue;
      const painted = plateBaseColor(plate).lerp(
        role === "origin" ? selectColor : role === "fanIn" ? fanInColor : fanOutColor,
        HIGHLIGHT_TINT,
      );
      platesMesh.setColorAt(i, painted);
      highlightedPlates.push(i);
    }
    if (platesMesh.instanceColor) platesMesh.instanceColor.needsUpdate = true;

    paintDistrictArcs(districtId, toggles);
  }

  function setHeights(heights: ArrayLike<number> | null): void {
    boxes.forEach((box, i) => {
      const height = heights === null ? box.size[1] : heights[i] ?? 0;
      const base = box.center[1] - box.size[1] / 2;
      if (height <= 0) {
        matrix.makeScale(0, 0, 0).setPosition(box.center[0], base, box.center[2]);
      } else {
        matrix
          .makeScale(box.size[0], height, box.size[2])
          .setPosition(box.center[0], base + height / 2, box.center[2]);
      }
      buildingsMesh.setMatrixAt(i, matrix);
    });
    buildingsMesh.instanceMatrix.needsUpdate = true;
  }

  // Stubs hide by collapsing their instance to zero scale — the one instanced
  // mesh stays one draw call, and a zero-scaled instance cannot be picked.
  function setExternalsVisible(visible: boolean): void {
    boxes.forEach((box, i) => {
      if (!box.isStub) return;
      if (visible) matrix.makeScale(...box.size).setPosition(...box.center);
      else matrix.makeScale(0, 0, 0).setPosition(...box.center);
      buildingsMesh.setMatrixAt(i, matrix);
    });
    buildingsMesh.instanceMatrix.needsUpdate = true;
    plates.forEach((plate, i) => {
      if (!plate.isStub) return;
      if (visible) matrix.makeScale(...plate.size).setPosition(...plate.center);
      else matrix.makeScale(0, 0, 0).setPosition(...plate.center);
      platesMesh.setMatrixAt(i, matrix);
    });
    platesMesh.instanceMatrix.needsUpdate = true;
  }

  // Event-driven repaint (never per-frame): rewrite the instance colors the
  // palette feeds, then re-apply the current selection's highlights on top.
  function setPalette(next: CityPalette): void {
    palette = next;
    boxes.forEach((box, i) => {
      buildingsMesh.setColorAt(i, color.setHex(box.isStub ? palette.buildingStub : palette.building));
    });
    if (buildingsMesh.instanceColor) buildingsMesh.instanceColor.needsUpdate = true;
    plates.forEach((plate, i) => {
      platesMesh.setColorAt(i, plateBaseColor(plate));
    });
    if (platesMesh.instanceColor) platesMesh.instanceColor.needsUpdate = true;
    // Every instance now wears its base color; the trackers must not "restore"
    // stale entries over the fresh paint.
    highlightedBoxes = [];
    highlightedPlates = [];
    if (lastFocus !== null) setFocus(lastFocus.index, lastFocus.toggles);
    if (lastDistrict !== null) setDistrictFocus(lastDistrict.id, lastDistrict.toggles);
  }

  return {
    root,
    buildingsMesh,
    platesMesh,
    boxes,
    plates,
    arcs,
    districtArcs: dArcs,
    setFocus,
    setDistrictFocus,
    setPalette,
    setBuildingsVisible: (visible) => {
      buildingsMesh.visible = visible;
    },
    setExternalsVisible,
    setHeights,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

/** A sampled polyline as line segments, ready for the shared layer builder. */
function polylineSegments(
  points: readonly (readonly [number, number, number])[],
): readonly GroundSegment[] {
  const segments: GroundSegment[] = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    segments.push([
      points[i] as readonly [number, number, number],
      points[i + 1] as readonly [number, number, number],
    ]);
  }
  return segments;
}

/**
 * Shared LineSegments builder: one geometry, RGBA vertex colors, per-arc
 * ranges. Every arc of a layer carries the same segment count
 * (`segmentsPerArc`), so tint/alpha rewrites are simple strides. All vertices
 * start at alpha 0; the painters decide everything that shows.
 */
function buildLineLayer(
  sources: readonly (readonly GroundSegment[])[],
  segmentsPerArc: number,
) {
  const verticesPerArc = segmentsPerArc * 2;
  const positions = new Float32Array(sources.length * verticesPerArc * 3);
  const colors = new Float32Array(sources.length * verticesPerArc * 4);
  sources.forEach((segments, arcIndex) => {
    segments.forEach((segment, segmentIndex) => {
      for (let end = 0; end < 2; end += 1) {
        const vertex = arcIndex * verticesPerArc + segmentIndex * 2 + end;
        positions.set(segment[end] as readonly [number, number, number], vertex * 3);
      }
    });
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const colorAttribute = new THREE.BufferAttribute(colors, 4);
  geometry.setAttribute("color", colorAttribute);
  const material = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geometry, material);
  return {
    lines,
    geometry,
    material,
    setAlpha(arcIndex: number, alpha: number): void {
      const base = arcIndex * verticesPerArc;
      for (let vertex = 0; vertex < verticesPerArc; vertex += 1) {
        colors[(base + vertex) * 4 + 3] = alpha;
      }
    },
    setTint(arcIndex: number, tint: THREE.Color): void {
      const base = arcIndex * verticesPerArc;
      for (let vertex = 0; vertex < verticesPerArc; vertex += 1) {
        colors[(base + vertex) * 4] = tint.r;
        colors[(base + vertex) * 4 + 1] = tint.g;
        colors[(base + vertex) * 4 + 2] = tint.b;
      }
    },
    commit(): void {
      colorAttribute.needsUpdate = true;
    },
  };
}
