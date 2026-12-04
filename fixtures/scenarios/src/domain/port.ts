import type { Order } from "./order.js";

/** Where a completed order is announced. */
export interface Notifier {
  send(order: Order): void;
}
