import { DomainError } from "../domain/errors.js";
import { Money } from "../domain/money.js";
import { Order } from "../domain/order.js";

export interface Row {
  readonly id: string;
  readonly state: string;
  readonly cents: number;
}

/** Rebuilds an order from what storage returned. */
export function hydrate(row: Row): Order {
  if (row.state === "") {
    throw new DomainError("CORRUPT_ROW", "A stored order has no state");
  }
  return new Order(row.id, row.state, Money.of(row.cents));
}
