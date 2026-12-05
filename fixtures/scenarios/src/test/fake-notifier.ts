import { DomainError } from "../domain/errors.js";
import type { Order } from "../domain/order.js";
import type { Notifier } from "../domain/port.js";

/** A test double: a dispatch walk reaches it as it reaches the real one. */
export class FakeNotifier implements Notifier {
  send(order: Order): void {
    throw new DomainError("FAKE_REFUSAL", `Refused ${order.id} on purpose`);
  }
}
