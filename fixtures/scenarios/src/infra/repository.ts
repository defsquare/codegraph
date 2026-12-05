import type { Order } from "../domain/order.js";
import { hydrate, type Row } from "./mapper.js";

export function load(id: string): Order | undefined {
  const text = localStorage.getItem(`order:${id}`);
  if (text === null) return undefined;
  return hydrate(JSON.parse(text) as Row);
}
