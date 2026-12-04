import { DomainError } from "./errors.js";
import type { Money } from "./money.js";

export class Order {
  constructor(
    readonly id: string,
    public state: string,
    readonly total: Money,
    readonly email?: string,
  ) {}

  complete(): void {
    if (this.state === "done") {
      throw new DomainError("ORDER_ALREADY_COMPLETED", "The order is already completed");
    }
    this.state = "done";
  }
}
