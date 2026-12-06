import { defineOperation } from "../app/define.js";
import { DomainError } from "../domain/errors.js";
import { load } from "../infra/repository.js";
import type { Order } from "../domain/order.js";
/** Ships an order: the order the request names must exist. */
export function shippingRoutes(): void {
  defineOperation({
    name: "ship_order",
    method: "POST",
    path: "/orders/{id}/ship",
    handle: (input: { id: string }) => {
      const order = load(input.id);
      if (order === undefined) {
        throw new DomainError("ORDER_NOT_FOUND", `No order ${input.id}`);
      }
      return order;
    },
  });
}
