import { DomainError, NotFound } from "../domain/errors.js";
import { Money } from "../domain/money.js";
import type { Order } from "../domain/order.js";
import type { Notifier } from "../domain/port.js";
import { load } from "../infra/repository.js";

export interface CompleteInput {
  readonly id: string;
  readonly note?: string;
  readonly force?: boolean;
  readonly tip: number;
  readonly discount: number;
}

function missing(id: string): never {
  throw new NotFound(`No order ${id}`);
}

export function complete(input: CompleteInput, notifier: Notifier): Order {
  if (input.note !== undefined) {
    if (input.note.length > 200) {
      throw new DomainError("INPUT_INVALID", "The note is too long");
    }
  }
  const order = load(input.id);
  if (order === undefined) {
    missing(input.id);
  }
  if (input.force !== true) {
    order.complete();
  }
  Money.of(input.tip);
  Money.of(input.discount);
  notifier.send(order);
  return order;
}

export type { Order } from "../domain/order.js";
