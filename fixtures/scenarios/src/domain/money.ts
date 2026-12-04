import { DomainError } from "./errors.js";

export class Money {
  private constructor(readonly cents: number) {}

  static of(cents: number): Money {
    if (cents < 0) {
      throw new DomainError("AMOUNT_NEGATIVE", "An amount cannot be negative");
    }
    return new Money(cents);
  }
}
