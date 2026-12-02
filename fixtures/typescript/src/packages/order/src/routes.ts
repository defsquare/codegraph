import type { Order } from "./order.js";
import { OrderError } from "./reporting.js";

/** A corpus registrar: a handler is registered BY VALUE, written inline or named. */
export class Router {
  private readonly routes = new Map<string, (order: Order) => string>();

  on(path: string, handler: (order: Order) => string): Router {
    this.routes.set(path, handler);
    return this;
  }
}

export function label(order: Order): string {
  return order.reference;
}

export const audit = (order: Order): string => `audit:${order.reference}`;

export function mount(router: Router): Router {
  router.on("/orders/:id", (order) => label(order));
  router.on("/orders", label);
  document.addEventListener("submit", () => router.on("/audit", audit));
  return router;
}

/** A throw with a literal argument, under a loop and nested guards; an early exit. */
export function settle(orders: Order[], mode: string): number {
  if (orders.length === 0) return 0;
  let total = 0;
  for (const order of orders) {
    if (order.reference === "") {
      throw new OrderError("ORDER_WITHOUT_REFERENCE");
    } else if (mode === "strict") {
      switch (order.reference.length) {
        case 1:
          throw new OrderError("REFERENCE_TOO_SHORT");
        default:
          total += label(order).length;
      }
    }
  }
  return total;
}
