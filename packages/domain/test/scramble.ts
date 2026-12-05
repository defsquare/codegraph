import type { Model } from "@codegraph/core";
import type { Readings } from "../src/index.js";

/**
 * The same model and readings with every id replaced by a meaningless one,
 * consistently: entity ids, every reference to one in the model, the
 * readings' keys and every id a reading names. Names, kinds, anchors untouched.
 */
export function scrambled(model: Model, readings: Readings): { model: Model; readings: Readings } {
  const ids = new Map<string, string>();
  // A permutation that reverses the sorted order, so every id-ordered walk changes order.
  const sorted = model.entities.map((entity) => entity.id).sort();
  sorted.forEach((id, index) => ids.set(id, `${model.lang}:scrambled/${String(sorted.length - index).padStart(6, "0")}`));
  const remap = (value: unknown, keyName: string | undefined): unknown => {
    if (typeof value === "string") return keyName === "name" ? value : (ids.get(value) ?? value);
    if (Array.isArray(value)) return value.map((item) => remap(item, keyName));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, k === "anchor" || k === "comments" || k === "signature" || k === "at" ? v : remap(v, k)]),
      );
    }
    return value;
  };
  const remapped = new Map([...readings].map(([id, reading]) => [ids.get(id) ?? id, remap(reading, undefined) as typeof reading]));
  return { model: remap(model, undefined) as Model, readings: remapped };
}
