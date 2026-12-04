import { DomainError } from "../domain/errors.js";
import type { Order } from "../domain/order.js";
import type { Notifier } from "../domain/port.js";

export class Mailer implements Notifier {
  send(order: Order): void {
    if (order.email === undefined) {
      throw new DomainError("MAIL_REJECTED", "The order has no address to write to");
    }
  }
}
